// @ts-check
'use strict';
/**
 * MIG-32 server core for the Woche and Körper screens: PURE (no Sheet, no clock, no Apps Script globals). Api_screens.gs does the I/O.
 * Global `ScreensCore` (build.mjs ships it as dist/ScreensCore.gs). Rules are injected (ctx.rules.weekOf), like ApiCore.
 *  - weekVolumeView: volumeWeek output + RuleParams + MuscleGroups -> rows with corridor/cap/status (SCR-03).
 *  - validateBodyWeek / planBodyWeek: FN-08 body_week op (validation, plausibility, BodyMetrics row, result). Wiring: see the MIG-32 report.
 */
var ScreensCore = (function () {
  var MS_PER_DAY = 86400000;

  /** @param {string} iso @param {number} days @returns {string} */
  function addDays(iso, days) { return new Date(Date.parse(iso.slice(0, 10) + 'T00:00:00Z') + days * MS_PER_DAY).toISOString().slice(0, 10); }
  /** Rounds to 0.1 for display values (fractional sets are multiples of 0.5 with the default weight). @param {number} n */
  function r1(n) { return Math.round(n * 10) / 10; }

  /**
   * Status of one group value (single source of the Woche colours; the client mirrors it, tests/client_screens.js checks they agree).
   * capped groups: only an upper bound (RM-01 / X1): 'ok' or 'over_cap'. Others: target band, acceptable band, outside.
   * @param {number} value @param {{targetMin:number, targetMax:number, okMin:number, okMax:number, cap:number|null}} c
   * @returns {'in_target'|'acceptable'|'below'|'above'|'ok'|'over_cap'}
   */
  function groupStatus(value, c) {
    if (c.cap != null) return value > c.cap ? 'over_cap' : 'ok';
    if (value >= c.targetMin && value <= c.targetMax) return 'in_target';
    if (value >= c.okMin && value <= c.okMax) return 'acceptable';
    return value < c.okMin ? 'below' : 'above';
  }

  /** @param {Record<string, any>} params @param {string} group @returns {number|null} */
  function capOf(params, group) {
    var v = params['cap.week.' + group.toLowerCase().replace(/ /g, '_')];
    return typeof v === 'number' && isFinite(v) ? v : null;
  }

  /**
   * @param {{volume:{byGroup:Record<string,number>, bySession?:Record<string,Record<string,number>>, unmapped?:string[]}, params:Record<string,any>,
   *   groups?:Array<{Muscle:string, Name_DE?:string, Core?:any, Display_Order?:any}>, weekStart:string, asOf?:string}} input asOf = ISO "today"
   * @returns {{weekStart:string, weekEnd:string, partial:boolean, groups:Array<{group:string, name:string, core:boolean, frac:number, corridor:number[]|null, cap:number|null, status:string, sessionMax:number}>, unmapped:string[], unmappedCount:number}}
   */
  function weekVolumeView(input) {
    var p = input.params || {};
    var byGroup = (input.volume && input.volume.byGroup) || {};
    var bySession = (input.volume && input.volume.bySession) || {};
    var weekEnd = addDays(input.weekStart, 6);
    /** @type {Array<any>} */ var defs = input.groups || [];
    /** @param {any} v */ var isCore = function (v) { return v === true || String(v).toUpperCase() === 'TRUE'; };
    var order = defs.slice().sort(function (a, b) { return (Number(a.Display_Order) || 0) - (Number(b.Display_Order) || 0); });
    var known = {};
    /** @type {Array<any>} */ var rows = [];
    order.forEach(function (d) {
      /** @type {Record<string,boolean>} */ (known)[d.Muscle] = true;
      var core = isCore(d.Core);
      var frac = r1(byGroup[d.Muscle] || 0);
      if (!core && !frac) return; // non-core groups only when they have sets
      var cap = capOf(p, d.Muscle);
      var cor = { targetMin: p['corridor.target.min'], targetMax: p['corridor.target.max'], okMin: p['corridor.ok.min'], okMax: p['corridor.ok.max'], cap: cap };
      var sMax = 0;
      Object.keys(bySession).forEach(function (day) { var v = bySession[day][d.Muscle] || 0; if (v > sMax) sMax = v; });
      rows.push({ group: d.Muscle, name: d.Name_DE || d.Muscle, core: core, frac: frac,
        corridor: cap != null || !core ? null : [cor.okMin, cor.targetMin, cor.targetMax, cor.okMax], cap: cap,
        status: core ? groupStatus(frac, cor) : 'ok', sessionMax: r1(sMax) });
    });
    Object.keys(byGroup).forEach(function (g) { // groups unknown to MuscleGroups still show (never hide counted sets)
      if (!/** @type {Record<string,boolean>} */ (known)[g] && byGroup[g]) rows.push({ group: g, name: g, core: false, frac: r1(byGroup[g]), corridor: null, cap: capOf(p, g), status: 'ok', sessionMax: 0 });
    });
    var unmapped = (input.volume && input.volume.unmapped) || [];
    return { weekStart: input.weekStart, weekEnd: weekEnd, partial: !(typeof input.asOf === 'string' && input.asOf > weekEnd), groups: rows, unmapped: unmapped, unmappedCount: unmapped.length };
  }

  // ---------------- body_week (FN-08, SCR-05) ----------------
  var W_MIN = 30, W_MAX = 200, W_JUMP_KG = 1.5, CIRC_JUMP_CM = 3, KCAL_LO = 1500, KCAL_HI = 6000, PROTEIN_HI = 300, MIN_FOR_MEAN = 4, MAX_NOTE = 500;
  var CIRC_RANGE = { waist: [40, 250], arm: [15, 100], thigh: [30, 150] };
  var CIRC_LABEL = { waist: 'Taille', arm: 'Oberarm', thigh: 'Oberschenkel' };

  /** Accepts numbers and German strings ("82,4"); '' / null / undefined -> null; anything else NaN. @param {any} v @returns {number|null} */
  function num(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    if (typeof v !== 'string') return NaN;
    var s = v.trim().replace(',', '.');
    if (s === '') return null;
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }
  /** Formula-injection guard: the single copy lives in ApiCore.safeText (global in Apps Script, required in Node). @param {any} v @param {number} max */
  function safeText(v, max) { var g = /** @type {any} */ (globalThis); var core = g.ApiCore || /** @type {any} */ (require)('./api_core.js'); return core.safeText(v, max); }
  /** ShotCore (MIG-44; global in Apps Script, required in Node): the Source_File_ID whitelist lives there. @returns {any} */
  function shotCore() { var g = /** @type {any} */ (globalThis); return g.ShotCore || /** @type {any} */ (require)('./shot_core.js'); }
  var isIso = function (/** @type {any} */ v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')); };
  var bad = function (/** @type {string} */ msg) { return /** @type {{ok:false, err:{code:string,msg:string}}} */ ({ ok: false, err: { code: 'VALIDATION', msg: msg } }); };

  /**
   * @typedef {{weekStart:string, weights:Array<number|null>, mean:number|null, count:number, waist:number|null, arm:number|null, thigh:number|null}} PrevBody
   * @param {any} pl op payload, either D121 `{weekStart, days:{iso:{weight,bodyFat,kcal,protein,carbs,fat}}, measure?:{date,waist,chest,arm,thigh}, photo?, note?, date?, supersedes?, source?, sourceFileId?, confirm?}`
   *   (absent key = keep, null = clear) or the legacy `{weekStart, weights[], waist, arm, thigh, kcalAvg, proteinAvg, ...}` (full replace)
   * @param {{prev?:any, prevWeekLastWeight?:number|null, current?:any, weekOf:(iso:string)=>string, todayIso:string, futureIso?:string}} ctx prev = latest non-superseded week BEFORE weekStart, current = the stored week (merge base)
   * @returns {{ok:true, p:Record<string,any>}|{ok:false, err:{code:string, msg:string, confirmable?:boolean, reasons?:string[]}}}
   */
  function validateBodyWeek(pl, ctx) {
    if (!pl || typeof pl !== 'object') return bad('Payload fehlt.');
    if (!isIso(pl.weekStart) || ctx.weekOf(pl.weekStart) !== pl.weekStart) return bad('Wochenbeginn muss ein Freitag (JJJJ-MM-TT) sein.');
    if (pl.days !== undefined) return validateBodyDays(pl, ctx); // D121: per-day merge payload; `weights[]` below is the legacy full-replace payload (stale queued ops)
    if (!Array.isArray(pl.weights) || pl.weights.length > 7) return bad('Gewichte: höchstens 7 Werte (Fr bis Do).');
    /** @type {Array<number|null>} */ var weights = [];
    for (var i = 0; i < pl.weights.length; i++) {
      var w = num(pl.weights[i]);
      if (w !== null && Number.isNaN(w)) return bad('Gewicht ' + (i + 1) + ' ist keine Zahl.');
      if (w !== null && (w < W_MIN || w > W_MAX)) return bad('Gewicht ' + (i + 1) + ' muss zwischen ' + W_MIN + ' und ' + W_MAX + ' kg liegen.');
      weights.push(w === null ? null : Math.round(w * 100) / 100);
    }
    /** @type {Record<string, number|null>} */ var circ = {};
    var keys = /** @type {Array<'waist'|'arm'|'thigh'>} */ (['waist', 'arm', 'thigh']);
    for (var k = 0; k < keys.length; k++) {
      var c = num(pl[keys[k]]);
      if (c !== null && Number.isNaN(c)) return bad(CIRC_LABEL[keys[k]] + ' ist keine Zahl.');
      var rg = CIRC_RANGE[keys[k]];
      if (c !== null && (c < rg[0] || c > rg[1])) return bad(CIRC_LABEL[keys[k]] + ' muss zwischen ' + rg[0] + ' und ' + rg[1] + ' cm liegen.');
      circ[keys[k]] = c;
    }
    var kcal = num(pl.kcalAvg), protein = num(pl.proteinAvg);
    if (kcal !== null && (Number.isNaN(kcal) || !Number.isInteger(kcal) || kcal < 0 || kcal > 20000)) return bad('Ø kcal muss eine ganze Zahl zwischen 0 und 20000 sein.');
    if (protein !== null && (Number.isNaN(protein) || !Number.isInteger(protein) || protein < 0 || protein > 1000)) return bad('Ø Protein muss eine ganze Zahl zwischen 0 und 1000 g sein.');
    var source = pl.source == null || pl.source === '' ? 'manual' : pl.source;
    if (source !== 'manual' && source !== 'screenshot' && source !== 'healthsync') return bad('Quelle ungültig.'); // D177: healthsync = Drive-CSV-Import (Api_drive_import.gs)
    var date = pl.date == null || pl.date === '' ? ctx.todayIso : pl.date;
    if (!isIso(date)) return bad('Datum muss JJJJ-MM-TT sein.');
    var present = weights.filter(function (x) { return x !== null; });
    if (!present.length && circ.waist === null && circ.arm === null && circ.thigh === null && kcal === null && protein === null && pl.photo !== true) return bad('Das Paket ist leer.');

    // plausibility (one rule each, confirmable with confirm:true)
    /** @type {string[]} */ var reasons = [];
    var prev = ctx.prev || null;
    var last = ctx.prevWeekLastWeight != null ? ctx.prevWeekLastWeight : (prev ? lastOf(prev.weights) : null);
    for (var j = 0; j < weights.length; j++) {
      var cur = weights[j];
      if (cur === null) continue;
      if (last !== null && Math.abs(cur - last) > W_JUMP_KG) reasons.push('Gewicht ' + (j + 1) + ' weicht mehr als ' + String(W_JUMP_KG).replace('.', ',') + ' kg vom vorherigen Wiegen ab.');
      last = cur;
    }
    if (prev) for (var m = 0; m < keys.length; m++) {
      var now = circ[keys[m]], before = prev[keys[m]];
      if (now !== null && before != null && Math.abs(now - before) > CIRC_JUMP_CM) reasons.push(CIRC_LABEL[keys[m]] + ' springt um mehr als ' + CIRC_JUMP_CM + ' cm gegenüber der Vorwoche.');
    }
    if (kcal !== null && (kcal < KCAL_LO || kcal > KCAL_HI)) reasons.push('Ø kcal ' + kcal + ' ist ungewöhnlich (' + KCAL_LO + ' bis ' + KCAL_HI + ' erwartet).');
    if (protein !== null && protein > PROTEIN_HI) reasons.push('Ø Protein über ' + PROTEIN_HI + ' g ist ungewöhnlich.');
    if (reasons.length && pl.confirm !== true) {
      return { ok: false, err: { code: 'VALIDATION', msg: 'Bitte prüfen: ' + reasons.join(' '), confirmable: true, reasons: reasons } };
    }
    return { ok: true, p: { legacy: true, weekStart: pl.weekStart, date: date, weights: weights, waist: circ.waist, arm: circ.arm, thigh: circ.thigh, kcalAvg: kcal, proteinAvg: protein,
      photo: pl.photo === true, note: safeText(pl.note, MAX_NOTE), source: source, sourceFileId: (source === 'screenshot' || source === 'healthsync') ? shotCore().cleanSourceFileId(pl.sourceFileId) : '', // MIG-44/D177: whitelist 'drive:<id>[,<id>]', never free text
      supersedes: pl.supersedes ? safeText(pl.supersedes, 64) : '' } };
  }


  // ---------------- per-day body data (D120/D121) ----------------
  // sleep (minutes + stages + quality, Health Connect window), steps (count) and the circumferences (manual entry in the Android app)
  // come from the Android sync app (android/); they live in Days_Json only, no own columns/averages
  var DAY_KEYS = ['weight', 'bodyFat', 'muscleMass', 'kcal', 'protein', 'carbs', 'fat', 'sleep', 'sleepDeep', 'sleepRem', 'sleepLight', 'sleepAwake', 'sleepQuality', 'steps', 'waist', 'chest', 'arm', 'thigh'];
  var DAY_RANGE_KEY = { weight: 'weight', bodyFat: 'body_fat_pct', muscleMass: 'muscle_mass_kg', kcal: 'kcal', protein: 'protein_g', carbs: 'carbs_g', fat: 'fat_g', sleep: 'sleep_min', sleepDeep: 'sleep_deep_min', sleepRem: 'sleep_rem_min', sleepLight: 'sleep_light_min', sleepAwake: 'sleep_awake_min', sleepQuality: 'sleep_quality', steps: 'steps', waist: 'waist_cm', chest: 'chest_cm', arm: 'arm_cm', thigh: 'thigh_cm' };
  var DAY_LABEL = { weight: 'Gewicht', bodyFat: 'Körperfett', muscleMass: 'Muskelmasse', kcal: 'kcal', protein: 'Protein', carbs: 'Kohlenhydrate', fat: 'Fett', sleep: 'Schlaf', sleepDeep: 'Tiefschlaf', sleepRem: 'REM-Schlaf', sleepLight: 'leichter Schlaf', sleepAwake: 'Wach', sleepQuality: 'Schlafqualität', steps: 'Schritte', waist: 'Taille', chest: 'Brust', arm: 'Oberarm', thigh: 'Oberschenkel' };
  var DAY_DEC = { weight: 2, bodyFat: 1, muscleMass: 1, kcal: 0, protein: 0, carbs: 0, fat: 0, sleep: 0, sleepDeep: 0, sleepRem: 0, sleepLight: 0, sleepAwake: 0, sleepQuality: 0, steps: 0, waist: 1, chest: 1, arm: 1, thigh: 1 };
  var MEASURE_KEYS = ['waist', 'chest', 'arm', 'thigh'];
  /** @type {Record<string, string>} */ var MEASURE_RANGE_KEY = { waist: 'Waist_cm', chest: 'Chest_cm', arm: 'Arm_cm', thigh: 'Thigh_cm' };
  /** day key -> flat BodyMetrics column (human-readable tab: one row per day, one column per value) */
  var DAY_COL = { weight: 'Weight_Kg', bodyFat: 'Body_Fat_Pct', muscleMass: 'Muscle_Mass_Kg', kcal: 'Kcal', protein: 'Protein_g', carbs: 'Carbs_g', fat: 'Fat_g', sleep: 'Sleep_Min', sleepDeep: 'Sleep_Deep_Min', sleepRem: 'Sleep_Rem_Min', sleepLight: 'Sleep_Light_Min', sleepAwake: 'Sleep_Awake_Min', sleepQuality: 'Sleep_Quality', steps: 'Steps', waist: 'Waist_cm', chest: 'Chest_cm', arm: 'Arm_cm', thigh: 'Thigh_cm' };
  /** @type {Record<string, string>} */ var MEASURE_LABEL = { waist: 'Taille', chest: 'Brust', arm: 'Oberarm', thigh: 'Oberschenkel' };
  var BODYFAT_JUMP = 2, MACRO_TOL = 0.25, CARBS_HI = 700, FAT_HI = 300;
  /** @param {number} n @param {number} d @returns {number} */
  function roundTo(n, d) { var f = Math.pow(10, d); return Math.round(n * f) / f; }
  /** @param {string} iso @returns {string} TT.MM. */
  function ddmm(iso) { return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.'; }
  /** @param {any} x @returns {number|null} */
  function n1(x) { var n = num(x); return n === null || Number.isNaN(n) ? null : n; }

  /**
   * The days of a stored week (iso -> {weight?,bodyFat?,kcal?,protein?,carbs?,fat?}). `cur.days` wins; a row without it (importer or pre-D120 rows) is read from its 7-array `weights` (Fr..Do).
   * @param {any} cur latestBodyWeeks item or null @param {string} weekStart @returns {Record<string, Record<string, number>>}
   */
  function daysOf(cur, weekStart) {
    /** @type {Record<string, Record<string, number>>} */ var out = {};
    if (cur && cur.days && typeof cur.days === 'object') {
      Object.keys(cur.days).forEach(function (iso) { out[iso] = Object.assign({}, cur.days[iso]); });
      return out;
    }
    var ws = cur && Array.isArray(cur.weights) ? cur.weights : [];
    for (var i = 0; i < ws.length && i < 7; i++) { var w = n1(ws[i]); if (w !== null) out[addDays(weekStart, i)] = { weight: w }; }
    return out;
  }

  /**
   * Applies a validated per-day payload to the stored week: absent = keep, null = clear. Pure; returns the merged days, measurements and the (iso, key) pairs the payload touched.
   * @param {any} cur stored week or null @param {any} p validated payload (p.days, p.measure)
   * @returns {{days:Record<string,Record<string,number>>, measure:{waist:number|null,chest:number|null,arm:number|null,thigh:number|null,date:string}, changed:Array<[string,string]>}}
   */
  function mergeBody(cur, p) {
    var days = daysOf(cur, p.weekStart);
    /** @type {Array<[string,string]>} */ var changed = [];
    Object.keys(p.days || {}).forEach(function (iso) {
      var d = Object.assign({}, days[iso] || {});
      Object.keys(p.days[iso]).forEach(function (k) {
        var v = p.days[iso][k];
        if (v === null) delete d[k]; else d[k] = v;
        changed.push([iso, k]);
      });
      if (Object.keys(d).length) days[iso] = d; else delete days[iso];
    });
    var m = { waist: cur ? n1(cur.waist) : null, chest: cur ? n1(cur.chest) : null, arm: cur ? n1(cur.arm) : null, thigh: cur ? n1(cur.thigh) : null, date: cur && cur.measureDate ? String(cur.measureDate) : '' };
    if (p.measure) {
      var touched = false;
      MEASURE_KEYS.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(p.measure, k)) { /** @type {any} */ (m)[k] = p.measure[k]; touched = true; } });
      if (touched && p.measure.date) m.date = p.measure.date;
    }
    return { days: days, measure: m, changed: changed };
  }

  /** @param {Record<string, Record<string, number>>} days @param {string} weekStart @param {string} key @returns {Array<number|null>} the 7 values Fr..Do */
  function weekSeries(days, weekStart, key) {
    /** @type {Array<number|null>} */ var out = [];
    for (var i = 0; i < 7; i++) { var d = days[addDays(weekStart, i)]; out.push(d && typeof d[key] === 'number' ? d[key] : null); }
    return out;
  }
  /** Mean of the present values, `dec` decimals; null when none. @param {Array<number|null>} a @param {number} dec @returns {number|null} */
  function meanOf(a, dec) {
    var v = /** @type {number[]} */ (a.filter(function (x) { return x !== null; }));
    return v.length ? roundTo(v.reduce(function (s0, x) { return s0 + x; }, 0) / v.length, dec) : null;
  }

  /**
   * Validation of a per-day payload (ranges from ShotCore.RANGE, one table for the whole app) and the confirmable plausibility rules against the merged week
   * (neighbouring weigh-ins, macro consistency, jumps in the measurements).
   * @param {any} pl @param {{prev?:any, prevWeekLastWeight?:number|null, current?:any, weekOf:(iso:string)=>string, todayIso:string, futureIso?:string}} ctx
   * @returns {{ok:true, p:Record<string,any>}|{ok:false, err:{code:string, msg:string, confirmable?:boolean, reasons?:string[]}}}
   */
  function validateBodyDays(pl, ctx) {
    var R = shotCore().RANGE;
    var days = pl.days;
    if (!days || typeof days !== 'object' || Array.isArray(days)) return bad('Tageswerte fehlen.');
    var we = addDays(pl.weekStart, 6);
    var isos = Object.keys(days);
    if (isos.length > 7) return bad('Höchstens 7 Tage je Woche.');
    /** @type {Record<string, Record<string, number|null>>} */ var outDays = {};
    for (var i = 0; i < isos.length; i++) {
      var iso = isos[i], dv = days[iso];
      if (!isIso(iso) || iso < pl.weekStart || iso > we) return bad('Das Datum ' + String(iso).slice(0, 10) + ' liegt nicht in der Woche ab ' + pl.weekStart + '.');
      if (iso > (ctx.futureIso || ctx.todayIso)) return bad('Das Datum ' + iso + ' liegt in der Zukunft.');
      if (!dv || typeof dv !== 'object' || Array.isArray(dv)) return bad('Tageswerte für ' + iso + ' ungültig.');
      /** @type {Record<string, number|null>} */ var o = {};
      var ks = Object.keys(dv);
      for (var j = 0; j < ks.length; j++) {
        var k = ks[j];
        if (DAY_KEYS.indexOf(k) < 0) return bad('Unbekanntes Feld „' + safeText(k, 20) + '“.');
        var n = num(dv[k]);
        if (n !== null && Number.isNaN(n)) return bad(DAY_LABEL[/** @type {'weight'} */ (k)] + ' am ' + ddmm(iso) + ' ist keine Zahl.');
        if (n !== null) {
          var rg = R[DAY_RANGE_KEY[/** @type {'weight'} */ (k)]];
          if (n < rg[0] || n > rg[1]) return bad(DAY_LABEL[/** @type {'weight'} */ (k)] + ' am ' + ddmm(iso) + ' muss zwischen ' + rg[0] + ' und ' + rg[1] + ' liegen.');
          n = roundTo(n, DAY_DEC[/** @type {'weight'} */ (k)]);
        }
        o[k] = n;
      }
      outDays[iso] = o;
    }
    /** @type {any} */ var measure = null;
    if (pl.measure !== undefined && pl.measure !== null) {
      var ms = pl.measure;
      if (typeof ms !== 'object' || Array.isArray(ms)) return bad('Umfänge ungültig.');
      var mdate = ms.date == null || ms.date === '' ? ctx.todayIso : ms.date;
      if (!isIso(mdate) || ctx.weekOf(mdate) !== pl.weekStart) return bad('Das Messdatum der Umfänge liegt nicht in der Woche ab ' + pl.weekStart + '.');
      if (mdate > (ctx.futureIso || ctx.todayIso)) return bad('Das Messdatum liegt in der Zukunft.');
      measure = { date: mdate };
      for (var q = 0; q < MEASURE_KEYS.length; q++) {
        var mk = MEASURE_KEYS[q];
        if (!Object.prototype.hasOwnProperty.call(ms, mk)) continue;
        var c = num(ms[mk]);
        if (c !== null && Number.isNaN(c)) return bad(MEASURE_LABEL[mk] + ' ist keine Zahl.');
        if (c !== null) {
          var mr = R[String(MEASURE_RANGE_KEY[mk]).toLowerCase()]; // RANGE keys are lower-case, columns PascalCase
          if (c < mr[0] || c > mr[1]) return bad(MEASURE_LABEL[mk] + ' muss zwischen ' + mr[0] + ' und ' + mr[1] + ' cm liegen.');
          c = roundTo(c, 1);
        }
        measure[mk] = c;
      }
    }
    var source = pl.source == null || pl.source === '' ? 'manual' : pl.source;
    if (source !== 'manual' && source !== 'screenshot' && source !== 'healthsync') return bad('Quelle ungültig.'); // D177: healthsync = Drive-CSV-Import (Api_drive_import.gs)
    var date = pl.date == null || pl.date === '' ? ctx.todayIso : pl.date;
    if (!isIso(date)) return bad('Datum muss JJJJ-MM-TT sein.');
    var touchedAny = isos.some(function (d0) { return Object.keys(outDays[d0]).length > 0; }) || (measure && MEASURE_KEYS.some(function (k0) { return Object.prototype.hasOwnProperty.call(measure, k0); }));
    if (!touchedAny && pl.photo !== true) return bad('Das Paket ist leer.');
    var p = { weekStart: pl.weekStart, date: date, days: outDays, measure: measure, photo: pl.photo === true, note: safeText(pl.note, MAX_NOTE), source: source,
      sourceFileId: (source === 'screenshot' || source === 'healthsync') ? shotCore().cleanSourceFileId(pl.sourceFileId) : '', supersedes: pl.supersedes ? safeText(pl.supersedes, 64) : '' };

    // plausibility against the MERGED week (confirmable with confirm:true)
    var merged = mergeBody(ctx.current || null, p);
    /** @type {string[]} */ var reasons = [];
    var touched = /** @type {Record<string, boolean>} */ ({});
    merged.changed.forEach(function (c0) { touched[c0[0] + '|' + c0[1]] = true; });
    var prevLast = ctx.prevWeekLastWeight != null ? ctx.prevWeekLastWeight : (ctx.prev ? lastOf(ctx.prev.weights) : null);
    ['weight', 'bodyFat'].forEach(function (key) {
      var limit = key === 'weight' ? W_JUMP_KG : BODYFAT_JUMP;
      var series = weekSeries(merged.days, pl.weekStart, key);
      for (var d = 0; d < 7; d++) {
        var cur = series[d];
        if (cur === null || !touched[addDays(pl.weekStart, d) + '|' + key]) continue;
        var before = null, after = null;
        for (var b = d - 1; b >= 0 && before === null; b--) before = series[b];
        if (before === null && key === 'weight') before = prevLast;
        for (var a = d + 1; a < 7 && after === null; a++) after = series[a];
        var far = (before !== null && Math.abs(cur - before) > limit) || (after !== null && Math.abs(cur - after) > limit);
        if (far) reasons.push(DAY_LABEL[/** @type {'weight'} */ (key)] + ' am ' + ddmm(addDays(pl.weekStart, d)) + ' weicht mehr als ' + String(limit).replace('.', ',') + (key === 'weight' ? ' kg' : ' Prozentpunkte') + ' von den Nachbartagen ab.');
      }
    });
    Object.keys(merged.days).sort().forEach(function (iso0) {
      var d0 = merged.days[iso0];
      var fresh = DAY_KEYS.some(function (k1) { return touched[iso0 + '|' + k1]; });
      if (!fresh) return;
      if (touched[iso0 + '|kcal'] && typeof d0.kcal === 'number' && (d0.kcal < KCAL_LO || d0.kcal > KCAL_HI)) reasons.push('kcal ' + d0.kcal + ' am ' + ddmm(iso0) + ' ist ungewöhnlich (' + KCAL_LO + ' bis ' + KCAL_HI + ' erwartet).');
      if (touched[iso0 + '|protein'] && typeof d0.protein === 'number' && d0.protein > PROTEIN_HI) reasons.push('Protein über ' + PROTEIN_HI + ' g am ' + ddmm(iso0) + ' ist ungewöhnlich.');
      if (touched[iso0 + '|carbs'] && typeof d0.carbs === 'number' && d0.carbs > CARBS_HI) reasons.push('Kohlenhydrate über ' + CARBS_HI + ' g am ' + ddmm(iso0) + ' sind ungewöhnlich.');
      if (touched[iso0 + '|fat'] && typeof d0.fat === 'number' && d0.fat > FAT_HI) reasons.push('Fett über ' + FAT_HI + ' g am ' + ddmm(iso0) + ' ist ungewöhnlich.');
      if (typeof d0.kcal === 'number' && typeof d0.protein === 'number' && typeof d0.carbs === 'number' && typeof d0.fat === 'number' && ['kcal', 'protein', 'carbs', 'fat'].some(function (k2) { return touched[iso0 + '|' + k2]; })) {
        var calc = 4 * d0.protein + 4 * d0.carbs + 9 * d0.fat;
        if (Math.abs(calc - d0.kcal) > MACRO_TOL * d0.kcal) reasons.push('kcal, Protein, Kohlenhydrate und Fett passen am ' + ddmm(iso0) + ' nicht zusammen (' + Math.round(calc) + ' kcal aus den Makros).');
      }
    });
    if (ctx.prev && measure) MEASURE_KEYS.forEach(function (k3) {
      var now = /** @type {any} */ (measure)[k3], before2 = ctx.prev[k3];
      if (typeof now === 'number' && before2 != null && Math.abs(now - before2) > CIRC_JUMP_CM) reasons.push(MEASURE_LABEL[k3] + ' springt um mehr als ' + CIRC_JUMP_CM + ' cm gegenüber der Vorwoche.');
    });
    if (reasons.length && pl.confirm !== true) {
      return { ok: false, err: { code: 'VALIDATION', msg: 'Bitte prüfen: ' + reasons.join(' '), confirmable: true, reasons: reasons } };
    }
    return { ok: true, p: p };
  }

  /** @param {Array<number|null>} arr @returns {number|null} */
  function lastOf(arr) { for (var i = arr.length - 1; i >= 0; i--) if (arr[i] !== null && arr[i] !== undefined) return arr[i]; return null; }
  /** Mean of the weigh-ins, only with >= MIN_FOR_MEAN values (else null, "kein Urteil"). @param {Array<number|null>} ws @returns {number|null} */
  function weeklyMean(ws) {
    var v = ws.filter(function (x) { return x !== null && x !== undefined; });
    if (v.length < MIN_FOR_MEAN) return null;
    return Math.round((v.reduce(function (a, b) { return a + Number(b); }, 0) / v.length) * 100) / 100;
  }

  /**
   * Plans one body_week op: validation + one FLAT BodyMetrics row PER TOUCHED DAY (human-readable tab:
   * one row per day, one column per tracked value - no JSON columns). Each day row supersedes the previous
   * row of that Date (Supersedes_ID); readers take the last row per date. The weekly mean is computed from
   * the day rows, not stored.
   * @param {string} opId @param {any} payload
   * @param {{prev?:any, prevWeekLastWeight?:number|null, currentMetricId?:string|null, prevMean?:number|null, current?:any, outOfWindow?:boolean}} state
   * @param {{weekOf:(iso:string)=>string, nowIso:string}} ctx
   * @returns {{ok:true, type:'body_week', row:Record<string,any>, rows:Record<string,any>[], merged:any, stored:any}|{ok:false, err:{code:string, msg:string, confirmable?:boolean, reasons?:string[]}}}
   */
  function planBodyWeek(opId, payload, state, ctx) {
    if (state && state.outOfWindow && payload && payload.days !== undefined) return bad('Diese Woche liegt zu weit zurück, um sie sicher zu ergänzen (sie wird nicht mehr eingelesen). Bitte direkt im Tabellenblatt BodyMetrics eintragen.');
    var v = validateBodyWeek(payload, { prev: state.prev || null, prevWeekLastWeight: state.prevWeekLastWeight, current: state.current || null, weekOf: ctx.weekOf, todayIso: ctx.nowIso.slice(0, 10), futureIso: addDays(ctx.nowIso.slice(0, 10), 1) }); // futureIso: the phone's local day may be ahead of the UTC server day
    if (!v.ok) return v;
    var p = v.p;
    var cur = state.current || null;
    /** @type {Record<string, Record<string, number>>} */ var days;
    /** @type {{waist:number|null,chest:number|null,arm:number|null,thigh:number|null,date:string}} */ var measure;
    if (p.legacy) { // stale queued op: full replace of the weights as before D120; other day values stay
      days = daysOf(cur, p.weekStart);
      for (var i = 0; i < 7; i++) {
        var iso = addDays(p.weekStart, i);
        var d = Object.assign({}, days[iso] || {});
        if (p.weights[i] !== null && p.weights[i] !== undefined) d.weight = p.weights[i]; else delete d.weight;
        if (Object.keys(d).length) days[iso] = d; else delete days[iso];
      }
      measure = { waist: p.waist, chest: cur ? n1(cur.chest) : null, arm: p.arm, thigh: p.thigh, date: cur && cur.measureDate ? String(cur.measureDate) : '' };
    } else {
      var m = mergeBody(cur, p);
      days = m.days; measure = m.measure;
    }
    var weights = weekSeries(days, p.weekStart, 'weight');
    var mean = weeklyMean(weights);
    var sortedDays = /** @type {Record<string, any>} */ ({});
    Object.keys(days).sort().forEach(function (k) { sortedDays[k] = days[k]; });
    /** @type {Record<string, string>} */ var dayIds = (cur && cur.dayIds) || {};
    /** @param {number|null|undefined} x */ var cell = function (x) { return x === null || x === undefined ? '' : x; };
    var photo = p.legacy === true ? !!p.photo : (p.photo || (cur ? !!cur.photo : false));
    var note = p.note || (cur && p.legacy !== true ? String(cur.note || '') : '');
    // one flat row per touched day
    var rows = Object.keys(sortedDays).map(function (iso) {
      var d = sortedDays[iso] || {};
      var row = { Metric_ID: 'B_' + opId + '_' + iso.replace(/-/g, ''), Date: iso, Week_Start: p.weekStart,
        Source: p.source, Source_File_ID: p.sourceFileId, Supersedes_ID: dayIds[iso] || '', Op_ID: opId,
        Photo: photo, Note: note, Measure_Date: '' };
      Object.keys(DAY_COL).forEach(function (k) { row[DAY_COL[k]] = d[k] != null ? cell(d[k]) : ''; });
      return row;
    });
    // week-level measurements land on the row of their measure date (or the first day row)
    if (measure) { // week-level measurements land on the row of their measure date (or the first day row); the date itself only when known
      var mi = (measure.date && rows.filter(function (r) { return r.Date === measure.date; })[0]) || rows[0];
      if (mi) {
        MEASURE_KEYS.forEach(function (k) { if (measure[k] !== null && measure[k] !== undefined) mi[MEASURE_RANGE_KEY[k]] = cell(measure[k]); }); // never clear a day-level value with an absent week measure
        if (measure.date) mi.Measure_Date = measure.date;
      }
    }
    var newDayIds = Object.assign({}, dayIds);
    rows.forEach(function (r0) { newDayIds[r0.Date] = r0.Metric_ID; });
    var id = rows.length ? rows[0].Metric_ID : 'B_' + opId;
    var prevMean = state.prevMean != null ? state.prevMean : (state.prev ? state.prev.mean : null);
    var deltaPct = mean !== null && prevMean != null && prevMean > 0 ? Math.round(((mean - prevMean) / prevMean) * 10000) / 100 : null;
    var verdict = mean === null ? 'insufficient_data' : (deltaPct === null ? 'no_previous_week' : 'ok');
    var merged = { metricId: id, weekStart: p.weekStart, weights: weights, mean: mean, count: weights.filter(function (x) { return x !== null; }).length, days: sortedDays,
      waist: measure.waist, chest: measure.chest, arm: measure.arm, thigh: measure.thigh, measureDate: measure.date,
      kcal: meanOf(weekSeries(days, p.weekStart, 'kcal'), 0), protein: meanOf(weekSeries(days, p.weekStart, 'protein'), 0),
      carbs: meanOf(weekSeries(days, p.weekStart, 'carbs'), 0), fat: meanOf(weekSeries(days, p.weekStart, 'fat'), 0), bodyFat: meanOf(weekSeries(days, p.weekStart, 'bodyFat'), 1),
      photo: !!photo, note: String(note || ''), dayIds: newDayIds };
    return { ok: true, type: 'body_week', row: rows[0], rows: rows, merged: merged, stored: { rowRef: { tab: 'BodyMetrics', id: id },
      computed: { weeklyMean: mean, deltaPct: deltaPct, verdict: verdict, caveats: mean === null ? ['Weniger als ' + MIN_FOR_MEAN + ' Wiegungen, kein Urteil.'] : [] } } };
  }




  /**
   * BodyMetrics rows (objects keyed by header, Date cells already ISO strings) -> one entry per Week_Start, newest week first.
   * Flat per-day storage: the LAST row per Date wins (append-only + Supersedes_ID chain). Old rows with
   * Days_Json/Weights_Json are still understood (migration window).
   * @param {Array<Record<string, any>>} rows in sheet order (later = newer)
   * @returns {Array<{metricId:string, weekStart:string, weights:Array<number|null>, mean:number|null, count:number, days:Record<string,Record<string,number>>, dayIds:Record<string,string>, waist:number|null, chest:number|null, arm:number|null, thigh:number|null, measureDate:string, kcal:number|null, protein:number|null, carbs:number|null, fat:number|null, bodyFat:number|null, photo:boolean, note:string}>}
   */
  function latestBodyWeeks(rows) {
    var sup = {};
    rows.forEach(function (r) { if (r.Supersedes_ID !== '' && r.Supersedes_ID != null) sup[String(r.Supersedes_ID)] = true; });
    /** @type {Record<string, any>} */ var byWeek = {};
    rows.forEach(function (r) {
      if (sup[String(r.Metric_ID)]) return;
      var ws0 = String(r.Week_Start || '');
      if (!ws0 || !isIso(ws0)) return;
      if (!byWeek[ws0]) byWeek[ws0] = { metricId: String(r.Metric_ID), weekStart: ws0, days: {}, dayIds: {}, measureDate: '', photo: false, note: '' };
      var w = byWeek[ws0];
      w.metricId = String(r.Metric_ID); // last row of the week
      if (/_\d{8}$/.test(String(r.Metric_ID || ''))) { // flat per-day row (planBodyWeek / migration)
        var iso = String(r.Date || '');
        if (isIso(iso)) { w.dayIds[iso] = String(r.Metric_ID); w.days[iso] = readDayRow(r, iso, ws0); }
      } else { // legacy week row (Days_Json/Weights_Json): expand over the 7 days Fr..Do
        for (var di = 0; di < 7; di++) { var diso = addDays(ws0, di); w.dayIds[diso] = String(r.Metric_ID); w.days[diso] = readDayRow(r, diso, ws0); }
      }
      if (r.Measure_Date) w.measureDate = String(r.Measure_Date);
      w.photo = w.photo || r.Photo === true || String(r.Photo).toUpperCase() === 'TRUE';
      if (r.Note) w.note = String(r.Note);
    });
    return Object.keys(byWeek).sort().reverse().map(function (k) {
      var w = byWeek[k];
      var ws = weekSeries(w.days, w.weekStart, 'weight');
      var lastMeasure = {};
      Object.keys(w.days).sort().forEach(function (iso) { var d = w.days[iso]; MEASURE_KEYS.forEach(function (mk) { if (typeof d[mk] === 'number') lastMeasure[mk] = d[mk]; }); });
      return { metricId: w.metricId, weekStart: w.weekStart, weights: ws, mean: weeklyMean(ws), count: ws.filter(function (x) { return x !== null; }).length, days: w.days, dayIds: w.dayIds,
        waist: lastMeasure.waist != null ? lastMeasure.waist : null, chest: lastMeasure.chest != null ? lastMeasure.chest : null,
        arm: lastMeasure.arm != null ? lastMeasure.arm : null, thigh: lastMeasure.thigh != null ? lastMeasure.thigh : null,
        measureDate: w.measureDate,
        kcal: meanOf(weekSeries(w.days, w.weekStart, 'kcal'), 0), protein: meanOf(weekSeries(w.days, w.weekStart, 'protein'), 0),
        carbs: meanOf(weekSeries(w.days, w.weekStart, 'carbs'), 0), fat: meanOf(weekSeries(w.days, w.weekStart, 'fat'), 0), bodyFat: meanOf(weekSeries(w.days, w.weekStart, 'bodyFat'), 1),
        photo: w.photo, note: w.note };
    });
  }
  /** One BodyMetrics row -> its day entry: flat columns first, legacy Days_Json / Weights_Json as fallback. @param {any} r @param {string} iso @param {string} ws0 @returns {Record<string, number>} */
  function readDayRow(r, iso, ws0) {
    /** @type {Record<string, number>} */ var o = {};
    // flat per-day rows carry the id suffix _yyyymmdd (planBodyWeek / migration); legacy week rows do not
    if (/_\d{8}$/.test(String(r.Metric_ID || ''))) {
      DAY_KEYS.forEach(function (k) { var n = n1(r[DAY_COL[k]]); if (n !== null) o[k] = n; });
      return o;
    }
    try { // legacy week row: Days_Json holds the day map
      var dj = r.Days_Json ? JSON.parse(String(r.Days_Json)) : null;
      if (dj && typeof dj === 'object' && !Array.isArray(dj) && dj[iso] && typeof dj[iso] === 'object') {
        DAY_KEYS.forEach(function (k) { var n = n1(dj[iso][k]); if (n !== null) o[k] = n; });
        if (Object.keys(o).length) return o;
      }
    } catch { /* fall through to Weights_Json */ }
    try { // pre-D120 week row: the 7-array (Fr..Do) or the importer's [{d, kg}]
      var a = JSON.parse(String(r.Weights_Json || '[]'));
      if (Array.isArray(a)) a.forEach(function (x, idx) {
        if (x && typeof x === 'object') { var kg = n1(x.kg); if (kg !== null && isIso(x.d) && String(x.d) === iso) o.weight = kg; return; }
        var n = n1(x); if (n !== null && idx < 7 && addDays(ws0, idx) === iso) o.weight = n;
      });
    } catch { /* unreadable: empty day */ }
    return o;
  }

  /**
   * State for planBodyWeek and the Körper screen from the latest weeks. current = week == weekStart; prev = newest week before it.
   * @param {ReturnType<typeof latestBodyWeeks>} weeks @param {string} weekStart
   */
  function bodyState(weeks, weekStart) {
    var current = weeks.filter(function (w) { return w.weekStart === weekStart; })[0] || null;
    var prev = weeks.filter(function (w) { return w.weekStart < weekStart; })[0] || null;
    return { current: current, prev: prev, currentMetricId: current ? current.metricId : null,
      prevWeekLastWeight: prev ? lastOf(prev.weights) : null, prevWeighIn: prev ? lastOf(prev.weights) : null, prevMean: prev ? prev.mean : null,
      history: weeks.slice(0, 8).map(function (w) { return { weekStart: w.weekStart, mean: w.mean, count: w.count, waist: w.waist, chest: w.chest, arm: w.arm, thigh: w.thigh, measureDate: w.measureDate, kcal: w.kcal, protein: w.protein, carbs: w.carbs, fat: w.fat, bodyFat: w.bodyFat, days: w.days }; }) };
  }

  /**
   * One-time migration helper: a legacy week row (Days_Json / Weights_Json, no Date) -> flat per-day rows.
   * Target id is deterministic ('B_mig_' + old Metric_ID + '_' + yyyymmdd), so a re-run never duplicates.
   * @param {any} r legacy BodyMetrics row (object by header) @returns {Array<Record<string,any>>} flat day rows
   */
  function legacyRowToDayRows(r) {
    var ws0 = String(r.Week_Start || '');
    var mid = String(r.Metric_ID || '');
    if (!isIso(ws0) || !mid) return [];
    /** @type {Array<Record<string,any>>} */ var rows = [];
    for (var i = 0; i < 7; i++) {
      var iso = addDays(ws0, i);
      var d = readDayRow(r, iso, ws0);
      if (!Object.keys(d).length) continue;
      var row = { Metric_ID: 'B_mig_' + mid + '_' + iso.replace(/-/g, ''), Date: iso, Week_Start: ws0,
        Source: r.Source || 'manual', Source_File_ID: r.Source_File_ID || '', Supersedes_ID: mid,
        Op_ID: String(r.Op_ID || 'mig'), Photo: r.Photo === true || String(r.Photo).toUpperCase() === 'TRUE', Note: String(r.Note || ''), Measure_Date: r.Measure_Date ? String(r.Measure_Date) : '' };
      Object.keys(DAY_COL).forEach(function (k) { row[DAY_COL[k]] = d[k] != null ? d[k] : ''; });
      rows.push(row);
    }
    // week-level circumferences of the legacy row land on the row of their measure date (or the first day row)
    if (rows.length) {
      var mdate = r.Measure_Date ? String(r.Measure_Date) : '';
      var mi = (mdate && rows.filter(function (x) { return x.Date === mdate; })[0]) || rows[0];
      MEASURE_KEYS.forEach(function (k) { var v = n1(r[MEASURE_RANGE_KEY[k]]); if (v !== null) mi[MEASURE_RANGE_KEY[k]] = v; });
      if (mdate) mi.Measure_Date = mdate;
    }
    return rows;
  }

  /**
   * Plans the one-time BodyMetrics migration: legacy JSON week rows -> flat per-day rows, each with Supersedes_ID = old Metric_ID
   * (so the old row drops out of every live read at once). Pure; idempotent (existing target ids and already-superseded rows are skipped).
   * @param {any[]} rows all BodyMetrics rows (objects by header, sheet order) @returns {{appends:any[], legacy:number, days:number, skipped:number, report:string[]}}
   */
  function planBodyMigration(rows) {
    /** @type {Record<string, boolean>} */ var existing = {};
    /** @type {Record<string, boolean>} */ var sup = {};
    rows.forEach(function (r) { existing[String(r.Metric_ID)] = true; if (r.Supersedes_ID) sup[String(r.Supersedes_ID)] = true; });
    /** @type {any[]} */ var appends = [];
    var legacy = 0, days = 0, skipped = 0;
    rows.forEach(function (r) {
      var hasJson = String(r.Days_Json || '') !== '' || String(r.Weights_Json || '') !== '';
      if (!hasJson || /_\d{8}$/.test(String(r.Metric_ID || ''))) return; // flat per-day rows (id suffix) need no migration
      if (sup[String(r.Metric_ID)]) { skipped++; return; } // a previous run already superseded this row
      legacy++;
      legacyRowToDayRows(r).forEach(function (dr) {
        if (existing[dr.Metric_ID]) { skipped++; return; }
        existing[dr.Metric_ID] = true;
        appends.push(dr); days++;
      });
    });
    return { appends: appends, legacy: legacy, days: days, skipped: skipped,
      report: ['Legacy-Wochenzeilen gefunden: ' + legacy, 'Tageszeilen zu anhängend: ' + days, 'übersprungen (bereits migriert/superseded): ' + skipped] };
  }

  return { safeText: safeText, groupStatus: groupStatus, weekVolumeView: weekVolumeView, validateBodyWeek: validateBodyWeek, planBodyWeek: planBodyWeek,
    weeklyMean: weeklyMean, latestBodyWeeks: latestBodyWeeks, bodyState: bodyState, num: num, mergeBody: mergeBody, daysOf: daysOf, DAY_KEYS: DAY_KEYS, MEASURE_KEYS: MEASURE_KEYS, legacyRowToDayRows: legacyRowToDayRows, planBodyMigration: planBodyMigration };
})();

if (typeof module !== 'undefined') module.exports = ScreensCore;
