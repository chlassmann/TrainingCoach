// @ts-check
/**
 * MIG-34 Körper screenshot import (D32, D33, FL-05, X25). Global TcShot with init(ctx) (contract: see WORKSTREAMS.md / Index.html).
 * Mounts a self-contained weekly-package section in ctx.root: "Screenshot hinzufügen" -> client downscale (1568 px long edge, JPEG)
 * -> api_shotSubmit -> poll api_shotResult -> prefill with per-field confidence -> "Bitte prüfen" marks -> "Paket speichern".
 * NOTHING is written before the user confirms: the only write is ONE queue op `body_week` created by save().
 * Pure logic (exported on TcShot for Node tests) is separated from the DOM layer; extracted and user text is rendered via textContent only.
 * Payload of the op: see buildPayload().
 */
/**
 * @typedef {{queue:{enqueue:(type:string,payload:any)=>any, peek?:()=>any[], rejected?:()=>any[]}, kick:()=>any, $:(id:string)=>any, banner:(id:string,text:string,sticky?:boolean)=>void,
 *   lsGet:(k:string)=>string|null, lsSet:(k:string,v:string)=>void, isoToday:()=>string, call:(fn:string,...args:any[])=>Promise<any>,
 *   bootstrap:()=>any, root:any, validateBody?:(p:any)=>{errors:string[]}}} Ctx
 * @typedef {{value:string, conf:number}} Prefill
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
  var FIELD_OF = /** @type {Record<string,string>} */ ({ waist_cm: 'waist', arm_cm: 'arm', thigh_cm: 'thigh', kcal: 'kcal', protein_g: 'protein' });
  var TXT = {
    reading: 'Screenshot wird gelesen …',
    fail: 'Screenshot konnte nicht gelesen werden, bitte manuell eintragen',
    slow: 'Die Erkennung dauert länger als erwartet. Bitte die Werte von Hand eintragen.',
    review: 'Bitte prüfen',
    confirmPlaus: 'Ja, stimmt',
    apply: 'Übernehmen',
    save: 'Paket speichern',
    add: 'Screenshot hinzufügen',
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

  /** Friday on or before the ISO date (training week Fr-Do). @param {string} iso @returns {string} */
  function weekStartOf(iso) {
    var p = iso.split('-');
    var t = Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    var dow = new Date(t).getUTCDay(); // 0 So .. 5 Fr
    var back = (dow + 2) % 7;
    return new Date(t - back * 86400000).toISOString().slice(0, 10);
  }
  /** @param {string} weekStart @param {number} i @returns {string} */
  function dayIso(weekStart, i) {
    var p = weekStart.split('-');
    return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) + i * 86400000).toISOString().slice(0, 10);
  }
  /** @param {string} iso @returns {string} TT.MM. */
  function ddmm(iso) { return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.'; }

  /**
   * AG-09 result -> prefill map {fieldKey: {value:'68,4', conf}}. Weights go to the day matching `date` in the week; a weight without a readable date
   * (or outside the week) fills the first free day with confidence capped below confMin so it is always marked. Per field the highest confidence wins.
   * lb -> kg and in -> cm are converted here (the model only reports units, 04 AG-09). Null/zero-confidence values are skipped.
   * @param {any} result @param {string} weekStart @param {number} confMin
   * @returns {{fields:Record<string,Prefill>, mock:boolean, sourceApp:string, notes:string[]}}
   */
  function mapResult(result, weekStart, confMin) {
    /** @type {Record<string,Prefill>} */
    var out = {};
    var vals = result && Array.isArray(result.values) ? result.values : [];
    /** @type {any[]} */ var undated = [];
    /** @param {string} key @param {string} value @param {number} conf */
    function put(key, value, conf) { if (!out[key] || out[key].conf < conf) out[key] = { value: value, conf: conf }; }
    vals.forEach(function (/** @type {any} */ v) {
      var x = typeof v.value === 'number' && isFinite(v.value) ? v.value : null;
      var conf = typeof v.confidence === 'number' ? Math.max(0, Math.min(1, v.confidence)) : 0;
      if (x === null || conf <= 0) return;
      var unit = String(v.unit || '').toLowerCase();
      if (v.field === 'weight') {
        if (unit === 'lb' || unit === 'lbs' || (!unit && result.unit_weight === 'lb')) x = Math.round(x * LB_TO_KG * 10) / 10;
        var idx = -1;
        for (var i = 0; i < 7; i++) if (v.date === dayIso(weekStart, i)) idx = i;
        if (idx >= 0) put('w' + idx, fmt(x, 1), conf);
        else if (v.date) return; // dated outside the chosen week: never placed on another day (04 AG-09 E3); the server drops these with a note
        else undated.push({ x: x, conf: conf });
      } else if (v.field === 'kcal' || v.field === 'protein_g') {
        put(FIELD_OF[v.field], String(Math.round(x)), conf);
      } else if (FIELD_OF[v.field]) {
        if (unit === 'in' || unit === 'inch') x = Math.round(x * IN_TO_CM * 10) / 10;
        put(FIELD_OF[v.field], fmt(x, 1), conf);
      }
    });
    undated.forEach(function (u) {
      for (var i = 0; i < 7; i++) if (!out['w' + i]) { out['w' + i] = { value: fmt(u.x, 1), conf: Math.min(u.conf, confMin / 2) }; return; }
    });
    return { fields: out, mock: !!(result && result.mock === true), sourceApp: result && result.source_app ? String(result.source_app) : '', notes: result && Array.isArray(result.notes) ? result.notes.map(String) : [] };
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
   * @param {{dirty:boolean, weights:string[], others:Record<string,string>, prev:number|null, confirmed:Record<string,boolean>, marked:string[], photo?:boolean, errors?:string[]}} s
   * @returns {{enabled:boolean, reason:''|'clean'|'empty'|'hard'|'plausibility'|'marked'|'invalid', hard:number[], ask:Array<{i:number,x:number}>, errors:string[]}}
   */
  function saveState(s) {
    var p = plausibility(s.weights, s.prev, s.confirmed);
    var errs = s.errors || [];
    var invalid = errs.length > 0 || Object.keys(s.others).some(function (k) {
      var t = String(s.others[k]).trim();
      return t !== '' && (k === 'kcal' || k === 'protein' ? parseIntLoose(t) === null : parseNum(t) === null);
    });
    var hasValue = !!s.photo || s.weights.some(function (t) { return String(t).trim() !== ''; }) || Object.keys(s.others).some(function (k) { return String(s.others[k]).trim() !== ''; });
    /** @type {'clean'|'empty'|'hard'|'plausibility'|'marked'|'invalid'|''} */
    var reason = !s.dirty ? 'clean' : !hasValue ? 'empty' : p.hard.length ? 'hard' : invalid ? 'invalid' : p.ask.length ? 'plausibility' : s.marked.length ? 'marked' : '';
    return { enabled: reason === '', reason: reason, hard: p.hard, ask: p.ask, errors: errs };
  }

  /**
   * body_week op payload (05 FN-08): weights = 7 values Fr..Do, number or null (same shape as ScreensCore.validateBodyWeek), waist/arm/thigh numbers or null,
   * kcalAvg/proteinAvg integers or null, photo bool, source 'manual'|'screenshot', confirm:true when the user confirmed an outlier ("Ja, stimmt").
   * @param {{weekStart:string, weights:string[], others:Record<string,string>, photo:boolean, source:'manual'|'screenshot', confirmedPlaus:boolean, note?:string, sourceFileId?:string}} s
   */
  function buildPayload(s) {
    /** @type {Array<number|null>} */ var weights = [];
    for (var i = 0; i < 7; i++) weights.push(parseNum(s.weights[i] == null ? '' : s.weights[i]));
    var o = s.others;
    /** @type {any} */
    var p = { weekStart: s.weekStart, weights: weights, waist: parseNum(o.waist), arm: parseNum(o.arm), thigh: parseNum(o.thigh),
      kcalAvg: parseIntLoose(o.kcal), proteinAvg: parseIntLoose(o.protein), photo: !!s.photo, source: s.source };
    if (s.source === 'screenshot' && s.sourceFileId) p.sourceFileId = s.sourceFileId; // 'drive:<id>[,<id>]' from the job result (MIG-46 retention reads it)
    if (s.note) p.note = s.note;
    if (s.confirmedPlaus) p.confirm = true;
    return p;
  }

  /** @param {number} n marked count @param {number} total @param {string} app @returns {string} */
  function summaryText(n, total, app) {
    return 'Aus Screenshot erkannt' + (app ? ' (' + app + ')' : '') + ': ' + total + ' ' + (total === 1 ? 'Wert' : 'Werte') + ' vorausgefüllt, ' + n + ' mit niedriger Sicherheit markiert. Bitte prüfen, ändern oder übernehmen. Gespeichert wird erst mit „' + TXT.save + '“.';
  }

  // ---------- controller (no DOM; deps injected, Node-testable) ----------

  /**
   * @param {{call:(fn:string,...args:any[])=>Promise<any>, enqueue:(type:string,payload:any)=>any, kick?:()=>any, kickJobs?:()=>void, newId:()=>string,
   *   weekStart:string, prevWeighIn:number|null, confMin:number, pollMs?:number, maxPolls?:number, sleep?:(ms:number)=>Promise<void>, onChange?:()=>void,
   *   pendingIds?:()=>string[], rejected?:()=>any[], validate?:(p:any)=>{errors:string[]}}} d  validate = the shared body check (checkBody), called with the parsed payload
   */
  function createController(d) {
    var pollMs = d.pollMs === undefined ? 2000 : d.pollMs;
    var maxPolls = d.maxPolls || 100; // 100 x 2 s: job deadline 2 min + claim wait
    var sleep = d.sleep || function (/** @type {number} */ ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    /** @type {Record<string,string>} */ var f = {};
    KEYS.forEach(function (k) { f[k] = ''; });
    /** @type {Record<string,number>} */ var conf = {};
    /** @type {Record<string,boolean>} */ var cleared = {};
    /** @type {Record<string,boolean>} */ var touched = {};
    /** @type {Record<string,boolean>} */ var confirmed = {};
    var prev = d.prevWeighIn;
    var note = '';
    var st = { phase: /** @type {'idle'|'reading'|'prefilled'|'error'|'queued'|'rejected'|'saved'} */ ('idle'), msg: '', source: /** @type {'manual'|'screenshot'} */ ('manual'), photo: false,
      dirty: false, usedPlaus: false, applied: false, sourceApp: '', total: 0, skipped: 0, mock: false, opId: '', needConfirm: false, sourceFileId: '' };
    function changed() { if (d.onChange) d.onChange(); }
    function weights() { return KEYS.slice(0, 7).map(function (k) { return f[k]; }); }
    function others() { return { waist: f.waist, arm: f.arm, thigh: f.thigh, kcal: f.kcal, protein: f.protein }; }
    function marked() { return markedKeys(conf, cleared, d.confMin); }
    /** @returns {string[]} hard errors of the shared body check on the parsed values (kcal "3.050" is 3050 here, so it is checked after parsing, not as typed) */
    function hardErrors() {
      if (!d.validate) return [];
      try {
        var p = buildPayload({ weekStart: d.weekStart, weights: weights(), others: others(), photo: st.photo, source: st.source, confirmedPlaus: false });
        var r = d.validate({ weights: p.weights, waist: p.waist, arm: p.arm, thigh: p.thigh, kcal: p.kcalAvg, protein: p.proteinAvg });
        return r && Array.isArray(r.errors) ? r.errors : [];
      } catch { return []; }
    }
    function gate() { return saveState({ dirty: st.dirty, weights: weights(), others: others(), prev: prev, confirmed: confirmed, marked: marked(), photo: st.photo, errors: hardErrors() }); }

    /** @param {any[]} files [{name,mime,dataB64,w,h}] already downscaled @param {'body'|'nutrition'|'auto'} kind */
    async function submitFiles(files, kind) {
      st.phase = 'reading'; st.msg = TXT.reading; changed();
      try {
        var id = d.newId();
        var sub = await d.call('api_uploadScreenshot', id, { files: files, context: { weekStart: d.weekStart, kind: kind } });
        if (!sub || !sub.ok) return unavailable(sub) || fail(sub && sub.err && sub.err.msg);
        var jobId = sub.data && sub.data.jobId ? sub.data.jobId : id;
        if (d.kickJobs) d.kickJobs(); // fire-and-forget api_processJobs: the extraction runs outside the upload call (the 5-min trigger is the safety net)
        for (var n = 0; n < maxPolls; n++) {
          var r = await d.call('api_getJob', jobId);
          if (!r || !r.ok) return unavailable(r) || fail(r && r.err && r.err.msg);
          var job = r.data && r.data.job;
          var s = job && job.status;
          if (s === 'done') { st.sourceFileId = job.result && typeof job.result.sourceFileId === 'string' ? job.result.sourceFileId : ''; return prefill(job.result); }
          if (s === 'failed' || s === 'cancelled') return fail();
          await sleep(pollMs);
        }
        st.phase = 'error'; st.msg = TXT.slow; changed(); return;
      } catch { return fail(); }
    }
    /** NOT_AVAILABLE: show the server's German text as is, the manual form stays usable. @param {any} env @returns {boolean} */
    function unavailable(env) {
      if (!env || !env.err || env.err.code !== 'NOT_AVAILABLE') return false;
      st.phase = 'error'; st.msg = env.err.msg || 'Die Screenshot-Erkennung ist noch nicht aktiv. Bitte die Werte von Hand eintragen.'; changed();
      return true;
    }
    /** @param {string=} msg */
    function fail(msg) { st.phase = 'error'; st.msg = msg ? TXT.fail + ' (' + msg + ')' : TXT.fail; changed(); }
    /** @param {any} result */
    function prefill(result) {
      var m = mapResult(result, d.weekStart, d.confMin);
      var total = 0, skipped = 0;
      Object.keys(m.fields).forEach(function (k) {
        if (touched[k]) { skipped++; return; } // never overwrite what the user typed by hand
        f[k] = m.fields[k].value; conf[k] = m.fields[k].conf; delete cleared[k]; total++;
      });
      if (total === 0) { st.phase = 'error'; st.msg = result && typeof result.fallback_msg === 'string' && result.fallback_msg ? result.fallback_msg : 'Im Screenshot wurden keine passenden Werte erkannt, bitte manuell eintragen.'; changed(); return; }
      st.phase = 'prefilled'; st.source = 'screenshot'; st.dirty = true; st.applied = false; st.total = total; st.skipped = skipped; st.sourceApp = m.sourceApp; st.mock = m.mock;
      st.msg = (m.mock ? 'Testdaten: Beispielwerte, keine echte Erkennung. ' : '') + summaryText(marked().length, total, m.sourceApp);
      changed();
    }
    /** User edit: clears the mark of that field (D32 UI), drops the outlier confirmations of weights. @param {string} key @param {string} v */
    function setField(key, v) {
      if (KEYS.indexOf(key) < 0) return;
      f[key] = v; touched[key] = true; cleared[key] = true; st.dirty = true; if (st.phase === 'saved' || st.phase === 'queued') st.phase = 'idle'; changed();
    }
    function togglePhoto() { st.photo = !st.photo; st.dirty = true; changed(); }
    /** "Übernehmen": confirms all prefilled values and clears the marks. Saving still needs save(). */
    function applyAll() { Object.keys(conf).forEach(function (k) { cleared[k] = true; }); st.applied = true; st.msg = 'Werte übernommen. Prüfe sie noch einmal und speichere das Paket.'; changed(); }
    /** "Ja, stimmt" for ONE weight value. @param {number} i @param {number} x */
    function confirmPlaus(i, x) { confirmed[i + ':' + x] = true; st.usedPlaus = true; changed(); }
    /** The only write: one body_week op. Refuses while the gate is closed or a server confirmation is open. @returns {any|null} the op or null */
    function save() {
      var g = gate();
      if (!g.enabled || st.needConfirm) return null;
      var op = d.enqueue('body_week', buildPayload({ weekStart: d.weekStart, weights: weights(), others: others(), photo: st.photo, source: st.source, confirmedPlaus: st.usedPlaus, note: note, sourceFileId: st.sourceFileId }));
      st.opId = op && op.opId ? String(op.opId) : '';
      st.phase = 'queued'; st.dirty = false; st.msg = 'In der Warteschlange, noch nicht vom Server bestätigt.'; st.usedPlaus = false;
      conf = {}; cleared = {}; changed();
      var k = d.kick ? d.kick() : null;
      if (k && typeof k.then === 'function') k.then(function () { poll(); }, function () { /* offline: stays queued */ });
      return op;
    }
    /**
     * Resolves the queued op: rejected -> reopen the form with the entered values and the server message; gone from the queue and not rejected -> acked.
     * Only then is the package "gespeichert". Call after a flush and on a timer. @returns {string} phase
     */
    function poll() {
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
    /** "Ja, stimmt" after a confirmable server rejection: the next save carries confirm:true. */
    function confirmServer() { st.needConfirm = false; st.usedPlaus = true; st.msg = 'Bestätigt. Speichere das Paket erneut.'; changed(); }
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
        st.photo = cur.photo === true; note = cur.note ? String(cur.note) : '';
      }
      changed();
    }
    /** Local copy of the package in api_bodyState shape (offline cache after queueing/saving, so a reload does not prefill the old package). */
    function snapshot() {
      var o = others();
      var ws = weights().map(function (t) { return parseNum(t); });
      return { current: { weights: ws, waist: parseNum(o.waist), arm: parseNum(o.arm), thigh: parseNum(o.thigh), kcal: parseIntLoose(o.kcal), protein: parseIntLoose(o.protein), photo: st.photo, note: note }, prevWeighIn: prev };
    }
    /** @returns {{state:any, fields:Record<string,string>, marked:string[], gate:ReturnType<typeof saveState>}} */
    function view() { return { state: st, fields: f, marked: marked(), gate: gate() }; }
    return { submitFiles: submitFiles, setField: setField, togglePhoto: togglePhoto, applyAll: applyAll, confirmPlaus: confirmPlaus, save: save, poll: poll, confirmServer: confirmServer, loadState: loadState, snapshot: snapshot, view: view };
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
      weekStart: weekStart, prevWeighIn: prev, confMin: confMin, onChange: function () { render(); }, validate: typeof ctx.validateBody === 'function' ? ctx.validateBody : undefined,
      pendingIds: function () { return ctx.queue.peek ? ctx.queue.peek().map(function (/** @type {any} */ o) { return o.opId; }) : []; },
      rejected: function () { return ctx.queue.rejected ? ctx.queue.rejected() : []; },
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
    var grid = el('div', undefined, { id: 'shot-grid', class: 'shot-grid' });
    var plaus = el('div', undefined, { id: 'shot-plaus', role: 'alert', class: 'shot-warn' });
    var save = el('button', TXT.save, { id: 'shot-save', type: 'button', class: 'primary' });
    var chip = el('span', '', { id: 'shot-state', class: 'shot-chip' });
    var msg = el('div', '', { id: 'shot-msg' });
    var mockBox = el('div', 'Testdaten: Diese Werte sind Beispiele, keine echte Erkennung. Nicht als eigene Werte speichern.', { id: 'shot-mock', role: 'alert', class: 'shot-warn' });
    mockBox.style.display = 'none';
    var srvOk = el('button', TXT.confirmPlaus, { id: 'shot-srv-ok', type: 'button' });
    srvOk.addEventListener('click', function () { c.confirmServer(); });
    wrap.append(head, chip, mockBox, el('p', 'Leere Tage sind erlaubt. Gespeichert wird erst mit „' + TXT.save + '“.', { class: 'shot-sub' }), btn, file, box, srvOk, apply, grid, plaus, save, msg);
    root.appendChild(wrap);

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
    var photoLab = el('label'); var photo = el('input', undefined, { type: 'checkbox', id: 'shot-photo' });
    photo.addEventListener('change', function () { c.togglePhoto(); });
    photoLab.append(photo, ' Foto gemacht (monatlich)'); wrap.insertBefore(photoLab, plaus);
    btn.addEventListener('click', function () { file.click(); });
    apply.addEventListener('click', function () { c.applyAll(); });
    save.addEventListener('click', function () { c.save(); });
    file.addEventListener('change', async function () {
      var list = Array.prototype.slice.call(file.files || [], 0, 3);
      file.value = '';
      if (!list.length) return;
      try {
        var out = [];
        var budget = Math.floor(1500000 / list.length);
        for (var i = 0; i < list.length; i++) out.push(await downscaleFile(list[i], budget));
        await c.submitFiles(out, 'auto');
      } catch { box.textContent = TXT.fail; }
    });

    function render() {
      var v = c.view();
      var s = v.state;
      box.textContent = s.msg || '';
      box.style.display = s.msg ? '' : 'none';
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
        ok.addEventListener('click', function () { c.confirmPlaus(a.i, a.x); });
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
      photo.checked = s.photo;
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
    if (typeof setInterval === 'function') setInterval(function () { c.poll(); }, 2000);
  }

  return {
    init: init, createController: createController,
    downscaleSize: downscaleSize, parseNum: parseNum, parseIntLoose: parseIntLoose, weekStartOf: weekStartOf, dayIso: dayIso, mapResult: mapResult,
    fieldErrors: fieldErrors, plausibility: plausibility, markedKeys: markedKeys, saveState: saveState, buildPayload: buildPayload, summaryText: summaryText,
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcShot;
