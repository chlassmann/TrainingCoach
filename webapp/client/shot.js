// @ts-check
/**
 * MIG-34 Körper screenshot import (D32, D33, FL-05, X25). Global TcShot with init(ctx) (contract: see WORKSTREAMS.md / Index.html).
 * Mounts a self-contained weekly-package section in ctx.root: "Screenshot hinzufügen" -> client downscale (1568 px long edge, JPEG)
 * -> api_uploadScreenshot -> poll api_getJob -> prefill with per-field confidence -> "Bitte prüfen" marks -> "Paket speichern".
 * NOTHING is written before the user confirms: the only write is ONE queue op `body_week` created by save().
 * Pure logic (exported on TcShot for Node tests) is separated from the DOM layer; extracted and user text is rendered via textContent only.
 * Payload of the op: see buildPayload().
 */
/**
 * @typedef {{queue:{enqueue:(type:string,payload:any)=>any, peek?:()=>any[], rejected?:()=>any[]}, kick:(immediate?:boolean)=>any, $:(id:string)=>any, banner:(id:string,text:string,sticky?:boolean)=>void,
 *   lsGet:(k:string)=>string|null, lsSet:(k:string,v:string)=>void, isoToday:()=>string, call:(fn:string,...args:any[])=>Promise<any>,
 *   bootstrap:()=>any, root:any, validateBody?:(p:any)=>{errors:string[]}}} Ctx
 * @typedef {{value:string, conf:number}} Prefill
 * @typedef {{value:number, conf:number, raw:string, guessed:boolean, problems?:string[]}} Cand
 * @typedef {{id:string, kind:'day'|'measure', date:string, weekStart:string, field:string, cands:Cand[], pick:number, stored:number|null, problems:string[], needs:boolean}} ReviewItem
 */
var TcShot = (function () {
  'use strict';
  var MAX_EDGE = 1568;
  var CONF_MIN_DEFAULT = 0.8;
  var PLAUS_KG = 1.5;
  var HARD_KG = [30, 200];
  var LB_TO_KG = 0.45359237;
  var IN_TO_CM = 2.54;
  var WEEKDAYS = ['Fr', 'Sa', 'So', 'Mo', 'Di', 'Mi', 'Do'];
  var KEYS = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'waist', 'arm', 'thigh', 'kcal', 'protein'];
  // D120: per-field ranges = ShotCore.RANGE (pinned by test), payload keys of the per-day merge (D121), plausibility thresholds = ScreensCore.validateBodyDays
  var RANGE = /** @type {Record<string,number[]>} */ ({ weight: [30, 200], body_fat_pct: [2, 60], muscle_mass_kg: [5, 120], waist_cm: [40, 200], chest_cm: [60, 200], arm_cm: [15, 80], thigh_cm: [25, 120], kcal: [500, 8000], protein_g: [10, 500], carbs_g: [0, 1000], fat_g: [0, 500], sleep_min: [0, 1440], sleep_deep_min: [0, 1440], sleep_rem_min: [0, 1440], sleep_light_min: [0, 1440], sleep_awake_min: [0, 1440], sleep_quality: [0, 100], steps: [0, 100000] });
  var MEASURE_OF = /** @type {Record<string,string>} */ ({ waist_cm: 'waist', chest_cm: 'chest', arm_cm: 'arm', thigh_cm: 'thigh' });
  var DAY_OF = /** @type {Record<string,string>} */ ({ weight: 'weight', body_fat_pct: 'bodyFat', muscle_mass_kg: 'muscleMass', kcal: 'kcal', protein_g: 'protein', carbs_g: 'carbs', fat_g: 'fat', steps: 'steps', waist_cm: 'waist', chest_cm: 'chest', arm_cm: 'arm', thigh_cm: 'thigh', sleep_min: 'sleep', sleep_quality: 'sleepQuality' });
  var MEASURE_FIELDS = ['waist_cm', 'chest_cm', 'arm_cm', 'thigh_cm'];
  var DAY_INT = /** @type {Record<string,boolean>} */ ({ kcal: true, protein_g: true, carbs_g: true, fat_g: true, steps: true });
  var MACRO_OF = /** @type {Record<string,boolean>} */ ({ kcal: true, protein_g: true, carbs_g: true, fat_g: true });
  var BAND = /** @type {Record<string,number[]>} */ ({ kcal: [1500, 6000], protein_g: [0, 300], carbs_g: [0, 700], fat_g: [0, 300] });
  var MACRO_TOL = 0.25;
  var PLAUS_BF = 2;
  var MAX_SOURCE_IDS = 5; // ShotCore.MAX_SOURCE_IDS: the retention cell cap is 200 chars
  var CHUNK = 3; // images per upload job (ShotCore.MAX_FILES)
  var TXT = {
    reading: 'Screenshot wird gelesen …',
    fail: 'Screenshot konnte nicht gelesen werden, bitte manuell eintragen',
    slow: 'Die Erkennung dauert länger als erwartet. Bitte die Werte von Hand eintragen.',
    review: 'Bitte prüfen',
    confirmPlaus: 'Ja, stimmt',
    apply: 'Übernehmen',
    save: 'Paket speichern',
    add: 'Screenshots hinzufügen',
    importSave: 'Import speichern',
  };

  // ---------- pure logic ----------

  /** Target size so the long edge is at most maxEdge; never upscales. @param {number} w @param {number} h @param {number} [maxEdge] @returns {{w:number,h:number}} */
  function downscaleSize(w, h, maxEdge) {
    var m = maxEdge || MAX_EDGE;
    var long = Math.max(w, h);
    if (!(long > 0)) return { w: 0, h: 0 };
    if (long <= m) return { w: w, h: h };
    var f = m / long;
    return { w: Math.max(1, Math.round(w * f)), h: Math.max(1, Math.round(h * f)) };
  }

  /** Decimal comma or point; '' or garbage -> null. @param {any} s @returns {number|null} */
  function parseNum(s) {
    var v = String(s == null ? '' : s).trim().replace(',', '.');
    return /^\d+(\.\d+)?$/.test(v) ? parseFloat(v) : null;
  }
  /** Integer field (kcal, protein): accepts a German thousands dot ("3.050"). @param {any} s @returns {number|null} */
  function parseIntLoose(s) {
    var v = String(s == null ? '' : s).trim();
    if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, '');
    var n = parseNum(v);
    return n === null ? null : Math.round(n);
  }
  /** @param {number} n @param {number} d @returns {string} decimal comma (D33) */
  function fmt(n, d) { return n.toFixed(d).replace('.', ','); }

  /** Friday on or before the ISO date (training week Fr-Do). ONE implementation: rules/volumeWeek.js (Rules.weekOf in the bundle, require fallback in Node tests). @param {string} iso @returns {string} */
  function weekStartOf(iso) {
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/volumeWeek.js');
    return R.weekOf(iso);
  }
  /** @param {string} weekStart @param {number} i @returns {string} */
  function dayIso(weekStart, i) {
    var p = weekStart.split('-');
    return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) + i * 86400000).toISOString().slice(0, 10);
  }
  /** @param {string} iso @returns {string} TT.MM. */
  function ddmm(iso) { return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.'; }

  /** @param {any} s @returns {boolean} */
  function isIso(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }

  /**
   * AG-09 result(s) -> per-date candidates (D120). `days[iso][field]` = candidate list (several values for the same date and field = a conflict the user resolves),
   * `measure[field]` = candidates of the body measurements (waist/arm/thigh, one date per package). A value without a date gets `ref` (the upload day) and
   * `guessed:true`. lb -> kg and in -> cm are converted here (the model only reports units). Null/zero-confidence values are skipped, identical values of the
   * same date/field (overlapping screenshots) are merged keeping the higher confidence. Nothing is dropped silently: the server already moved other-week values
   * into their own week (ShotCore.sanitizeResult), the client keeps every date.
   * @param {any} result one AG-09 result (or an array of them) @param {string} ref ISO date for undated values (upload day) @param {number} confMin
   * @returns {{days:Record<string,Record<string,Cand[]>>, measure:Record<string,Cand[]>, measureDate:string, mock:boolean, sourceApp:string, notes:string[], count:number}}
   */
  function mapResult(result, ref, confMin) {
    var list = Array.isArray(result) ? result : [result];
    /** @type {Record<string,Record<string,Cand[]>>} */ var days = {};
    /** @type {Record<string,Cand[]>} */ var measure = {};
    var count = 0, mock = false, app = '';
    /** @type {string[]} */ var notes = [];
    /** @type {string[]} */ var mdates = []; // dates the model read next to circumference values
    /** @param {Cand[]} arr @param {Cand} c */
    function add(arr, c) {
      for (var i = 0; i < arr.length; i++) if (arr[i].value === c.value) { if (c.conf > arr[i].conf) arr[i] = c; return; }
      arr.push(c); count++;
    }
    list.forEach(function (/** @type {any} */ res) {
      if (!res) return;
      if (res.mock === true) mock = true;
      if (!app && res.source_app) app = String(res.source_app);
      if (Array.isArray(res.notes)) res.notes.forEach(function (/** @type {any} */ n) { if (notes.indexOf(String(n)) < 0) notes.push(String(n)); });
      (Array.isArray(res.values) ? res.values : []).forEach(function (/** @type {any} */ v) {
        var x = typeof v.value === 'number' && isFinite(v.value) ? v.value : null;
        var conf = typeof v.confidence === 'number' ? Math.max(0, Math.min(1, v.confidence)) : 0;
        var field = String(v.field);
        if (x === null || conf <= 0 || !RANGE[field]) return;
        if (!DAY_OF[field] && !MEASURE_OF[field]) return; // fields without a BodyMetrics column (sleep) are dropped
        var unit = String(v.unit || '').toLowerCase();
        if (field === 'weight' && (unit === 'lb' || unit === 'lbs' || (!unit && res.unit_weight === 'lb'))) x = Math.round(x * LB_TO_KG * 10) / 10;
        if (MEASURE_OF[field] && (unit === 'in' || unit === 'inch')) x = Math.round(x * IN_TO_CM * 10) / 10;
        if (DAY_INT[field]) x = Math.round(x); // the server stores whole numbers: compare like with like
        var dated = isIso(v.date);
        /** @type {Cand} */ var c = { value: x, conf: dated ? conf : Math.min(conf, confMin / 2), raw: String(v.raw || ''), guessed: !dated };
        if (MEASURE_OF[field]) { if (dated) mdates.push(String(v.date)); if (!measure[field]) measure[field] = []; add(measure[field], c); return; }
        var date = dated ? String(v.date) : ref;
        if (!days[date]) days[date] = {};
        if (!days[date][field]) days[date][field] = [];
        add(days[date][field], c);
      });
    });
    return { days: days, measure: measure, measureDate: mdates.length ? mdates.sort()[mdates.length - 1] : ref, mock: mock, sourceApp: app, notes: notes, count: count };
  }

  /** @param {number} x @param {string} field @returns {string} decimal comma (D33); whole numbers for kcal and the macros */
  function valueText(x, field) { return DAY_INT[field] ? String(Math.round(x)) : fmt(x, 1); }

  /**
   * Plausibility and preselection per candidate (D120, task point 4). Problems: `range` (hard, never selectable), `outlier` (weight/body fat vs the nearest other day
   * within 3 days incl. the stored week, or a daily kcal/macro value outside the usual band), `macro` (4P+4C+9F deviates more than 25 % from kcal, judged with the
   * most plausible other values of that day). The candidate with the fewest problems wins, then the higher confidence; one without a range problem is always preferred.
   * An item needs the user's confirmation when it has several different candidates, the preselected one has a problem, its confidence is below confMin, or its date was guessed.
   * @param {{days:Record<string,Record<string,Cand[]>>, measure:Record<string,Cand[]>, measureDate:string}} mapped
   * @param {Record<string,any>} stored api_bodyState `current` per weekStart (null = no row); `days` = stored per-day values
   * @param {number} confMin @returns {ReviewItem[]}
   */
  function buildReview(mapped, stored, confMin) {
    /** @type {ReviewItem[]} */ var items = [];
    /** @param {string} date @param {string} field @returns {number|null} */
    function storedDay(date, field) {
      var cur = stored[weekStartOf(date)];
      var d = cur && cur.days && cur.days[date];
      var v = d ? d[DAY_OF[field]] : null;
      return typeof v === 'number' ? v : null;
    }
    Object.keys(mapped.days).sort().forEach(function (date) {
      Object.keys(mapped.days[date]).forEach(function (field) {
        items.push({ id: date + '|' + field, kind: 'day', date: date, weekStart: weekStartOf(date), field: field, cands: mapped.days[date][field].slice().sort(function (a, b) { return b.conf - a.conf; }), pick: -1, stored: storedDay(date, field), problems: [], needs: false });
      });
    });
    MEASURE_FIELDS.forEach(function (field) {
      if (!mapped.measure[field]) return;
      var ws = weekStartOf(mapped.measureDate), cur = stored[ws];
      var sv = cur && typeof cur[MEASURE_OF[field]] === 'number' ? cur[MEASURE_OF[field]] : null;
      items.push({ id: 'measure|' + field, kind: 'measure', date: mapped.measureDate, weekStart: ws, field: field, cands: mapped.measure[field].slice().sort(function (a, b) { return b.conf - a.conf; }), pick: -1, stored: sv, problems: [], needs: false });
    });
    // pass 1: provisional value per date/field as context for the neighbour and macro checks. A doubtful reading (low confidence, guessed date) must not poison its
    // neighbours. Unambiguous readings first; a conflict then takes the candidate closest to the nearest known neighbour (weight, body fat) or the most confident one.
    /** @type {Record<string,number>} */ var prov = {};
    /** @param {ReviewItem} it @returns {Cand[]} */
    function usable(it) { return it.cands.filter(function (c) { return inRange(it.field, c.value) && c.conf >= confMin && !c.guessed; }); }
    items.forEach(function (it) { var u = usable(it); if (it.kind === 'day' && u.length === 1 && it.cands.length === 1) prov[it.id] = u[0].value; });
    items.forEach(function (it) {
      var u = usable(it);
      if (it.kind !== 'day' || prov[it.id] !== undefined || !u.length) return;
      var nb = it.field === 'weight' || it.field === 'body_fat_pct' ? neighbour(it.date, it.field, 0) : null;
      var best = u[0];
      if (nb !== null) { var ref = nb; u.forEach(function (c) { if (Math.abs(c.value - ref) < Math.abs(best.value - ref)) best = c; }); }
      prov[it.id] = best.value;
    });
    /** @param {string} date @param {string} field @param {number} skipDays @returns {number|null} nearest other-day value within 3 days */
    function neighbour(date, field, skipDays) {
      var best = null, bestD = 4;
      for (var k = -3; k <= 3; k++) {
        if (k === 0 || k === skipDays) continue;
        var iso = addDaysIso(date, k);
        /** @type {number|null|undefined} */ var v = prov[iso + '|' + field];
        if (v === undefined) v = storedDay(iso, field);
        if (typeof v === 'number' && Math.abs(k) < bestD) { best = v; bestD = Math.abs(k); }
      }
      return best;
    }
    /** @param {string} date @param {string} field @returns {number|null} */
    function dayVal(date, field) { var v = prov[date + '|' + field]; return v !== undefined ? v : storedDay(date, field); }
    items.forEach(function (it) {
      /** @type {Record<number,string[]>} */ var probs = {};
      it.cands.forEach(function (c, ci) {
        /** @type {string[]} */ var p = [];
        if (!inRange(it.field, c.value)) p.push('range');
        else if (it.kind === 'day') {
          if (it.field === 'weight' || it.field === 'body_fat_pct') {
            var nb = neighbour(it.date, it.field, 0);
            if (nb !== null && Math.abs(c.value - nb) > (it.field === 'weight' ? PLAUS_KG : PLAUS_BF)) p.push('outlier');
          } else if (c.value < (BAND[it.field] || [0, Infinity])[0] || c.value > (BAND[it.field] || [0, Infinity])[1]) p.push('outlier');
          if (MACRO_OF[it.field]) {
            var vals = /** @type {Record<string,number|null>} */ ({ kcal: dayVal(it.date, 'kcal'), protein_g: dayVal(it.date, 'protein_g'), carbs_g: dayVal(it.date, 'carbs_g'), fat_g: dayVal(it.date, 'fat_g') });
            vals[it.field] = c.value;
            if (vals.kcal && vals.protein_g !== null && vals.carbs_g !== null && vals.fat_g !== null) {
              var est = 4 * vals.protein_g + 4 * vals.carbs_g + 9 * vals.fat_g;
              if (Math.abs(est - vals.kcal) / vals.kcal > MACRO_TOL) p.push('macro');
            }
          }
        }
        probs[ci] = p;
      });
      var order = it.cands.map(function (_c, i) { return i; }).filter(function (i) { return probs[i].indexOf('range') < 0; });
      order.sort(function (a, b) { return probs[a].length - probs[b].length || it.cands[b].conf - it.cands[a].conf; });
      it.pick = order.length ? order[0] : -1;
      it.problems = it.pick >= 0 ? probs[it.pick] : ['range'];
      it.cands.forEach(function (c, ci) { c.problems = probs[ci]; });
      var distinct = it.cands.filter(function (c, i) { return it.cands.findIndex(function (o) { return o.value === c.value; }) === i; }).length;
      var c0 = it.pick >= 0 ? it.cands[it.pick] : null;
      it.needs = it.pick >= 0 && (distinct > 1 || it.problems.length > 0 || (c0 !== null && (c0.conf < confMin || c0.guessed)));
    });
    return items;
  }

  /** @param {string} field @param {number} x @returns {boolean} */
  function inRange(field, x) { var r = RANGE[field]; return !!r && x >= r[0] && x <= r[1]; }
  /** @param {string} iso @param {number} n @returns {string} */
  function addDaysIso(iso, n) { return dayIso(iso, n); }

  /**
   * body_week payloads of the import, one per affected training week (D121 merge contract): only chosen values that differ from the stored ones, absent = keep.
   * `confirm:true` when a chosen value carries a plausibility problem (the user confirmed it) or the server asked for it before.
   * @param {ReviewItem[]} items @param {Record<string,number>} choice item id -> chosen candidate index (absent = preselected, -1 = skip)
   * @param {string[]} sourceIds job `sourceFileId`s @param {boolean} forceConfirm
   * @returns {any[]} payloads ordered by week
   */
  function buildImportOps(items, choice, sourceIds, forceConfirm) {
    /** @type {Record<string,any>} */ var byWeek = {};
    var sid = mergeSourceIds(sourceIds);
    items.forEach(function (it) {
      var i = chosenIndex(it, choice);
      if (i < 0) return;
      var c = it.cands[i];
      if (it.stored !== null && it.stored === c.value) return; // unchanged
      var p = byWeek[it.weekStart] || (byWeek[it.weekStart] = { weekStart: it.weekStart, days: {}, source: 'screenshot' });
      if (it.kind === 'day') { if (!p.days[it.date]) p.days[it.date] = {}; p.days[it.date][DAY_OF[it.field]] = c.value; }
      else { if (!p.measure) p.measure = { date: it.date }; p.measure[MEASURE_OF[it.field]] = c.value; }
      if ((c.problems || []).some(function (x) { return x === 'outlier' || x === 'macro'; }) || forceConfirm) p.confirm = true;
      if (sid) p.sourceFileId = sid;
    });
    return Object.keys(byWeek).sort().map(function (k) { return byWeek[k]; });
  }
  /** @param {ReviewItem} it @param {Record<string,number>} choice @returns {number} chosen candidate index, -1 = skipped */
  function chosenIndex(it, choice) { return choice[it.id] !== undefined ? choice[it.id] : it.pick; }

  /** 'drive:a,b' lists of several jobs -> one 'drive:<id>,...' with at most MAX_SOURCE_IDS ids (ShotCore.cleanSourceFileId; the retention cell cap is 200 chars). @param {string[]} list @returns {string} */
  function mergeSourceIds(list) {
    /** @type {string[]} */ var ids = [];
    (list || []).forEach(function (s) { String(s || '').replace(/^drive:/, '').split(',').forEach(function (id) { if (/^[A-Za-z0-9_-]{20,}$/.test(id) && ids.indexOf(id) < 0) ids.push(id); }); });
    return ids.length ? 'drive:' + ids.slice(0, MAX_SOURCE_IDS).join(',') : '';
  }

  /**
   * Import gate: enabled when at least one chosen value changes the stored package and every chosen value that needs confirmation (conflict, low confidence,
   * guessed date, plausibility problem) has been confirmed. @param {ReviewItem[]} items @param {Record<string,number>} choice @param {Record<string,boolean>} accepted
   * @returns {{enabled:boolean, reason:''|'nothing'|'confirm', toSave:number, open:number, overwrite:number}}
   */
  function importGate(items, choice, accepted) {
    var toSave = 0, open = 0, overwrite = 0;
    items.forEach(function (it) {
      var i = chosenIndex(it, choice);
      if (i < 0) return;
      var v = it.cands[i].value;
      if (it.stored !== null && it.stored === v) return;
      toSave++;
      if (it.stored !== null) overwrite++;
      if ((it.needs || choice[it.id] !== undefined && (it.cands[i].problems || []).length) && !accepted[it.id]) open++;
    });
    return { enabled: toSave > 0 && open === 0, reason: toSave === 0 ? 'nothing' : open ? 'confirm' : '', toSave: toSave, open: open, overwrite: overwrite };
  }

  /**
   * X25 plausibility on the 7 weight texts. Reference is the previous weigh-in; an unconfirmed outlier does not become the reference.
   * `confirmed` holds "i:x" keys of values the user confirmed with "Ja, stimmt". Hard reject outside 30-200 kg (also non-numeric text).
   * @param {string[]} weights @param {number|null} prev previous weigh-in (kg) or null @param {Record<string,boolean>} confirmed
   * @returns {{hard:number[], ask:Array<{i:number,x:number}>}}
   */
  function plausibility(weights, prev, confirmed) {
    /** @type {number[]} */ var hard = [];
    /** @type {Array<{i:number,x:number}>} */ var ask = [];
    var ref = prev;
    weights.forEach(function (t, i) {
      if (String(t).trim() === '') return;
      var x = parseNum(t);
      if (x === null || x < HARD_KG[0] || x > HARD_KG[1]) { hard.push(i); return; }
      if (ref !== null && Math.abs(x - ref) > PLAUS_KG && !confirmed[i + ':' + x]) { ask.push({ i: i, x: x }); return; }
      ref = x;
    });
    return { hard: hard, ask: ask };
  }

  /**
   * Which non-weight field a problem belongs to, so the form can mark it and say why saving is off (weights are marked via gate.hard / gate.ask).
   * Sources: hard errors of the shared body check (matched by their field name at the start of the message) and texts that do not parse.
   * @param {string[]} errors @param {Record<string,string>} others @returns {Record<string,string>} field key -> message
   */
  function fieldErrors(errors, others) {
    /** @type {Record<string,string>} */ var out = {};
    var PREFIX = /** @type {Array<[string,string]>} */ ([['Taille', 'waist'], ['Oberarm', 'arm'], ['Oberschenkel', 'thigh'], ['Ø kcal', 'kcal'], ['Ø Protein', 'protein']]);
    (errors || []).forEach(function (m) { PREFIX.forEach(function (p) { if (String(m).indexOf(p[0]) === 0 && !out[p[1]]) out[p[1]] = String(m); }); });
    Object.keys(others || {}).forEach(function (k) {
      var t = String(others[k]).trim();
      if (!out[k] && t !== '' && (k === 'kcal' || k === 'protein' ? parseIntLoose(t) === null : parseNum(t) === null)) out[k] = 'Keine gültige Zahl.';
    });
    return out;
  }

  /** Marked = confidence below confMin and not yet confirmed/edited. @param {Record<string,number>} conf per-field confidence of prefilled values @param {Record<string,boolean>} cleared @param {number} confMin @returns {string[]} */
  function markedKeys(conf, cleared, confMin) {
    return Object.keys(conf).filter(function (k) { return conf[k] < confMin && !cleared[k]; });
  }

  /**
   * Save gate: enabled only if something changed, no hard reject, no open plausibility question, no marked field left, no unparsable text.
   * `errors` = hard errors of the shared body check (TcScreens.checkBody via d.validate, fed with the PARSED payload); any of them blocks like an unparsable text.
   * @param {{dirty:boolean, weights:string[], others:Record<string,string>, prev:number|null, confirmed:Record<string,boolean>, marked:string[], errors?:string[]}} s
   * @returns {{enabled:boolean, reason:''|'clean'|'empty'|'hard'|'plausibility'|'marked'|'invalid', hard:number[], ask:Array<{i:number,x:number}>, errors:string[]}}
   */
  function saveState(s) {
    var p = plausibility(s.weights, s.prev, s.confirmed);
    var errs = s.errors || [];
    var invalid = errs.length > 0 || Object.keys(s.others).some(function (k) {
      var t = String(s.others[k]).trim();
      return t !== '' && (k === 'kcal' || k === 'protein' ? parseIntLoose(t) === null : parseNum(t) === null);
    });
    var hasValue = s.weights.some(function (t) { return String(t).trim() !== ''; }) || Object.keys(s.others).some(function (k) { return String(s.others[k]).trim() !== ''; });
    /** @type {'clean'|'empty'|'hard'|'plausibility'|'marked'|'invalid'|''} */
    var reason = !s.dirty ? 'clean' : !hasValue ? 'empty' : p.hard.length ? 'hard' : invalid ? 'invalid' : p.ask.length ? 'plausibility' : s.marked.length ? 'marked' : '';
    return { enabled: reason === '', reason: reason, hard: p.hard, ask: p.ask, errors: errs };
  }

  /**
   * body_week op payload (05 FN-08): weights = 7 values Fr..Do, number or null (same shape as ScreensCore.validateBodyWeek), waist/arm/thigh numbers or null,
   * kcalAvg/proteinAvg integers or null, source 'manual'|'screenshot', confirm:true when the user confirmed an outlier ("Ja, stimmt").
   * @param {{weekStart:string, weights:string[], others:Record<string,string>, source:'manual'|'screenshot', confirmedPlaus:boolean, note?:string, sourceFileId?:string}} s
   */
  function buildPayload(s) {
    /** @type {Array<number|null>} */ var weights = [];
    for (var i = 0; i < 7; i++) weights.push(parseNum(s.weights[i] == null ? '' : s.weights[i]));
    var o = s.others;
    /** @type {any} */
    var p = { weekStart: s.weekStart, weights: weights, waist: parseNum(o.waist), arm: parseNum(o.arm), thigh: parseNum(o.thigh),
      kcalAvg: parseIntLoose(o.kcal), proteinAvg: parseIntLoose(o.protein), source: s.source };
    if (s.source === 'screenshot' && s.sourceFileId) p.sourceFileId = s.sourceFileId;
    if (s.note !== undefined) p.note = s.note;
    if (s.confirmedPlaus) p.confirm = true;
    return p;
  }

  /** @param {number} n marked count @param {number} total @param {string} app @returns {string} */
  function summaryText(n, total, app) {
    return 'Aus Screenshot erkannt' + (app ? ' (' + app + ')' : '') + ': ' + total + ' ' + (total === 1 ? 'Wert' : 'Werte') + ' vorausgefüllt, ' + n + ' mit niedriger Sicherheit markiert. Bitte prüfen, ändern oder übernehmen. Gespeichert wird erst mit „' + TXT.save + '“.';
  }

  // ---------- controller (no DOM; deps injected, Node-testable) ----------

  /**
   * @param {{call:(fn:string,...args:any[])=>Promise<any>, enqueue:(type:string,payload:any)=>any, kick?:(immediate?:boolean)=>any, kickJobs?:()=>void, newId:()=>string,
   *   weekStart:string, prevWeighIn:number|null, confMin:number, pollMs?:number, maxPolls?:number, sleep?:(ms:number)=>Promise<void>, onChange?:()=>void,
   *   pendingIds?:()=>string[], rejected?:()=>any[], validate?:(p:any)=>{errors:string[]}, today?:string}} d  validate = the shared body check (checkBody), called with the parsed payload
   */
  function createController(d) {
    var pollMs = typeof d.pollMs === 'number' && d.pollMs > 0 ? d.pollMs : 2000; /* P3-2 review: non-positive timings (bad Config) fall back to the default, never a poll burst */
    var maxPolls = d.maxPolls || 100; // 100 x 2 s: job deadline 2 min + claim wait
    var sleep = d.sleep || function (/** @type {number} */ ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    /** @type {Record<string,string>} */ var f = {};
    KEYS.forEach(function (k) { f[k] = ''; });
    /** @type {Record<string,number>} */ var conf = {};
    /** @type {Record<string,boolean>} */ var cleared = {};
    /** @type {Record<string,boolean>} */ var touched = {};
    /** @type {Record<string,boolean>} */ var confirmed = {};
    var note = '';
    var prev = d.prevWeighIn;
    var today = d.today || dayIso(d.weekStart, 6); // upload day: date of undated values (their week is shown and confirmed in the review)
    /** @type {{items:ReviewItem[], choice:Record<string,number>, accepted:Record<string,boolean>, sids:string[], forceConfirm:boolean, ops:string[], stored:Record<string,any>, fails:string[], sent:any, opWeek:Record<string,string>}} */
    var imp = { items: [], choice: {}, accepted: {}, sids: [], forceConfirm: false, ops: [], stored: {}, fails: [], sent: /** @type {any} */ (null), opWeek: /** @type {Record<string,string>} */ ({}) };
    var st = { phase: /** @type {'idle'|'reading'|'prefilled'|'error'|'queued'|'rejected'|'saved'} */ ('idle'), msg: '', source: /** @type {'manual'|'screenshot'} */ ('manual'),
      dirty: false, usedPlaus: false, applied: false, sourceApp: '', total: 0, skipped: 0, mock: false, opId: '', needConfirm: false, sourceFileId: '' };
    function changed() { if (d.onChange) d.onChange(); }
    function weights() { return KEYS.slice(0, 7).map(function (k) { return f[k]; }); }
    function others() { return { waist: f.waist, arm: f.arm, thigh: f.thigh, kcal: f.kcal, protein: f.protein }; }
    function marked() { return markedKeys(conf, cleared, d.confMin); }
    /** @returns {string[]} hard errors of the shared body check on the parsed values (kcal "3.050" is 3050 here, so it is checked after parsing, not as typed) */
    function hardErrors() {
      if (!d.validate) return [];
      try {
        var p = buildPayload({ weekStart: d.weekStart, weights: weights(), others: others(), source: st.source, confirmedPlaus: false });
        var r = d.validate({ weights: p.weights, waist: p.waist, arm: p.arm, thigh: p.thigh, kcal: p.kcalAvg, protein: p.proteinAvg });
        return r && Array.isArray(r.errors) ? r.errors : [];
      } catch { return []; }
    }
    function gate() { return saveState({ dirty: st.dirty, weights: weights(), others: others(), prev: prev, confirmed: confirmed, marked: marked(), errors: hardErrors() }); }

    /**
     * Uploads one chunk (<= CHUNK images) without polling. Returns the jobId, or a German failure text (stop = NOT_AVAILABLE ends the whole import).
     * @param {any[]} files @param {'body'|'nutrition'|'auto'} kind
     * @returns {Promise<{ok:true, jobId:string}|{ok:false, msg:string, stop?:boolean}>}
     */
    async function uploadPart(files, kind) {
      try {
        var id = d.newId();
        var sub = await d.call('api_uploadScreenshot', id, { files: files, context: { weekStart: d.weekStart, kind: kind } });
        if (!sub || !sub.ok) return unavailable(sub) ? { ok: false, msg: st.msg, stop: true } : { ok: false, msg: failText(sub && sub.err && sub.err.msg) };
        if (d.kickJobs) d.kickJobs(); // fire-and-forget api_processJobs: the extraction runs outside the upload call (the 5-min trigger is the safety net)
        return { ok: true, jobId: sub.data && sub.data.jobId ? sub.data.jobId : id };
      } catch { return { ok: false, msg: failText() }; }
    }
    /** Polls one job to done/failed. Same result shape the old runChunk returned. @param {string} jobId */
    async function pollJob(jobId) {
      try {
        for (var n = 0; n < maxPolls; n++) {
          var r = await d.call('api_getJob', jobId);
          if (!r || !r.ok) return unavailable(r) ? { ok: false, msg: st.msg, stop: true } : { ok: false, msg: failText(r && r.err && r.err.msg) };
          var job = r.data && r.data.job;
          var s = job && job.status;
          if (s === 'done') return { ok: true, result: job.result, sid: job.result && typeof job.result.sourceFileId === 'string' ? job.result.sourceFileId : '' };
          if (s === 'failed' || s === 'cancelled') return { ok: false, msg: failText() };
          await sleep(pollMs);
        }
        return { ok: false, msg: TXT.slow };
      } catch { return { ok: false, msg: failText() }; }
    }
    /** Runs f over items with a small concurrency, results in input order. @template T @param {any[]} items @param {number} limit @param {(item:any, i:number)=>Promise<T>} f @returns {Promise<any[]>} */
    function pooled(items, limit, f) {
      /** @type {any[]} */ var out = []; var idx = 0;
      var workers = [];
      for (var w = 0; w < Math.min(limit, items.length); w++) workers.push((async function () {
        while (idx < items.length) { var my = idx++; out[my] = await f(items[my], my); }
      })());
      return Promise.all(workers).then(function () { return out; });
    }
    /** @param {string=} msg @returns {string} */
    function failText(msg) { return msg ? TXT.fail + ' (' + msg + ')' : TXT.fail; }
    /** @param {number} a first image (0-based) @param {number} b last image (0-based) @returns {string} */
    function imageRange(a, b) { return a === b ? 'Bild ' + (a + 1) : 'Bilder ' + (a + 1) + '–' + (b + 1); }

    /**
     * Any number of screenshots (D120): cut into jobs of <= CHUNK images (the server takes 3 per call, one 50 s model call each). P2-8: the parts are
     * uploaded with a small concurrency and polled in parallel, so the extraction of one chunk no longer blocks the next upload; results stay per part,
     * in part order, and every part that could not be read is reported by its image numbers. Nothing is dropped silently. Values of ALL parts go into one review.
     * @param {any[]} files [{name,mime,dataB64,w,h}] already downscaled @param {'body'|'nutrition'|'auto'} kind
     */
    async function submitFiles(files, kind) {
      st.phase = 'reading'; st.msg = TXT.reading; changed();
      var parts = [];
      for (var i = 0; i < files.length; i += CHUNK) parts.push({ a: i, b: Math.min(i + CHUNK, files.length) - 1, files: files.slice(i, i + CHUNK) });
      var uploaded = await pooled(parts, 2, async function (part, p) {
        if (parts.length > 1) { st.msg = 'Screenshots werden gelesen: Teil ' + (p + 1) + ' von ' + parts.length + ' (' + imageRange(part.a, part.b) + ') …'; changed(); }
        return uploadPart(part.files, kind);
      });
      for (var u = 0; u < uploaded.length; u++) if (uploaded[u].stop) return; // NOT_AVAILABLE: message already shown
      var settled = await pooled(uploaded, 3, async function (up, p) {
        var r = up.ok ? await pollJob(up.jobId) : /** @type {any} */ ({ ok: false, msg: up.msg });
        if (parts.length > 1 && r.ok) { st.msg = 'Screenshots gelesen: Teil ' + (p + 1) + ' von ' + parts.length + '.'; changed(); }
        return r;
      });
      /** @type {any[]} */ var results = []; /** @type {string[]} */ var sids = []; /** @type {string[]} */ var fails = []; var lastMsg = '';
      for (var p2 = 0; p2 < settled.length; p2++) {
        if (settled[p2].stop) return; // NOT_AVAILABLE: message already shown
        if (settled[p2].ok) { results.push(settled[p2].result); if (settled[p2].sid) sids.push(settled[p2].sid); continue; }
        lastMsg = settled[p2].msg; fails.push(imageRange(parts[p2].a, parts[p2].b));
      }
      if (!results.length) { st.phase = 'error'; st.msg = parts.length === 1 ? lastMsg : 'Keiner der Screenshots konnte gelesen werden (' + fails.join(', ') + '). Bitte erneut versuchen oder manuell eintragen.'; changed(); return; }
      await prefill(results, sids, fails);
    }
    /** NOT_AVAILABLE: show the server's German text as is, the manual form stays usable. @param {any} env @returns {boolean} */
    function unavailable(env) {
      if (!env || !env.err || env.err.code !== 'NOT_AVAILABLE') return false;
      st.phase = 'error'; st.msg = env.err.msg || 'Die Screenshot-Erkennung ist noch nicht aktiv. Bitte die Werte von Hand eintragen.'; changed();
      return true;
    }
    /**
     * Results -> review (D120): per-date candidates, the stored package of every affected week (for the overwrite preview and the neighbour check), preselection.
     * The weekly form is not touched. @param {any[]} results @param {string[]} sids @param {string[]} fails image ranges that could not be read
     */
    async function prefill(results, sids, fails) {
      var m = mapResult(results, today, d.confMin);
      var empty = m.count === 0;
      if (empty) {
        st.phase = 'error';
        var fb = results.map(function (r) { return r && typeof r.fallback_msg === 'string' ? r.fallback_msg : ''; }).filter(Boolean)[0];
        st.msg = (fb || 'Im Screenshot wurden keine passenden Werte erkannt, bitte manuell eintragen.') + (fails.length ? ' Nicht gelesen: ' + fails.join(', ') + '.' : '');
        changed(); return;
      }
      /** @type {Record<string,any>} */ var stored = {};
      /** @type {string[]} */ var wk = [];
      Object.keys(m.days).forEach(function (iso) { var w = weekStartOf(iso); if (wk.indexOf(w) < 0) wk.push(w); });
      if (Object.keys(m.measure).length && wk.indexOf(weekStartOf(m.measureDate)) < 0) wk.push(weekStartOf(m.measureDate));
      await Promise.all(wk.map(async function (ws) {
        stored[ws] = null;
        try { var env = await d.call('api_bodyState', ws); if (env && env.ok && env.data && env.data.current) stored[ws] = env.data.current; } catch { /* offline: no overwrite preview for this week */ }
      }));
      imp.items = buildReview(m, stored, d.confMin); imp.choice = {}; imp.accepted = {}; imp.sids = sids; imp.forceConfirm = false; imp.stored = stored; imp.fails = fails;
      st.phase = 'prefilled'; st.source = 'screenshot'; st.applied = false; st.total = m.count; st.skipped = 0; st.sourceApp = m.sourceApp; st.mock = m.mock;
      st.msg = (m.mock ? 'Testdaten: Beispielwerte, keine echte Erkennung. ' : '') + importSummary(m.sourceApp, imp.items, fails);
      changed();
    }
    /** @param {string} app @param {ReviewItem[]} items @param {string[]} fails @returns {string} */
    function importSummary(app, items, fails) {
      var open = items.filter(function (it) { return it.needs; }).length;
      var n = items.length;
      return 'Aus Screenshots erkannt' + (app ? ' (' + app + ')' : '') + ': ' + n + ' ' + (n === 1 ? 'Wert' : 'Werte') + ' für ' + new Set(items.map(function (it) { return it.weekStart; })).size + ' Woche(n), ' + open + ' zum Bestätigen. Gespeichert wird erst mit „' + TXT.importSave + '“.'
        + (fails.length ? ' Nicht gelesen: ' + fails.join(', ') + ' – bitte erneut hinzufügen.' : '');
    }
    /** Pick candidate `i` of an item (-1 = do not import it); picking confirms the item. Range-violating candidates cannot be picked. @param {string} id @param {number} i */
    function choose(id, i) {
      var it = imp.items.filter(function (x) { return x.id === id; })[0];
      if (!it || i < -1 || i >= it.cands.length) return;
      if (i >= 0 && (it.cands[i].problems || []).indexOf('range') >= 0) return;
      imp.choice[id] = i; imp.accepted[id] = true; changed();
    }
    /** @param {string} id confirm the preselected value of one item */
    function accept(id) { imp.accepted[id] = true; changed(); }
    /** @returns {{items:ReviewItem[], choice:Record<string,number>, accepted:Record<string,boolean>, gate:ReturnType<typeof importGate>, fails:string[]}} */
    function importView() { return { items: imp.items, choice: imp.choice, accepted: imp.accepted, gate: importGate(imp.items, imp.choice, imp.accepted), fails: imp.fails }; }
    /** The write of the import: one body_week op per affected week (merge, D121). @returns {any[]|null} the ops or null while the gate is closed */
    function importSave() {
      var g = importGate(imp.items, imp.choice, imp.accepted);
      if (!g.enabled || st.needConfirm || st.phase === 'queued') return null;
      var payloads = buildImportOps(imp.items, imp.choice, imp.sids, imp.forceConfirm);
      if (!payloads.length) return null;
      var ops = payloads.map(function (p) { return d.enqueue('body_week', p); });
      imp.ops = ops.map(function (o) { return o && o.opId ? String(o.opId) : ''; }).filter(Boolean);
      imp.opWeek = {}; ops.forEach(function (o, i) { if (o && o.opId) imp.opWeek[String(o.opId)] = payloads[i].weekStart; });
      imp.sent = { items: imp.items, choice: imp.choice, accepted: imp.accepted }; // kept: a rejected week returns to the review
      imp.forceConfirm = false; // a confirmation covers one save, not every later one
      st.phase = 'queued'; st.dirty = false; st.opId = ''; st.msg = 'In der Warteschlange (' + payloads.length + ' Woche' + (payloads.length === 1 ? '' : 'n') + '), noch nicht vom Server bestätigt.';
      changed();
      var k = d.kick ? d.kick(true) : null;
      if (k && typeof k.then === 'function') k.then(function () { poll(); }, function () { /* offline: stays queued */ });
      return ops;
    }
    /** @param {string} v */
    function setNote(v) { note = String(v); st.dirty = true; if (st.phase === 'saved' || st.phase === 'queued') st.phase = 'idle'; changed(); }
    /** User edit: clears the mark of that field (D32 UI), drops the outlier confirmations of weights. @param {string} key @param {string} v */
    function setField(key, v) {
      if (KEYS.indexOf(key) < 0) return;
      f[key] = v; touched[key] = true; cleared[key] = true; st.dirty = true; if (st.phase === 'saved' || st.phase === 'queued') st.phase = 'idle'; changed();
    }
    /** "Übernehmen": confirms all prefilled values and clears the marks. Saving still needs save(). */
    function applyAll() { Object.keys(conf).forEach(function (k) { cleared[k] = true; }); imp.items.forEach(function (it) { if (it.pick >= 0 || imp.choice[it.id] !== undefined) imp.accepted[it.id] = true; }); st.applied = true; st.msg = 'Werte übernommen. Prüfe sie noch einmal und speichere das Paket.'; changed(); }
    /** "Ja, stimmt" for ONE weight value. @param {number} i @param {number} x */
    function confirmPlaus(i, x) { confirmed[i + ':' + x] = true; st.usedPlaus = true; changed(); }
    /** The only write: one body_week op. Refuses while the gate is closed or a server confirmation is open. @returns {any|null} the op or null */
    function save() {
      var g = gate();
      if (!g.enabled || st.needConfirm) return null;
      var op = d.enqueue('body_week', buildPayload({ weekStart: d.weekStart, weights: weights(), others: others(), source: st.source, confirmedPlaus: st.usedPlaus, note: note, sourceFileId: st.sourceFileId }));
      st.opId = op && op.opId ? String(op.opId) : '';
      st.phase = 'queued'; st.dirty = false; st.msg = 'In der Warteschlange, noch nicht vom Server bestätigt.'; st.usedPlaus = false;
      conf = {}; cleared = {}; changed();
      var k = d.kick ? d.kick(true) : null;
      if (k && typeof k.then === 'function') k.then(function () { poll(); }, function () { /* offline: stays queued */ });
      return op;
    }
    /**
     * Resolves the queued op: rejected -> reopen the form with the entered values and the server message; gone from the queue and not rejected -> acked.
     * Only then is the package "gespeichert". Call after a flush and on a timer. @returns {string} phase
     */
    function poll() {
      if (st.phase === 'queued' && imp.ops.length) return pollImport();
      if (st.phase !== 'queued' || !st.opId) return st.phase;
      var rej = (d.rejected ? d.rejected() : []).filter(function (/** @type {any} */ e) { return e && e.op && e.op.opId === st.opId; })[0];
      if (rej) {
        var m = (rej.err && rej.err.msg) || 'Der Server hat das Paket abgelehnt.';
        st.phase = 'rejected'; st.dirty = true; st.opId = '';
        st.needConfirm = !!(rej.err && (rej.err.confirmable || /^Bitte prüfen/.test(m)));
        st.msg = 'Nicht gespeichert, vom Server abgelehnt: ' + m + (st.needConfirm ? ' Stimmen die Werte, bestätige mit „' + TXT.confirmPlaus + '“.' : ' Bitte korrigieren und erneut speichern.');
        changed(); return st.phase;
      }
      var pend = d.pendingIds ? d.pendingIds().indexOf(st.opId) >= 0 : true;
      if (!pend) { st.phase = 'saved'; st.opId = ''; st.msg = 'Paket gespeichert.'; changed(); }
      return st.phase;
    }
    /** Import ops (one per week): any rejection reopens the review with the server text, all acked -> saved. @returns {string} phase */
    function pollImport() {
      var rejAll = (d.rejected ? d.rejected() : []).filter(function (/** @type {any} */ e) { return e && e.op && imp.ops.indexOf(e.op.opId) >= 0; });
      var rej = rejAll[0];
      if (rej) {
        var badWeeks = rejAll.map(function (/** @type {any} */ e) { return imp.opWeek[e.op.opId]; }); // weeks already acked stay out of the re-save
        if (imp.sent) { imp.items = imp.sent.items.filter(function (/** @type {ReviewItem} */ it) { return badWeeks.indexOf(it.weekStart) >= 0; }); imp.choice = imp.sent.choice; imp.accepted = imp.sent.accepted; }
        var m = (rej.err && rej.err.msg) || 'Der Server hat den Import abgelehnt.';
        st.phase = 'rejected'; imp.ops = [];
        st.needConfirm = !!(rej.err && (rej.err.confirmable || /^Bitte prüfen/.test(m)));
        st.msg = 'Nicht gespeichert, vom Server abgelehnt: ' + m + (st.needConfirm ? ' Stimmen die Werte, bestätige mit „' + TXT.confirmPlaus + '“.' : ' Bitte korrigieren und erneut speichern.');
        changed(); return st.phase;
      }
      var pend = d.pendingIds ? d.pendingIds() : [];
      if (!imp.ops.some(function (id) { return pend.indexOf(id) >= 0; })) { st.phase = 'saved'; imp.ops = []; imp.items = []; imp.choice = {}; imp.accepted = {}; imp.sent = null; st.msg = 'Import gespeichert.'; changed(); }
      return st.phase;
    }
    /** "Ja, stimmt" after a confirmable server rejection: the next save carries confirm:true. */
    function confirmServer() { st.needConfirm = false; st.usedPlaus = true; imp.forceConfirm = true; st.msg = 'Bestätigt. Speichere das Paket erneut.'; changed(); }
    /** @param {any} v @returns {string} decimal comma text */
    function txt(v) { return typeof v === 'number' && isFinite(v) ? String(v).replace('.', ',') : ''; }
    /**
     * Prefill from api_bodyState (or its offline cache): current week row -> form, prevWeighIn -> X25 reference. A save is a full replace of the week,
     * so the form must start from the stored package. Never overwrites a form with unsaved edits or a screenshot prefill (dirty) or a queued/rejected package.
     * @param {any} data {current, prevWeighIn}
     */
    function loadState(data) {
      if (!data) return;
      if (typeof data.prevWeighIn === 'number' && isFinite(data.prevWeighIn)) prev = data.prevWeighIn;
      var cur = data.current;
      if (cur && !st.dirty && st.phase !== 'queued' && st.phase !== 'rejected') {
        var ws = Array.isArray(cur.weights) ? cur.weights : [];
        for (var i = 0; i < 7; i++) f['w' + i] = txt(ws[i]);
        f.waist = txt(cur.waist); f.arm = txt(cur.arm); f.thigh = txt(cur.thigh); f.kcal = txt(cur.kcal); f.protein = txt(cur.protein);
        note = cur.note == null ? '' : String(cur.note);
      }
      changed();
    }
    /** Local copy of the package in api_bodyState shape (offline cache after queueing/saving, so a reload does not prefill the old package). */
    function snapshot() {
      var o = others();
      var ws = weights().map(function (t) { return parseNum(t); });
      return { current: { weights: ws, waist: parseNum(o.waist), arm: parseNum(o.arm), thigh: parseNum(o.thigh), kcal: parseIntLoose(o.kcal), protein: parseIntLoose(o.protein), note: note }, prevWeighIn: prev };
    }
    /** @returns {{state:any, fields:Record<string,string>, note:string, marked:string[], gate:ReturnType<typeof saveState>}} */
    function view() { return { state: st, fields: f, note: note, marked: marked(), gate: gate() }; }
    return { submitFiles: submitFiles, choose: choose, accept: accept, importView: importView, importSave: importSave, setField: setField, setNote: setNote, applyAll: applyAll, confirmPlaus: confirmPlaus, save: save, poll: poll, confirmServer: confirmServer, loadState: loadState, snapshot: snapshot, view: view };
  }

  // ---------- DOM layer ----------

  /** @param {Blob} file @returns {Promise<{img:any, w:number, h:number}>} */
  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new globalThis.Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve({ img: img, w: img.naturalWidth, h: img.naturalHeight }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('image')); };
      img.src = url;
    });
  }
  /** Downscale to the 1568 px long edge as JPEG; lowers quality until the call stays under the base64 budget. @param {Blob} file @param {number} budgetB64 @returns {Promise<{name:string,mime:string,dataB64:string,w:number,h:number}>} */
  async function downscaleFile(file, budgetB64) {
    var li = await loadImage(file);
    var sz = downscaleSize(li.w, li.h, MAX_EDGE);
    var canvas = globalThis.document.createElement('canvas');
    canvas.width = sz.w; canvas.height = sz.h;
    var c2 = canvas.getContext('2d');
    if (!c2) throw new Error('canvas');
    c2.fillStyle = '#fff'; c2.fillRect(0, 0, sz.w, sz.h); // PNG transparency -> white, JPEG has no alpha
    c2.drawImage(li.img, 0, 0, sz.w, sz.h);
    var b64 = '';
    var qs = [0.8, 0.65, 0.5];
    for (var i = 0; i < qs.length; i++) {
      b64 = canvas.toDataURL('image/jpeg', qs[i]).split(',')[1] || '';
      if (b64.length <= budgetB64) break;
    }
    return { name: (file instanceof File && file.name ? file.name : 'screenshot') + '.jpg', mime: 'image/jpeg', dataB64: b64, w: sz.w, h: sz.h };
  }

  /** @param {string} tag @param {string=} text @param {Record<string,string>=} attrs @returns {any} */
  function el(tag, text, attrs) {
    var e = globalThis.document.createElement(tag);
    if (text) e.textContent = text;
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    return e;
  }

  var LS_SHOT_BODY = 'tc.shot.body.v1';

  /** @param {Ctx} ctx */
  function init(ctx) {
    var root = ctx.root;
    if (!root) return;
    var boot = ctx.bootstrap() || {};
    var params = boot.params || {};
    var confMin = Number(params['screenshot.conf_min']);
    if (!(confMin > 0 && confMin <= 1)) confMin = CONF_MIN_DEFAULT; // RuleParams screenshot.conf_min, default 0,8
    var prevRaw = boot.prevWeighIn !== undefined ? boot.prevWeighIn : boot.body && boot.body.prevWeighIn;
    var prev = typeof prevRaw === 'number' && isFinite(prevRaw) ? prevRaw : null; // no previous weigh-in known: only the hard limits apply
    var weekStart = weekStartOf(ctx.isoToday());
    /** @type {any} */ var c = null;
    c = createController({
      call: ctx.call, enqueue: function (t, p) { return ctx.queue.enqueue(t, p); }, kick: ctx.kick, kickJobs: function () { try { Promise.resolve(ctx.call('api_processJobs')).catch(function () { /* the 5-min trigger picks the job up */ }); } catch { /* same */ } }, newId: uuid,
      weekStart: weekStart, today: ctx.isoToday(), prevWeighIn: prev, confMin: confMin, onChange: function () { render(); }, validate: typeof ctx.validateBody === 'function' ? ctx.validateBody : undefined,
      pendingIds: function () { return ctx.queue.peek ? ctx.queue.peek().map(function (/** @type {any} */ o) { return o.opId; }) : []; },
      rejected: function () { return ctx.queue.rejected ? ctx.queue.rejected() : []; },
      pollMs: boot.timings && boot.timings.screenshotPollMs, maxPolls: boot.timings && boot.timings.screenshotMaxPolls, /* P3-2: Config screenshot_poll_ms / screenshot_max_polls via bootstrap.timings; undefined offline = module defaults (2000/100) */
    });
    function uuid() {
      var g = /** @type {any} */ (globalThis);
      if (g.crypto && typeof g.crypto.randomUUID === 'function') return g.crypto.randomUUID();
      return 'shot-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }

    var wrap = el('section', undefined, { id: 'shot-section', 'aria-label': 'Körper-Wochenpaket', class: 'shot' });
    var head = el('h2', 'Körper: Wochenpaket Fr ' + ddmm(weekStart) + ' – Do ' + ddmm(dayIso(weekStart, 6)));
    var file = el('input', undefined, { type: 'file', accept: 'image/*', multiple: 'multiple', id: 'shot-file' });
    file.style.display = 'none';
    var btn = el('button', TXT.add, { id: 'shot-btn', type: 'button', class: 'shot-add' });
    var box = el('div', undefined, { id: 'shot-box', role: 'status' });
    var apply = el('button', TXT.apply, { id: 'shot-apply', type: 'button' });
    var reviewBox = el('div', undefined, { id: 'shot-review', class: 'shot-review' });
    var importSave = el('button', TXT.importSave, { id: 'shot-import-save', type: 'button', class: 'primary' });
    var grid = el('div', undefined, { id: 'shot-grid', class: 'shot-grid' });
    var plaus = el('div', undefined, { id: 'shot-plaus', role: 'alert', class: 'shot-warn' });
    var save = el('button', TXT.save, { id: 'shot-save', type: 'button', class: 'primary' });
    var chip = el('span', '', { id: 'shot-state', class: 'shot-chip' });
    var msg = el('div', '', { id: 'shot-msg' });
    var mockBox = el('div', 'Testdaten: Diese Werte sind Beispiele, keine echte Erkennung. Nicht als eigene Werte speichern.', { id: 'shot-mock', role: 'alert', class: 'shot-warn' });
    mockBox.style.display = 'none';
    var srvOk = el('button', TXT.confirmPlaus, { id: 'shot-srv-ok', type: 'button' });
    srvOk.addEventListener('click', function () { c.confirmServer(); });
    wrap.append(head, chip, mockBox, el('p', 'Leere Tage sind erlaubt. Gespeichert wird erst mit „' + TXT.save + '“.', { class: 'shot-sub' }), btn, file, box, srvOk, apply, reviewBox, importSave, grid, plaus, save, msg);
    root.appendChild(wrap);
    try {
      var healthSync = /** @type {any} */ (globalThis).TcHealthSync;
      if (healthSync && typeof healthSync.init === 'function') healthSync.init({ root: wrap, doc: globalThis.document, call: ctx.call,
        isoToday: ctx.isoToday, queue: ctx.queue, kick: ctx.kick, navButton: typeof ctx.$ === 'function' ? ctx.$('tab-btn-koerper') : null });
    } catch (e) {
      var healthError = /** @type {any} */ (e);
      if (typeof ctx.banner === 'function') ctx.banner('health-sync', 'Health-Sync-Prüfung konnte nicht gestartet werden: ' + String(healthError && healthError.message ? healthError.message : healthError), false);
    }

    /** @type {Record<string, any>} */ var inputs = {};
    /** @type {Record<string, any>} */ var labels = {};
    /** @type {Record<string, any>} */ var cellOf = {};
    var LABELS = /** @type {Record<string,string>} */ ({ waist: 'Taille cm', arm: 'Oberarm cm', thigh: 'Oberschenkel cm', kcal: 'Ø kcal / Tag', protein: 'Ø Protein g / Tag' });
    KEYS.forEach(function (k) {
      var i = k.charAt(0) === 'w' && k.length === 2 ? Number(k.charAt(1)) : -1;
      var text = i >= 0 ? WEEKDAYS[i] + ' ' + ddmm(dayIso(weekStart, i)) + ' kg' : LABELS[k];
      var lab = el('label', text, { for: 'shot-f-' + k });
      var inp = el('input', undefined, { id: 'shot-f-' + k, inputmode: k === 'kcal' || k === 'protein' ? 'numeric' : 'decimal', autocomplete: 'off' });
      inp.addEventListener('input', function () { c.setField(k, inp.value); });
      var grp = k === 'w0' ? 'Morgengewichte' : k === 'waist' ? 'Umfänge' : k === 'kcal' ? 'Ernährung (Ø pro Tag)' : '';
      if (grp) grid.appendChild(el('h3', grp, { class: 'grp' }));
      var cell = el('div'); cell.append(lab, inp); grid.appendChild(cell);
      inputs[k] = inp; labels[k] = lab; cellOf[k] = cell;
    });
    var noteInput = el('input', undefined, { type: 'text', id: 'shot-note', maxlength: '500', autocomplete: 'off' });
    var noteLab = el('label', 'Notiz ', { for: 'shot-note' });
    noteLab.append(noteInput);
    noteInput.addEventListener('input', function () { c.setNote(noteInput.value); });
    grid.appendChild(noteLab);
    btn.addEventListener('click', function () { file.click(); });
    apply.addEventListener('click', function () { c.applyAll(); });
    save.addEventListener('click', function () { c.save(); });
    importSave.addEventListener('click', function () { c.importSave(); });
    var extra = ''; // images that could not even be opened: named, never skipped silently
    file.addEventListener('change', async function () {
      var list = Array.prototype.slice.call(file.files || []); // D120: any number, the controller cuts them into jobs of <= 3
      file.value = '';
      if (!list.length) return;
      extra = '';
      try {
        var out = [];
        /** @type {string[]} */ var bad = [];
        var budget = Math.floor(1500000 / Math.min(CHUNK, list.length)); // one upload call carries <= 3 images and must stay below the call size cap
        for (var i = 0; i < list.length; i++) {
          try { out.push(await downscaleFile(list[i], budget)); } catch { bad.push(list[i] && list[i].name ? String(list[i].name) : 'Bild ' + (i + 1)); }
        }
        if (bad.length) extra = 'Nicht lesbar (übersprungen): ' + bad.join(', ') + '.';
        if (out.length) await c.submitFiles(out, 'auto'); else box.textContent = TXT.fail + ' ' + extra;
      } catch { box.textContent = TXT.fail; }
    });

    var FIELD_LABEL = /** @type {Record<string,string>} */ ({ weight: 'Gewicht', body_fat_pct: 'Körperfett', muscle_mass_kg: 'Muskelmasse', steps: 'Schritte', waist_cm: 'Taille', chest_cm: 'Brust', arm_cm: 'Oberarm', thigh_cm: 'Oberschenkel', kcal: 'kcal', protein_g: 'Protein', carbs_g: 'Kohlenhydrate', fat_g: 'Fett' });
    var FIELD_UNIT = /** @type {Record<string,string>} */ ({ weight: 'kg', body_fat_pct: '%', muscle_mass_kg: 'kg', steps: 'Schritte', waist_cm: 'cm', chest_cm: 'cm', arm_cm: 'cm', thigh_cm: 'cm', kcal: 'kcal', protein_g: 'g', carbs_g: 'g', fat_g: 'g' });
    var PROBLEM_TEXT = /** @type {Record<string,string>} */ ({ range: 'außerhalb des möglichen Bereichs', outlier: 'ungewöhnlich im Vergleich zu den Nachbartagen', macro: 'passt nicht zu den anderen Nährwerten des Tages' });
    /** Review of the screenshot import: per date and field all candidates (conflict = several), the preselected plausible one, overwrite preview, confirm. textContent only. @param {any} v */
    function renderReview(v) {
      var iv = c.importView();
      reviewBox.textContent = '';
      var show = iv.items.length > 0 && (v.state.phase === 'prefilled' || v.state.phase === 'rejected');
      reviewBox.style.display = show ? '' : 'none';
      importSave.style.display = show ? '' : 'none';
      if (!show) return;
      var lastWeek = '', lastDate = '';
      iv.items.forEach(function (/** @type {any} */ it) {
        if (it.weekStart !== lastWeek) { lastWeek = it.weekStart; reviewBox.appendChild(el('h3', 'Woche Fr ' + ddmm(it.weekStart) + ' – Do ' + ddmm(dayIso(it.weekStart, 6)), { class: 'grp' })); }
        var dl = it.kind === 'measure' ? 'Messung ' + ddmm(it.date) : WEEKDAYS[Math.max(0, (new Date(it.date + 'T00:00:00Z').getUTCDay() + 2) % 7)] + ' ' + ddmm(it.date);
        if (dl !== lastDate) { lastDate = dl; reviewBox.appendChild(el('div', dl, { class: 'shot-date' })); }
        var chosen = iv.choice[it.id] !== undefined ? iv.choice[it.id] : it.pick;
        var open = it.needs && !iv.accepted[it.id];
        var row = el('div', undefined, { class: 'shot-item' + (open ? ' flag' : '') });
        var title = FIELD_LABEL[it.field] + (it.cands.some(function (/** @type {any} */ x) { return x.guessed; }) ? ' (Datum geschätzt: heute)' : '');
        row.appendChild(el('strong', title));
        it.cands.forEach(function (/** @type {any} */ cd, /** @type {number} */ i) {
          var lab = el('label', undefined, { class: 'shot-cand' });
          var rb = el('input', undefined, { type: 'radio', name: 'shot-r-' + it.id, value: String(i) });
          rb.checked = chosen === i;
          rb.disabled = (cd.problems || []).indexOf('range') >= 0;
          rb.addEventListener('change', function () { c.choose(it.id, i); });
          var pr = (cd.problems || []).map(function (/** @type {string} */ x) { return PROBLEM_TEXT[x] || x; });
          lab.append(rb, ' ' + valueText(cd.value, it.field) + ' ' + FIELD_UNIT[it.field] + ' · Sicherheit ' + Math.round(cd.conf * 100) + ' %' + (pr.length ? ' · ' + pr.join(', ') : ''));
          row.appendChild(lab);
        });
        var skip = el('label', undefined, { class: 'shot-cand' });
        var sb = el('input', undefined, { type: 'radio', name: 'shot-r-' + it.id, value: '-1' });
        sb.checked = chosen === -1; sb.addEventListener('change', function () { c.choose(it.id, -1); });
        skip.append(sb, ' nicht übernehmen'); row.appendChild(skip);
        if (chosen >= 0 && it.stored !== null) {
          var nv = it.cands[chosen].value;
          row.appendChild(el('div', nv === it.stored ? 'Unverändert, schon gespeichert.' : 'Überschreibt den gespeicherten Wert: ' + valueText(it.stored, it.field) + ' → ' + valueText(nv, it.field) + ' ' + FIELD_UNIT[it.field], { class: nv === it.stored ? 'shot-same' : 'shot-over' }));
        }
        if (open) {
          var okb = el('button', TXT.confirmPlaus, { type: 'button', class: 'shot-ok' });
          okb.addEventListener('click', function () { c.accept(it.id); });
          row.appendChild(okb);
        }
        reviewBox.appendChild(row);
      });
      var g = iv.gate;
      importSave.disabled = !g.enabled || v.state.needConfirm;
      reviewBox.appendChild(el('div', g.enabled ? g.toSave + ' Wert(e) werden gespeichert' + (g.overwrite ? ', davon ' + g.overwrite + ' überschreiben gespeicherte Werte.' : '.') : g.reason === 'confirm' ? g.open + ' Wert(e) noch bestätigen („' + TXT.confirmPlaus + '“ oder „' + TXT.apply + '“).' : 'Nichts Neues zu speichern.', { class: 'shot-sub' }));
    }

    function render() {
      var v = c.view();
      var s = v.state;
      box.textContent = (s.msg || '') + (extra && s.msg ? ' ' + extra : '');
      box.style.display = s.msg ? '' : 'none';
      renderReview(v);
      btn.disabled = s.phase === 'reading';
      apply.style.display = s.phase === 'prefilled' && !s.applied ? '' : 'none';
      var ferr = fieldErrors(v.gate.errors || [], { waist: v.fields.waist, arm: v.fields.arm, thigh: v.fields.thigh, kcal: v.fields.kcal, protein: v.fields.protein });
      KEYS.forEach(function (k) {
        if (inputs[k].value !== v.fields[k]) inputs[k].value = v.fields[k];
        var lab = labels[k];
        var isMarked = v.marked.indexOf(k) >= 0;
        var idx = k.length === 2 && k.charAt(0) === 'w' ? Number(k.charAt(1)) : -1;
        var flagged = isMarked || (idx >= 0 && v.gate.ask.some(function (/** @type {{i:number}} */ a) { return a.i === idx; }));
        var bad = idx >= 0 && v.gate.hard.indexOf(idx) >= 0;
        var fe = ferr[k]; // non-weight field with a hard error or unparsable text
        inputs[k].className = bad || fe ? 'bad' : flagged ? 'flag' : '';
        if (bad || fe) inputs[k].setAttribute('aria-invalid', 'true'); else inputs[k].removeAttribute('aria-invalid');
        var old = lab.querySelector('.pruef');
        if (old) old.remove();
        var oldE = cellOf[k].querySelector('.ferr');
        if (oldE) oldE.remove();
        if (fe) { var ep = el('div', fe, { class: 'ferr', role: 'alert' }); cellOf[k].appendChild(ep); }
        if (flagged) { var sp = el('span', ' ' + TXT.review); sp.className = 'pruef'; lab.appendChild(sp); }
      });
      if (noteInput.value !== v.note) noteInput.value = v.note;
      plaus.textContent = ''; plaus.style.display = 'none';
      mockBox.style.display = s.mock ? 'block' : 'none';
      srvOk.style.display = s.needConfirm ? '' : 'none';
      if (s.phase === 'queued' || s.phase === 'saved') ctx.lsSet(LS_SHOT_BODY, JSON.stringify({ weekStart: weekStart, data: c.snapshot() }));
      if (v.gate.reason === 'empty') {
        plaus.style.display = 'block';
        plaus.textContent = 'Bitte mindestens ein Gewicht oder einen anderen Wert eintragen, ein leeres Paket wird nicht gespeichert.';
      } else if (v.gate.hard.length) {
        plaus.style.display = 'block';
        plaus.textContent = 'Wert außerhalb ' + HARD_KG[0] + '–' + HARD_KG[1] + ' kg wird nicht angenommen. Bitte korrigieren.';
      } else if (v.gate.ask.length) {
        var a = v.gate.ask[0];
        plaus.style.display = 'block';
        plaus.append('Ein Wert (' + fmt(a.x, 1) + ' kg) weicht mehr als 1,5 kg von der vorherigen Wägung ab. Stimmt das? ');
        var ok = el('button', TXT.confirmPlaus, { id: 'shot-plaus-ok', type: 'button' });
        ok.addEventListener('click', function () { c.confirmPlaus(a.i, a.x); c.save(); }); // D126: confirming the outlier saves immediately (one tap less), op carries confirm:true
        plaus.appendChild(ok);
      } else if (v.gate.reason === 'marked') {
        plaus.style.display = 'block';
        plaus.textContent = 'Bitte markierte Felder prüfen oder mit „' + TXT.apply + '“ bestätigen, vorher kein Speichern.';
      } else if (v.gate.reason === 'invalid') {
        plaus.style.display = 'block';
        plaus.textContent = 'Speichern nicht möglich: ' + (v.gate.errors && v.gate.errors.length ? v.gate.errors.join(' ') : 'Ein Feld enthält keine gültige Zahl.');
      }
      save.disabled = !v.gate.enabled || s.needConfirm;
      chip.textContent = s.phase === 'saved' ? 'gespeichert' : s.phase === 'queued' ? 'in der Warteschlange' : s.phase === 'rejected' ? 'abgelehnt, bitte korrigieren' : s.dirty ? 'ungespeichert' : 'nichts geändert';
    }
    render();

    // prefill from the stored package of this week (cache first, then server); a save is a full replace, so the form must start from it
    try {
      var cached = ctx.lsGet(LS_SHOT_BODY);
      var cj = cached ? JSON.parse(cached) : null;
      if (cj && cj.weekStart === weekStart && cj.data) c.loadState(cj.data);
    } catch { /* corrupt cache: ignore */ }
    Promise.resolve().then(function () { return ctx.call('api_bodyState', weekStart); }).then(function (/** @type {any} */ env) {
      if (env && env.ok && env.data && c.view().state.phase !== 'queued') {
        ctx.lsSet(LS_SHOT_BODY, JSON.stringify({ weekStart: weekStart, data: env.data }));
        c.loadState(env.data);
      }
    }, function () { /* offline: cached values stay */ });
    var refreshed = false; // after a saved import the weekly form must show the merged package
    if (typeof setInterval === 'function') setInterval(function () {
      var ph = c.poll();
      if (ph !== 'saved') { refreshed = false; return; }
      if (refreshed) return;
      refreshed = true;
      Promise.resolve(ctx.call('api_bodyState', weekStart)).then(function (/** @type {any} */ env) { if (env && env.ok && env.data) { ctx.lsSet(LS_SHOT_BODY, JSON.stringify({ weekStart: weekStart, data: env.data })); c.loadState(env.data); } }, function () { /* offline */ });
    }, 2000);
  }

  return {
    init: init, createController: createController,
    downscaleSize: downscaleSize, parseNum: parseNum, parseIntLoose: parseIntLoose, weekStartOf: weekStartOf, dayIso: dayIso, mapResult: mapResult,
    buildReview: buildReview, buildImportOps: buildImportOps, importGate: importGate, mergeSourceIds: mergeSourceIds, RANGE: RANGE, DAY_OF: DAY_OF, MEASURE_OF: MEASURE_OF,
    fieldErrors: fieldErrors, plausibility: plausibility, markedKeys: markedKeys, saveState: saveState, buildPayload: buildPayload, summaryText: summaryText,
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcShot;
