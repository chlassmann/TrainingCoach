// @ts-check
'use strict';
/**
 * MIG-32 server core for the Woche and Körper screens: PURE (no Sheet, no clock, no Apps Script globals). Api_screens.gs does the I/O.
 * Global `ScreensCore` (build.mjs ships it as dist/ScreensCore.gs). Rules are injected (ctx.rules.weekOf), like ApiCore.
 *  - weekVolumeView: volumeWeek output + RuleParams + MuscleGroups -> rows with corridor/cap/status (SCR-03).
 *  - validateBodyWeek / planBodyWeek: FN-08 body_week op (validation, plausibility, BodyMetrics row, result). Wiring: see the MIG-32 report.
 */
var ScreensCore = (function () {
  /** German group names used when the MuscleGroups tab is unavailable (data/muscle_map.md). */
  var FALLBACK_GROUPS = [
    { Muscle: 'Chest', Name_DE: 'Brust', Core: true }, { Muscle: 'Back', Name_DE: 'Rücken', Core: true },
    { Muscle: 'Side Delts', Name_DE: 'Seitliche Schulter', Core: true }, { Muscle: 'Rear Delts', Name_DE: 'Hintere Schulter', Core: true },
    { Muscle: 'Biceps', Name_DE: 'Bizeps', Core: true }, { Muscle: 'Triceps', Name_DE: 'Trizeps', Core: true },
    { Muscle: 'Quads', Name_DE: 'Quadrizeps', Core: true }, { Muscle: 'Hamstrings', Name_DE: 'Beinbeuger', Core: true },
    { Muscle: 'Glutes', Name_DE: 'Gesäß', Core: true }, { Muscle: 'Calves', Name_DE: 'Waden', Core: true },
  ];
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
    /** @type {Array<any>} */ var defs = input.groups && input.groups.length ? input.groups : FALLBACK_GROUPS;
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
   * @param {any} pl op payload {weekStart, weights[], waist, arm, thigh, kcalAvg, proteinAvg, photo?, note?, date?, supersedes?, source?, sourceFileId?, confirm?}
   * @param {{prev?:PrevBody|null, prevWeekLastWeight?:number|null, weekOf:(iso:string)=>string, todayIso:string}} ctx prev = latest non-superseded week BEFORE weekStart
   * @returns {{ok:true, p:Record<string,any>}|{ok:false, err:{code:string, msg:string, confirmable?:boolean, reasons?:string[]}}}
   */
  function validateBodyWeek(pl, ctx) {
    if (!pl || typeof pl !== 'object') return bad('Payload fehlt.');
    if (!isIso(pl.weekStart) || ctx.weekOf(pl.weekStart) !== pl.weekStart) return bad('Wochenbeginn muss ein Freitag (JJJJ-MM-TT) sein.');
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
    if (source !== 'manual' && source !== 'screenshot') return bad('Quelle ungültig.');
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
    return { ok: true, p: { weekStart: pl.weekStart, date: date, weights: weights, waist: circ.waist, arm: circ.arm, thigh: circ.thigh, kcalAvg: kcal, proteinAvg: protein,
      photo: pl.photo === true, note: safeText(pl.note, MAX_NOTE), source: source, sourceFileId: source === 'screenshot' ? shotCore().cleanSourceFileId(pl.sourceFileId) : '', // MIG-44: whitelist 'drive:<id>[,<id>]', never free text
      supersedes: pl.supersedes ? safeText(pl.supersedes, 64) : '' } };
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
   * Plans one body_week op: validation + BodyMetrics row + op result. The row supersedes the latest non-superseded row of the same Week_Start
   * (state.currentMetricId; a payload `supersedes` wins). The weekly mean is stored in Weight_Mean_Kg only with >= 4 weigh-ins.
   * @param {string} opId @param {any} payload
   * @param {{prev?:PrevBody|null, prevWeekLastWeight?:number|null, currentMetricId?:string|null, prevMean?:number|null}} state
   * @param {{weekOf:(iso:string)=>string, nowIso:string}} ctx
   * @returns {{ok:true, type:'body_week', row:Record<string,any>, stored:any}|{ok:false, err:{code:string, msg:string, confirmable?:boolean, reasons?:string[]}}}
   */
  function planBodyWeek(opId, payload, state, ctx) {
    var v = validateBodyWeek(payload, { prev: state.prev || null, prevWeekLastWeight: state.prevWeekLastWeight, weekOf: ctx.weekOf, todayIso: ctx.nowIso.slice(0, 10) });
    if (!v.ok) return v;
    var p = v.p;
    var mean = weeklyMean(p.weights);
    var supersedes = p.supersedes || state.currentMetricId || '';
    var id = 'B_' + opId;
    var row = { Metric_ID: id, Date: p.date, Week_Start: p.weekStart, Weights_Json: JSON.stringify(p.weights), Weight_Mean_Kg: mean === null ? '' : mean,
      Waist_cm: p.waist === null ? '' : p.waist, Arm_cm: p.arm === null ? '' : p.arm, Thigh_cm: p.thigh === null ? '' : p.thigh,
      Kcal_Avg: p.kcalAvg === null ? '' : p.kcalAvg, Protein_g_Avg: p.proteinAvg === null ? '' : p.proteinAvg, Photo: p.photo, Note: p.note,
      Source: p.source, Source_File_ID: p.sourceFileId, Supersedes_ID: supersedes, Op_ID: opId };
    var prevMean = state.prevMean != null ? state.prevMean : (state.prev ? state.prev.mean : null);
    var deltaPct = mean !== null && prevMean != null && prevMean > 0 ? Math.round(((mean - prevMean) / prevMean) * 10000) / 100 : null;
    var verdict = mean === null ? 'insufficient_data' : (deltaPct === null ? 'no_previous_week' : 'ok');
    return { ok: true, type: 'body_week', row: row, stored: { rowRef: { tab: 'BodyMetrics', id: id },
      computed: { weeklyMean: mean, deltaPct: deltaPct, verdict: verdict, caveats: mean === null ? ['Weniger als ' + MIN_FOR_MEAN + ' Wiegungen, kein Urteil.'] : [] } } };
  }

  /**
   * Latest non-superseded BodyMetrics row per Week_Start from rows (objects keyed by header, Date cells already ISO strings), newest week first.
   * @param {Array<Record<string, any>>} rows in sheet order (later = newer)
   * @returns {Array<{metricId:string, weekStart:string, weights:Array<number|null>, mean:number|null, count:number, waist:number|null, arm:number|null, thigh:number|null, kcal:number|null, protein:number|null, photo:boolean, note:string}>}
   */
  function latestBodyWeeks(rows) {
    var sup = {};
    rows.forEach(function (r) { if (r.Supersedes_ID !== '' && r.Supersedes_ID != null) /** @type {Record<string,boolean>} */ (sup)[String(r.Supersedes_ID)] = true; });
    /** @type {Record<string, any>} */ var byWeek = {};
    rows.forEach(function (r) {
      if (/** @type {Record<string,boolean>} */ (sup)[String(r.Metric_ID)]) return;
      /** @type {Array<number|null>} */ var ws = [];
      try { var a = JSON.parse(String(r.Weights_Json || '[]')); if (Array.isArray(a)) ws = a.map(function (x) { var n = num(x); return n === null || Number.isNaN(n) ? null : n; }); } catch { ws = []; }
      var n1 = function (/** @type {any} */ x) { var n = num(x); return n === null || Number.isNaN(n) ? null : n; };
      byWeek[String(r.Week_Start)] = { metricId: String(r.Metric_ID), weekStart: String(r.Week_Start), weights: ws, mean: n1(r.Weight_Mean_Kg), count: ws.filter(function (x) { return x !== null; }).length,
        waist: n1(r.Waist_cm), arm: n1(r.Arm_cm), thigh: n1(r.Thigh_cm), kcal: n1(r.Kcal_Avg), protein: n1(r.Protein_g_Avg), photo: r.Photo === true || String(r.Photo).toUpperCase() === 'TRUE', note: String(r.Note || '') };
    });
    return Object.keys(byWeek).sort().reverse().map(function (k) { return byWeek[k]; });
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
      history: weeks.slice(0, 8).map(function (w) { return { weekStart: w.weekStart, mean: w.mean, count: w.count, waist: w.waist, arm: w.arm, thigh: w.thigh, kcal: w.kcal, protein: w.protein }; }) };
  }

  return { safeText: safeText, FALLBACK_GROUPS: FALLBACK_GROUPS, groupStatus: groupStatus, weekVolumeView: weekVolumeView, validateBodyWeek: validateBodyWeek, planBodyWeek: planBodyWeek,
    weeklyMean: weeklyMean, latestBodyWeeks: latestBodyWeeks, bodyState: bodyState, num: num };
})();

if (typeof module !== 'undefined') module.exports = ScreensCore;
