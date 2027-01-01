// @ts-check
/**
 * MIG-31 TcRunner (SCR-04, D15-D19): phone-first set runner. Owned by one workstream (see WORKSTREAMS.md).
 * Contract: global TcRunner.init(ctx); ctx = { queue, kick(), $(id), banner(id,text), lsGet, lsSet, isoToday(), call(fnName, ...args), bootstrap(), root, canStart() -> {ok,msg},
 * optional: safetyState() -> {date?, modifier:{noTopSetIncrease,dropSetPerExercise}, noProgression, painMode} (Prinzip 7), checkText(text) -> {blocked, lines} (red-flag keywords in free text) }.
 * Entry points: init(ctx) (auto-resumes a persisted session), start(opts) (opts: {gymId?, timeBudgetMin?, plan?}), isActive().
 *
 * Everything with logic is pure (state in, state/ops out) and exported as TcRunner.logic for tests/client_runner.js. DOM code is only
 * mount + one delegated click/input listener. All writes: deps.enqueue(type, payload) -> ctx.queue.enqueue, then ctx.kick().
 *
 * Plan shape expected in bootstrap().session (bootstrap returns `session: null` until the plan generator exists; then the runner
 * starts as an ad-hoc session with "+ Übung" only):
 * @typedef {{role?:'top'|'backoff'|'work', weightKg?:number|null, reps?:number}} PlanSet
 * @typedef {{exerciseId:string, name:string, slotId?:string, gymBound?:boolean, newDevice?:boolean, plateStep?:number, repRange?:{min:number,max:number}|null, targetRir?:{min:number,max:number}|null}} PlanPart
 * @typedef {{solo?:boolean, parts?:Array<{weightKg?:number|null, reps?:number}>}} PlanRound
 * @typedef {{kind?:'single'|'superset', exerciseId?:string, name?:string, tab?:string, slotId?:string, gymBound?:boolean, newDevice?:boolean,
 *   assisted?:boolean, plateStep?:number, restSec?:number, repRange?:{min:number,max:number}, targetRir?:{min:number,max:number},
 *   region?:'upper'|'lower', topSet?:boolean, backoffRepRange?:{min:number,max:number}, note?:string, cue?:string, unit?:string, sets?:PlanSet[], parts?:PlanPart[], rounds?:PlanRound[]}} PlanExercise
 * @typedef {{sessionType?:string, unitType?:string, gymId?:string, blockWeek?:number|string, planItemId?:string, learningSnapshotId?:string, learningVerified?:boolean, learningStale?:boolean, learningReason?:string, learningSnapshotUnverified?:boolean, learningScopeMismatch?:boolean, timeBudgetMin?:number, date?:string, exercises?:PlanExercise[]}} Plan
 *
 * @typedef {{weightRaw:string, reps:number, rir:number|null, opId:string, tgtKg?:string}} Cell
 * @typedef {{no:number, role:string, status:'pending'|'done'|'skipped'|'deleted', unplanned:boolean, solo:boolean, soloPart?:number, editing:boolean, corrected:boolean, cells:Cell[]}} Row
 * @typedef {{exerciseId:string, name:string, slotId:string, gymBound:boolean, newDevice:boolean, plateStep:number, equipmentId?:string, substitutionOf?:string, substitutionReason?:string, cue?:string, repRange?:{min:number,max:number}|null, targetRir?:{min:number,max:number}|null}} Part
 * @typedef {{kind:'single'|'superset', order?:number, name:string, tab:string, parts:Part[], unplanned:boolean, unmapped:boolean, weekRepeat?:boolean, assisted:boolean, region:string,
 *   restSec:number, repRange:{min:number,max:number}|null, targetRir:{min:number,max:number}|null, topSet:boolean, backoffRepRange?:{min:number,max:number}|null, note:string, cue?:string, unit:string,
 *   src:string, group:string, knownDevice:boolean, backoff:{weight:number, hint:string, next?:string}|null, rows:Row[],
 *   loadCheck?:LoadCheckBanner|null, loadChanges?:number, prefilled?:{rowNo:number, part:number, was:string}|null}} Exercise
 * @typedef {{rowNo:number, part:number, suggest:number, direction:'up'|'down'|null, fromKg:number, rir:number, targetRir:{min:number,max:number}, remaining:number[], reason?:string, repRange?:{min:number,max:number}|null, exerciseName?:string, why?:string, whyBusy?:boolean}} LoadCheckBanner
 * @typedef {{v:number, sessionId:string, date:string, gymId:string, sessionType:string, blockWeek:number|string, planItemId:string, planSnapshotId:string, planContent:any,
 *   planOverride?:boolean, planOverrideReason?:string, planRevisionCode?:string, timeBudgetMin:number, startedAt:number, exercises:Exercise[], cur:number, timerEnd:number, closed:boolean, paused?:{at:number}|null,
 *   finish:{shown:boolean, sent:boolean, min:number|null, rpe:number|null, context:any, aborted?:boolean, reopened?:boolean}}} State
 * @typedef {{enqueue:(type:string, payload:any)=>{opId:string}, now:()=>number, random:()=>number,
 *   rules:{parseWeight?:Function, nextLoad?:Function, topSetBackoff?:Function, loadCheck?:Function}, params:Record<string,number>, boot:any,
 *   safety?:{code?:string, modifier?:{noTopSetIncrease?:boolean, dropSetPerExercise?:boolean}, noProgression?:boolean, painMode?:any, blocked?:boolean, branch?:string}|null}} Deps
 */
var TcRunner = (function () {
  'use strict';
  var STATE_KEY = 'tc.runner.v1';
  var CLOSED_KEY = 'tc.runner.closed.v1'; // last finished/aborted session id: a server snapshot of it is never restored
  var BOOT_KEY = 'tc.bootstrap.v2';
  var GYM_KEY = 'tc.runner.gym.v1';
  var GYM_KEY_LEGACY = 'tc.runner.gym'; // pre-v1 key: migrated on first read (see lsGetMigrated)
  /** Reads a versioned key, falling back to the legacy unversioned key and migrating the value (copied to the new key, legacy cleared). @param {any} ctx @param {string} key @param {string} legacyKey @returns {string|null} */
  function lsGetMigrated(ctx, key, legacyKey) {
    var v = ctx.lsGet(key);
    if (v) return v;
    var old = ctx.lsGet(legacyKey);
    if (old) { try { ctx.lsSet(key, old); ctx.lsSet(legacyKey, ''); } catch { /* ignore */ } return old; }
    return v;
  }
  /** @param {string} id @returns {string} readable gym name ("GYM_sheraton" -> "Sheraton"): the chips of step 1 and the plan panel say the same */
  function gymLabel(id) { var s = String(id || '').replace(/^GYM[_-]/i, ''); return s ? s.charAt(0).toUpperCase() + s.slice(1) : String(id || ''); }
  var GYM_RE = /^[A-Za-z0-9_\-:.]{1,64}$/; // the one gym-id pattern (exported; TcFlow uses it)
  var DEFAULT_REST_SEC = 90;
  var DEFAULT_REPS = 10;
  var DEFAULT_PLATE_STEP = 2.5;
  var SESSION_TYPES = ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'FBPush', 'FBPull', 'Lower', 'Gaps', 'Other'];
  var AssessBuffer = /** @type {any} */ (globalThis).TcAssessBuffer || (typeof require === 'function' ? require('./assess_buffer.js') : null);

  /** @param {any} t @returns {string} */
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return /** @type {Record<string,string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  /** German decimal comma, max 2 decimals. ONE implementation: rules/format.js (Rules.fmtNum in the bundle, require fallback in Node tests). @param {number} n @returns {string} */
  function fmtNum(n) {
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/format.js');
    return (R.fmtNum || require('../rules/format.js').fmtNum)(n);
  }
  /** @param {()=>number} random @param {number} n @returns {string} */
  function rid(random, n) { var s = ''; var a = 'abcdefghijklmnopqrstuvwxyz0123456789'; for (var i = 0; i < n; i++) s += a.charAt(Math.floor(random() * a.length)); return s; }

  // ---------- plan -> state ----------

  /** @param {any} boot @param {string} exId @param {string} gymId @returns {any[]} last-load rows of this exercise at this gym */
  function lastRows(boot, exId, gymId) {
    var l = boot && boot.last && boot.last[exId];
    if (!l) return [];
    if (l[gymId]) return l[gymId];
    // gym-id spelling may differ in case between Gyms tab / Sessions / free input ('gym100' vs 'GYM_gym100'): fall back to a case-insensitive key match
    var g = String(gymId || '').toLowerCase();
    var k = Object.keys(l).find(function (key) { return key.toLowerCase() === g; });
    return k ? (l[k] || []) : [];
  }
  /** TcPicker (deviceLabel) when loaded, else the module (tests); the label rule lives in ONE place (picker.js). */
  function pickerRef() { var g = /** @type {any} */ (globalThis); return g.TcPicker || require('./picker.js'); }

  /**
   * E-9 Wave 2 (D137/D138/D142): the device of this exercise at this gym when the link is confirmed `shared` — read from
   * boot.deviceCtx (api_deviceContext: links + exerciseDevices + catalog + deviceLast). Null when the exercise has no
   * device, no link at this gym, or the link is `own` (never inferred). @param {any} boot @param {string} exId @param {string} gymId
   * @returns {{equipmentId:string, label:string, otherSharedGyms:string[], last:any}|null}
   */
  function sharedDeviceAt(boot, exId, gymId) {
    var dc = boot && boot.deviceCtx;
    if (!dc || !exId || !gymId) return null;
    var eq = String((dc.exerciseDevices || {})[exId] || '');
    if (!eq) return null;
    /** @type {any|null} */ var mine = null;
    /** @type {string[]} */ var others = [];
    (dc.links || []).forEach(function (/** @type {any} */ l) {
      if (String(l.equipmentId || '') !== eq) return;
      if (String(l.gymId || '') === gymId) mine = l;
      else if (String(l.loadShare || '') === 'shared' && others.indexOf(String(l.gymId)) < 0) others.push(String(l.gymId));
    });
    if (!mine || String(mine.loadShare || '') !== 'shared') return null;
    var cat = (dc.catalog || []).filter(function (/** @type {any} */ c) { return String(c.equipmentId || '') === eq; })[0] || null;
    return { equipmentId: eq, label: pickerRef().deviceLabel(cat) || eq, otherSharedGyms: others, last: (dc.deviceLast || {})[exId] || null };
  }

  /**
   * Effective equipmentId for a part: an explicit runner selection (`part.equipmentId`, including '' for "kein Gerät") wins;
   * otherwise falls back to the gym/history mapping from `boot.deviceCtx`.
   * @param {any} boot @param {Part|null|undefined} part @param {boolean=} preferAtGym @returns {string}
   */
  function effectiveEquipmentId(boot, part, preferAtGym) {
    if (part && typeof part.equipmentId === 'string') return part.equipmentId;
    var dc = boot && boot.deviceCtx;
    var exId = part && part.exerciseId ? String(part.exerciseId) : '';
    if (!dc || !exId) return '';
    return preferAtGym
      ? String((dc.exerciseDevicesAtGym || {})[exId] || (dc.exerciseDevices || {})[exId] || '')
      : String((dc.exerciseDevices || {})[exId] || (dc.exerciseDevicesAtGym || {})[exId] || '');
  }

  /**
   * Gym-specific device name of an exercise ("gym80 3001 · 3001 Beinstrecker"): an explicit runner override wins, else the
   * device linked at the session gym (exerciseDevicesAtGym), else the device of the newest Sets row. '' when none.
   * @param {any} boot @param {string} exId @param {string=} overrideEqId @returns {string}
   */
  function deviceNameFor(boot, exId, overrideEqId) {
    var dc = boot && boot.deviceCtx;
    var eq = typeof overrideEqId === 'string'
      ? overrideEqId
      : (dc && exId ? String((dc.exerciseDevicesAtGym || {})[exId] || (dc.exerciseDevices || {})[exId] || '') : '');
    if (!eq) return '';
    var cat = dc && Array.isArray(dc.catalog) ? dc.catalog.filter(function (/** @type {any} */ c) { return String(c.equipmentId || '') === eq; })[0] || null : null;
    if (!cat) return typeof overrideEqId === 'string' ? eq : '';
    var label = pickerRef().deviceLabel(cat), model = String(cat.model || '').trim();
    return model && model !== label ? label + ' · ' + model : label;
  }

  /**
   * Explicitly set (or clear with '') the device used for one exercise part during this session.
   * Persists in session state `st` and feeds into `set_log.equipmentId` for all subsequent sets.
   * @param {State} st @param {number} exIdx @param {number} partIdx @param {string} equipmentId @returns {boolean}
   */
  function setPartDevice(st, exIdx, partIdx, equipmentId) {
    var ex = st && st.exercises && st.exercises[exIdx];
    var part = ex && ex.parts && ex.parts[partIdx];
    if (!part) return false;
    part.equipmentId = String(equipmentId == null ? '' : equipmentId).trim();
    return true;
  }

  /**
   * Split catalogue devices for the in-runner picker into "at current gym" (linked with present=yes) and "other catalogue devices",
   * filtered by free text `q` and optional manufacturer chip `man`. Pure helper.
   * @param {any} boot @param {string} gymId @param {string=} q @param {string=} man
   * @returns {{atGym:any[], other:any[], manufacturers:string[], linkedSet:Record<string,boolean>}}
   */
  function devOptionsFor(boot, gymId, q, man) {
    var dc = boot && boot.deviceCtx;
    var catalog = (dc && Array.isArray(dc.catalog)) ? dc.catalog : [];
    /** @type {Record<string,boolean>} */ var linkedSet = {};
    (dc && Array.isArray(dc.links) ? dc.links : []).forEach(function (/** @type {any} */ l) {
      if (String(l.gymId || '') === String(gymId || '') && String(l.present || 'yes').toLowerCase() !== 'no' && l.equipmentId) {
        linkedSet[String(l.equipmentId)] = true;
      }
    });
    var filtered = pickerRef().filterDevices(catalog, { q: q || '', manufacturer: man || '' });
    /** @type {any[]} */ var atGym = [];
    /** @type {any[]} */ var other = [];
    filtered.forEach(function (/** @type {any} */ d) {
      if (linkedSet[String(d.equipmentId || '')]) atGym.push(d); else other.push(d);
    });
    var sortByLabel = function (/** @type {any} */ a, /** @type {any} */ b) {
      return pickerRef().deviceLabel(a).localeCompare(pickerRef().deviceLabel(b), 'de');
    };
    atGym.sort(sortByLabel);
    other.sort(sortByLabel);
    var mans = (dc && Array.isArray(dc.manufacturers) && dc.manufacturers.length)
      ? dc.manufacturers.slice()
      : Array.from(new Set(catalog.map(function (/** @type {any} */ d) { return String(d.manufacturer || '').trim(); }).filter(Boolean))).sort();
    return { atGym: atGym, other: other, manufacturers: mans, linkedSet: linkedSet };
  }

  /**
   * Render the inner device list of the `devpick` sheet (updated in place on search typing so input focus stays intact).
   * @param {any} boot @param {State} st @param {number} exIdx @param {number} partIdx @param {string=} q @param {string=} man @returns {string}
   */
  function devListHtml(boot, st, exIdx, partIdx, q, man) {
    var ex = st && st.exercises && st.exercises[exIdx];
    var part = ex && ex.parts && ex.parts[partIdx];
    var curEq = effectiveEquipmentId(boot, part, true);
    var opts = devOptionsFor(boot, st ? st.gymId : '', q, man);
    var P = pickerRef();
    var optBtn = function (/** @type {any} */ d) {
      var id = String(d.equipmentId || '');
      var active = curEq === id;
      var lbl = P.deviceLabel(d);
      var model = String(d.model || '').trim();
      var mus = P.deviceMusclesText(d);
      return '<button type="button" class="sug devopt' + (active ? ' on' : '') + '" data-act="devpick" data-eq="' + esc(id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
        '<b>' + (active ? '✓ ' : '') + esc(lbl) + '</b>' + (model && model !== lbl ? ' · ' + esc(model) : '') +
        (mus ? '<br><span class="mu">' + esc(mus) + '</span>' : '') + '</button>';
    };
    var h = '<button type="button" class="sug devopt' + (!curEq ? ' on' : '') + '" data-act="devpick" data-eq="" aria-pressed="' + (!curEq ? 'true' : 'false') + '">' +
      '<b>' + (!curEq ? '✓ ' : '') + 'Kein bestimmtes Gerät</b></button>';
    if (opts.atGym.length) {
      h += '<div class="mu" style="margin:8px 0 4px;font-weight:700">In diesem Gym (' + opts.atGym.length + ')</div>' + opts.atGym.map(optBtn).join('');
    }
    if (opts.other.length) {
      var limit = 25;
      var shown = opts.other.slice(0, limit);
      h += '<div class="mu" style="margin:8px 0 4px;font-weight:700">Weitere Geräte im Katalog (' + opts.other.length + ')</div>' + shown.map(optBtn).join('');
      if (opts.other.length > limit) h += '<div class="mu" style="margin-top:4px">Weitere Treffer über die Suche eingrenzen.</div>';
    }
    if (!opts.atGym.length && !opts.other.length) h += '<div class="mu" style="margin:8px 0">Kein passendes Gerät gefunden.</div>';
    return h;
  }

  /**
   * E-9 Wave 2 hint (spec step 5): "Zuletzt (gym80 3001, auch Elz): 52,5 kg" — only when the exercise's device is linked
   * `shared` at the session gym AND in other shared gyms, and a last load on the device key is known. '' = no hint.
   * @param {any} boot @param {string} exId @param {string} gymId @returns {string}
   */
  function sharedDeviceHint(boot, exId, gymId) {
    var sd = sharedDeviceAt(boot, exId, gymId);
    if (!sd || !sd.otherSharedGyms.length || !sd.last || !sd.last.found || !Array.isArray(sd.last.rows) || !sd.last.rows.length) return '';
    /** @type {number|null} */ var kg = null;
    sd.last.rows.forEach(function (/** @type {any} */ r) { if (r && r.weightKg != null && (kg == null || r.weightKg > kg)) kg = r.weightKg; });
    var who = sd.otherSharedGyms.map(gymLabel).join(', ');
    if (kg != null) return 'Zuletzt (' + sd.label + ', auch ' + who + '): ' + fmtNum(kg) + ' kg';
    var raw = sd.last.rows.map(function (/** @type {any} */ r) { return r && r.weightRaw ? String(r.weightRaw) : ''; }).filter(Boolean)[0] || '';
    return raw ? 'Zuletzt (' + sd.label + ', auch ' + who + '): ' + raw + ' kg' : '';
  }
  /** @param {any[]} rows @returns {string} */
  function srcText(rows) {
    if (!rows.length) return '';
    return 'zuletzt: ' + rows.map(function (r) { return (r.Weight_Raw ? String(r.Weight_Raw) : (r.Weight_Kg != null ? fmtNum(r.Weight_Kg) : '–')) + ' × ' + r.Reps + (r.RIR != null && r.RIR !== '' ? ' @ RIR ' + r.RIR : ''); }).join(' · ');
  }
  /**
   * Prefill for set `i`: { kg, reps }. kg = plan weight, else RM-03 nextLoad over the last-load rows (top set: top rows only, D111; back-off: from the next top load via RM-04),
   * else the same set of last time ('' = nothing known). reps = nextLoad's rep target when a progression/hold was computed (D111), else null (caller uses the plan reps).
   * @param {PlanExercise|PlanPart} p @param {PlanSet|undefined} ps @param {number} i @param {any[]} last @param {Deps} deps @param {any} meta
   * @returns {{kg:string, reps:number|null}}
   */
  function prefillSet(p, ps, i, last, deps, meta) {
    var topCap = ps && ps.role === 'backoff' ? loadCap('top', 0, last, deps.safety) : null; // a held top set (Prinzip 7) holds its back-offs too
    var raw = prefillRaw(p, ps, i, last, deps, meta, topCap);
    var cap = loadCap(ps && ps.role, i, last, deps.safety);
    if (cap != null && raw.kg !== '') {
      var n = Number(String(raw.kg).replace(',', '.'));
      // a capped weight is a hold: the rep target is the hold target (top of the range), not the "restart at the bottom" of a progression
      if (Number.isFinite(n) && n > cap) return { kg: fmtNum(cap), reps: meta && meta.repRange && raw.reps != null ? meta.repRange.max : raw.reps };
    }
    return raw;
  }
  /**
   * Prinzip 7: noTopSetIncrease = a top set is never suggested above the last load; pain mode and C3 (one set less, load held) hold every set at the last load.
   * @param {string|undefined} role @param {number} i @param {any[]} last @param {Deps['safety']} sf @returns {number|null} max suggested kg, null = no cap
   */
  function loadCap(role, i, last, sf) {
    if (!sf || !last.length) return null;
    var m = sf.modifier || {};
    var all = !!sf.painMode || !!m.dropSetPerExercise;
    var top = !!m.noTopSetIncrease || !!sf.noProgression;
    var isTop = role === 'top';
    if (!(all || (top && isTop))) return null;
    var ref = isTop ? (last.filter(function (x) { return x.Role === 'top'; })[0] || last[0]) : last[Math.min(i, last.length - 1)];
    var kg = ref && ref.Weight_Kg;
    return typeof kg === 'number' && Number.isFinite(kg) ? kg : null;
  }
  /** @param {any[]} rows last-load rows @returns {any[]} rows as RM-03 LastSets */
  function asLastSets(rows) {
    return rows.map(function (x) { return { Weight_Kg: x.Weight_Kg == null ? null : x.Weight_Kg, Weight_Parse: x.Weight_Kg == null ? 'text' : (x.Weight_Kg < 0 ? 'negative' : 'ok'), Reps: Number(x.Reps), RIR: x.RIR === '' || x.RIR == null ? null : x.RIR, Role: x.Role, New_Device: !!x.New_Device, Deviation: !!x.Deviation, Feedback_Source: x.Feedback_Source || 'unknown' }; });
  }
  /**
   * @param {PlanExercise|PlanPart} _p @param {PlanSet|undefined} ps @param {number} i @param {any[]} last @param {Deps} deps @param {any} meta @param {number|null=} topCap
   * @returns {{kg:string, reps:number|null}}
   */
  function prefillRaw(_p, ps, i, last, deps, meta, topCap) {
    if (ps && ps.weightKg != null) return { kg: fmtNum(ps.weightKg), reps: null };
    if (!last.length) return { kg: '', reps: null };
    var nl = deps.rules.nextLoad;
    var role = ps && ps.role;
    if (nl && meta.repRange && meta.targetRir) {
      try {
        // D54/D78: the top set progresses on top-set rows only (history without Role: the first row, like loadCap); a back-off follows the NEXT top load
        var judged = last;
        if (meta.topSet) { var tops = last.filter(function (x) { return x.Role === 'top'; }); judged = tops.length ? tops : last.slice(0, 1); }
        var r = nl({ lastSets: asLastSets(judged), repRange: meta.repRange, targetRir: meta.targetRir, plateStep: meta.plateStep, flags: {} }, deps.params);
        if (meta.topSet && role === 'backoff') {
          var tb = deps.rules.topSetBackoff;
          var topW = r && r.weight != null ? r.weight : (typeof judged[0].Weight_Kg === 'number' ? judged[0].Weight_Kg : null);
          if (topW != null && topCap != null && topW > topCap) topW = topCap;
          if (tb && topW != null) {
            var bo = tb({ topSet: { weight: topW, reps: Math.max(meta.repRange.min, deps.params['top.reps.min'] || 0), rir: Math.max(1, meta.targetRir.min) /* neutral: no deviation flag for a planned back-off */ }, anchorCfg: { plateStep: meta.plateStep, region: meta.region || 'upper' } }, deps.params);
            return { kg: fmtNum(bo.backoff.weight), reps: null };
          }
        } else if (r && r.weight != null) return { kg: fmtNum(r.weight), reps: r.repTarget == null ? null : r.repTarget };
      } catch { /* fall through to last value */ }
    }
    var same = last[Math.min(i, last.length - 1)];
    return { kg: same && same.Weight_Kg != null ? fmtNum(same.Weight_Kg) : '', reps: null };
  }

  /** @param {PlanExercise} pe @param {string} gymId @param {Deps} deps @param {string} slotBase @param {number} idx @returns {Exercise} */
  function buildExercise(pe, gymId, deps, slotBase, idx) {
    /** @type {'single'|'superset'} */
    var kind = pe.kind === 'superset' || (pe.parts && pe.parts.length > 1) ? 'superset' : 'single';
    var plateStep = pe.plateStep || (pe.exerciseId && deps.boot && deps.boot.plateSteps && deps.boot.plateSteps[pe.exerciseId]) || DEFAULT_PLATE_STEP;
    var restSec = pe.restSec || deps.params['rest.default.sec'] || DEFAULT_REST_SEC;
    /** @type {Part[]} */
    var parts = kind === 'superset'
      ? (pe.parts || []).map(function (pp, k) {
        var nd = typeof pp.newDevice === 'boolean' ? pp.newDevice : (!!pp.gymBound && !lastRows(deps.boot, pp.exerciseId, gymId).length && !sharedDeviceAt(deps.boot, pp.exerciseId || '', gymId)); // E-9: shared link = no calibration at this gym
        return { exerciseId: pp.exerciseId || '', name: pp.name, slotId: pp.slotId || (slotBase + 'p' + (k + 1)), gymBound: !!pp.gymBound, newDevice: nd, plateStep: pp.plateStep || plateStep,
          repRange: pp.repRange || pe.repRange || null, targetRir: pp.targetRir || pe.targetRir || null }; // D111: each part progresses on its own range
      })
      : [{ exerciseId: pe.exerciseId || '', name: pe.name || '', slotId: pe.slotId || (slotBase + 'p1'), gymBound: !!pe.gymBound,
        newDevice: typeof pe.newDevice === 'boolean' ? pe.newDevice : (!!pe.gymBound && !lastRows(deps.boot, pe.exerciseId || '', gymId).length && !sharedDeviceAt(deps.boot, pe.exerciseId || '', gymId)), plateStep: plateStep,
        repRange: pe.repRange || null, targetRir: pe.targetRir || null }];
    /** @param {Part} pt @returns {any} */
    var metaOf = function (pt) { return { repRange: pt.repRange || null, targetRir: pt.targetRir || null, plateStep: pt.plateStep || plateStep, topSet: kind === 'single' && !!pe.topSet, region: pe.region || 'upper' }; };
    /** @param {PlanSet|undefined} ps @param {{kg:string, reps:number|null}} pr @param {Part} pt @returns {Cell} */
    var cellOf = function (ps, pr, pt) { return { weightRaw: pr.kg, tgtKg: pr.kg, reps: pr.reps != null ? pr.reps : ((ps && ps.reps) || (pt.repRange ? pt.repRange.min : DEFAULT_REPS)), rir: null, opId: '' }; };
    /** @type {Row[]} */
    var rows;
    if (kind === 'superset') {
      rows = (pe.rounds || []).map(function (rd, i) {
        return { no: i + 1, role: 'work', status: 'pending', unplanned: false, solo: !!rd.solo, editing: false, corrected: false,
          cells: parts.map(function (pt, k) {
            var ps = rd.parts && rd.parts[k];
            return cellOf(ps, prefillSet(pt, ps, i, lastRows(deps.boot, pt.exerciseId, gymId), deps, metaOf(pt)), pt);
          }) };
      });
    } else {
      var last = lastRows(deps.boot, parts[0].exerciseId, gymId);
      rows = (pe.sets || []).map(function (ps, i) {
        return { no: i + 1, role: ps.role || 'work', status: 'pending', unplanned: false, solo: false, editing: false, corrected: false,
          cells: [cellOf(ps, prefillSet(parts[0], ps, i, last, deps, metaOf(parts[0])), parts[0])] };
      });
    }
    var sfm = deps.safety && deps.safety.modifier;
    if (sfm && sfm.dropSetPerExercise && rows.length > 1) rows.pop(); // C3: one set less per exercise
    var name = kind === 'superset' ? parts.map(function (p) { return p.name; }).join(' + ') : parts[0].name;
    return { kind: kind, name: name, tab: pe.tab || (kind === 'superset' ? 'Supersatz' : name), parts: parts, unplanned: false, unmapped: false, assisted: !!pe.assisted,
      region: pe.region || 'upper', restSec: restSec, repRange: pe.repRange || null, targetRir: pe.targetRir || null, topSet: !!pe.topSet, backoffRepRange: pe.backoffRepRange || null, note: pe.note || '', cue: pe.cue || '', unit: pe.unit || 'kg',
      src: srcText(lastRows(deps.boot, parts[0].exerciseId, gymId)), group: 'SS' + (idx + 1), knownDevice: false, backoff: null, rows: rows };
  }

  /** @param {Deps} deps @param {string} date @returns {string} */
  function newSessionId(deps, date) { return 'SES-' + date + '-' + rid(deps.random, 5); }

  /** @param {any} plan @returns {Record<string,any>} */
  function contentOfPlan(plan) { var g = /** @type {any} */ (globalThis), R = g.Rules; return (R && typeof R.planContent === 'function' ? R.planContent : require('../rules/planContent.js').planContent)(plan); }

  /**
   * @param {Plan|null} plan @param {{gymId:string, timeBudgetMin:number, date:string, planOverride?:boolean, planOverrideReason?:string, planRevisionCode?:string}} opts @param {Deps} deps @returns {State}
   */
  function buildState(plan, opts, deps) {
    var p = plan || {};
    // D208: the plan's unit enum wins (a display label like "Legs A" / "Ganzkörper Push" is no enum value and used to log 'Other')
    var sessionType = SESSION_TYPES.indexOf(p.unitType || '') >= 0 ? /** @type {string} */ (p.unitType) : SESSION_TYPES.indexOf(p.sessionType || '') >= 0 ? /** @type {string} */ (p.sessionType) : 'Other';
    var sid = newSessionId(deps, opts.date);
    return { v: 1, sessionId: sid, date: opts.date, gymId: opts.gymId, sessionType: sessionType, blockWeek: p.blockWeek == null ? '' : p.blockWeek,
      planItemId: p.planItemId || '', planSnapshotId: p.learningSnapshotId || '', planContent: contentOfPlan(p),
      planOverride: opts.planOverride === true, planOverrideReason: String(opts.planOverrideReason || ''), planRevisionCode: String(opts.planRevisionCode || ''), timeBudgetMin: opts.timeBudgetMin, startedAt: deps.now(),
      exercises: (p.exercises || []).map(function (pe, i) { return buildExercise(pe, opts.gymId, deps, 'e' + (i + 1), i); }),
      cur: 0, timerEnd: 0, closed: false, finish: { shown: false, sent: false, min: null, rpe: null, context: null } };
  }

  /** @param {State} st @param {Deps} deps @returns {{opId:string}} session_start (first op of every session) */
  function enqueueStart(st, deps) {
    /** @type {any} */
    var payload = { sessionId: st.sessionId, date: st.date, sessionType: st.sessionType, gymId: st.gymId, timeBudgetMin: st.timeBudgetMin,
      blockWeek: st.blockWeek, planItemId: st.planItemId, planSnapshotId: st.planSnapshotId || '' };
    payload.planSnapshot = { date: st.date, exercises: [] };
    st.exercises.forEach(function (ex) {
      ex.parts.forEach(function (part, k) {
        var sets = ex.rows.filter(function (row) { return rowUses(row, k); }).length;
        if (!part.exerciseId || !sets) return;
        var rir = part.targetRir || ex.targetRir;
        payload.planSnapshot.exercises.push({ exerciseId: part.exerciseId, sets: sets, targetRir: rir && rir.min != null ? rir.min : null });
      });
    });
    if (st.planSnapshotId) payload.planContent = st.planContent;
    if (st.planOverride) {
      payload.planOverride = true;
      payload.planOverrideReason = st.planOverrideReason || 'Unaufgelöste Planüberarbeitung trotz Warnung gestartet';
      payload.planRevisionCode = st.planRevisionCode || 'unresolved';
    }
    return deps.enqueue('session_start', payload);
  }

  // ---------- state machine ----------

  /** @param {Exercise} ex @returns {number} index of the first pending row, -1 if none */
  function activeIdx(ex) { for (var i = 0; i < ex.rows.length; i++) if (ex.rows[i].status === 'pending') return i; return -1; }
  /** @param {Exercise} ex @returns {Row|null} the row being edited, else the first pending row */
  function activeRow(ex) {
    for (var i = 0; i < ex.rows.length; i++) if (ex.rows[i].editing) return ex.rows[i];
    var a = activeIdx(ex);
    return a < 0 ? null : ex.rows[a];
  }
  /** @param {Row} row @param {number} k part index @returns {boolean} does this row log part k? (a solo row only logs one part: A1 for planned solo rounds, `soloPart` for added sets) */
  function rowUses(row, k) { return !row.solo || (row.soloPart || 0) === k; }
  /** @param {Exercise} ex @param {Row} row @returns {Cell[]} cells that count (a solo round only has one part) */
  function usedCells(ex, row) { return row.solo ? [row.cells[row.soloPart || 0] || row.cells[0]] : row.cells; }
  /** @param {Exercise} ex @param {Row} row @returns {boolean} OK needs reps and a tapped RIR in every used cell (weight is never required, D15) */
  function canConfirm(ex, row) {
    return usedCells(ex, row).every(function (c) { return Number.isInteger(c.reps) && c.reps >= 0 && c.reps <= 50 && c.rir !== null && c.rir >= 0 && c.rir <= 5; });
  }
  /** @param {Row} row @returns {boolean} an edit needs the Set_ID of the row it supersedes */
  function canEdit(row) { return (row.status === 'done' || row.status === 'skipped') && usedCellsOpIds(row); }
  /** @param {Row} row @returns {boolean} */
  function usedCellsOpIds(row) { return (row.solo ? [row.cells[row.soloPart || 0] || row.cells[0]] : row.cells).every(function (c) { return !!c.opId; }); }
  /** @param {Exercise[]} exs @returns {boolean} */
  function anyLogged(exs) { return exs.some(function (e) { return e.rows.some(function (r) { return r.status !== 'pending'; }); }); }
  /** @param {Exercise[]} exs @returns {boolean} every set is done or skipped (at least one exists) */
  function allDone(exs) {
    var n = 0;
    for (var i = 0; i < exs.length; i++) for (var j = 0; j < exs[i].rows.length; j++) { n++; if (exs[i].rows[j].status === 'pending') return false; }
    return n > 0;
  }
  /**
   * D31 (changed): the sheet (duration + RPE) is due only once nothing is pending any more, i.e. after the last set of the last exercise is done or skipped.
   * A session in which nothing has been logged yet is never due.
   * @param {Exercise[]} exs @returns {boolean}
   */
  function finishDue(exs) { return !!exs.length && anyLogged(exs) && allDone(exs); }
  /** Opens the sheet once (never again after shown/sent). @param {State} st @returns {boolean} true when the sheet should open now */
  function checkFinish(st) {
    if (st.finish.shown || st.finish.sent) return false;
    if (finishDue(st.exercises)) { st.finish.shown = true; return true; }
    return false;
  }
  /**
   * Once everything is done and no session_finish went out (sheet skipped), send one with empty values so Sessions.Status leaves "open".
   * @param {State} st @param {Deps} deps @returns {boolean} true if a finish op was enqueued
   */
  function autoFinish(st, deps) {
    if (st.finish.sent || !allDone(st.exercises)) return false;
    sendFinish(st, deps);
    return true;
  }
  /**
   * P6: what the session looks like before it is finished binding. An exercise counts as done with at least one done set; planned = rows not added ad hoc.
   * @param {State} st @returns {{exDone:number, exTotal:number, setsDone:number, setsPlanned:number, omitted:string[]}}
   */
  function finishSummary(st) {
    var sm = { exDone: 0, exTotal: 0, setsDone: 0, setsPlanned: 0, omitted: /** @type {string[]} */ ([]) };
    st.exercises.forEach(function (e) {
      var d = e.rows.filter(function (r) { return r.status === 'done'; }).length;
      var pl = e.rows.filter(function (r) { return !r.unplanned && r.status !== 'deleted'; });
      /** @param {Row[]} rs @returns {number} sets = used cells: a full superset round is one set per part, a solo round one */
      var cnt = function (rs) { return rs.reduce(function (n, r) { return n + usedCells(e, r).length; }, 0); };
      sm.setsDone += cnt(pl.filter(function (r) { return r.status === 'done'; })); sm.setsPlanned += cnt(pl);
      if (e.unplanned) { if (d) { sm.exTotal++; sm.exDone++; } return; } // ad-hoc exercises count only when something was logged
      sm.exTotal++; if (d) sm.exDone++; else sm.omitted.push(e.name);
    });
    return sm;
  }
  /** @param {{exDone:number, exTotal:number, setsDone:number, setsPlanned:number, omitted:string[]}} sm @returns {string} */
  function finishSummaryHtml(sm) {
    return '<div class="mu" id="tcr-fsum">' + sm.exDone + '/' + sm.exTotal + ' Übungen · ' + sm.setsDone + ' von ' + sm.setsPlanned + ' geplanten Sätzen' +
      (sm.omitted.length ? ' · ausgelassen: ' + esc(sm.omitted.join(', ')) : '') + '</div>';
  }
  /** P17: confirm text of the destructive "Einheit beenden"; names what is kept. @param {State} st @returns {string} */
  function abortConfirmText(st) {
    var n = st.exercises.reduce(function (a, e) { return a + e.rows.filter(function (r) { return r.status === 'done'; }).reduce(function (c, r) { return c + usedCells(e, r).length; }, 0); }, 0); // sets (cells), like finishSummary
    var kept = n === 0 ? 'Es sind noch keine Sätze gespeichert' : (n === 1 ? '1 Satz bleibt' : n + ' Sätze bleiben') + ' gespeichert';
    return 'Einheit beenden? ' + kept + ', nichts wird gelöscht.' + (st.finish.sent ? '' : ' Die Einheit wird als abgebrochen markiert.');
  }
  /** P1: table of the previous round at this gym. @param {any[]} rows @returns {string} */
  function prevRoundHtml(rows) {
    if (!rows || !rows.length) return '';
    var wk = rows[0].Week != null && rows[0].Week !== '' ? ', Woche ' + esc(rows[0].Week) : '';
    return '<table class="prev" id="tcr-prev"><caption>Vorherige Runde' + wk + '</caption><tr><th>Satz</th><th>kg</th><th>Wdh</th><th>RIR</th></tr>' + rows.map(function (r, i) {
      var kg = r.Weight_Raw ? String(r.Weight_Raw) : (r.Weight_Kg != null ? fmtNum(r.Weight_Kg) : '–');
      return '<tr><td>' + (i + 1) + '</td><td>' + esc(kg) + '</td><td>' + esc(r.Reps) + '</td><td>' + (r.RIR != null && r.RIR !== '' ? esc(r.RIR) : '') + '</td></tr>';
    }).join('') + '</table>';
  }
  /** @param {State} st @param {Deps} deps @returns {{opId:string}} */
  function sendFinish(st, deps) {
    st.finish.sent = true;
    return deps.enqueue('session_finish', { sessionId: st.sessionId, status: 'finished',
      sessionMin: st.finish.min == null ? '' : st.finish.min, sessionRpe: st.finish.rpe == null ? '' : st.finish.rpe, context: st.finish.context || null });
  }
  /**
   * Validates the sheet input like the mock: duration 5-240 or empty, RPE 1-10 or empty.
   * @param {string} minRaw @param {number|null} rpe @returns {{ok:true, min:number|null, rpe:number|null}|{ok:false, msg:string}}
   */
  function parseFinishInput(minRaw, rpe) {
    var t = String(minRaw == null ? '' : minRaw).trim();
    var min = null;
    if (t !== '') {
      if (!/^\d{1,3}$/.test(t) || Number(t) < 5 || Number(t) > 240) return { ok: false, msg: 'Dauer 5–240 Min oder leer lassen.' };
      min = Number(t);
    }
    if (rpe != null && !(Number.isInteger(rpe) && rpe >= 1 && rpe <= 10)) return { ok: false, msg: 'RPE 1–10 oder leer lassen.' };
    return { ok: true, min: min, rpe: rpe };
  }
  /**
   * D96: take a finished session back to open (server: Sessions.Status 'open'), so sets can be corrected/added and the session finishes again. Only after a finish went out;
   * the sheet values stay as defaults. The FL-08 plan job of the first finish stays (its opId is per session, a second finish does not request another).
   * @param {State} st @param {Deps} deps @returns {{opId:string}|null} null when the session was never finished
   */
  function reopenSession(st, deps) {
    if (!st.finish.sent || !st.sessionId) return null;
    var r = deps.enqueue('session_reopen', { sessionId: st.sessionId });
    st.finish.sent = false; st.finish.shown = false; st.finish.reopened = true; delete st.finish.aborted;
    return r;
  }
  /** @param {State} st @param {{min:number|null, rpe:number|null, context?:any}} v @param {Deps} deps Save in the finish sheet. */
  function saveFinish(st, v, deps) { st.finish.min = v.min; st.finish.rpe = v.rpe; if (v.context !== undefined) st.finish.context = v.context; st.finish.shown = true; return sendFinish(st, deps); }

  // ---------- closing report ----------
  /**
   * Data of the closing report (pure): totals, per exercise part the logged sets, tonnage, best set and the change of the best weight against the last session at this gym.
   * @typedef {{name:string, superset:boolean, sets:Array<{kg:string, reps:number, rir:number|null, role:string}>, tonnage:number, bestKg:number|null, deltaKg:number|null,
   *   omitted:boolean, substitutionOf:string, newDevice:boolean, unplanned:boolean, corrected:number}} ReportPart
   * @param {State} st @param {Deps} deps @param {number} nowMs
   * @returns {{type:string, date:string, gym:string, min:number|null, minSource:'entered'|'elapsed', budget:number, rpe:number|null, exDone:number, exTotal:number, setsDone:number, setsPlanned:number,
   *   tonnage:number, avgRir:number|null, parts:ReportPart[], omitted:string[]}}
   */
  function reportData(st, deps, nowMs) {
    var sm = finishSummary(st);
    var tonTotal = 0, rirSum = 0, rirN = 0;
    /** @type {ReportPart[]} */
    var parts = [];
    st.exercises.forEach(function (ex, ei) {
      ex.parts.forEach(function (pt, k) {
        var rows = ex.rows.filter(function (r) { return r.status === 'done' && rowUses(r, k); });
        var sets = rows.map(function (r) { var c = r.cells[k]; return { kg: c.weightRaw, reps: c.reps, rir: c.rir, role: r.role }; });
        var ton = 0, bestReps = 0;
        /** @type {number|null} */
        var best = null;
        rows.forEach(function (r) {
          var c = r.cells[k]; var w = weightFields(c.weightRaw, deps).weightKg;
          if (c.rir != null) { rirSum += c.rir; rirN++; }
          if (typeof w === 'number' && w > 0) { ton += w * c.reps; if (best == null || w > best || (w === best && c.reps > bestReps)) { best = w; bestReps = c.reps; } }
        });
        tonTotal += ton;
        /** @type {number|null} */ var lastBest = null;
        lastRows(deps.boot, pt.exerciseId, st.gymId).forEach(function (/** @type {any} */ r) { if (typeof r.Weight_Kg === 'number' && r.Weight_Kg > 0 && (lastBest == null || r.Weight_Kg > lastBest)) lastBest = r.Weight_Kg; });
        parts.push({ name: pt.name, superset: ex.kind === 'superset', sets: sets, tonnage: ton, bestKg: best, deltaKg: best != null && lastBest != null ? Math.round((best - lastBest) * 100) / 100 : null,
          omitted: !rows.length && !ex.unplanned, substitutionOf: pt.substitutionOf || '', newDevice: pt.newDevice, unplanned: ex.unplanned,
          corrected: ex.rows.filter(function (r) { return r.corrected && r.status === 'done'; }).length });
        void ei;
      });
    });
    var elapsed = Math.max(0, Math.round((nowMs - st.startedAt) / 60000));
    var entered = st.finish.min != null;
    return { type: st.sessionType, date: st.date, gym: st.gymId, min: entered ? st.finish.min : (elapsed >= 5 && elapsed <= 240 ? elapsed : null), minSource: entered ? 'entered' : 'elapsed',
      budget: st.timeBudgetMin, rpe: st.finish.rpe, exDone: sm.exDone, exTotal: sm.exTotal, setsDone: sm.setsDone, setsPlanned: sm.setsPlanned, tonnage: Math.round(tonTotal),
      avgRir: rirN ? Math.round(rirSum / rirN * 10) / 10 : null, parts: parts, omitted: sm.omitted };
  }
  /** @param {number} n tonnage in kg @returns {string} */
  function fmtTon(n) { return n >= 1000 ? fmtNum(n / 1000) + ' t' : n + ' kg'; }
  /**
   * Visual closing report. Technical state (sync queue, follow-up job) is folded into "Details"; only what needs attention stays visible
   * (unsaved sets, rejected entries). @param {State} st @param {{now:number, pending:Record<string,boolean>, rejected:Record<string,boolean>, fuLine?:string, reviewLine?:string}} view @param {Deps} deps @returns {string}
   */
  function reportHtml(st, view, deps) {
    var r = reportData(st, deps, view.now);
    var maxTon = r.parts.reduce(function (m, x) { return Math.max(m, x.tonnage); }, 0);
    /** @type {string[]} */ var allIds = [];
    st.exercises.forEach(function (e) { e.rows.forEach(function (row) { row.cells.forEach(function (c) { if (c.opId) allIds.push(c.opId); }); }); });
    var nPend = allIds.filter(function (i) { return view.pending[i]; }).length, nRej = allIds.filter(function (i) { return view.rejected[i]; }).length;
    var kpi = function (/** @type {string} */ v, /** @type {string} */ l, /** @type {string} */ sub) { return '<div class="kpi"><b>' + esc(v) + '</b><span>' + esc(l) + '</span>' + (sub ? '<i>' + esc(sub) + '</i>' : '') + '</div>'; };
    var h = '<div class="card rep" id="tcr-report"><h2>Training abgeschlossen</h2><div class="mu">' + esc(r.type) + ' · ' + esc(r.date) + ' · ' + esc(gymLabel(r.gym)) + '</div>' +
      '<div class="kpis">' + kpi(r.min == null ? '–' : r.min + ' min', 'Dauer', 'Budget ' + r.budget + ' min') + kpi(r.setsDone + '/' + r.setsPlanned, 'Sätze', r.exDone + ' von ' + r.exTotal + ' Übungen') +
      kpi(fmtTon(r.tonnage), 'Volumen', r.avgRir == null ? '' : 'Ø RIR ' + fmtNum(r.avgRir)) + kpi(r.rpe == null ? '–' : r.rpe + '/10', 'Session-RPE', '') + '</div>';
    if (r.omitted.length) h += '<div class="note cal">Ausgelassen: ' + esc(r.omitted.join(', ')) + '</div>';
    r.parts.forEach(function (x) {
      var delta = x.deltaKg == null ? '' : '<span class="dlt ' + (x.deltaKg > 0 ? 'up' : x.deltaKg < 0 ? 'dn' : 'eq') + '">' + (x.deltaKg > 0 ? '▲ +' : x.deltaKg < 0 ? '▼ ' : '= ') + fmtNum(x.deltaKg) + ' kg</span>';
      h += '<div class="rx' + (x.omitted ? ' om' : '') + '"><div class="row"><b>' + esc(x.name) + '</b>' + (x.superset ? ' <span class="badge">Supersatz</span>' : '') +
        (x.substitutionOf ? ' <span class="badge">Alternative</span>' : '') + (x.unplanned ? ' <span class="badge">zusätzlich</span>' : '') + (x.newDevice ? ' <span class="badge">neues Gerät</span>' : '') +
        (x.corrected ? ' <span class="badge">' + x.corrected + '× korrigiert</span>' : '') + '<span class="sp"></span>' + delta + '</div>';
      if (x.omitted) { h += '<div class="mu">ausgelassen</div></div>'; return; }
      h += '<div class="bar" aria-hidden="true"><i style="width:' + (maxTon ? Math.max(4, Math.round(x.tonnage / maxTon * 100)) : 0) + '%"></i></div><div class="schips">' +
        x.sets.map(function (c) { return '<span class="sc' + (c.role === 'top' ? ' top' : '') + '">' + (c.kg === '' ? '–' : esc(c.kg)) + ' × ' + c.reps + (c.rir != null ? '<small> RIR ' + c.rir + '</small>' : '') + '</span>'; }).join('') + '</div>' +
        (x.tonnage ? '<div class="mu">' + fmtTon(Math.round(x.tonnage)) + (x.bestKg != null ? ' · bestes Gewicht ' + fmtNum(x.bestKg) + ' kg' : '') + '</div>' : '') + '</div>';
    });
    h += nRej ? '<div class="note" style="border-color:var(--red)">' + nRej + ' Einträge wurden abgelehnt, bitte prüfen (Punkt neben dem Satz).</div>'
      : (nPend ? '<div class="mu" id="tcr-sync">' + nPend + ' Einträge noch nicht gesichert, wird automatisch nachgeholt.</div>' : '<div class="mu" id="tcr-sync">Alles gesichert ✓</div>');
    h += '<details class="alt"><summary>Details</summary><div class="mu">' + (view.fuLine ? esc(view.fuLine) : 'Kein Folgeplan angefordert.') + '</div>' +
      (view.reviewLine ? '<div class="mu" id="tcr-review">' + esc(view.reviewLine) + '</div>' : '') +
      '<div class="mu">Einträge: ' + allIds.length + ' · offen ' + nPend + ' · abgelehnt ' + nRej + '</div></details>';
    return h + '</div>';
  }

  // ---------- FL-08 client side: follow-up plan job after session_finish ----------
  var FU_KEY = 'tc.runner.fu.v1';
  var FU_KEY_LEGACY = 'tc.runner.fu'; // pre-v1 key: migrated on first read (see lsGetMigrated)
  /** @typedef {{sessionId:string, date:string, jobId:string, status:'waiting'|'queued'|'running'|'done'|'failed'|'blocked', summary:string, msg:string, tries:number}} FollowUp */
  /** Armed when the finish op of a finished (not aborted) session went out. @param {State} st @returns {FollowUp|null} */
  function fuArm(st) {
    if (!st.finish || !st.finish.sent || st.finish.aborted || st.finish.reopened || !st.sessionId || !/^\d{4}-\d{2}-\d{2}$/.test(st.date)) return null;
    return { sessionId: st.sessionId, date: st.date, jobId: '', status: 'waiting', summary: '', msg: '', tries: 0 };
  }
  /** @param {FollowUp|null} fu @returns {boolean} no further work (and no polling) needed */
  function fuTerminal(fu) { return !fu || fu.status === 'done' || fu.status === 'failed' || fu.status === 'blocked'; }
  /** Starts once the session_finish op left the queue as acked: still pending = wait, rejected = blocked. @param {FollowUp} fu @param {any[]} pending @param {any[]} rejected @returns {'wait'|'go'|'blocked'} */
  function fuGate(fu, pending, rejected) {
    var mine = function (/** @type {any} */ o) { return !!o && o.type === 'session_finish' && !!o.payload && o.payload.sessionId === fu.sessionId; };
    if ((rejected || []).some(function (/** @type {any} */ r) { return mine(r && r.op); })) return 'blocked';
    if ((pending || []).some(mine)) return 'wait';
    return 'go';
  }
  /**
   * Enqueue (idempotent: the server key is built from afterSessionId, the server hook usually created the job already), fire one worker tick, poll the job.
   * Mutates fu; `call` = ctx.call-like. Never throws; a network failure leaves the state resumable.
   * @param {FollowUp} fu @param {(fn:string, ...a:any[])=>Promise<any>} call @param {{pollMs?:number, maxPolls?:number, sleep?:(ms:number)=>Promise<void>, onChange?:()=>void, isVisible?:()=>boolean}} [o] @returns {Promise<FollowUp>}
   */
  async function fuRun(fu, call, o) {
    var opt = o || {}; fu.tries = 0; /* every (re-)entry polls afresh: a timed-out follow-up resumes on the retry timer */ var pollMs = typeof opt.pollMs === 'number' && opt.pollMs > 0 ? opt.pollMs : 3000; /* P3-2 review: non-positive timings (bad Config) fall back to the default, never a poll burst */ var maxPolls = typeof opt.maxPolls === 'number' && opt.maxPolls > 0 ? opt.maxPolls : 60;
    var sleep = opt.sleep || function (/** @type {number} */ ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var changed = function () { if (opt.onChange) { try { opt.onChange(); } catch { /* UI hook must not break the poll */ } } };
    try {
      if (opt.isVisible && !opt.isVisible()) return fu;
      if (!fu.jobId) {
        var e = await call('api_enqueueJob', 'daily_plan', { afterDate: fu.date, afterSessionId: fu.sessionId }); // the server derives the idempotency key (ReviewCore.fl08Key) from afterSessionId
        if (!e || !e.ok || !e.data || !e.data.jobId) {
          if (e && e.err && e.err.code && e.err.code === 'VALIDATION') { fu.status = 'failed'; fu.msg = e.err.msg || 'Plan konnte nicht angefordert werden.'; } // only a rejected request is permanent (the Horizont plan stays valid); INTERNAL/LOCK_BUSY/network are retried
          changed(); return fu;
        }
        fu.jobId = String(e.data.jobId); fu.status = 'queued'; changed();
      }
      if (opt.isVisible && !opt.isVisible()) return fu;
      try { Promise.resolve(call('api_processJobs')).catch(function () { /* the time trigger is the safety net */ }); } catch { /* ditto */ }
      while (fu.tries < maxPolls) {
        if (opt.isVisible && !opt.isVisible()) return fu;
        var r = await call('api_getJob', fu.jobId);
        var job = r && r.ok && r.data && r.data.job;
        if (!job && r && r.err && r.err.code === 'NOT_FOUND') { fu.jobId = ''; fu.status = 'waiting'; changed(); return fu; } // job row gone: the retry enqueues again (idempotent)
        if (job) {
          var p = job.proposal;
          if (job.status === 'done') { fu.status = 'done'; fu.summary = p && p.summary ? String(p.summary) : ''; fu.msg = ''; changed(); return fu; }
          if (job.status === 'failed') { fu.status = 'failed'; fu.msg = 'Der Plan konnte nicht erstellt werden; es gilt der Plan aus dem Horizont.'; changed(); return fu; }
          fu.status = job.status === 'running' ? 'running' : 'queued'; changed();
        }
        fu.tries++;
        await sleep(pollMs);
      }
      fu.msg = 'Der Plan braucht länger als üblich; er erscheint, sobald er fertig ist.'; changed();
    } catch { /* network down: stays resumable */ }
    return fu;
  }
  /**
   * E-7 wave 2 (D133/D141): German line for the report card about the post_review job (deterministic id postrev-<sessionId>).
   * Pure: job view in, text out. NOT_FOUND = review disabled -> empty line (no noise).
   * @param {any} jobEnv api_getJob envelope or null @returns {string}
   */
  function reviewLineOf(jobEnv) {
    if (!jobEnv) return '';
    if (jobEnv.err && jobEnv.err.code === 'NOT_FOUND') return '';
    if (!jobEnv.ok || !jobEnv.data || !jobEnv.data.job) return '';
    var st = String(jobEnv.data.job.status || '');
    if (st === 'queued' || st === 'running') return 'Nach-Einheit-Auswertung läuft …';
    if (st === 'done') return 'Nach-Einheit-Auswertung fertig — Details in der Woche (Inbox).';
    if (st === 'failed') return 'Nach-Einheit-Auswertung fehlgeschlagen — Details in der Woche.';
    return '';
  }

  /** German status line for Heute / the finished card. @param {FollowUp|null} fu @returns {string} */
  function fuLine(fu) {
    if (!fu || fu.status === 'blocked') return '';
    if (fu.status === 'done') return 'Plan für die nächste Einheit liegt bereit' + (fu.summary ? ': ' + fu.summary : '.');
    if (fu.status === 'failed') return fu.msg || 'Plan konnte nicht erstellt werden.';
    return fu.msg || 'Plan für die nächste Einheit wird erstellt …';
  }

  /** Ends an open session without logging more (stale day, gate closed): one session_finish with status aborted, unless a finish already went out. @param {State} st @param {Deps} deps @returns {{opId:string}|null} */
  function abortSession(st, deps) {
    var op = null;
    if (!st.finish.sent) { st.finish.sent = true; st.finish.aborted = true; op = deps.enqueue('session_finish', { sessionId: st.sessionId, status: 'aborted', sessionMin: '', sessionRpe: '' }); }
    st.closed = true;
    return op;
  }
  /** Free text (new exercise name, note) through the safety keyword check: a red-flag hit blocks. @param {string[]} texts @param {Function|undefined} check @returns {{blocked:boolean, lines:string[]}} */
  function gateTexts(texts, check) {
    if (typeof check !== 'function') return { blocked: false, lines: [] };
    for (var i = 0; i < texts.length; i++) {
      var t = String(texts[i] || '').trim(); if (!t) continue;
      var r = check(t);
      if (r && r.blocked) return { blocked: true, lines: r.lines && r.lines.length ? r.lines : ['Warnzeichen im Text: bitte ärztlich abklären lassen.'] };
    }
    return { blocked: false, lines: [] };
  }

  /** @param {State} st @param {Exercise} ex @param {number} pi @param {Row} row @param {Cell} _cell @param {number} _exIdx @param {Deps} deps @returns {Record<string,any>} common payload for the set ops */
  function payloadFor(st, ex, pi, row, _cell, _exIdx, deps) {
    var part = ex.parts[pi];
    var noteBits = [];
    if (!part.exerciseId) noteBits.push('unmapped');
    if (ex.note) noteBits.push(ex.note);
    // E-9 (D137): the device actually used — explicit runner selection wins, else newest Sets row, else unique present link at the session gym; never guessed
    var eq = effectiveEquipmentId(deps && deps.boot, part, false);
    /** @type {Record<string,any>} */
    var p = { sessionId: st.sessionId, slotId: part.slotId, date: st.date, setNo: row.no, exerciseId: part.exerciseId, exerciseTyped: part.name, role: row.role,
      exerciseOrder: orderOf(st, ex), supersetGroup: ex.kind === 'superset' ? ex.group : '', round: ex.kind === 'superset' ? row.no : '',
      newDevice: part.newDevice, deviation: false, notes: noteBits.join('; '), substitutionOf: part.substitutionOf || '',
      substitutionReason: part.substitutionReason || (part.substitutionOf ? 'unknown' : ''), feedbackSource: 'user_manual', blockWeek: st.blockWeek, equipmentId: eq };
    return p;
  }
  /** Raw string + client-parsed value (the server parses again and is authoritative). @param {string} raw @param {Deps} deps @returns {{weightRaw:string, weightKg:number|string, weightParse:string}} */
  function weightFields(raw, deps) {
    var r = String(raw == null ? '' : raw).trim();
    var pw = deps.rules.parseWeight;
    if (!pw) return { weightRaw: r, weightKg: '', weightParse: 'unknown' };
    var w = pw({ raw: r, assistedOk: true }, weightParams(deps));
    return { weightRaw: r, weightKg: w.num == null ? '' : w.num, weightParse: w.parse };
  }
  /** @param {Deps} deps @returns {Record<string,number>} */
  function weightParams(deps) {
    var p = deps.params || {};
    return { 'weight.range.min': p['weight.range.min'] != null ? p['weight.range.min'] : -100, 'weight.range.max': p['weight.range.max'] != null ? p['weight.range.max'] : 500 };
  }
  /** @param {string} raw @param {Deps} deps @returns {string} hint text, '' = none. Never blocks (D15). */
  function weightHint(raw, deps) {
    var pw = deps.rules.parseWeight;
    if (!pw || String(raw || '').trim() === '') return '';
    var w = pw({ raw: String(raw), assistedOk: true }, weightParams(deps));
    if (w.parse === 'negative') return 'Unterstützung (assistiert): zählt nicht für e1RM';
    if (w.parse === 'text' || w.parse === 'multi') return 'kein Zahlenwert: zählt nicht für Progression';
    if (w.flag === 'out_of_range') return 'Gewicht ungewöhnlich, bitte prüfen';
    return '';
  }

  /**
   * "Satz OK" / "Runde OK": one set_log (or set_add for unplanned rows) per used cell, or one set_edit per cell with Supersedes_ID = 'S_' +
   * opId of the row being superseded (server Set_ID = 'S_' + opId, so the target is known offline; a second edit supersedes the previous edit).
   * @param {State} st @param {number} exIdx @param {Deps} deps @returns {{ok:boolean, ops:Array<{opId:string}>, openFinish:boolean}}
   */
  function confirmRow(st, exIdx, deps) {
    var ex = st.exercises[exIdx];
    var row = ex && activeRow(ex);
    if (!ex || !row || !canConfirm(ex, row)) return { ok: false, ops: [], openFinish: false };
    var editing = row.editing;
    var type = editing ? 'set_edit' : (row.unplanned ? 'set_add' : 'set_log');
    if (editing && !usedCellsOpIds(row)) return { ok: false, ops: [], openFinish: false };
    /** @type {Array<{opId:string}>} */
    var ops = [];
    var rw = /** @type {Row} */ (row);
    usedCells(ex, rw).forEach(function (cell) {
      var pi = rw.cells.indexOf(cell);
      var p = payloadFor(st, ex, pi, rw, cell, exIdx, deps);
      var wf = weightFields(cell.weightRaw, deps);
      p.weightRaw = wf.weightRaw; p.weightKg = wf.weightKg; p.weightParse = wf.weightParse;
      p.reps = cell.reps; p.rir = cell.rir;
      if (editing) p.supersedesId = 'S_' + cell.opId;
      var op = deps.enqueue(type, p);
      cell.opId = op.opId;
      ops.push(op);
      if (!editing && rw.role !== 'warmup') noteWeekDone(deps.boot, ex.parts[pi] && ex.parts[pi].exerciseId, st.date);
    });
    row.status = 'done'; row.editing = false;
    if (editing) row.corrected = true;
    else {
      st.timerEnd = deps.now() + ex.restSec * 1000;
      if (ex.topSet && ex.kind === 'single' && row.role === 'top') applyBackoff(ex, row, deps);
      runLoadCheck(st, exIdx, ex, rw, deps); // E-6: clears the old banner, maybe sets a new one (never blocks logging)
      prefillNextSet(ex, rw);
    }
    var open = checkFinish(st);
    return { ok: true, ops: ops, openFinish: open };
  }

  /**
   * P8: the next pending set of the same role starts with the proposed weight (open load-check suggestion of that part) or else the
   * weight just logged. Only an untouched cell (weightRaw still equals the planned target) is filled, so a value the user typed stays;
   * warm-up sets never carry over, and the back-off after a top set keeps the RM-04 value (applyBackoff).
   * @param {Exercise} ex @param {Row} row the set just confirmed
   */
  function prefillNextSet(ex, row) {
    if (row.role === 'warmup' || (row.role === 'top' && ex.backoff)) return;
    /** @type {Row|null} */
    var next = null;
    for (var i = 0; i < ex.rows.length; i++) {
      var r = ex.rows[i];
      if (r.status === 'pending' && r.no > row.no && (!next || r.no < next.no)) next = r;
    }
    if (!next || next.role !== row.role) return;
    var lc = ex.loadCheck;
    ex.prefilled = null;
    usedCells(ex, row).forEach(function (cell) {
      var pi = row.cells.indexOf(cell);
      var tc = next && next.cells[pi];
      if (!tc || !next || !rowUses(next, pi)) return;
      if (tc.tgtKg == null ? !!tc.weightRaw : tc.weightRaw !== tc.tgtKg) return; // user already typed something: never overwrite
      if (cell.tgtKg != null && tc.tgtKg !== cell.tgtKg) return; // a planned ramp (pyramid, drop set): keep the planned weight of that set
      var w = lc && lc.part === pi ? fmtNum(lc.suggest) : String(cell.weightRaw || '').trim();
      if (!w) return;
      tc.weightRaw = w; tc.tgtKg = w;
      if (lc && lc.part === pi) ex.prefilled = { rowNo: next.no, part: pi, was: String(cell.weightRaw || '').trim() };
    });
  }

  /** RM-04: after the top set, suggest the back-off load for the pending back-off rows (actual top load, deviation rule). @param {Exercise} ex @param {Row} row @param {Deps} deps */
  function applyBackoff(ex, row, deps) {
    var tb = deps.rules.topSetBackoff, pw = deps.rules.parseWeight;
    var c = row.cells[0];
    if (!tb || !pw || c.rir == null) return;
    var w = pw({ raw: c.weightRaw, assistedOk: true }, weightParams(deps));
    if (w.num == null) { ex.backoff = null; return; }
    try {
      var r = tb({ topSet: { weight: w.num, reps: c.reps, rir: c.rir }, anchorCfg: { plateStep: ex.parts[0].plateStep, region: ex.region } }, deps.params);
      var hint = r.flag === 'rir0' ? 'RIR 0: kleinerer Abschlag' : (r.flag === 'reps_low' ? 'wenige Wdh.: kleinerer Abschlag' : '');
      var nx = r.nextTopHint ? (typeof r.nextTopHint === 'string' ? r.nextTopHint : 'Assistenz ' + fmtNum(r.nextTopHint.delta) + ' kg') : '';
      ex.backoff = { weight: r.backoff.weight, hint: hint, next: nx };
      ex.rows.forEach(function (x) { if (x.status === 'pending' && x.role === 'backoff') { x.cells[0].weightRaw = fmtNum(r.backoff.weight); x.cells[0].tgtKg = x.cells[0].weightRaw; } });
    } catch { ex.backoff = null; }
  }

  // ---------- E-6 load check (D132): banner after a logged working set ----------

  /** Plain decimal point (the Lastanpassung note is a structured prefix, not display text). @param {number} n @returns {string} */
  function plainNum(n) { return String(Math.round(n * 100) / 100); }
  /**
   * E-6: after a freshly logged set, ask Rules.loadCheck for a weight suggestion for the REMAINING sets of this exercise.
   * Clears any previous banner first (the banner disappears with the next logged set), then stores the new one on the exercise
   * (state, so it survives re-render and reload). Pain mode, missing ranges and unparsable weights simply yield no banner.
   * @param {State} st @param {number} exIdx @param {Exercise} ex @param {Row} row @param {Deps} deps
   */
  function runLoadCheck(st, exIdx, ex, row, deps) {

    void st; void exIdx;
    ex.loadCheck = null;
    var sf = deps.safety;
    if (sf && sf.painMode) return; // pain mode: no load check at all
    /** @type {Row[]} */
    var remaining = ex.rows.filter(function (r) { return r.status === 'pending'; });
    usedCells(ex, row).forEach(function (cell) {
      if (ex.loadCheck) return; // one banner per logged set: the first off-target part wins
      var lcFn = deps.rules && deps.rules.loadCheck;
      if (!lcFn) return;
      var pi = row.cells.indexOf(cell);
      var pt = ex.parts[pi] || ex.parts[0];
      var repRange = pt.repRange || ex.repRange;
      var targetRir = pt.targetRir || ex.targetRir;
      if (!repRange || !targetRir) return;
      var rir = cell.rir;
      if (rir == null) return;
      var wf = weightFields(cell.weightRaw, deps);
      if (typeof wf.weightKg !== 'number') return;
      // this gym's plate step for this exercise (the plan carries it per exercise/gym)
      var params = Object.assign({}, deps.params, { 'plate.step.default': pt.plateStep || DEFAULT_PLATE_STEP });
      var input = { set: { weight: wf.weightKg, reps: cell.reps, rir: rir, role: row.role, newDevice: pt.newDevice },
        repRange: repRange, targetRir: targetRir, remainingSets: remaining.filter(function (r) { return rowUses(r, pi); }).length,
        flags: { warmup: row.role === 'warmup', backoff: row.role === 'backoff', newDevice: pt.newDevice,
          topSetForbidsRaise: row.role === 'top' && !!(sf && (sf.noProgression || sf.painMode || (sf.modifier && sf.modifier.noTopSetIncrease))) },
        readiness: sf && sf.code ? String(sf.code) : '' };
      /** @type {{suggest:number|null, direction:'up'|'down'|null, reason_de:string}} */
      var r;
      try { r = lcFn(input, params); } catch { return; }
      if (!r || r.suggest == null) return;
      ex.loadCheck = { rowNo: row.no, part: pi, suggest: r.suggest, direction: r.direction, fromKg: wf.weightKg, rir: rir,
        targetRir: targetRir, remaining: remaining.map(function (x) { return x.no; }), reason: r.reason_de || '', repRange: repRange,
        exerciseName: pt.name || ex.name || '', why: '', whyBusy: false };
    });
  }
  /**
   * E-6 banner line: "Zu schwer (RIR 0, Ziel 1-2). Vorschlag Satz 2-3: 60 kg." with Übernehmen/Bleibt.
   * @param {Exercise} ex @returns {string} '' when no banner is open
   */
  function loadCheckHtml(ex) {

    var lc = ex.loadCheck;
    if (!lc) return '';
    var verb = lc.direction === 'down' ? 'Zu schwer' : 'Zu leicht';
    var sets = lc.remaining.length ? (lc.remaining.length === 1 ? 'Satz ' + lc.remaining[0] : 'Satz ' + lc.remaining[0] + '-' + lc.remaining[lc.remaining.length - 1]) : '';
    var txt = verb + ' (RIR ' + lc.rir + ', Ziel ' + lc.targetRir.min + '-' + lc.targetRir.max + ').' + (sets ? ' Vorschlag ' + sets + ': ' : ' Vorschlag: ') + fmtNum(lc.suggest) + ' kg.';
    return '<div class="note lc" id="tcr-lc"><span>' + esc(txt) + '</span>' +
      (lc.whyBusy ? '<div class="mu">Erklärung wird geladen …</div>' : (lc.why ? '<div class="mu" id="tcr-lcwhy">' + esc(lc.why) + '</div>' : '')) +
      '<div class="acts"><button data-act="lcaccept">Übernehmen</button><button data-act="lckeep">Bleibt</button><button data-act="lcwhy"' + (lc.whyBusy ? ' disabled' : '') + '>Warum?</button></div></div>';
  }
  /**
   * E-6 "Übernehmen": rewrite the planned weight of the remaining (pending) sets in the client state and mark the logged set as a
   * deviation: one set_edit superseding the just-logged op, same values + the note `Lastanpassung: 62.5 -> 60 (RIR 0)` + Deviation=true.
   * Counts as the (at most one) change of this exercise+session. @param {State} st @param {number} exIdx @param {Deps} deps @returns {{ok:boolean, ops:Array<{opId:string}>}}
   */
  function acceptLoadCheck(st, exIdx, deps) {

    var ex = st.exercises[exIdx];
    var lc = ex && ex.loadCheck;
    if (!ex || !lc) return { ok: false, ops: [] };
    var pi = lc.part, suggest = lc.suggest, rowNo = lc.rowNo, fromKg = lc.fromKg, rir = lc.rir; // locals: stay narrowed inside closures
    for (var ri = 0; ri < ex.rows.length; ri++) {
      var pr = ex.rows[ri];
      if (pr.status === 'pending' && pr.cells[pi]) { pr.cells[pi].weightRaw = fmtNum(suggest); pr.cells[pi].tgtKg = pr.cells[pi].weightRaw; }
    }
    /** @type {Array<{opId:string}>} */
    var ops = [];
    var row = null;
    for (var rj = 0; rj < ex.rows.length; rj++) if (ex.rows[rj].no === rowNo) { row = ex.rows[rj]; break; }
    var cell = row && row.cells[pi];
    if (row && cell && cell.opId) {
      var p = payloadFor(st, ex, pi, row, cell, exIdx, deps);
      var wf = weightFields(cell.weightRaw, deps);
      p.weightRaw = wf.weightRaw; p.weightKg = wf.weightKg; p.weightParse = wf.weightParse;
      p.reps = cell.reps; p.rir = cell.rir;
      p.supersedesId = 'S_' + cell.opId;
      p.deviation = true;
      p.feedbackSource = 'automatic_loadcheck';
      p.notes = (p.notes ? p.notes + '; ' : '') + 'Lastanpassung: ' + plainNum(fromKg) + ' -> ' + plainNum(suggest) + ' (RIR ' + rir + ')';
      var op = deps.enqueue('set_edit', p);
      cell.opId = op.opId;
      ops.push(op);
    }
    ex.loadChanges = (ex.loadChanges || 0) + 1;
    ex.loadCheck = null;
    return { ok: true, ops: ops };
  }
  /** E-6 "Bleibt": close the banner, store nothing (no op, no note, the change is not counted). @param {State} st @param {number} exIdx @returns {boolean} */
  function dismissLoadCheck(st, exIdx) {

    var ex = st.exercises[exIdx];
    if (!ex || !ex.loadCheck) return false;
    var lc = ex.loadCheck;
    // P8: the next set was prefilled with the proposal; "Bleibt" returns exactly that cell to the weight that was just logged
    var pf = ex.prefilled;
    if (pf) ex.rows.forEach(function (r) {
      if (!pf) return;
      var c = r.no === pf.rowNo && r.status === 'pending' && r.cells[pf.part];
      if (c && c.weightRaw === fmtNum(lc.suggest)) { c.weightRaw = pf.was; c.tgtKg = pf.was; }
    });
    ex.prefilled = null;
    ex.loadCheck = null;
    return true;
  }

  // ---------- E-2.2 client: "Anweisung" bottom sheet (D130/D147, docs/webapp/specs/E-2.2-nl-input.md) ----------

  var NL_BUDGET_MS_DEFAULT = 8000; // fallback (05 3.5 / SYNC_TOTAL_MS); the live budget comes from bootstrap.nlBudgetMs = Config nl_budget_ms + 2 s overhead
  var NL_UNAVAILABLE = 'Gerade nicht verfügbar, später erneut';
  /**
   * Client budget for one api_nlInput call (pure): bootstrap.nlBudgetMs (Config nl_budget_ms + Apps-Script overhead, served by
   * api_bootstrap) when plausible, else the 8 s fallback. Configurable so a slow proxy needs no client redeploy.
   * @param {any} boot bootstrap data or null @returns {number}
   */
  function nlBudgetMs(boot) {
    var v = boot && Number(boot.nlBudgetMs);
    return isFinite(v) && v >= 1000 && v <= 60000 ? v : NL_BUDGET_MS_DEFAULT;
  }
  /** class -> German chip label (spec E-2.2 step 3: Plan / Kombination / Regel / Frage). */
  var NL_CLASS_DE = { rule_preference: 'Regel', session_edit: 'Plan', combination: 'Kombination', question: 'Frage', safety: 'Sicherheit' };
  /** @param {string} cls @returns {string} */
  function nlClassDe(cls) { return /** @type {Record<string,string>} */ (NL_CLASS_DE)[cls] || String(cls || ''); }
  /** @param {State} st @returns {{sessionId:string, exerciseId:string, gymId:string, date:string}} context of api_nlInput (current exercise = first part of the open tab) */
  function nlContextOf(st) {

    var ex = st && st.exercises[st.cur];
    var pid = ex && ex.parts[0] && ex.parts[0].exerciseId ? String(ex.parts[0].exerciseId) : '';
    return { sessionId: String(st.sessionId || ''), exerciseId: pid, gymId: String(st.gymId || ''), date: String(st.date || '') };
  }
  /** @param {string} sessionId @param {number} n @param {()=>number} random @returns {string} opId, 8-64 chars, generated once per attempt (server idempotency key) */
  function nlOpId(sessionId, n, random) { return 'OP_nl-' + String(sessionId) + '-' + n + '-' + rid(random, 6); }
  /**
   * Maps the api_nlInput envelope to a sheet state (pure). TIMEOUT/network -> the generic "later again" message; every
   * other code is shown with its code so NO_ROUTE/REJECTED/SCHEMA_FAIL/LOCK_BUSY are diagnosable in the UI. The typed
   * text is kept either way (no local guess, D29); RULE_CONFLICT -> the conflict text; safety -> the safety message
   * (the caller never issues a further call on safety).
   * @param {any} env @returns {{kind:'ok', res:{class:string, diff:string[], proposalId:string, question:string, duplicate:boolean, opId?:string}}|{kind:'err', code:string, msg:string}|{kind:'safety', msg:string}}
   */
  function nlHandleEnv(env) {

    if (!env) return { kind: 'err', code: 'TIMEOUT', msg: NL_UNAVAILABLE };
    if (env.ok && env.data) {
      var d = env.data;
      if (d.safety) return { kind: 'safety', msg: String(d.msg || 'Achtung: Schmerzen oder Beschwerden gemeldet.') };
      return { kind: 'ok', res: { class: String(d.class || ''), diff: Array.isArray(d.diff) ? d.diff.map(function (/** @type {any} */ x) { return String(x); }) : [],
        proposalId: String(d.proposalId || ''), question: d.question ? String(d.question) : '', duplicate: !!d.duplicate } };
    }
    var code = env.err && env.err.code ? String(env.err.code) : '';
    var msg = env.err && env.err.msg ? String(env.err.msg) : '';
    if (code === 'RULE_CONFLICT') return { kind: 'err', code: code, msg: msg || 'Regel-Konflikt: die Anweisung kollidiert mit einer aktiven Regel.' };
    if (code === 'VALIDATION') return { kind: 'err', code: code, msg: msg || 'Eingabe ungültig.' };
    if (!code || code === 'TIMEOUT') return { kind: 'err', code: code || 'TIMEOUT', msg: NL_UNAVAILABLE }; // real timeouts stay generic (retry later)
    var m = msg || NL_UNAVAILABLE; // every other code is shown as-is so NO_ROUTE/REJECTED/LOCK_BUSY are diagnosable in the UI
    if (m.indexOf(code) < 0) m += ' [' + code + ']';
    return { kind: 'err', code: code, msg: m };
  }
  /**
   * Result area of the Anweisung sheet (pure). Safety and errors get a message only; a success gets the class chip + the
   * German diff lines; a clarifying question replaces Übernehmen and the list (the diff line IS the question there),
   * but Ändern/Verwerfen stay (the sheet must always be closable).
   * @param {{busy:boolean, res:any, err:string, safety:string}|null} nl @returns {string}
   */
  function nlResultHtml(nl) {

    if (!nl) return '';
    if (nl.safety) return '<div class="note" id="tcr-nlres" style="border-color:var(--rd)">' + esc(nl.safety) + '</div><div class="acts"><button data-act="nldiscard">Verwerfen</button></div>';
    if (nl.err) return '<div class="note" id="tcr-nlres" style="border-color:var(--rd)">' + esc(nl.err) + '</div>';
    var r = nl.res;
    if (!r) return '';
    var h = '<div id="tcr-nlres"><div class="nlrow"><span class="badge" id="tcr-nlchip">' + esc(nlClassDe(r.class)) + '</span></div>';
    if (r.question) return h + '<div class="note cal" id="tcr-nlquestion">' + esc(r.question) + '</div><div class="acts"><button data-act="nledit">Ändern</button><button data-act="nldiscard">Verwerfen</button></div></div>'; // question replaces Übernehmen and the diff list (it would only duplicate the question); Ändern/Verwerfen keep the sheet closable
    return h + '<ol class="plist">' + (r.diff || []).map(function (/** @type {any} */ l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ol>' +
      '<div class="acts"><button class="ok" data-act="nlaccept">Übernehmen</button><button data-act="nledit">Ändern</button><button data-act="nldiscard">Verwerfen</button></div></div>';
  }
  /**
   * Session-local classes (combination / session_edit) are applied with the EXISTING runner session ops (D105), the same path
   * the manual buttons use: combination -> makeSuperset of the two named unstarted singles; session_edit "Heute: X → Y" ->
   * alternative swap of the current unstarted exercise. Both refuse started exercises, so no logged set is touched and no
   * Deviation op is due (the existing code logs Deviation only via set_edit superseding a logged set, see acceptLoadCheck).
   * @param {State} st @param {{class:string, diff:string[]}} res @param {Deps} deps @returns {{ok:boolean, msg:string}}
   */
  function applyNlLocal(st, res, deps) {

    var text = (res.diff || []).join(' ');
    /** @param {Exercise} e @returns {boolean} combinable/swappable: single, no top set, nothing logged yet */
    var free = function (e) { return !!e && e.kind === 'single' && !e.topSet && unstarted(e); };
    if (res.class === 'combination') {
      /** @type {number[]} */
      var matches = [];
      st.exercises.forEach(function (e, i) { if (free(e) && e.name && text.indexOf(e.name) >= 0) matches.push(i); });
      var a = -1, b = -1;
      var cur = st.exercises[st.cur];
      if (cur && free(cur) && matches.indexOf(st.cur) >= 0) { a = st.cur; b = matches.filter(function (i) { return i !== st.cur; })[0]; }
      if (a < 0 && matches.length >= 2) { a = matches[0]; b = matches[1]; }
      if (a < 0 || b == null || b < 0) return { ok: false, msg: 'Keine passende Kombination gefunden — bitte „Supersatz bilden“ verwenden.' };
      var made = makeSuperset(st, a, b, deps);
      return made ? { ok: true, msg: '' } : { ok: false, msg: 'Kombination nicht möglich (Top-Set oder bereits gestartet).' };
    }
    if (res.class === 'session_edit') {
      var ex = st.exercises[st.cur];
      if (!ex || !unstarted(ex)) return { ok: false, msg: 'Änderung nur vor dem ersten Satz der aktuellen Übung möglich.' };
      var arrow = text.split('→');
      var name = String(arrow.length > 1 ? arrow[arrow.length - 1] : '').trim();
      if (!name || st.exercises.some(function (e) { return e.name === name; })) return { ok: false, msg: 'Kein eindeutiges Ziel in der Anweisung — bitte „Alternative wählen“ verwenden.' };
      return swapExercise(st, st.cur, 0, { name: name }, deps) ? { ok: true, msg: '' } : { ok: false, msg: 'Änderung nicht möglich.' };
    }
    return { ok: false, msg: 'Für diese Klasse gibt es keine lokale Übernahme.' };
  }

  /** Skip the active set/round: one set_skip per used cell. @param {State} st @param {number} exIdx @param {Deps} deps @returns {{ok:boolean, ops:Array<{opId:string}>, openFinish:boolean}} */
  function skipRow(st, exIdx, deps) {
    var ex = st.exercises[exIdx];
    var a = ex ? activeIdx(ex) : -1;
    if (a < 0) return { ok: false, ops: [], openFinish: false };
    var ops = skipOne(st, ex, exIdx, ex.rows[a], deps);
    var open = checkFinish(st);
    return { ok: true, ops: ops, openFinish: open };
  }
  /** @param {State} st @param {Exercise} ex @param {number} exIdx @param {Row} row @param {Deps} deps @returns {Array<{opId:string}>} */
  function skipOne(st, ex, exIdx, row, deps) {
    row.editing = false;
    var ops = usedCells(ex, row).map(function (cell) {
      var pi = row.cells.indexOf(cell);
      var op = deps.enqueue('set_skip', payloadFor(st, ex, pi, row, cell, exIdx, deps));
      cell.opId = op.opId;
      return op;
    });
    row.status = 'skipped';
    return ops;
  }
  /**
   * Skip the rest of the exercise: one exercise_skip op per part (slot) and role (a payload carries one role) with the set numbers of the pending sets that use it. The server writes Set_ID
   * S_<opId>_<setNo>, so each cell's opId is <opId>_<setNo> (a later edit/delete supersedes 'S_' + cell.opId, and queueView maps it back to the queued op).
   * @param {State} st @param {number} exIdx @param {Deps} deps
   */
  function skipExercise(st, exIdx, deps) {
    var ex = st.exercises[exIdx];
    if (!ex) return { ok: false, ops: [], openFinish: false };
    /** @type {Array<{opId:string}>} */
    var ops = [];
    var pending = ex.rows.filter(function (r) { return r.status === 'pending'; });
    ex.parts.forEach(function (_part, pi) {
      /** @type {string[]} */ var roles = [];
      pending.forEach(function (r) { if (rowUses(r, pi) && roles.indexOf(r.role) < 0) roles.push(r.role); });
      roles.forEach(function (role) {
        var rows = pending.filter(function (r) { return rowUses(r, pi) && r.role === role; });
        var op = deps.enqueue('exercise_skip', Object.assign(payloadFor(st, ex, pi, rows[0], rows[0].cells[pi], exIdx, deps), { setNos: rows.map(function (r) { return r.no; }) }));
        rows.forEach(function (r) { r.cells[pi].opId = op.opId + '_' + r.no; });
        ops.push(op);
      });
    });
    pending.forEach(function (r) { r.editing = false; r.status = 'skipped'; });
    var open = checkFinish(st);
    return { ok: ops.length > 0, ops: ops, openFinish: open };
  }
  /** "Satz +": appends a pending row flagged unplanned (written as set_add when confirmed). On a superset `part` adds an extra set for that part alone (a solo row), else a full round. @param {State} st @param {number} exIdx @param {number} [part] @returns {boolean} */
  function addRow(st, exIdx, part) {
    var ex = st.exercises[exIdx];
    if (!ex) return false;
    var L = ex.rows[ex.rows.length - 1];
    var no = ex.rows.reduce(function (m, r) { return Math.max(m, r.no); }, 0) + 1;
    /** @type {Cell[]} */
    var cells;
    if (L) {
      var solo = ex.kind === 'superset' && typeof part === 'number' && part >= 0 && part < ex.parts.length;
      var src = solo ? (ex.rows.filter(function (r) { return rowUses(r, /** @type {number} */ (part)) && r.status !== 'deleted'; }).pop() || L)
        : (L.solo && ex.kind === 'superset' ? (ex.rows.filter(function (r) { return !r.solo; }).pop() || L) : L);
      cells = ex.parts.map(function (_p, k) { var c = src.cells[k] || src.cells[0]; return { weightRaw: c.weightRaw, tgtKg: c.tgtKg, reps: c.reps, rir: null, opId: '' }; });
    } else cells = ex.parts.map(function () { return { weightRaw: '', reps: ex.repRange ? ex.repRange.min : DEFAULT_REPS, rir: null, opId: '' }; });
    /** @type {Row} */
    var nr = { no: no, role: 'work', status: 'pending', unplanned: true, solo: false, editing: false, corrected: false, cells: cells };
    if (ex.kind === 'superset' && typeof part === 'number' && part >= 0 && part < ex.parts.length) { nr.solo = true; nr.soloPart = part; }
    ex.rows.push(nr);
    return true;
  }
  /** Re-open a finished or skipped row for correction (D18); confirming writes set_edit. @param {State} st @param {number} exIdx @param {number} rowNo @returns {boolean} */
  function startEdit(st, exIdx, rowNo) {
    var ex = st.exercises[exIdx];
    if (!ex) return false;
    ex.rows.forEach(function (r) { r.editing = false; });
    var row = ex.rows.filter(function (r) { return r.no === rowNo; })[0];
    if (!row || !canEdit(row)) return false;
    row.editing = true;
    if (row.status === 'skipped') row.cells.forEach(function (c) { c.rir = null; });
    return true;
  }
  /**
   * Deletes one set/round. A pending row was never written: it just leaves the state. A logged (done/skipped) row is superseded on the server by a
   * set_skip carrying Supersedes_ID (Status skipped, Notes "deleted": every consumer already ignores skipped and superseded rows). The row stays in the state as
   * status 'deleted' (hidden) so its set number is never reused (natural key session|slot|setNo would collide).
   * @param {State} st @param {number} exIdx @param {number} rowNo @param {Deps} deps @returns {{ok:boolean, ops:Array<{opId:string}>, openFinish:boolean}}
   */
  function deleteRow(st, exIdx, rowNo, deps) {
    var ex = st.exercises[exIdx];
    var row = ex && ex.rows.filter(function (r) { return r.no === rowNo && r.status !== 'deleted'; })[0];
    if (!ex || !row) return { ok: false, ops: [], openFinish: false };
    /** @type {Array<{opId:string}>} */
    var ops = [];
    if (row.status === 'pending') {
      ex.rows.splice(ex.rows.indexOf(row), 1);
    } else {
      if (!usedCellsOpIds(row)) return { ok: false, ops: [], openFinish: false };
      usedCells(ex, row).forEach(function (cell) {
        var pi = row.cells.indexOf(cell);
        var p = payloadFor(st, ex, pi, row, cell, exIdx, deps);
        p.supersedesId = 'S_' + cell.opId;
        p.notes = p.notes ? p.notes + '; deleted' : 'deleted';
        var op = deps.enqueue('set_skip', p);
        cell.opId = op.opId; ops.push(op);
      });
      row.status = 'deleted'; row.editing = false;
    }
    var open = checkFinish(st); // removing the last pending row can make the sheet due
    return { ok: true, ops: ops, openFinish: open };
  }
  /** @param {State} st @param {number} exIdx @param {number} rowNo */
  function cancelEdit(st, exIdx, rowNo) { var ex = st.exercises[exIdx]; if (ex) ex.rows.forEach(function (r) { if (r.no === rowNo) r.editing = false; }); }

  /** @param {string} id @param {string} date @param {any} boot @returns {boolean} */
  function weekConflict(id, date, boot) {
    if (!id || !boot || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    var day = new Date(date + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 2) % 7);
    var start = day.toISOString().slice(0, 10);
    day.setUTCDate(day.getUTCDate() + 6);
    var end = day.toISOString().slice(0, 10);
    var dates = boot.weekExerciseDates && boot.weekExerciseDates[id];
    if (Array.isArray(dates) && dates.some(function (/** @type {any} */ d) { return d !== date && d >= start && d <= end; })) return true;
    var week = boot.weekPlan;
    var days = Array.isArray(week) ? week : week && week.days;
    return Array.isArray(days) && days.some(function (/** @type {any} */ d) {
      return d && d.date !== date && d.date >= start && d.date <= end && Array.isArray(d.exercises) && d.exercises.some(function (/** @type {any} */ e) { return e.exerciseId === id || (Array.isArray(e.parts) && e.parts.some(function (/** @type {any} */ p) { return p.exerciseId === id; })); });
    });
  }

  /** Exercise_ID of an added exercise: a picked catalogue id (D86) or an exact alias hit, '' = unmapped. @param {string} name @param {{exerciseId?:string}} input @param {Deps} deps @returns {string} */
  function addHit(name, input, deps) {
    var alias = deps.boot && deps.boot.exerciseAlias;
    var aliasKey = name.toLowerCase().replace(/\s+/g, ' '); // same normalisation as the server (ApiOpsCore.aliasNorm)
    return input.exerciseId ? String(input.exerciseId) : (alias && Object.prototype.hasOwnProperty.call(alias, aliasKey) ? String(alias[aliasKey]) : '');
  }
  /** B7: true when "+ Übung" would repeat an exercise already trained (or planned) on another day of this week: the UI asks once, the add is never refused. @param {State} st @param {{name:string, exerciseId?:string}} input @param {Deps} deps @returns {boolean} */
  function addRepeats(st, input, deps) {
    var name = String(input.name || '').trim();
    return !!name && weekConflict(addHit(name, input, deps), st.date, deps.boot);
  }
  /** B8: keeps the bootstrap week history current after each performed set, so later adds/retro entries (also offline) see it. @param {any} boot @param {string} id @param {string} date */
  function noteWeekDone(boot, id, date) {
    if (!boot || !id || !date) return;
    try {
      var map = boot.weekExerciseDates = boot.weekExerciseDates || {};
      var dates = map[id] = map[id] || [];
      if (dates.indexOf(date) < 0) dates.push(date);
    } catch { /* read-only boot copy */ }
  }
  /** Set schemes of the "+ Übung" dialog (31.12.2026). Ranges come from bootstrap.addTypes (Config addtype_*, editable in Einstellungen). */
  var ADD_SCHEMES = [['std', 'Standard'], ['hyp', 'Hypertrophie'], ['top', 'Top-Set + Back-Off'], ['max', 'Maximalmessung']];
  /** @type {{std:{reps:{min:number,max:number}}, hyp:{reps:{min:number,max:number}, rir:{min:number,max:number}}, top:{reps:{min:number,max:number}}, backoff:{reps:{min:number,max:number}}, max:{reps:{min:number,max:number}}}} */
  var ADD_TYPE_FALLBACK = { std: { reps: { min: 10, max: 15 } }, hyp: { reps: { min: 8, max: 12 }, rir: { min: 1, max: 2 } }, top: { reps: { min: 4, max: 6 } }, backoff: { reps: { min: 8, max: 10 } }, max: { reps: { min: 1, max: 3 } } };
  /** @param {any} boot @returns {typeof ADD_TYPE_FALLBACK} */
  function addTypesOf(boot) {
    var t = boot && boot.addTypes;
    /** @param {any} r @param {{min:number,max:number}} d */
    var ok = function (r, d) { return r && typeof r.min === 'number' && typeof r.max === 'number' && r.min <= r.max ? { min: r.min, max: r.max } : d; };
    var F = ADD_TYPE_FALLBACK;
    return { std: { reps: ok(t && t.std && t.std.reps, F.std.reps) }, hyp: { reps: ok(t && t.hyp && t.hyp.reps, F.hyp.reps), rir: ok(t && t.hyp && t.hyp.rir, F.hyp.rir) },
      top: { reps: ok(t && t.top && t.top.reps, F.top.reps) }, backoff: { reps: ok(t && t.backoff && t.backoff.reps, F.backoff.reps) }, max: { reps: ok(t && t.max && t.max.reps, F.max.reps) } };
  }
  /** @param {{min:number,max:number}} r */
  function rangeDe(r) { return r.min === r.max ? String(r.min) : r.min + '–' + r.max; }
  /**
   * Shape of an added exercise per scheme: rows (role, reps, rir) plus the exercise's targets.
   * std/hyp: n work sets · top: 1 top set + (n-1) back-offs (weight from the back-off rule once the top set is logged) · max: (n-1) warm-ups + 1 measurement set.
   * @param {string} scheme @param {number} n @param {any} boot
   * @returns {{rows:Array<{role:string, reps:number, rir:number|null}>, repRange:{min:number,max:number}, targetRir:{min:number,max:number}|null, topSet:boolean, backoffRepRange:{min:number,max:number}|null, note:string}}
   */
  function addSchemeShape(scheme, n, boot) {
    var T = addTypesOf(boot);
    /** @type {Array<{role:string, reps:number, rir:number|null}>} */ var rows = [];
    var i;
    if (scheme === 'top') {
      var nt = Math.max(2, n);
      rows.push({ role: 'top', reps: T.top.reps.min, rir: 1 });
      for (i = 1; i < nt; i++) rows.push({ role: 'backoff', reps: T.backoff.reps.min, rir: null });
      return { rows: rows, repRange: T.top.reps, targetRir: { min: 1, max: 1 }, topSet: true, backoffRepRange: T.backoff.reps, note: 'Top-Set + Back-Off' };
    }
    if (scheme === 'max') {
      for (i = 1; i < n; i++) rows.push({ role: 'warmup', reps: Math.max(T.max.reps.max, 5), rir: null });
      rows.push({ role: 'top', reps: T.max.reps.min, rir: 0 });
      return { rows: rows, repRange: T.max.reps, targetRir: { min: 0, max: 0 }, topSet: false, backoffRepRange: null, note: 'Maximalmessung' };
    }
    if (scheme === 'hyp') {
      for (i = 0; i < n; i++) rows.push({ role: 'work', reps: T.hyp.reps.min, rir: null });
      return { rows: rows, repRange: T.hyp.reps, targetRir: T.hyp.rir, topSet: false, backoffRepRange: null, note: 'Hypertrophie' };
    }
    for (i = 0; i < n; i++) rows.push({ role: 'work', reps: T.std.reps.min, rir: null });
    return { rows: rows, repRange: T.std.reps, targetRir: null, topSet: false, backoffRepRange: null, note: '' };
  }
  /** @param {string} scheme @param {any} boot @returns {string} one German line under the scheme chips */
  function addSchemeHint(scheme, boot) {
    var T = addTypesOf(boot);
    if (scheme === 'hyp') return 'Arbeitssätze mit ' + rangeDe(T.hyp.reps) + ' Wiederholungen, RIR ' + rangeDe(T.hyp.rir) + '.';
    if (scheme === 'top') return '1 Top-Satz mit ' + rangeDe(T.top.reps) + ' Wdh. (RIR 1), danach Back-Off-Sätze mit ' + rangeDe(T.backoff.reps) + ' Wdh.; das Back-Off-Gewicht kommt aus dem Top-Satz.';
    if (scheme === 'max') return 'Aufwärmsätze, dann 1 Messsatz mit ' + rangeDe(T.max.reps) + ' Wdh. bis RIR 0. „Sätze“ zählt den Messsatz mit.';
    return 'Arbeitssätze mit ' + rangeDe(T.std.reps) + ' Wiederholungen, ohne RIR-Ziel.';
  }
  /** Modes selectable when choosing an alternative exercise (ranges come from bootstrap.addTypes). */
  var SWAP_MODES = [['top', 'Top-Set'], ['std', 'Standard'], ['hyp', 'Hypertrophie'], ['cal', 'Kalibrierung'], ['max', 'Messung']];
  /** Pre-selects the matching mode for the exercise/part being replaced. @param {Exercise|null|undefined} ex @param {Part|null|undefined} part @returns {string} */
  function detectSwapMode(ex, part) {
    if (!ex) return 'std';
    var explicit = /** @type {any} */ (ex).mode;
    if (explicit && SWAP_MODES.some(function (m) { return m[0] === explicit; })) return String(explicit);
    if (ex.kind === 'single' && ex.topSet) return 'top';
    if (part && part.newDevice) return 'cal';
    var nt = String(ex.note || '');
    if (/Maximalmessung/i.test(nt)) return 'max';
    if (/Kalibrierung/i.test(nt)) return 'cal';
    if (/Hypertrophie/i.test(nt)) return 'hyp';
    return 'std';
  }
  /** @param {string} mode @param {any} boot @returns {string} */
  function swapModeHint(mode, boot) {
    var T = addTypesOf(boot);
    if (mode === 'cal') return 'Kalibrierung: Arbeitssätze mit ' + rangeDe(T.std.reps) + ' Wdh.; das Gerät/die Übung wird als neu kalibriert markiert.';
    if (mode === 'top' || mode === 'hyp' || mode === 'max') return addSchemeHint(mode, boot);
    return addSchemeHint('std', boot);
  }

  /**
   * "+ Übung": free text, exact alias hit gives the Exercise_ID, otherwise exerciseId '' = unmapped (the empty id is the flag the server and volumeWeek see;
   * notes also carry "unmapped"). Declares the slot with one exercise_add (ChangeLog, no Sets rows); the sets are written later with set_add (Status unplanned) under the same slotId.
   * @param {State} st @param {{name:string, sets?:number, note?:string, exerciseId?:string, scheme?:string}} input @param {Deps} deps @returns {Exercise|null}
   */
  function addExercise(st, input, deps) {
    var name = String(input.name || '').trim();
    if (!name) return null;
    var n = Math.max(1, Math.min(10, Math.floor(Number(input.sets)) || 3));
    var hit = addHit(name, input, deps);
    var repeat = weekConflict(hit, st.date, deps.boot); // B7: a performed repeat is saved (the server only warns); it never blocks
    var idx = st.exercises.length;
    var base = 'x' + (idx + 1) + rid(deps.random, 3);
    var scheme = ADD_SCHEMES.some(function (x) { return x[0] === input.scheme; }) ? String(input.scheme) : 'std';
    var shape = addSchemeShape(scheme, n, deps.boot);
    var userNote = String(input.note || '').trim();
    var note = (shape.note && userNote.indexOf(shape.note) < 0 ? shape.note + (userNote ? ' · ' + userNote : '') : userNote).slice(0, 200); // the scheme stays visible in the Sets notes / report (e.g. "Maximalmessung")
    /** @type {Exercise} */
    var ex = { kind: 'single', name: name, tab: name.length > 10 ? name.slice(0, 10) + '…' : name, unplanned: true, unmapped: !hit, weekRepeat: repeat, assisted: false, region: 'upper',
      restSec: deps.params['rest.default.sec'] || DEFAULT_REST_SEC, repRange: shape.repRange, targetRir: shape.targetRir, topSet: shape.topSet, backoffRepRange: shape.backoffRepRange, note: note, unit: 'kg', src: '',
      group: nextGroup(st), knownDevice: false, backoff: null,
      parts: [{ exerciseId: hit, name: name, slotId: base + 'p1', gymBound: false, newDevice: false, plateStep: DEFAULT_PLATE_STEP, repRange: shape.repRange, targetRir: shape.targetRir }], rows: [] };
    shape.rows.forEach(function (r, i) { ex.rows.push({ no: i + 1, role: r.role, status: 'pending', unplanned: true, solo: false, editing: false, corrected: false, cells: [{ weightRaw: '', reps: r.reps || DEFAULT_REPS, rir: r.rir, opId: '' }] }); });
    st.exercises.push(ex);
    st.cur = idx;
    deps.enqueue('exercise_add', { sessionId: st.sessionId, slotId: ex.parts[0].slotId, exerciseId: hit, exerciseTyped: name, sets: shape.rows.length, scheme: scheme });
    return ex;
  }
  /** Performed order: an exercise gets its position when its first set is logged or skipped (tabs and "↑/↓" are free, so the tab index is not the order). @param {State} st @param {Exercise} ex @returns {number} 1-based */
  function orderOf(st, ex) {
    if (!ex.order) { var mx = 0; st.exercises.forEach(function (e) { if (e.order && e.order > mx) mx = e.order; }); ex.order = mx + 1; }
    return ex.order;
  }
  /** Resume of a session saved by the build that used the tab index: started exercises keep idx+1 (what their sets already carry). @param {State} st */
  function backfillOrder(st) {
    st.exercises.forEach(function (e, i) { if (!e.order && !unstarted(e)) e.order = i + 1; });
  }
  /** @param {Exercise} ex @returns {boolean} no set of it is logged or skipped yet (its position in the session is still free) */
  function unstarted(ex) { return !!ex && ex.rows.every(function (r) { return r.status === 'pending'; }); }

  /**
   * Inverse of makeSuperset (D156): an UNSTARTED superset becomes two single exercises again. Part A keeps every round,
   * part B only the non-solo rounds; rows are renumbered, roles kept, rir/opId cleared (nothing logged yet). Refuses when
   * any row is logged/skipped/deleted (never destroys logged data) or the superset has no rows.
   * @param {State} st @param {number} i @returns {Exercise[]|null} the two new singles, spliced in at i
   */
  function splitSuperset(st, i) {
    var ex = st.exercises[i];
    if (!ex || ex.kind !== 'superset' || !ex.parts || ex.parts.length < 2 || !ex.rows.length) return null;
    if (!unstarted(ex)) return null; // refuses once any row is logged/skipped/deleted (never destroys logged data)
    /** @param {Row} r @param {number} ci @returns {Row} */
    var mkRow = function (r, ci) {
      var c = r.cells[ci];
      return /** @type {Row} */ ({ no: 0, role: r.role === 'top' ? 'work' : (r.role || 'work'), status: 'pending', unplanned: !!r.unplanned, solo: false, editing: false, corrected: false,
        cells: c ? [Object.assign({}, c, { rir: null, opId: '' })] : [] });
    };
    /** @param {Part} pt @param {Row[]} rows @returns {Exercise} */
    var mk = function (pt, rows) {
      rows.forEach(function (r, k) { r.no = k + 1; });
      return /** @type {any} */ ({ kind: 'single', name: pt.name, tab: pt.name.length > 10 ? pt.name.slice(0, 10) + '…' : pt.name, parts: [Object.assign({}, pt)],
        unplanned: !!ex.unplanned, unmapped: !pt.exerciseId, assisted: !!ex.assisted, region: ex.region, restSec: ex.restSec,
        repRange: pt.repRange || ex.repRange || null, targetRir: pt.targetRir || ex.targetRir || null, topSet: false, note: ex.note || '', cue: pt.cue || '',
        unit: ex.unit, src: '', group: '', knownDevice: false, backoff: null, rows: rows });
    };
    /** @type {Row[]} */ var rowsA = [], rowsB = [];
    ex.rows.forEach(function (r) {
      if (r.status === 'deleted') return;
      var sp = r.solo ? (r.soloPart || 0) : -1; // an extra set on part B (solo A2) goes back to B (issue #124)
      if (sp !== 1) rowsA.push(mkRow(r, 0));
      if (sp !== 0 && r.cells[1]) rowsB.push(mkRow(r, 1));
    });
    /** @returns {any} */
    var emptyRow = function () { return { no: 1, role: 'work', status: 'pending', unplanned: false, solo: false, editing: false, corrected: false, cells: [{ weightRaw: '', tgtKg: '', reps: 0, rir: null, opId: '' }] }; };
    if (!rowsB.length) rowsB.push(emptyRow()); // all rounds solo on A: B starts with one empty pending row
    if (!rowsA.length) rowsA.push(emptyRow()); // all rounds solo on B: A starts with one empty pending row
    var a = mk(ex.parts[0], rowsA), b = mk(ex.parts[1], rowsB);
    st.exercises.splice(i, 1, a, b);
    return [a, b];
  }
  /**
   * Reorders the session: swaps exercise i with its neighbour (d = -1 earlier, +1 later). Any exercise (unstarted, active, completed, or skipped)
   * may move; a started exercise keeps the performed `order` recorded when its first set was logged or skipped; the open tab follows.
   * @param {State} st @param {number} i @param {number} d @returns {boolean} true when it moved
   */
  function moveExercise(st, i, d) {
    var j = i + d; var a = st.exercises;
    if (i < 0 || i >= a.length || j < 0 || j >= a.length) return false;
    var t = a[i]; a[i] = a[j]; a[j] = t;
    if (st.cur === i) st.cur = j; else if (st.cur === j) st.cur = i;
    return true;
  }
  /**
   * Computes the destination array index when dropping item `from` before or after `hoverIdx` in a list of length `len`.
   * Returns -1 for invalid inputs or a no-op drop.
   * @param {number} from @param {number} hoverIdx @param {'before'|'after'} side @param {number} len @returns {number}
   */
  function dropTargetIndex(from, hoverIdx, side, len) {
    if (!Number.isInteger(from) || !Number.isInteger(hoverIdx) || !Number.isInteger(len) || len <= 1) return -1;
    if (from < 0 || from >= len || hoverIdx < 0 || hoverIdx >= len) return -1;
    var raw = hoverIdx + (side === 'after' ? 1 : 0);
    var to = from < raw ? raw - 1 : raw;
    to = Math.max(0, Math.min(len - 1, to));
    return to === from ? -1 : to;
  }
  /**
   * Moves any exercise (unstarted, active, completed, or skipped) directly from index `from` to index `to` (drag-and-drop).
   * Started/completed exercises keep their recorded performed `order`; the active tab follows the same exercise object.
   * @param {State} st @param {number} from @param {number} to @returns {boolean} true when order changed
   */
  function reorderExercise(st, from, to) {
    var a = st && st.exercises;
    if (!Array.isArray(a) || !Number.isInteger(from) || !Number.isInteger(to)) return false;
    if (from < 0 || from >= a.length || to < 0 || to >= a.length || from === to) return false;
    var curEx = a[st.cur];
    var moved = a.splice(from, 1)[0];
    a.splice(to, 0, moved);
    if (curEx) {
      var ni = a.indexOf(curEx);
      if (ni >= 0) st.cur = ni;
    }
    return true;
  }
  /** @param {State} st @returns {string} a superset group id no exercise of the session uses yet */
  function nextGroup(st) {
    var mx = 0;
    st.exercises.forEach(function (e) { var m = /^SS(\d+)$/.exec(e.group || ''); if (m && Number(m[1]) > mx) mx = Number(m[1]); });
    return 'SS' + (mx + 1);
  }
  /**
   * Alternative for an exercise (machine taken, no equipment): replaces one part of an exercise that has no logged/skipped set yet. The sets stay, weights are
   * re-suggested from the history of the new exercise at this gym, the original id is carried as Substitution_Of of every set logged afterwards.
   * When `pick.mode` is omitted (or 'keep'), the training concept (repRange/targetRir/reps/sets) survives unchanged (D169).
   * When `pick.mode` is one of top|std|hyp|cal|max, the corresponding mode scheme is applied.
   * @param {State} st @param {number} exIdx @param {number} partIdx @param {{name:string, exerciseId?:string, substitutionReason?:string, mode?:string, manufacturer?:string}} pick @param {Deps} deps @returns {boolean}
   */
  function swapExercise(st, exIdx, partIdx, pick, deps) {
    var ex = st.exercises[exIdx]; var part = ex && ex.parts[partIdx];
    var name = String((pick && pick.name) || '').trim().slice(0, 200);
    var id = pick && pick.exerciseId ? String(pick.exerciseId) : '';
    if (!ex || !part || !name || !unstarted(ex) || (id && id === part.exerciseId)) return false;
    ex.weekRepeat = weekConflict(id, st.date, deps.boot); // B7: a swap into a known same-week conflict is saved (the server warns), never refused
    part.substitutionOf = part.substitutionOf || part.exerciseId || part.name;
    part.substitutionReason = pick && pick.substitutionReason ? pick.substitutionReason : 'other';
    part.exerciseId = id; part.name = name; part.gymBound = !!(pick && /** @type {any} */ (pick).gymBound);
    var man = pick && pick.manufacturer ? String(pick.manufacturer).trim().slice(0, 80) : '';
    if (man) /** @type {any} */ (part).manufacturer = man;
    else delete /** @type {any} */ (part).manufacturer;
    delete part.equipmentId;
    var reqMode = pick && pick.mode && SWAP_MODES.some(function (m) { return m[0] === pick.mode; }) ? String(pick.mode) : '';
    part.newDevice = reqMode === 'cal' ? true : (part.gymBound && !lastRows(deps.boot, id, st.gymId).length && !sharedDeviceAt(deps.boot, id, st.gymId)); // calibration flag like buildExercise; E-9: not for a shared link
    part.plateStep = (id && deps.boot && deps.boot.plateSteps && deps.boot.plateSteps[id]) || DEFAULT_PLATE_STEP;
    ex.cue = ''; // the cue described the exercise that was replaced (a superset's cue is not attributable to one part)
    ex.unmapped = ex.parts.some(function (x) { return !x.exerciseId; });
    ex.name = ex.kind === 'superset' ? ex.parts.map(function (x) { return x.name; }).join(' + ') : name;
    if (ex.kind === 'single') { ex.tab = name.length > 10 ? name.slice(0, 10) + '…' : name; ex.src = srcText(lastRows(deps.boot, id, st.gymId)); ex.knownDevice = false; ex.backoff = null; }
    if (reqMode) {
      var pendCount = ex.rows.filter(function (r) { return r.status === 'pending'; }).length || 3;
      var shape = addSchemeShape(reqMode === 'cal' ? 'std' : reqMode, pendCount, deps.boot);
      var modeLabel = reqMode === 'cal' ? 'Kalibrierung' : shape.note;
      part.repRange = shape.repRange;
      part.targetRir = shape.targetRir;
      if (ex.kind === 'single') {
        /** @type {any} */ (ex).mode = reqMode;
        ex.topSet = shape.topSet;
        ex.repRange = shape.repRange;
        ex.targetRir = shape.targetRir;
        ex.backoffRepRange = shape.backoffRepRange;
        if (reqMode === 'top' && ex.rows.length < 2) {
          var maxNo = 0; ex.rows.forEach(function (r) { if (r.no > maxNo) maxNo = r.no; });
          ex.rows.push({ no: maxNo + 1, role: 'backoff', status: 'pending', unplanned: !!ex.unplanned, solo: false, editing: false, corrected: false, cells: [{ weightRaw: '', tgtKg: '', reps: shape.rows[1].reps || DEFAULT_REPS, rir: null, opId: '' }] });
        }
        var si = 0;
        ex.rows.forEach(function (r) {
          if (r.status !== 'pending' || !r.cells[partIdx]) return;
          var sr = shape.rows[Math.min(si, shape.rows.length - 1)];
          si++;
          r.role = sr.role;
          r.cells[partIdx].reps = sr.reps || DEFAULT_REPS;
          r.cells[partIdx].rir = sr.rir;
        });
        var cleaned = String(ex.note || '').split(' · ').filter(function (seg) {
          var s = seg.trim();
          return s && s !== 'Top-Set + Back-Off' && s !== 'Hypertrophie' && s !== 'Maximalmessung' && s !== 'Kalibrierung';
        });
        if (modeLabel) cleaned.unshift(modeLabel);
        ex.note = cleaned.join(' · ').slice(0, 200);
      } else {
        ex.rows.forEach(function (r) {
          if (r.status === 'pending' && r.cells[partIdx]) r.cells[partIdx].reps = shape.rows[0].reps || DEFAULT_REPS;
        });
      }
    }
    if (man) {
      var mTag = 'Hersteller: ' + man;
      var curNote = String(ex.note || '');
      if (curNote.indexOf(mTag) < 0) ex.note = (curNote ? curNote + ' · ' : '') + mTag;
      ex.note = String(ex.note).slice(0, 200);
    }
    var last = lastRows(deps.boot, id, st.gymId);
    var meta = { repRange: part.repRange || ex.repRange, targetRir: part.targetRir || ex.targetRir, plateStep: part.plateStep, topSet: ex.kind === 'single' && ex.topSet, region: ex.region };
    ex.rows.forEach(function (r, i) { if (r.status === 'pending' && r.cells[partIdx]) { var pr = prefillSet(part, { role: /** @type {any} */ (r.role) }, i, last, deps, meta); r.cells[partIdx].weightRaw = pr.kg; r.cells[partIdx].tgtKg = pr.kg; if (pr.reps != null && !reqMode) r.cells[partIdx].reps = pr.reps; } });
    return true;
  }
  /**
   * Combines two single exercises into one superset at the position of the first (the longer one leads: extra rounds are solo for it).
   * Top-set exercises cannot be combined (their top/back-off roles need their own structure).
   * D163: ONE of the two may have logged/skipped rows — it leads and keeps its rows (done/skipped rounds stay solo A1 rounds,
   * never renumbered, opIds untouched); its pending rows and the other's rows become shared rounds. Both started or both unstarted-0-rows: refuse.
   * @param {State} st @param {number} i @param {number} j @param {Deps} deps @returns {Exercise|null}
   */
  function makeSuperset(st, i, j, deps) {
    var a = st.exercises[i], b = st.exercises[j];
    if (!a || !b || i === j || a.kind !== 'single' || b.kind !== 'single' || a.topSet || b.topSet) return null;
    var ra = a.rows.filter(function (r) { return r.status !== 'deleted'; }), rb = b.rows.filter(function (r) { return r.status !== 'deleted'; });
    if (!ra.length || !rb.length) return null;
    var ua = unstarted(a), ub = unstarted(b);
    /** @param {Cell} c @returns {Cell} */
    var fresh = function (c) { return { weightRaw: c.weightRaw, tgtKg: c.tgtKg, reps: c.reps, rir: null, opId: '' }; };
    /** @returns {Cell} */
    var empty = function () { return { weightRaw: '', tgtKg: '', reps: 0, rir: null, opId: '' }; };
    /** @param {Exercise} e @returns {Part} the part keeps the exercise's own range/RIR (D111) */
    var partOf = function (e) { return Object.assign({}, e.parts[0], { repRange: e.parts[0].repRange || e.repRange, targetRir: e.parts[0].targetRir || e.targetRir }); };
    /** @type {Exercise} */ var ss;
    /** @type {Row[]} */ var rows = [];
    if (ua === ub) { // both unstarted (the classic path) or both started (refused below)
      if (ua) { // both unstarted
        var lead = a, other = b, rl = ra, ro = rb;
        if (rb.length > ra.length) { lead = b; other = a; rl = rb; ro = ra; }
        rows = rl.map(function (r, k) {
          var o = ro[k] || ro[ro.length - 1];
          return { no: k + 1, role: 'work', status: 'pending', unplanned: r.unplanned, solo: !ro[k], editing: false, corrected: false, cells: [fresh(r.cells[0]), fresh(o.cells[0])] };
        });
        ss = /** @type {any} */ ({ kind: 'superset', name: lead.name + ' + ' + other.name, parts: [partOf(lead), partOf(other)] });
        ss = Object.assign(ss, { tab: 'Supersatz', unplanned: lead.unplanned && other.unplanned, unmapped: lead.unmapped || other.unmapped, assisted: lead.assisted || other.assisted,
          region: lead.region, restSec: Math.max(lead.restSec, other.restSec), repRange: null, targetRir: null, topSet: false,
          note: [lead.note, other.note].filter(Boolean).join(' · '), cue: [lead, other].filter(function (e) { return e.cue; }).map(function (e) { return e.name + ': ' + e.cue; }).join(' | '),
          unit: lead.unit, src: '', group: nextGroup(st), knownDevice: false, backoff: null, rows: rows });
        var keep = Math.min(i, j);
        st.exercises[keep] = ss; st.exercises.splice(Math.max(i, j), 1);
        st.cur = keep;
        void deps;
        return ss;
      }
      return null; // both started: logged data of two exercises cannot be merged without destroying it
    }
    // D163: exactly one started — it leads, keeps its logged rows as solo A1 rounds (same numbers, same opIds)
    var started = ua ? b : a, other2 = ua ? a : b;
    var sr = started.rows.filter(function (r) { return r.status !== 'deleted'; });
    var orr = other2.rows.filter(function (r) { return r.status !== 'deleted'; });
    var maxNo = 0; sr.forEach(function (r) { if (r.no > maxNo) maxNo = r.no; });
    var fi = 0;
    sr.forEach(function (r) {
      if (r.status === 'pending') {
        var o = orr[fi++] || orr[orr.length - 1];
        rows.push({ no: r.no, role: r.role === 'top' ? 'work' : (r.role || 'work'), status: 'pending', unplanned: !!r.unplanned, solo: false, editing: false, corrected: false, cells: [fresh(r.cells[0]), fresh(o.cells[0])] });
      } else {
        rows.push({ no: r.no, role: r.role || 'work', status: r.status, unplanned: !!r.unplanned, solo: true, soloPart: 0, editing: false, corrected: !!r.corrected, cells: [Object.assign({}, r.cells[0]), empty()] });
      }
    });
    for (; fi < orr.length; fi++) rows.push({ no: ++maxNo, role: 'work', status: 'pending', unplanned: !!orr[fi].unplanned, solo: true, soloPart: 1, editing: false, corrected: false, cells: [empty(), fresh(orr[fi].cells[0])] });
    ss = /** @type {any} */ ({ kind: 'superset', name: started.name + ' + ' + other2.name, tab: 'Supersatz', parts: [partOf(started), partOf(other2)],
      unplanned: started.unplanned && other2.unplanned, unmapped: started.unmapped || other2.unmapped, assisted: started.assisted || other2.assisted, region: started.region,
      restSec: Math.max(started.restSec, other2.restSec), repRange: null, targetRir: null, topSet: false,
      note: [started.note, other2.note].filter(Boolean).join(' · '), cue: [started, other2].filter(function (e) { return e.cue; }).map(function (e) { return e.name + ': ' + e.cue; }).join(' | '),
      unit: started.unit, src: '', group: nextGroup(st), knownDevice: false, backoff: null, rows: rows });
    var keepIdx = ua ? j : i, dropIdx = ua ? i : j;
    st.exercises[keepIdx] = ss; st.exercises.splice(dropIdx, 1);
    if (st.cur === dropIdx) st.cur = keepIdx; else if (st.cur > dropIdx) st.cur--;
    void deps;
    return ss;
  }
  /** Gym-bound machine toggle: "Gerät bekannt" (known=true -> New_Device nein) or "Gerät neu". Affects sets logged from now on. @param {State} st @param {number} exIdx @param {boolean} known */
  function setDeviceKnown(st, exIdx, known) {
    var ex = st.exercises[exIdx];
    if (!ex || ex.kind !== 'single' || !ex.parts[0].gymBound) return false;
    ex.parts[0].newDevice = !known; ex.knownDevice = known;
    return true;
  }
  /** @param {State} st @param {number} i @returns {number} index of the next exercise with open sets (after i, wrapping around), -1 = none */
  function nextExIdx(st, i) {
    var n = st.exercises.length;
    for (var k = 1; k < n; k++) { var j = (i + k) % n; if (activeIdx(st.exercises[j]) >= 0) return j; } // wraps: open exercises before this one count too
    return -1;
  }
  /** @param {State} st @param {number} now @returns {number} seconds of rest left (rest timer runs from a stored end timestamp, so reloads keep it) */
  function restLeft(st, now) { return st.timerEnd > now ? Math.ceil((st.timerEnd - now) / 1000) : 0; }
  /** @param {State} st @param {number} now @param {number} sec @returns {void} +30 s, or starts a 30 s rest when none runs */
  function addRest(st, now, sec) { st.timerEnd = Math.max(st.timerEnd, now) + sec * 1000; }
  /** @param {number} s @returns {string} */
  function mmss(s) { return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

  // ---------- render (pure state -> HTML string) ----------
  var CSS = '' +
    '.tcr{background:var(--bg);color:var(--ink);font:var(--tc-font)/1.35 system-ui,Segoe UI,Roboto,sans-serif;min-height:100vh;position:relative;padding-bottom:calc(var(--tc-card-pad) * 2)}' +
    '.tcr *{box-sizing:border-box}.tcr button{font:inherit;color:inherit;background:var(--card2);border:1px solid var(--ln);border-radius:var(--tc-radius);min-height:var(--tc-btn-min);min-width:var(--tc-btn-min);padding:var(--tc-btn-pad);margin:1pt;cursor:pointer}' +
    '.tcr button:disabled{opacity:.4;cursor:not-allowed}.tcr .row{display:flex;align-items:center;gap:var(--tc-gap)}.tcr .sp{flex:1}.tcr h1{font-size:var(--tc-font-md);margin:0}.tcr h2{font-size:var(--tc-font-lg);margin:0}' +
    '.tcr header{padding:var(--tc-card-pad) var(--tc-page-pad);background:var(--card);border-bottom:2px solid var(--ink)}.tcr h1{font-family:Bahnschrift,Roboto Condensed,Arial Narrow,system-ui,sans-serif;letter-spacing:.02em;text-transform:uppercase}.tcr .mu{color:var(--mu);font-size:var(--tc-font-sm)}' +
    '.tcr .timer{display:none;background:var(--plate);color:var(--plate-ink);border-bottom:1px solid var(--ink);padding:var(--tc-gap) var(--tc-page-pad);align-items:center;gap:var(--tc-gap)}.tcr .timer b{font-size:var(--tc-font-xl);font-variant-numeric:tabular-nums}' +
    '.tcr .tabs{display:flex;gap:var(--tc-gap);padding:var(--tc-gap) var(--tc-page-pad);overflow-x:auto}.tcr .tabs button{flex:none;font-size:var(--tc-font-sm)}.tcr .tabs button.on{background:var(--ink);color:var(--bg);border-color:var(--ink);font-weight:700}' +
    '.tcr .tabs button.drag-ok{cursor:grab;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}.tcr .tabs .tcr-grip{opacity:.5;margin-right:4px;font-size:.9em;letter-spacing:-1px}' +
    '.tcr .tabs.is-dragging{touch-action:none}.tcr .tabs button.dragging{opacity:.45;cursor:grabbing;transform:scale(1.04);box-shadow:0 4px 12px rgba(0,0,0,.22)}.tcr .tabs button.drag-over-before{box-shadow:-3px 0 0 0 var(--plate)}.tcr .tabs button.drag-over-after{box-shadow:3px 0 0 0 var(--plate)}' +
    '.tcr .tabs button.sk{text-decoration:line-through;opacity:.6}.tcr .tabs button.add{border-style:dashed;color:var(--ink)}.tcr main{padding:0 var(--tc-page-pad)}' +
    '.tcr .card{background:var(--card);border:1px solid var(--ln);border-radius:var(--tc-radius-lg);padding:var(--tc-card-pad);margin-bottom:var(--tc-gap)}.tcr .badge{font-size:var(--tc-font-xs);border-radius:var(--tc-radius);padding:2px 7px;background:var(--amber-bg);color:var(--amber);border:1px solid var(--amber)}' +
    '.tcr .srow{display:flex;flex-wrap:wrap;align-items:center;gap:4px var(--tc-gap);min-height:var(--tc-btn-min);padding:4px 0;border-top:1px solid var(--ln)}.tcr .srow .val{flex:1 1 150px;min-width:0;overflow-wrap:anywhere}.tcr .srow .rl{font-weight:700}.tcr .srow button{margin:0}.tcr .ssbox{border:1px solid var(--ln);border-left:5px solid var(--plate);border-radius:var(--tc-radius);padding:var(--tc-btn-pad);margin:var(--tc-gap) 0}.tcr .sshead{font-weight:700;font-size:var(--tc-font-sm);overflow-wrap:anywhere}.tcr .sshead+.srow{border-top:0}.tcr .srow.skipped{opacity:.55}.tcr .srow .n{width:28px;font-weight:700;color:var(--mu)}.tcr .val{font-variant-numeric:tabular-nums;font-weight:600}' +
    '.tcr .act{background:var(--card2);border-radius:var(--tc-radius-lg);padding:var(--tc-card-pad);margin-top:var(--tc-gap);border:2px solid var(--ink)}.tcr .stp{display:flex;align-items:center;gap:var(--tc-gap);margin:4px 0}.tcr .stp .lab{width:68px;flex:none;font-size:var(--tc-font-xs);line-height:1.15;color:var(--mu)}' +
    '.tcr .stp .v{flex:1;text-align:center;font-size:var(--tc-font-xl);font-weight:700}.tcr .stp button{width:var(--tc-btn-min);font-size:var(--tc-font-xl);padding:0}.tcr .half{background:var(--bg);border-radius:var(--tc-radius);padding:var(--tc-card-pad);margin-top:var(--tc-gap)}' +
    '.tcr .wi,.tcr .fld{background:var(--bg);color:var(--ink);border:1px solid var(--ln);border-radius:var(--tc-radius);font:inherit;height:var(--tc-btn-min);padding:0 8px}.tcr .wi{flex:1;min-width:0;text-align:center;font-size:var(--tc-font-xl);font-weight:700}.tcr .fld{width:100%;margin:6px 0}' +
    '.tcr .hint{font-size:var(--tc-font-xs);color:var(--amber);margin:0 0 2px 74px;min-height:0}.tcr .chips{display:flex;gap:var(--tc-gap);flex-wrap:wrap}.tcr .chips button{flex:1;font-weight:700;padding:0}.tcr .chips button.on{background:var(--ink);color:var(--bg);border-color:var(--ink)}' +
    '.tcr .rirbar{display:flex;gap:4px;margin:2px 0 6px 74px}.tcr .rirbar button{flex:1;min-width:0;min-height:var(--tc-btn-sm);padding:2px 0;font-size:var(--tc-font-sm);font-weight:700}.tcr .rirbar button.tg{border-color:var(--ink);border-width:2px}.tcr .rirbar button[aria-pressed="true"]{background:var(--ink);color:var(--bg);border-color:var(--ink)}.tcr .quickcopy{width:100%;margin:6px 0 0;font-size:var(--tc-font-sm);font-weight:700;border:1.5px solid var(--ink);background:var(--card)}' +
    '.tcr .ok{width:100%;min-height:var(--tc-btn-primary);font-size:var(--tc-font-xl);font-weight:800;background:var(--plate);color:var(--plate-ink);border:2px solid var(--ink);border-radius:var(--tc-radius-lg);margin:1pt 0}' +
    '.tcr .acts{display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:var(--tc-gap);margin-top:var(--tc-gap)}.tcr .acts button,.tcr .acts .ok{width:auto;min-width:0;font-size:var(--tc-font-sm);line-height:1.15;padding:var(--tc-btn-pad);white-space:normal;overflow-wrap:anywhere;hyphens:auto;min-height:var(--tc-btn-min);margin-top:0;font-weight:700;border-width:1px;border-radius:var(--tc-radius)}.tcr .acts .ok{background:var(--plate);border:2px solid var(--ink)}.tcr .ziel{font-size:var(--tc-font);font-weight:700;color:var(--ink)}.tcr .cue{font-size:var(--tc-font-md);font-weight:600;margin:4px 0}.tcr .inote{font-size:var(--tc-font-sm);color:var(--mu);margin:4px 0}.tcr .inote summary{cursor:pointer;min-height:var(--tc-btn-sm);display:flex;align-items:center}.tcr .chk{display:inline-flex;align-items:center;gap:6px;font-size:var(--tc-font-sm);font-weight:600}.tcr .chk input{width:var(--tc-check);height:var(--tc-check)}.tcr .note{border-radius:var(--tc-radius);padding:var(--tc-card-pad);margin:var(--tc-gap) 0;font-size:var(--tc-font-sm);background:var(--card2);border:1px solid var(--ok);color:var(--ink)}.tcr .note.cal{background:var(--amber-bg);border-color:var(--amber)}' +
    '.tcr .note.lc{background:var(--amber-bg);border-color:var(--amber)}.tcr .note.lc .acts{margin-top:6px}.tcr .note.lc .acts button{flex:1;min-height:var(--tc-btn-min)}' +
    '.tcr .dw{display:inline-flex;align-items:center;justify-content:center;width:var(--tc-btn-min);height:var(--tc-btn-min);flex:none}.tcr .dot{width:10px;height:10px;border-radius:50%;background:var(--amber);display:inline-block}.tcr .dot.err{background:var(--red)}' +
    '.tcr .seg{display:flex;gap:var(--tc-gap);margin:6px 0}.tcr .seg button{flex:1}.tcr .seg button.on{background:var(--ink);color:var(--bg);border-color:var(--ink)}' +
    '.tcr .sheet{position:fixed;top:var(--tc-vvt,0px);left:0;right:0;height:var(--tc-vvh,100%);background:rgba(16,20,24,.6);display:flex;align-items:flex-end;z-index:60}.tcr .sheet .acts{position:sticky;bottom:0;background:var(--card);padding:var(--tc-gap) 0 6px}.tcr .sheet textarea{max-height:28vh}.tcr .sheet{overflow-y:auto}.tcr .sheet .in{background:var(--card);width:100%;border-radius:8px 8px 0 0;padding:var(--tc-card-pad);max-height:92%;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}' +
    '.tcr .kpis{display:grid;grid-template-columns:repeat(2,1fr);gap:var(--tc-gap);margin:var(--tc-gap) 0}.tcr .kpi{background:var(--bg);border:1px solid var(--ln);border-radius:var(--tc-radius-lg);padding:var(--tc-card-pad);display:flex;flex-direction:column}.tcr .kpi b{font-size:var(--tc-font-2xl)}.tcr .kpi span{font-size:var(--tc-font-sm);font-weight:600}.tcr .kpi i{font-size:var(--tc-font-xs);font-style:normal;opacity:.7}' +
    '.tcr .rx{border-top:1px solid var(--ln);padding:var(--tc-card-pad) 0}.tcr .rx.om{opacity:.55}.tcr .bar{height:8px;background:var(--bg);border-radius:var(--tc-radius);margin:var(--tc-gap) 0;overflow:hidden}.tcr .bar i{display:block;height:100%;background:var(--plate);border-radius:var(--tc-radius)}' +
    '.tcr .schips{display:flex;flex-wrap:wrap;gap:var(--tc-gap)}.tcr .sc{background:var(--bg);border:1px solid var(--ln);border-radius:var(--tc-radius);padding:var(--tc-btn-pad);font-size:var(--tc-font-sm);font-weight:600}.tcr .sc.top{border-color:var(--plate);border-width:2px}.tcr .sc small{font-weight:400;opacity:.7}' +
    '.tcr .dlt{font-size:var(--tc-font-sm);font-weight:700;border-radius:var(--tc-radius);padding:2px 8px}.tcr .dlt.up{background:var(--card2);color:var(--ok)}.tcr .dlt.dn{background:var(--amber-bg);color:var(--warn)}.tcr .dlt.eq{background:var(--bg)}' +
    
    '.tcr textarea{width:100%;background:var(--bg);color:var(--ink);border:1px solid var(--ln);border-radius:var(--tc-radius);padding:var(--tc-card-pad);font:inherit;min-height:64px}.tcr .sug{display:block;width:100%;text-align:left;margin:1pt 0}.tcr .plist{margin:var(--tc-gap) 0;padding-left:22px}.tcr .plist li{padding:4px 0;font-weight:600}.tcr .alt{margin-top:var(--tc-gap)}.tcr .alt summary{min-height:var(--tc-btn-min);display:flex;align-items:center;cursor:pointer;font-weight:600}' +
    '.tcr .nlrow{display:flex;align-items:center;gap:var(--tc-gap);margin:var(--tc-gap) 0}.tcr .nlrow .badge{font-size:var(--tc-font-sm)}' +
    '.tcr .devrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:4px 0}.tcr .devbtn{min-height:var(--tc-btn-sm);min-width:0;padding:2px 8px;font-size:var(--tc-font-xs);font-weight:700}.tcr .devchips{display:flex;gap:4px;flex-wrap:wrap;margin:6px 0}.tcr .devchips button{flex:0 0 auto;min-height:var(--tc-btn-sm);min-width:0;padding:4px 10px;font-size:var(--tc-font-xs);font-weight:700}.tcr .devchips button[aria-pressed="true"],.tcr .devopt.on{background:var(--ink);color:var(--bg);border-color:var(--ink)}.tcr .devopt.on .mu{color:var(--bg);opacity:.85}';

  /** @param {Row} row @param {{pending:Record<string,boolean>, rejected:Record<string,boolean>}} view @returns {string} D17: a per-set dot only while something is unsaved or rejected, nothing otherwise */
  function dotHtml(row, view) {
    var ids = row.cells.map(function (c) { return c.opId; }).filter(Boolean);
    var rej = ids.some(function (i) { return view.rejected[i]; });
    var pend = ids.some(function (i) { return view.pending[i]; });
    if (!rej && !pend) return '';
    return '<span class="dw" title="' + (rej ? 'abgelehnt, bitte prüfen' : 'lokal gespeichert, noch nicht gesichert') + '"><span class="dot' + (rej ? ' err' : '') + '"></span></span>';
  }
  /** @param {Cell} c @returns {string} */
  function cellTxt(c) { return (c.weightRaw === '' ? '–' : esc(c.weightRaw)) + ' kg × ' + c.reps + (c.rir != null ? ' @ RIR ' + c.rir : ''); }
  /** Human label of a round/set row: "Runde 2 · nur A1 · Übungsname" (superset) or "Satz 2". @param {Exercise} ex @param {Row} row @returns {string} escaped HTML */
  function rowLabel(ex, row) {
    if (ex.kind !== 'superset') return 'Satz ' + row.no;
    var k = row.soloPart || 0;
    return 'Runde ' + row.no + (row.solo ? ' · nur A' + (k + 1) + (ex.parts[k] ? ' · ' + esc(ex.parts[k].name) : '') : '');
  }
  /** @param {Exercise} ex @param {Row} row @returns {string} values of the used cells; a superset round names A1/A2 per line */
  function rowTxt(ex, row) {
    if (ex.kind !== 'superset') return usedCells(ex, row).map(cellTxt).join(' | ') + (row.solo ? ' <span class="mu">nur diese Übung</span>' : '');
    var cells = usedCells(ex, row);
    return row.solo ? cellTxt(cells[0]) : cells.map(function (c, k) { return 'A' + (k + 1) + ' ' + cellTxt(c); }).join('<br>');
  }
  /** @param {string} lab @param {number} pi @param {Cell} c @param {Exercise} ex @param {Deps} deps @returns {string} */
  function stepperW(lab, pi, c, ex, deps) {
    var ht = weightHint(c.weightRaw, deps);
    return '<div class="stp"><span class="lab">' + esc(lab) + '</span><button data-act="wstep" data-part="' + pi + '" data-d="-1" aria-label="weniger">−</button>' +
      '<input class="wi" data-wi="' + pi + '" type="text" inputmode="decimal" autocomplete="off" aria-label="Gewicht ' + esc(lab) + '" value="' + esc(c.weightRaw) + '" placeholder="kg"><button data-act="wstep" data-part="' + pi + '" data-d="1" aria-label="mehr">+</button></div>' +
      '<div class="hint" id="tcr-h' + pi + '">' + esc(ht) + '</div>';
  }
  /** @param {number} pi @param {Cell} c @returns {string} */
  function stepperR(pi, c) {
    return '<div class="stp"><span class="lab">Wdh.</span><button data-act="rep" data-part="' + pi + '" data-d="-1" aria-label="weniger">−</button><span class="v">' + c.reps + '</span><button data-act="rep" data-part="' + pi + '" data-d="1" aria-label="mehr">+</button></div>';
  }
  /** @param {number|null} cur current RIR (null = not chosen) @param {number} d step @param {{min:number,max:number}|null} tg target range @returns {number} RIR 0-5; the first tap starts at the target range (+ at its min, - at its max) */
  function stepRir(cur, d, tg) {
    if (cur == null) return tg ? (d > 0 ? tg.min : tg.max) : (d > 0 ? 1 : 2);
    return Math.max(0, Math.min(5, cur + d));
  }
  /** RIR stepper (-/+, 0-5) plus 1-tap quick chips (0-4) for fast gym logging; the planned target range is marked. @param {number} pi @param {Cell} c @param {Exercise} ex @returns {string} */
  function chipsRir(pi, c, ex) {
    var tg = ex.parts[pi] && ex.parts[pi].targetRir || ex.targetRir || null;
    var inT = tg && c.rir != null && c.rir >= tg.min && c.rir <= tg.max;
    var quick = '<div class="rirbar" role="group" aria-label="RIR Schnellwahl">' + [0, 1, 2, 3, 4].map(function (v) {
      var isTg = !!(tg && v >= tg.min && v <= tg.max);
      return '<button type="button" data-act="rirset" data-part="' + pi + '" data-v="' + v + '" aria-pressed="' + (c.rir === v ? 'true' : 'false') + '"' + (isTg ? ' class="tg"' : '') + ' aria-label="RIR ' + v + '">' + v + '</button>';
    }).join('') + '</div>';
    return '<div class="stp" id="tcr-rir' + pi + '"><span class="lab" title="RIR = Wiederholungen, die du noch geschafft hättest">Reserve (RIR)</span><button data-act="rirstep" data-part="' + pi + '" data-d="-1" aria-label="RIR weniger">−</button>' +
      '<span class="v">' + (c.rir == null ? '–' : c.rir) + (tg ? ' <small class="mu">' + (inT ? '✓ Ziel ' : 'Ziel ') + tg.min + '–' + tg.max + '</small>' : '') + '</span>' +
      '<button data-act="rirstep" data-part="' + pi + '" data-d="1" aria-label="RIR mehr">+</button></div>' + quick;
  }
  /**
   * D111 "Ziel": target weight (the prefilled/progressed value), rep range and RIR of one cell. A back-off row uses the back-off range; a part its own range/RIR
   * (old persisted states without part ranges fall back to the exercise's).
   * @param {Exercise} ex @param {Row} row @param {number} pi @returns {string} '' when nothing is known
   */
  function targetText(ex, row, pi) {
    var pt = ex.parts[pi] || ex.parts[0];
    var c = row.cells[pi] || row.cells[0];
    var rr = row.role === 'backoff' && ex.backoffRepRange ? ex.backoffRepRange : (pt.repRange || ex.repRange);
    var rir = pt.targetRir || ex.targetRir;
    var bits = [];
    if (c && c.tgtKg) bits.push(esc(c.tgtKg) + ' kg');
    if (rr) bits.push(rr.min + '–' + rr.max + ' Wdh.' + (rir && row.role !== 'backoff' ? ' @ RIR ' + rir.min + '–' + rir.max : '')); // the back-off RIR is rir.multi, not the top-set target
    return bits.length ? 'Ziel ' + bits.join(' · ') : '';
  }
  /** @param {Exercise} ex @param {Row} row @param {Deps} deps @returns {string} */
  function activeCard(ex, row, deps) {
    var superset = ex.kind === 'superset';
    var label = superset ? '' : 'Satz ' + row.no + (row.role === 'top' ? ' · Top-Set' : row.role === 'backoff' ? ' · Back-off' : '');
    var h = '<div class="act"><div class="row"><b>' + (superset ? rowLabel(ex, row) : esc(label)) + '</b>' + (row.unplanned ? ' <span class="mu">ungeplant</span>' : '') + (row.editing ? ' <span class="badge">Korrektur</span>' : '') + '<span class="sp"></span>' +
      (!superset && targetText(ex, row, 0) ? '<span class="ziel" id="tcr-ziel">' + targetText(ex, row, 0) + '</span>' : '') + '</div>';
    usedCells(ex, row).forEach(function (c) {
      var pi = row.cells.indexOf(c);
      var inner = stepperW(superset ? 'kg' : 'Gewicht', pi, c, ex, deps) + stepperR(pi, c) + chipsRir(pi, c, ex);
      h += superset ? '<div class="half"><b>A' + (pi + 1) + '</b> <span class="mu">' + esc(ex.parts[pi].name) + '</span>' + (targetText(ex, row, pi) ? ' <div class="ziel">' + targetText(ex, row, pi) + '</div>' : '') + inner + '</div>' : inner;
    });
    var prevDone = null;
    if (!superset && !row.editing && row.cells[0] && row.cells[0].rir == null) {
      for (var ri = ex.rows.length - 1; ri >= 0; ri--) {
        var cand = ex.rows[ri];
        if (cand !== row && cand.status === 'done' && cand.cells[0] && cand.cells[0].rir != null) { prevDone = cand; break; }
      }
    }
    if (prevDone) h += '<button type="button" class="quickcopy" data-act="copylast">Wie Satz ' + prevDone.no + ': ' + cellTxt(prevDone.cells[0]) + '</button>';
    h += '<div class="acts"><button class="ok" data-act="ok"' + (canConfirm(ex, row) ? '' : ' disabled') + '>' + (row.editing ? 'Korrektur speichern' : (superset ? 'Runde OK' : 'Satz OK')) + '</button>' +
      (row.editing ? '<button data-act="canceledit" data-no="' + row.no + '">Abbrechen</button>' : '<button data-act="skipset">' + (superset ? 'Runde' : 'Satz') + ' überspringen</button>') + '<button data-act="delrow" data-no="' + row.no + '">' + (superset ? 'Runde' : 'Satz') + ' löschen</button></div></div>';
    return h;
  }
  /** @param {Exercise} ex @param {number} exIdx @param {Deps} deps @param {{pending:Record<string,boolean>, rejected:Record<string,boolean>}} view @param {State} [st] the session (for the earlier/later buttons) @returns {string} */
  function exerciseHtml(ex, exIdx, deps, view, st) {
    var ar = activeRow(ex);
    var shDev = st && ex.kind === 'single' ? sharedDeviceAt(deps.boot, ex.parts[0].exerciseId, st.gymId) : null; // E-9: shared link at this gym
    var h = '<div class="card"><div class="row"><h2>' + esc(ex.name) + '</h2><span class="sp"></span>' + (ex.kind === 'single' && ex.parts[0].gymBound && !shDev ? '<label class="chk" title="Angehakt: Gerät wird neu kalibriert (keine Lastanpassung). Abwählen: Kalibrierung überspringen, normale Lastvorschläge."><input type="checkbox" data-act="devchk"' + (ex.parts[0].newDevice ? ' checked' : '') + '> Kalibrieren</label>' : '') + (ex.unmapped ? '<span class="badge">neu – Zuordnung später</span>' : '') + '</div>';
    if (ex.unplanned) h += '<div class="mu">ungeplante Übung</div>';
    if (ex.weekRepeat) h += '<div class="note cal tcr-weekrepeat"><span class="badge">Wiederholung</span> Diese Übung wurde diese Woche schon an einem anderen Tag trainiert (oder ist dafür geplant).</div>';
    var hasDevCat = !!(deps.boot && deps.boot.deviceCtx && Array.isArray(deps.boot.deviceCtx.catalog) && deps.boot.deviceCtx.catalog.length);
    if (ex.kind === 'single') {
      var devName = deviceNameFor(deps.boot, ex.parts[0].exerciseId, ex.parts[0].equipmentId);
      if (devName && hasDevCat) h += '<div class="devrow"><span class="mu">Gerät: ' + esc(devName) + '</span><button type="button" class="devbtn" data-act="devopen" data-part="0" aria-label="Gerät ändern">Ändern</button></div>';
      else if (devName) h += '<div class="mu">Gerät: ' + esc(devName) + '</div>';
      else if (hasDevCat) h += '<div class="devrow"><button type="button" class="devbtn" data-act="devopen" data-part="0">Gerät wählen</button></div>';
    }
    if (ex.src && ex.kind === 'single' && !(st && ex.parts[0].exerciseId)) h += '<div class="mu">' + esc(ex.src) + '</div>'; // a single exercise shows the previous-round table (with RIR) instead; a superset shows one line per part (D162)
    if (ex.kind === 'single' && st && ex.parts[0].exerciseId) h += prevRoundHtml(lastRows(deps.boot, ex.parts[0].exerciseId, st.gymId));
    if (ex.kind === 'superset' && st) ex.parts.forEach(function (pt, k) { // D162: history and cue per part (user report 28.11.2026: only A1 was shown)
      var rows = pt.exerciseId ? lastRows(deps.boot, pt.exerciseId, st.gymId) : [];
      var cue = (ex.cue || '').split(' | ').filter(function (/** @type {string} */ c) { return c.indexOf(pt.name + ':') === 0; })[0];
      var pDev = deviceNameFor(deps.boot, pt.exerciseId, pt.equipmentId);
      var pDevBtn = hasDevCat ? ' <button type="button" class="devbtn" data-act="devopen" data-part="' + k + '" aria-label="Gerät für ' + esc(pt.name) + ' wählen">' + (pDev ? 'Ändern' : 'Gerät wählen') + '</button>' : '';
      h += '<div class="mu"><b>A' + (k + 1) + ' ' + esc(pt.name) + '</b>' + (pDev ? ' · Gerät: ' + esc(pDev) : '') + pDevBtn + (cue ? ' · <span class="cue" style="font-weight:600">' + esc(cue.slice(pt.name.length + 2)) + '</span>' : '') + (rows.length ? '<br>' + esc(srcText(rows)) : '') + '</div>';
    });
    if (shDev && st) { var shHint = sharedDeviceHint(deps.boot, ex.parts[0].exerciseId, st.gymId); if (shHint) h += '<div class="mu">' + esc(shHint) + '</div>'; } // E-9 spec step 5
    if (ex.cue && ex.kind !== 'superset') h += '<div class="cue">' + esc(ex.cue) + '</div>'; // D114: the training cue is what the runner shows; the internal note stays collapsed; a superset's cue is per part (D162)
    if (ex.note) h += '<details class="inote"><summary>Interne Notiz</summary>' + esc(ex.note) + '</details>';
    if (ex.unmapped) h += '<div class="mu" style="color:var(--amber)">nicht zugeordnet: zählt noch nicht zum Wochenvolumen <button data-act="map" data-ex="' + exIdx + '">Zuordnen</button></div>'; // D171: reopen the mapping sheet after "Später"
    if (ex.kind === 'single' && ex.parts[0].gymBound) {
      var nd = ex.parts[0].newDevice;
      if (nd) h += '<div class="mu">Neues Gerät: Sätze zählen als Kalibrierung, nicht für Progression.</div>';
    }
    var ssBox = ex.kind === 'superset' && ex.rows.some(function (r) { return r.status !== 'deleted'; });
    if (ssBox) h += '<div class="ssbox" role="group" aria-label="Supersatz"><div class="sshead">Supersatz · ' + ex.parts.map(function (pt, k) { return 'A' + (k + 1) + ' ' + esc(pt.name); }).join(' + ') + '</div>';
    ex.rows.forEach(function (row) {
      if (row.status === 'deleted') return;
      var n = ex.kind === 'superset' ? '' : '<span class="n">' + row.no + '</span>';
      var valHd = ex.kind === 'superset' ? '<span class="rl">' + rowLabel(ex, row) + '</span><br>' : '';
      var dot = dotHtml(row, view);
      var edit = (canEdit(row) ? '<button data-act="edit" data-no="' + row.no + '">Ändern</button>' : '') + '<button data-act="delrow" data-no="' + row.no + '" aria-label="' + (ex.kind === 'superset' ? 'Runde ' : 'Satz ') + row.no + ' löschen">Löschen</button>';
      if (row === ar) { h += activeCard(ex, row, deps); return; }
      if (row.status === 'skipped') h += '<div class="srow skipped">' + n + '<span class="val"><s>' + rowLabel(ex, row) + '</s></span><span class="mu">übersprungen</span><span class="sp"></span>' + dot + edit + '</div>';
      else if (row.status === 'done') h += '<div class="srow">' + n + '<span class="val">' + valHd + rowTxt(ex, row) + '</span>' + (row.corrected ? '<span class="badge">korrigiert</span>' : '') + (row.unplanned ? '<span class="mu">ungeplant</span>' : '') + '<span class="sp"></span>' + dot + edit + '</div>';
      else h += '<div class="srow">' + n + '<span class="val">' + valHd + rowTxt(ex, row) + '</span><span class="mu">' + esc(row.role === 'top' ? 'Top-Set' : row.role === 'backoff' ? 'Back-off' : '') + '</span><span class="sp"></span>' + edit + '</div>';
      if (row.status === 'done' && ex.loadCheck && ex.loadCheck.rowNo === row.no) h += loadCheckHtml(ex); // E-6: banner directly under the logged set chip
      if (row.status === 'done' && row.role === 'top' && ex.backoff) h += '<div class="note"><b>Back-off-Vorschlag: ' + fmtNum(ex.backoff.weight) + ' kg</b>' + (ex.backoff.hint ? ' (' + esc(ex.backoff.hint) + ')' : '') + (ex.backoff.next ? '<br>Nächstes Mal Top-Set: ' + esc(ex.backoff.next) : '') + '</div>';
    });
    if (ssBox) h += '</div>';
    if (!ex.rows.length) h += '<div class="mu">Keine Sätze geplant. „Satz hinzufügen“ legt einen an.</div>';
    else if (activeIdx(ex) < 0 && !ar) h += '<div class="note">Übung fertig. Weiter mit der nächsten Übung (Tab oben).</div>';
    var fin = ex.rows.length && activeIdx(ex) < 0 && !ar;
    h += '<div class="acts"><button data-act="addset">' + (ex.kind === 'superset' ? 'Ganze Runde +' : 'Satz hinzufügen') + '</button>' +
      (ex.kind === 'single' && st && ex.parts[0].exerciseId && !ex.parts[0].gymBound ? '<button data-act="maxload" title="Neue Basis messen: frühere Arbeitsgewichte dieser Übung werden angepasst">Max-Load messen</button>' : '') +
      (ex.kind === 'superset' ? ex.parts.map(function (_pt, k) { return '<button data-act="addset" data-part="' + k + '" title="Zusatzsatz nur für ' + esc(_pt.name) + '">Extra-Satz A' + (k + 1) + '</button>'; }).join('') : '') + (fin && st && nextExIdx(st, exIdx) >= 0 ? '<button data-act="nextex">Nächste Übung</button>' : '') + (activeIdx(ex) >= 0 ? '<button data-act="skipex">Übung überspringen</button>' : '') + '</div>';
    if (st && st.exercises.length > 1) {
      var up = exIdx > 0, dn = exIdx < st.exercises.length - 1;
      if (up || dn) h += '<div class="acts"><button data-act="exup"' + (up ? '' : ' disabled') + '>↑ früher</button><button data-act="exdown"' + (dn ? '' : ' disabled') + '>↓ später</button></div>';
    }
    if (st && unstarted(ex)) { // an exercise that has not started yet can be replaced by an alternative or split from a superset
      h += '<div class="acts">' + ex.parts.map(function (pt, k) {
        return '<button data-act="swapex" data-part="' + k + '">' + (ex.kind === 'superset' ? 'Alternative: ' + esc(pt.name) : 'Alternative wählen') + '</button>'; }).join('');
      if (ex.kind === 'superset') h += '<button data-act="sssplit">Supersatz trennen</button>'; // D156
      h += '</div>';
    }
    if (st && ex.kind === 'single' && !ex.topSet && st.exercises.some(function (o, k) { return k !== exIdx && o.kind === 'single' && !o.topSet && unstarted(o); })) h += '<div class="acts"><button data-act="ssopen">Supersatz bilden</button></div>'; // D163: also with rows already logged — makeSuperset keeps them as solo A1 rounds
    return h + '</div>';
  }
  /** @param {string} q @param {any} boot @returns {string[]} up to 3 alias names containing a token of the query */
  function suggest(q, boot) {
    var alias = (boot && boot.exerciseAlias) || {};
    var tk = String(q || '').toLowerCase().split(/[\s\-–,()]+/).filter(function (x) { return x.length >= 3; });
    if (!tk.length) return [];
    return Object.keys(alias).map(function (k) { return { k: k, sc: tk.filter(function (x) { return k.indexOf(x) >= 0; }).length }; })
      .filter(function (x) { return x.sc > 0; }).sort(function (a, b) { return b.sc - a.sc; }).slice(0, 3).map(function (x) { return x.k; });
  }
  /** @param {string} name @param {any} boot @returns {string} */
  function sugsHtml(name, boot) {
    var v = String(name || '').trim();
    var alias = (boot && boot.exerciseAlias) || {};
    var exact = !!v && Object.prototype.hasOwnProperty.call(alias, v.toLowerCase());
    var l = suggest(v, boot);
    return (l.length ? '<div class="mu">Vorschläge aus der Übungsliste</div>' + l.map(function (n) { return '<button class="sug" data-act="sug" data-name="' + esc(n) + '">' + esc(n) + '</button>'; }).join('') : '') +
      (v && !exact ? '<div class="note cal"><span class="badge">neu – Zuordnung später</span> Wird so gespeichert, wie du es schreibst; zählt erst nach der Zuordnung zum Wochenvolumen.</div>' : '');
  }
  /** @param {any} rp @returns {any} */
  function selectedPlanResult(rp) {
    var r = rp && rp.res;
    return rp && rp.showOriginal && r && r.originalResult ? r.originalResult : r;
  }
  /** @param {any} rp @param {any} selected @returns {{msg:string,code:string}|null} */
  function planOverrideWarning(rp, selected) {
    if (!rp || !rp.res || !selected) return null;
    if (selected === rp.res && rp.res.revision && rp.res.revision.state === 'unresolved') {
      var reason = String(rp.res.revision.message || 'Der überarbeitete Plan ist nicht vollständig geprüft.');
      return { msg: 'Warnung: ' + reason + (reason.indexOf('trotzdem') >= 0 ? '' : ' Du kannst trotzdem starten oder den Originalplan wiederherstellen.'), code: String(rp.res.revision.code || 'unresolved') };
    }
    if (selected && (selected.ok === false || selected.validation && selected.validation.ok === false)) {
      var original = !!(rp && rp.showOriginal && rp.res && selected === rp.res.originalResult);
      var hardReason = original ? 'Der Originalplan besteht die Regelprüfung nicht.' : 'Der Plan besteht die Regelprüfung nicht.';
      return { msg: 'Warnung: ' + hardReason + ' Du kannst trotzdem starten oder ' + (original ? 'die Überarbeitung' : 'den Originalplan') + ' wiederherstellen.', code: 'hard_fail' };
    }
    return null;
  }
  /**
   * D202: a plan whose learning snapshot is unverified still starts - the server rechecks the snapshot and excludes the session
   * from the duration calibration (§5.3) - so the start view says that instead of blocking. The locked duration scope mismatch
   * is a different condition (plan.learningScopeMismatch) and keeps its own block in startPlanGate.
   * @param {any} plan @returns {string} hint text, '' when the snapshot is verified or unknown
   */
  function unverifiedHint(plan) {
    if (!plan || !(plan.learningSnapshotUnverified === true || plan.learningVerified === false)) return '';
    /** @type {Record<string,string>} */
    var why = {
      mode_off: 'Kontinuierliches Lernen ist ausgeschaltet (Einstellungen)', stale_context: 'der Lern-Kontext hat sich seit dem Planen geändert', scope_mismatch: 'die Dauer-Kalibrierung passt nicht zum Planumfang',
      snapshot_too_large: 'der Plan-Snapshot ist zu groß', snapshot_conflict: 'der gespeicherte Snapshot ist widersprüchlich', context_busy: 'der Lern-Kontext war gerade gesperrt', snapshot_error: 'der Snapshot konnte nicht gespeichert werden', cached_boot: 'Plan aus dem Zwischenspeicher, wird noch geprüft', unknown: 'Lern-Kontext zum Planen nicht bestätigt'
    };
    var reason = plan.learningReason ? why[String(plan.learningReason)] : '';
    return 'Lern-Kontext nicht verifiziert' + (reason ? ' (' + reason + ')' : '') + ': die Einheit startet, zählt aber nicht zur Dauer-Kalibrierung.';
  }
  /**
   * D168: which plan may be started for the form's gym. The shown plan (ui.rp) starts only while the form still matches
   * what was planned (gym/budget/type/day); changed inputs re-plan instead of starting a stale plan. The bootstrap plan
   * is a fallback only when no plan was requested (offline) AND its gym matches the chosen one (or is unknown) - a plan
   * of another gym is never started silently. D202: a locked duration scope mismatch never starts, a mere unverified
   * learning snapshot does (it only leaves the calibration out).
   * Offline/disconnect mode (o.offline, rp.offline, or explicit allowOfflineFallback on rp.err) starts with a matching
   * cached bootstrap plan or an empty ad-hoc local session so workouts can always be logged offline.
   * @param {{form:{gym:string,bud:string,type:string,readiness?:string}, rp:any, bootPlan:any, today:string, canPlan:boolean, override?:boolean, offline?:boolean, allowOfflineFallback?:boolean}} o
   * @returns {{start:boolean, plan:any, msg:string, replan:boolean, override?:boolean, revisionCode?:string, offlineFallback?:boolean}}
   */
  function startPlanGate(o) {
    var fm = o.form || { gym: '', bud: '', type: '' };
    var gi = String(fm.gym || '').trim();
    var rp = o.rp;
    var bp = o.bootPlan;
    var offlineFallback = !!(o.offline || (rp && rp.offline) || (o.allowOfflineFallback && rp && rp.err));
    if (rp && rp.busy && !offlineFallback) return { start: false, plan: null, msg: 'Plan wird berechnet, einen Moment.', replan: false };
    var selected = selectedPlanResult(rp);
    var shown = selected && selected.plan ? selected.plan : null;
    if (offlineFallback && !shown) {
      var matchingBoot = (bp && (!bp.gymId || String(bp.gymId) === gi) && !bp.learningScopeMismatch) ? bp : undefined;
      return { start: true, plan: matchingBoot, msg: '', replan: false, offlineFallback: true };
    }
    if (o.canPlan && !shown) return { start: false, plan: null, msg: 'Der Plan ist noch nicht geladen. Bitte \u201ePlan neu laden\u201c tippen.', replan: true };
    if (shown) {
      var fresh = rp.day === o.today && rp.in && rp.in.gym === gi && rp.in.bud === String(fm.bud == null ? '' : fm.bud).trim() && rp.in.type === String(fm.type == null ? '' : fm.type).trim() && String(rp.in.readiness || '') === String(fm.readiness || '');
      if (fresh) {
        if (shown.learningScopeMismatch) return { start: false, plan: null, msg: 'Die Dauer-Kalibrierung passt nicht zum Planumfang. Der Plan ist gesperrt, bitte \u201eNeu planen\u201c tippen.', replan: true };
        var overrideWarning = planOverrideWarning(rp, selected);
        if (overrideWarning) {
          if (o.override !== true) return { start: false, plan: null, msg: overrideWarning.msg, replan: false, override: false };
          return { start: true, plan: shown, msg: overrideWarning.msg, replan: false, override: true, revisionCode: overrideWarning.code };
        }
        return { start: true, plan: shown, msg: '', replan: false, override: false };
      }
      return { start: false, plan: null, msg: 'Form passt nicht mehr zum geladenen Plan (Gym/Zeit/Einheit/Tag/Bereitschaft) \u2014 bitte \u201eNeu planen\u201c tippen.', replan: true };
    }
    if (bp && bp.gymId && String(bp.gymId) !== gi) return { start: false, plan: null, msg: 'Der geladene Plan ist f\u00fcr ' + gymLabel(String(bp.gymId)) + ', nicht f\u00fcr ' + gymLabel(gi) + '. Bitte \u201eNeu planen\u201c tippen.', replan: !!o.canPlan };
    if (bp && bp.learningScopeMismatch) return { start: false, plan: null, msg: 'Die Dauer-Kalibrierung passt nicht zum Planumfang. Der Plan ist gesperrt, bitte \u201eNeu planen\u201c tippen.', replan: !!o.canPlan };
    return { start: true, plan: bp || undefined, msg: '', replan: false };
  }
  /**
   * Overview list of the plan before start: a superset has no `name`/`sets` of its own (it carries `parts` + `rounds`), so it is spelled out from its parts.
   * @param {any[]} exs @returns {string}
   */
  function planListHtml(exs) {
    if (!exs || !exs.length) return '';
    return '<ol class="plist">' + exs.map(function (/** @type {any} */ e) {
      var parts = e.parts && e.parts.length ? e.parts : null;
      if (e.kind === 'superset' || (parts && parts.length > 1)) {
        var n = (e.rounds || []).length;
        return '<li class="ss"><b>Supersatz</b>' + (n ? ' <span class="mu">' + n + ' Runden</span>' : '') + '<ul>' + (parts || []).map(function (/** @type {any} */ p) {
          return '<li>' + esc(p.name || p.exerciseId || '') + '</li>'; }).join('') + '</ul></li>';
      }
      return '<li>' + esc(e.name || e.exerciseId || (parts && parts[0] && (parts[0].name || parts[0].exerciseId)) || '') + (e.sets && e.sets.length ? ' <span class="mu">' + e.sets.length + ' Sätze</span>' : '') + '</li>';
    }).join('') + '</ol>';
  }
  /**
   * Planned (pending) sets of the open session per muscle group, from the form catalogue's muscle mapping
   * (direct = 1.0, secondary/indirect = 0.5 - same fractional rule as Rules.volumeWeek / muscle_map.md).
   * @param {State} st @returns {Record<string, number>} group name (lower-case) -> fractional sets
   */
  function projGroups(st) {
    var P = /** @type {any} */ (globalThis).TcPicker; var c = P && P.get && P.get();
    /** @type {Record<string, number>} */ var proj = {};
    if (!c || !Array.isArray(c.exercises) || !st) return proj;
    /** @type {Record<string, any>} */ var byId = {};
    c.exercises.forEach(function (/** @type {any} */ e) { byId[String(e.exerciseId)] = e; });
    st.exercises.forEach(function (ex) {
      (ex.rows || []).forEach(function (row) {
        if (row.status !== 'pending') return;
        (ex.parts || []).forEach(function (pt, pi) {
          if (!row.cells || !row.cells[pi]) return;
          var e = pt.exerciseId ? byId[String(pt.exerciseId)] : null;
          var prim = e && Array.isArray(e.primaryMuscles) ? e.primaryMuscles : [];
          var sec = e && Array.isArray(e.secondaryMuscles) ? e.secondaryMuscles : [];
          prim.forEach(function (/** @type {any} */ m) { var k = String(m).toLowerCase(); proj[k] = (proj[k] || 0) + 1; });
          sec.forEach(function (/** @type {any} */ m) { var k = String(m).toLowerCase(); proj[k] = (proj[k] || 0) + 0.5; });
        });
      });
    });
    return proj;
  }
  /** The "Woche" sheet: one bar per muscle group - current week (api_weekVolume) + projected after this session, with the corridor (ideal range). @param {State} st @param {{now:number, ui:any}} v @returns {string} */
  function weekSheetHtml(st, v) {
    var w = v.ui.week || { state: '', data: null, err: '' };
    var head = '<div class="sheet"><div class="in"><div class="row"><h2>Muskelbelastung der Woche (Fr-Do)</h2><span class="sp"></span><button data-act="closesheet">Schließen</button></div>';
    if (w.state === 'loading') return head + '<div class="mu">wird geladen …</div></div></div>';
    if (w.state === 'err' || !w.data) return head + '<div class="mu" style="color:var(--red)">' + esc(w.err || 'Keine Daten.') + '</div><div class="acts"><button data-act="weekreload">Erneut laden</button></div></div></div>';
    var proj = projGroups(st);
    var rows = (w.data.groups || []).map(function (/** @type {any} */ g) {
      var p = proj[String(g.group || g.name || '').toLowerCase()] || 0; // g.group = English muscle id (same key as ExerciseMuscle); g.name is the German display label
      var cur = Number(g.frac) || 0, after = cur + p;
      var scaleMax = Math.max(24, after + 2, g.cap != null ? g.cap + 2 : 0);
      var pct = function (/** @type {number} */ x) { return Math.min(100, Math.max(0, x / scaleMax * 100)).toFixed(1) + '%'; };
      var c = g.corridor;
      var track = '<div style="position:relative;height:14px;background:var(--card2);border-radius:var(--tc-radius);overflow:hidden" aria-hidden="true">' +
        (c ? '<div style="position:absolute;top:0;bottom:0;left:' + pct(c[0]) + ';width:calc(' + pct(c[3]) + ' - ' + pct(c[0]) + ');background:var(--chart-seg-a)"></div>' : '') +
        (c ? '<div style="position:absolute;top:0;bottom:0;left:' + pct(c[1]) + ';width:calc(' + pct(c[2]) + ' - ' + pct(c[1]) + ');background:var(--chart-seg-b)"></div>' : '') +
        (g.cap != null ? '<div style="position:absolute;top:0;bottom:0;left:' + pct(g.cap) + ';width:2px;background:var(--bad)"></div>' : '') +
        '<div title="aktuell" style="position:absolute;top:2px;bottom:2px;left:0;width:' + pct(cur) + ';background:var(--info);border-radius:4px"></div>' +
        (p > 0 ? '<div title="nach dieser Einheit" style="position:absolute;top:2px;bottom:2px;left:' + pct(cur) + ';width:' + pct(p) + ';background:var(--plate);border-radius:4px"></div>' : '') +
        '</div>';
      return '<div style="margin:0 0 12px" role="group" aria-label="' + esc(String(g.name || '')) + ' ' + cur + ' plus ' + p + ' geplante Sätze">' +
        '<div style="display:flex;justify-content:space-between;gap:8px"><strong>' + esc(String(g.name || '')) + '</strong><span class="mu">' + cur + (p > 0 ? ' → ' + (Math.round(after * 10) / 10) : '') + ' Sätze</span></div>' + track +
        (c ? '<div class="mu">Ziel ' + c[1] + '–' + c[2] + ' · akzeptabel ' + c[0] + '–' + c[3] + '</div>' : '') + '</div>';
    }).join('');
    return head + '<div class="mu">Balken: blau = aktueller Stand der Woche, gelb = zusätzlich nach dieser Einheit. Band = Idealbereich.</div>' + rows + '</div></div>';
  }
  /** Rule-based fallback when no agent answer arrives in time. @param {string} diff @returns {string} */
  function fallbackAssess(diff) { return 'Änderung übernommen: ' + String(diff || '').slice(0, 120); }
  /** @param {string} sheet @param {State} st @param {{now:number, ui:any}} v @param {Deps} _deps @returns {string} */
  function sheetHtml(sheet, st, v, _deps) {
    if (sheet === 'assess' && v.ui.assessPopup) {
      return '<div class="sheet"><div class="in" role="dialog" aria-labelledby="tcr-assess-title" aria-describedby="tcr-assess-text">' +
        '<h2 id="tcr-assess-title">Rückmeldung zur Änderung</h2><div class="note" id="tcr-assess-text">' + esc(v.ui.assessPopup) + '</div>' +
        '<div class="acts"><button id="tcr-assess-close" data-act="closesheet">Schließen</button></div></div></div>';
    }
    if (sheet === 'add') {
      var dr = v.ui.draft || { nn: '', ns: '', nt: '' };
      var curScheme = v.ui.addType || 'std';
      var schemeChips = '<div class="mu" id="tcr-addtype-l">Art</div><div class="row" role="group" aria-labelledby="tcr-addtype-l" style="flex-wrap:wrap;gap:6px">' + ADD_SCHEMES.map(function (x) {
        return '<button data-act="addtype" data-t="' + x[0] + '" aria-pressed="' + (x[0] === curScheme ? 'true' : 'false') + '">' + esc(x[1]) + '</button>'; }).join('') + '</div>' +
        '<div class="mu" id="tcr-addtype-hint">' + esc(addSchemeHint(curScheme, _deps && _deps.boot)) + '</div>';
      return '<div class="sheet"><div class="in"><div class="row"><h2>+ Übung</h2><span class="sp"></span><button data-act="closesheet">Schließen</button></div>' +
        '<div class="mu">Übung wählen (passend zu Einheit und Gym)</div><div id="tcr-picker"></div>' + schemeChips +
        '<label class="mu" for="tcr-nn">Gewählte Übung oder Name (Freitext)</label><input class="fld" id="tcr-nn" type="text" autocomplete="off" placeholder="z. B. Triceps Kickback" value="' + esc(dr.nn) + '">' +
        (v.ui.addMsg ? '<div class="note" id="tcr-amsg" style="border-color:var(--red)">' + esc(v.ui.addMsg) + '</div>' : '') + '<div id="tcr-sugs"></div><div class="row" style="margin-top:6px"><span>Sätze</span><span class="sp"></span><button data-act="nsets" data-d="-1">−</button><input class="wi" id="tcr-ns" type="text" inputmode="numeric" value="' + esc(dr.ns || '3') + '" style="flex:none;width:64px"><button data-act="nsets" data-d="1">+</button></div>' +
        '<label class="mu" for="tcr-nt">Notiz (optional)</label><textarea id="tcr-nt" placeholder="z. B. Gerät frei geworden">' + esc(dr.nt) + '</textarea><button class="ok" data-act="doadd">Hinzufügen</button></div></div>';
    }
    if (sheet === 'swap') {
      var sx = st.exercises[v.ui.swap ? v.ui.swap.i : -1];
      var sp = sx && v.ui.swap ? (sx.parts[v.ui.swap.part] || sx.parts[0]) : null;
      var curMode = v.ui.swapMode && SWAP_MODES.some(function (m) { return m[0] === v.ui.swapMode; }) ? v.ui.swapMode : detectSwapMode(sx, sp);
      return '<div class="sheet"><div class="in"><div class="row"><h2>Alternative</h2><span class="sp"></span><button data-act="closesheet">Schließen</button></div>' +
        '<div class="mu">Ersetzt ' + esc(sp ? sp.name : '') + ' für diese Einheit. Die Gewichte werden neu vorgeschlagen.</div>' +
        (v.ui.addMsg ? '<div class="note" style="border-color:var(--red)">' + esc(v.ui.addMsg) + '</div>' : '') +
        '<label class="mu" for="tcr-swapmode">Modus</label><select class="fld" id="tcr-swapmode" data-act="swapmode">' + SWAP_MODES.map(function (m) {
          return '<option value="' + m[0] + '"' + (curMode === m[0] ? ' selected' : '') + '>' + esc(m[1]) + '</option>';
        }).join('') + '</select><div class="mu" id="tcr-swapmode-hint">' + esc(swapModeHint(curMode, _deps && _deps.boot)) + '</div>' +
        '<label class="mu" for="tcr-swapreason">Grund des Tauschs</label><select class="fld" id="tcr-swapreason" data-act="swapreason">' + [['availability', 'Verfügbarkeit'], ['preference', 'Bewusste Präferenz'], ['other', 'Anderer Grund']].map(function (reason) {
          return '<option value="' + reason[0] + '"' + ((v.ui.swapReason || 'other') === reason[0] ? ' selected' : '') + '>' + reason[1] + '</option>';
        }).join('') + '</select><div class="mu">Nur „Bewusste Präferenz“ kann nach wiederholter Bestätigung eine Planpräferenz lernen; Verfügbarkeit wird nie dafür verwendet.</div><div id="tcr-picker"></div></div></div>';
    }
    if (sheet === 'ssmerge') {
      var mi = v.ui.ssFrom == null ? -1 : v.ui.ssFrom, mx = st.exercises[mi];
      var cands = st.exercises.map(function (o, k) { return { o: o, k: k }; }).filter(function (c) { return c.k !== mi && c.o.kind === 'single' && !c.o.topSet && unstarted(c.o); });
      return '<div class="sheet"><div class="in"><div class="row"><h2>Supersatz bilden</h2><span class="sp"></span><button data-act="closesheet">Schließen</button></div>' +
        '<div class="mu">' + esc(mx ? mx.name : '') + ' kombinieren mit:</div>' + cands.map(function (c) { return '<button class="sug" data-act="ssdo" data-j="' + c.k + '">' + esc(c.o.name) + '</button>'; }).join('') + '</div></div>';
    }
    if (sheet === 'maxload') {
      var ml = v.ui.ml || {}, mex = st.exercises[ml.i == null ? -1 : ml.i], mp = ml.pv;
      return '<div class="sheet"><div class="in"><div class="row"><h2>Max-Load messen</h2><span class="sp"></span><button data-act="closesheet">Schließen</button></div>' +
        '<div class="mu">' + esc(mex ? mex.name : '') + ': ein schwerer Satz (1–5 Wdh.). Aus Gewicht, Wdh. und RIR wird die neue Basis berechnet; alle früheren Arbeitsgewichte dieser Übung werden mit neu/alt skaliert.</div>' +
        '<div class="row"><label class="mu" for="tcr-mw">Gewicht (kg)</label><input class="fld" id="tcr-mw" type="text" inputmode="decimal" autocomplete="off" value="' + esc(ml.w || '') + '"></div>' +
        '<div class="row"><label class="mu" for="tcr-mr">Wdh.</label><input class="fld" id="tcr-mr" type="text" inputmode="numeric" autocomplete="off" value="' + esc(ml.reps || '') + '">' +
        '<label class="mu" for="tcr-mi">RIR</label><input class="fld" id="tcr-mi" type="text" inputmode="numeric" autocomplete="off" value="' + esc(ml.rir == null ? '0' : ml.rir) + '"></div>' +
        (ml.err ? '<div class="note" id="tcr-mlerr" style="border-color:var(--red)">' + esc(ml.err) + '</div>' : '') +
        (ml.done ? '<div class="note" id="tcr-mldone">Gespeichert: alle früheren Arbeitsgewichte × ' + esc(fmtNum(ml.done.factor)) + '. Gilt ab dem nächsten Laden der App; laufende Sätze bleiben unverändert.</div>' :
          mp ? '<div class="note" id="tcr-mlpv"><b>Faktor ' + esc(fmtNum(mp.factor)) + '</b>: e1RM alt ' + esc(fmtNum(mp.oldE1rm)) + ' kg → neu ' + esc(fmtNum(mp.newE1rm)) + ' kg. Alle früheren Arbeitsgewichte dieser Übung × ' + esc(fmtNum(mp.factor)) + '.</div>' +
            '<button class="ok" data-act="mlsave"' + (ml.busy ? ' disabled' : '') + '>Skalierung speichern</button>' : '') +
        (ml.done ? '' : '<div class="acts"><button data-act="mlpreview"' + (ml.busy ? ' disabled' : '') + '>' + (mp ? 'Neu berechnen' : 'Faktor berechnen') + '</button></div>') +
        (ml.undone ? '<div class="note" id="tcr-mlundone">Rückgängig gemacht: Skalierung vom ' + esc(ml.undone.date) + ' (× ' + esc(fmtNum(ml.undone.factor)) + ') gilt nicht mehr. Wirkt ab dem nächsten Laden der App.</div>' :
          ml.undo ? '<div class="note" id="tcr-mlundopv">Letzte Skalierung vom ' + esc(ml.undo.date) + ' (× ' + esc(fmtNum(ml.undo.factor)) + ') rückgängig machen?</div><button class="danger" style="background:var(--red);color:var(--danger-ink)" data-act="mlundoyes"' + (ml.busy ? ' disabled' : '') + '>Skalierung rückgängig machen</button>' :
          '<div class="acts"><button data-act="mlundo"' + (ml.busy ? ' disabled' : '') + '>Letzte Skalierung rückgängig</button></div>') + '</div></div>';
    }
    if (sheet === 'delrow') {
      var dx = st.exercises[v.ui.del ? v.ui.del.i : -1], dro = dx && dx.rows.filter(function (r) { return v.ui.del && r.no === v.ui.del.no; })[0];
      var what = dx && dx.kind === 'superset' ? 'Runde' : 'Satz';
      return '<div class="sheet"><div class="in" role="alertdialog"><h2>' + what + ' löschen?</h2><div class="note" id="tcr-delq">' + esc(dx ? dx.name : '') + ' · ' + what + ' ' + (dro ? dro.no : '') +
        ' wird aus der Einheit entfernt und zählt nicht mehr (Wochenvolumen, letzte Last).</div>' +
        '<button class="danger" data-act="delyes" style="background:var(--red);color:var(--danger-ink)">' + what + ' löschen</button><div class="acts"><button data-act="closesheet">Zurück</button></div></div></div>';
    }
    if (sheet === 'abort') {
      return '<div class="sheet"><div class="in" role="alertdialog"><h2>Einheit beenden?</h2><div class="note" id="tcr-abortq">' + esc(abortConfirmText(st)) + '</div>' +
        '<button class="danger" data-act="abortyes" style="background:var(--red);color:var(--danger-ink)">Einheit beenden</button><div class="acts"><button data-act="closesheet">Zurück</button></div></div></div>';
    }
    if (sheet === 'finish') {
      var el = Math.max(0, Math.round((v.now - st.startedAt) / 60000));
      var def = v.ui.finMin != null ? v.ui.finMin : st.finish.min != null ? st.finish.min : (el >= 5 && el <= 240 ? el : ''); // finMin = typed draft, survives re-renders (RPE tap, sync)
      var rpe = v.ui.rpe != null ? v.ui.rpe : st.finish.rpe;
      var chips = '';
      for (var i = 1; i <= 10; i++) chips += '<button data-act="rpe" data-v="' + i + '" class="' + (rpe === i ? 'on' : '') + '" style="flex:0 0 calc(20% - 5px)">' + i + '</button>';
      var fc = v.ui.finishContext || st.finish.context || { provided: false, interrupted: null, illness: null, unusualStress: null, travel: null };
      var flagHtml;
      if (fc.provided && (v.ui.fcedit || fc.interrupted || fc.illness || fc.unusualStress || fc.travel)) {
        flagHtml = [['interrupted', 'Unterbrochen'], ['illness', 'Krankheit'], ['unusualStress', 'Außergewöhnlicher Stress'], ['travel', 'Reise']].map(function (flag) {
          return '<button data-act="fcflag" data-v="' + flag[0] + '" class="' + (fc[flag[0]] === true ? 'on' : '') + '">' + flag[1] + ': ' + (fc[flag[0]] === true ? 'ja' : 'nein') + '</button>';
        }).join('');
      } else if (fc.provided) {
        flagHtml = '<div class="mu">Keine besonderen Umstände bestätigt.</div><button data-act="fcedit">Angaben ändern</button>';
      } else {
        flagHtml = '<button data-act="fcnormal">Keine Besonderheiten</button><button data-act="fcdetails">Besonderheiten angeben</button>';
      }
      return '<div class="sheet"><div class="in"><h2>Training abschließen</h2>' + finishSummaryHtml(finishSummary(st)) + '<div class="mu">Angaben optional; ohne Kontext keine Lern-Aktivierung.</div>' +
        '<label class="mu" for="tcr-fmin">Dauer (Min)</label><input class="fld" id="tcr-fmin" type="text" inputmode="numeric" autocomplete="off" placeholder="z. B. 62" value="' + esc(def) + '">' +
        '<div class="mu" style="margin:6px 0 2px">Session-RPE (1–10)</div><div class="chips">' + chips + '</div>' +
        '<div class="mu" style="margin:8px 0 2px">Trainingskontext</div><div class="acts">' + flagHtml + '</div><div class="mu" id="tcr-fmsg" style="color:var(--red)">' + esc(v.ui.finMsg || '') + '</div>' +
        '<button class="ok" data-act="finsave">Speichern</button><div class="acts"><button data-act="finlater">Später</button></div></div></div>';
    }
    if (sheet === 'nl') { // E-2.2: the draft lives in ui.nlDraft, so a re-render writes it back into the field (pitfall "Eingabe geht beim Neuzeichnen verloren")
      var nl = v.ui.nl || { busy: false, res: null, err: '', safety: '' };
      var draft = v.ui.nlDraft || '';
      return '<div class="sheet"><div class="in"><div class="row"><h2>Anweisung</h2><span class="sp"></span><button data-act="closesheet">Schließen</button></div>' +
        (nl.busy ? '<div class="mu" id="tcr-nlbusy">Wird verarbeitet …</div>' : '') +
        '<label class="mu" for="tcr-nltext">Anweisung (ein Satz, deutsch)</label><textarea id="tcr-nltext" placeholder="z. B. Kombiniere Bizeps mit Waden">' + esc(draft) + '</textarea>' +
        '<div class="acts"><button class="ok" data-act="nlsend"' + (nl.busy ? ' disabled' : '') + '>Senden</button></div>' +
        nlResultHtml(nl) + '</div></div>';
    }
    if (sheet === 'note') { // C1 (P7-6 note op): free-text note, kept in ui state so a re-render writes it back into the field
      var offToggle = v.canToggleOffline
        ? '<label class="chk" style="margin:8px 0 4px"><input type="checkbox" data-act="offlinetoggle"' + (v.manualOffline ? ' checked' : '') + '> Offline-Modus (Sätze lokal speichern, später übertragen)</label>'
        : '';
      return '<div class="sheet"><div class="in"><div class="row"><h2>Notiz</h2><span class="sp"></span><button data-act="closesheet">Schließen</button></div>' +
        '<label class="mu" for="tcr-notetext">Notiz (frei, max. 1000 Zeichen)</label><textarea id="tcr-notetext" maxlength="1000" placeholder="z. B. Schulter heute etwas steif">' + esc(v.ui.noteDraft || '') + '</textarea>' +
        '<div class="mu" id="tcr-notemsg" role="status" style="color:var(--red)">' + esc(v.ui.noteMsg || '') + '</div>' +
        '<div class="acts"><button class="ok" data-act="notesave">Notiz speichern</button></div>' + offToggle + '</div></div>';
    }
    if (sheet === 'devpick') {
      var dv = v.ui.dev || { i: st.cur, part: 0, q: '', man: '', linkGym: true };
      var dex = st.exercises[dv.i == null ? st.cur : dv.i];
      var dpt = dex && dex.parts && dex.parts[dv.part || 0];
      var opts = devOptionsFor(_deps && _deps.boot, st.gymId, dv.q, dv.man);
      var manChips = opts.manufacturers.length > 1
        ? '<div class="devchips" role="group" aria-label="Hersteller filtern">' +
          '<button type="button" data-act="devman" data-man="" aria-pressed="' + (!dv.man ? 'true' : 'false') + '">Alle</button>' +
          opts.manufacturers.map(function (m) {
            return '<button type="button" data-act="devman" data-man="' + esc(m) + '" aria-pressed="' + (dv.man === m ? 'true' : 'false') + '">' + esc(m) + '</button>';
          }).join('') + '</div>'
        : '';
      return '<div class="sheet"><div class="in"><div class="row"><h2>Gerät wählen</h2><span class="sp"></span><button type="button" data-act="closesheet">Schließen</button></div>' +
        '<div class="mu">' + esc(dpt ? dpt.name : (dex ? dex.name : '')) + ' · ' + esc(gymLabel(st.gymId)) + '</div>' +
        '<input class="fld" id="tcr-devq" type="search" autocomplete="off" placeholder="Gerät, Hersteller oder Muskel suchen …" aria-label="Gerät suchen" value="' + esc(dv.q || '') + '">' +
        manChips +
        '<label class="chk" style="margin:4px 0 8px"><input type="checkbox" data-act="devlinkchk"' + (dv.linkGym !== false ? ' checked' : '') + '> Auch mit diesem Gym verknüpfen</label>' +
        '<div id="tcr-devlist">' + devListHtml(_deps && _deps.boot, st, dv.i == null ? st.cur : dv.i, dv.part || 0, dv.q || '', dv.man || '') + '</div></div></div>';
    }
    if (sheet === 'week') { return weekSheetHtml(st, v); }
    return '';
  }
  /** @param {any} plan @returns {Record<string,string>} exerciseId -> display name of every exercise/part in a plan */
  function planNames(plan) {
    /** @type {Record<string,string>} */ var m = {};
    ((plan && plan.exercises) || []).forEach(function (/** @type {any} */ e) {
      if (e && e.exerciseId && e.name) m[e.exerciseId] = e.name;
      (e && e.parts || []).forEach(function (/** @type {any} */ pt) { if (pt && pt.exerciseId && pt.name) m[pt.exerciseId] = pt.name; });
    });
    return m;
  }
  /** Reviewer texts must not show raw ids: EX_cable_chest_flies -> the plan's name, else "Cable chest flies". @param {any} text @param {Record<string,string>} names @returns {string} */
  function humanIds(text, names) {
    return String(text == null ? '' : text).replace(/\bEX_[A-Za-z0-9_]+/g, function (id) {
      if (names && names[id]) return names[id];
      var w = id.slice(3).replace(/_+/g, ' ').trim(); return w ? w.charAt(0).toUpperCase() + w.slice(1) : id;
    });
  }
  var SEVERITY_DE = /** @type {Record<string,string>} */ ({ high: 'Wichtig', critical: 'Wichtig', medium: 'Mittel', low: 'Gering' });
  /** @param {any} review @param {Record<string,string>} [names] @returns {string} */
  function llmReviewHtml(review, names) {
    if (review && review.state === 'not_requested' && review.reason === 'no_deviation' && review.summary_de) return '<div class="mu">' + esc(String(review.summary_de)) + '</div>';
    if (!review || !review.state || review.state === 'not_requested') return '';
    var done = review.state === 'done';
    var label = done ? (review.verdict === 'accept' ? 'Coach-Urteil (KI): Absegnung empfohlen' : review.verdict === 'revise' ? 'Coach-Urteil (KI): Überarbeitung empfohlen' : 'Coach-Urteil (KI): Absegnung nicht empfohlen') : review.state === 'unavailable' ? 'Coach-Urteil (KI) nicht verfügbar' : 'Coach-Urteil (KI) pausiert';
    var color = done && review.verdict === 'accept' ? 'var(--muted)' : done && review.verdict === 'reject' ? 'var(--red)' : 'var(--amber)';
    var h = '<div class="mu" id="tcr-llm-review" style="color:' + color + '"><b>' + esc(label) + '</b>' + (review.summary_de ? ' · ' + esc(humanIds(review.summary_de, names || {})) : '') + '</div>';
    if (done && Array.isArray(review.findings)) review.findings.forEach(function (/** @type {any} */ f) {
      h += '<div class="mu" style="color:' + color + '">' + esc([SEVERITY_DE[String(f.severity)] || f.severity, /[[\]]/.test(String(f.where || '')) ? '' : humanIds(f.where, names || {}), humanIds(f.fix, names || {})].filter(Boolean).join(' · ')) + '</div>';
    });
    return h;
  }

  /** @param {any} revision @returns {string} */
  function revisionHtml(revision) {
    if (!revision || !revision.state) return '';
    var approved = revision.state === 'approved';
    var unresolved = revision.state === 'unresolved';
    var color = approved ? 'var(--muted)' : unresolved ? 'var(--amber)' : 'var(--red)';
    var h = '<div class="mu" id="tcr-revision" style="color:' + color + '"><b>' + (approved ? 'Plan überarbeitet: Prüfungen bestanden' : unresolved ? 'Überarbeitung nicht abgeschlossen' : 'Überarbeitung nicht bestanden') + '</b>' + (revision.message ? ' · ' + esc(revision.message) : '') + '</div>';
    (revision.steps || []).forEach(function (/** @type {any} */ step) {
      if (Array.isArray(step.changes) && step.changes.length) h += '<div class="mu">Übernommene Korrekturen: ' + esc(step.changes.join('; ')) + '</div>';
      if (step.kind === 'llm') h += '<div class="mu">KI-Überarbeitung integriert und deterministisch nachgeprüft.</div>';
    });
    return h;
  }

  /**
   * Replan panel of the start view (MIG-35): estimate, warnings and the planner's PROPOSALS. Nothing is applied unless its button is on (user approval).
   * @param {any} rp {busy, err, res, accepted} or null @param {string} [readiness] effect line of today's readiness code (applied by buildState at start, not by the planner) @returns {string}
   */
  function replanHtml(rp, readiness) {
    if (!rp) return '';
    if (rp.busy) return '<div class="mu" id="tcr-rp">' + (rp.in && rp.in.readiness ? 'Plan wird geprüft und bei Bedarf überarbeitet …' : 'Plane ...') + '</div>';
    if (rp.offline) return '<div class="note cal" id="tcr-rp">Offline-Modus aktiv: Training startet lokal mit gespeichertem Plan oder freier Übungsauswahl.</div>' + (readiness ? '<div class="mu" id="tcr-rd">' + esc(readiness) + '</div>' : '');
    if (rp.err) return '<div class="mu" id="tcr-rp" style="color:var(--red)">' + esc(rp.err) + ' Der Plan konnte nicht geladen werden.</div>';
    var all = rp.res, r = selectedPlanResult(rp); if (!r || !r.plan) return '';
    var acc = rp.accepted || [];
    var toggle = all && all.originalResult && all.originalResult.plan ? '<button data-act="revisiontoggle">' + (rp.showOriginal ? 'Überarbeitung wiederherstellen' : 'Rückgängig') + '</button>' : '';
    var h = revisionHtml(all && all.revision) + llmReviewHtml(all && all.llmReview, planNames(r.plan)) + toggle + '<div id="tcr-rp">' + (rp.showOriginal ? '<div class="mu" style="color:var(--amber)">Originalplan ausgewählt.</div>' : '') + (rp.note ? '<div class="mu" style="color:var(--red)">' + esc(rp.note) + ' Der letzte Plan bleibt gültig.</div>' : '') + '<div class="mu">' + esc(r.plan.sessionType || r.plan.unitType || 'Einheit') + ' · ' + (r.plan.exercises || []).length + ' Übungen · ca. ' + Math.round(r.estMin) + ' Min (Budget ' + Math.round(r.timeBudgetMin) + ')' +
      (r.ok === false ? ' · Regelprüfung: nicht ok' : '') + '</div>';
    (r.warnings || []).forEach(function (/** @type {any} */ w) { h += '<div class="mu" style="color:var(--amber)">' + esc(typeof w === 'string' ? w : w.msg || w.code) + '</div>'; });
    var hasLearningWarning = (r.warnings || []).some(function (/** @type {any} */ w) { return String(w && w.code || '').indexOf('learning_snapshot') === 0; });
    var lHint = hasLearningWarning ? '' : unverifiedHint(r.plan); // the server warning already names the cause; the hint only adds the consequence
    if (lHint) h += '<div class="mu" id="tcr-lhint">' + esc(lHint) + '</div>';
    if (r.source !== 'llm_revision') {
      (r.proposals || []).forEach(function (/** @type {any} */ p) {
        var on = acc.indexOf(p.id) >= 0;
        var imp = Object.keys(p.weekImpact || {}).map(function (k) { return k + ' ' + (p.weekImpact[k] > 0 ? '+' : '') + String(p.weekImpact[k]).replace('.', ','); }).join(', ');
        h += '<button data-act="prop" data-id="' + esc(p.id) + '" class="' + (on ? 'on' : '') + '">' + (on ? '✓ ' : '') + esc(p.label || p.id) + (p.minSaved ? ' · −' + Math.round(p.minSaved) + ' Min' : '') + (imp ? ' · Woche: ' + esc(imp) : '') + '</button>';
      });
    }
    if (readiness) h += '<div class="mu" id="tcr-rd">' + esc(readiness) + '</div>';
    return h + '</div>';
  }

  /** Plain-language effect of today's readiness result (Prinzip 7). The planner never applies it; buildState does at start, so the panel only says what will happen. @param {any} sf safety state @returns {string} */
  function readinessLine(sf) {
    if (sf && sf.painMode) return 'Schmerzmodus aktiv: nur schmerzfreie Varianten, Last halten' + (sf.code ? ' (Bereitschaft ' + sf.code + ')' : '') + '.';
    if (!sf || !sf.code) return 'Bereitschaft: noch nicht erfasst, bitte zuerst „Vor dem Training“ ausfüllen.';
    var m = sf.modifier || {};
    var eff = m.dropSetPerExercise ? 'je Übung 1 Satz weniger, Last halten (wird beim Start angewendet)' : m.noTopSetIncrease ? 'Top-Set nicht steigern' : 'Plan wie geplant';
    return 'Bereitschaft ' + sf.code + ': ' + eff + '.';
  }

  // ---------- device-independent session (pause / crash / other device) ----------
  // The session snapshot is mirrored to the server (ctx.remote, Firestore system table) together with the ops of this session that
  // are still in the local queue: another device that takes over re-queues them with their ORIGINAL opIds (OpsDedup makes the
  // re-send idempotent), so no set confirmed on device A is lost when A never comes back online.
  /** @type {number} days a session snapshot of another device stays offered */
  var HANDOFF_MAX_AGE_DAYS = 3;

  /** @param {State} st @param {number} now @returns {State} */
  function pauseSession(st, now) { st.paused = { at: now }; st.timerEnd = 0; return st; }
  /** @param {State} st @returns {State} */
  function resumePaused(st) { st.paused = null; return st; }

  /**
   * @param {State} st @param {Array<{opId:string, type:string, payload:any}>} queued ops still in the local queue
   * @param {any} fuState follow-up poll state (or null) @param {number} now
   * @returns {{v:number, st:State, ops:any[], fu:any, savedAt:number}}
   */
  function handoffPayload(st, queued, fuState, now) {
    var ops = (queued || []).filter(function (o) { return !!o && !!o.payload && o.payload.sessionId === st.sessionId; });
    return { v: 1, st: st, ops: ops, fu: fuState || null, savedAt: now };
  }

  /** @param {string} a ISO date @param {string} b ISO date @returns {number} whole days b - a */
  function dayDiff(a, b) { var x = Date.parse(a + 'T00:00:00Z'), y = Date.parse(b + 'T00:00:00Z'); return isFinite(x) && isFinite(y) ? Math.round((y - x) / 86400000) : 9999; }

  /**
   * What to do with the server snapshot at start / on return to the page.
   * 'none' nothing to do · 'push' upload the local session (server has none, or only an older copy of this device) ·
   * 'restore' this device's own snapshot while the local copy is gone (storage cleared / crash) · 'offer' a session of another
   * device: ask "hier fortsetzen?" · 'takenover' the local session was claimed by another device meanwhile.
   * @param {{value:any, deviceId:string, updatedAt:string, rev:number}|null} remote
   * @param {State|null} local @param {string} myDevice @param {string} todayIso
   * @returns {'none'|'push'|'restore'|'offer'|'takenover'}
   */
  function handoffDecision(remote, local, myDevice, todayIso) {
    var v = remote && remote.value;
    var rs = v && v.v === 1 && v.st && typeof v.st.sessionId === 'string' && Array.isArray(v.st.exercises) && !v.st.closed ? v.st : null;
    if (!rs || dayDiff(String(rs.date || ''), todayIso) > HANDOFF_MAX_AGE_DAYS) return local ? 'push' : 'none';
    var mine = remote && remote.deviceId === myDevice;
    if (mine) return local ? 'push' : 'restore';
    if (local && local.sessionId === rs.sessionId) return 'takenover';
    return 'offer';
  }

  /** @param {State} st @returns {string} */
  function pausedHtml(st) {
    var at = st.paused && st.paused.at ? new Date(st.paused.at) : null;
    var hhmm = at ? ('0' + at.getHours()).slice(-2) + ':' + ('0' + at.getMinutes()).slice(-2) : '';
    var doneSets = 0, allSets = 0;
    st.exercises.forEach(function (x) { x.rows.forEach(function (r) { if (r.status === 'deleted') return; allSets++; if (r.status === 'done' || r.status === 'skipped') doneSets++; }); });
    return '<div class="tcr"><header><div class="row"><h1>' + esc(st.sessionType) + ' · ' + esc(st.date) + '</h1></div></header><main><div class="card" id="tcr-paused"><h2>Training pausiert</h2>' +
      '<div class="mu">' + (hhmm ? 'Seit ' + esc(hhmm) + ' Uhr · ' : '') + esc(doneSets + ' von ' + allSets + ' Sätzen erledigt') + '</div>' +
      '<div class="mu">Der Stand ist gespeichert – auch auf einem anderen Gerät kannst du hier weitermachen.</div>' +
      '<button class="ok" data-act="unpause">Training fortsetzen</button><button data-act="abort">Einheit beenden</button></div></main></div>';
  }

  /** @param {{value:any, deviceId:string, updatedAt:string}} remote @returns {string} */
  function handoffHtml(remote) {
    var rs = remote && remote.value && remote.value.st;
    if (!rs) return '';
    var at = remote.updatedAt ? new Date(remote.updatedAt) : null;
    var hhmm = at && isFinite(at.getTime()) ? ('0' + at.getHours()).slice(-2) + ':' + ('0' + at.getMinutes()).slice(-2) : '?';
    var paused = !!rs.paused;
    return '<div class="card" id="tcr-handoff" role="alert"><h2>' + (paused ? 'Pausiertes Training' : 'Training läuft auf einem anderen Gerät') + '</h2>' +
      '<div class="mu">' + esc(String(rs.sessionType || 'Einheit') + ' · ' + String(rs.date || '')) + ' · Stand ' + esc(hhmm) + ' Uhr</div>' +
      '<button class="ok" data-act="handoffyes">Hier fortsetzen</button><button data-act="handoffno">Nicht jetzt</button></div>';
  }

  /**
   * Whole screen as HTML. No connectivity or timing header (D17): only the per-set dot.
   * @param {State|null} st @param {{now:number, ui:any, pending:Record<string,boolean>, rejected:Record<string,boolean>, startInfo?:any, blocked?:string, readiness?:string, canPlan?:boolean, fuLine?:string, types?:Array<{key:string,label:string}>|null}} view @param {Deps} deps @returns {string}
   */
  function renderHtml(st, view, deps) {
    /* P2-5: CSS is injected once per document (ensureStyle in init), no longer re-inlined with every render */
    if (!st) {
      var si = view.startInfo || {};
      var rp = view.ui.rp || null; var rin = view.ui.form || (rp && rp.in) || null; // gym and budget come from the step before (setPlanInput); only the type override is typed here
      var selected = selectedPlanResult(rp);
      var exs = selected && selected.plan && !rp.busy ? (selected.plan.exercises || []) : [];
      var offlineMode = !!(view.offline || (rp && rp.offline));
      var unseen = !offlineMode && !!view.canPlan && !(rp && rp.res && rp.res.plan); // the plan for these answers was never shown (failed or not asked): do not start the unseen bootstrap plan
      var canOfflineFallback = !offlineMode && !!(rp && rp.err);
      var revisionOverride = !!planOverrideWarning(rp, selected);
      var bootHint = !(selected && selected.plan) && !rp && si.learningHint ? si.learningHint : ''; // not while a plan for the form is loading or failed: that plan replaces the bootstrap one // D202: only for the bootstrap plan, the shown plan carries its own hint in replanHtml
      var list = planListHtml(exs);
      return '<div class="tcr"><header><div class="row"><h1>Plan</h1><span class="sp"></span><button data-act="noteopen">Notiz</button><button data-act="nlopen">Anweisung</button></div></header><main><div class="card"><h2>' + (si.hasPlan ? esc(si.title || 'Heutige Einheit') : 'Kein Plan geladen') + '</h2>' +
        (view.fuLine ? '<div class="mu" id="tcr-fu">' + esc(view.fuLine) + '</div>' : '') + '<div class="mu">' + (si.hasPlan ? esc(si.count + ' Übungen geplant') : 'Übungen kannst du im Training frei hinzufügen.') + (rin && rin.gym ? ' · ' + esc(gymLabel(rin.gym)) + (rin.bud ? ' · ' + esc(rin.bud) + ' Min' : '') : '') + '</div>' +
        (bootHint ? '<div class="mu" id="tcr-lhint">' + esc(bootHint) + '</div>' : '') +
        (offlineMode && !(rp && rp.offline) ? '<div class="note cal" id="tcr-offhint">Offline-Modus aktiv: Sätze werden lokal gespeichert und später übertragen.</div>' : '') +
        replanHtml(rp, view.readiness) + list + (offlineMode ? '' : '<button data-act="replan">Neu planen</button>') +
        '<div class="mu" id="tcr-smsg" style="color:' + (revisionOverride ? 'var(--amber)' : 'var(--red)') + '">' + esc(view.ui.startMsg || '') + '</div>' +
        (unseen ? '<button data-act="replan">Plan neu laden</button>' : '') +
        (canOfflineFallback ? '<button data-act="startoffline">Offline lokal starten</button>' : '') +
        '<button class="ok" data-act="' + (revisionOverride ? 'override' : 'start') + '"' + (unseen || (!offlineMode && rp && rp.busy) ? ' disabled' : '') + '>' + (revisionOverride ? 'Trotzdem starten' : (offlineMode ? 'Offline starten' : 'Training starten')) + '</button></div></main>' + sheetHtml(view.ui.sheet || '', /** @type {any} */ (null), view, deps) + '</div>'; // start view: only the nl sheet is reachable there
    }
    if (view.blocked) {
      return '<div class="tcr"><header><h1>' + esc(st.sessionType) + ' · ' + esc(st.date) + '</h1></header><main><div class="card"><h2>Einheit gesperrt</h2><div class="mu" id="tcr-blk" style="color:var(--amber)">' + esc(view.blocked) +
        '</div><div class="acts"><button data-act="abort">Einheit beenden</button></div></div></main>' + sheetHtml(view.ui.sheet || '', st, view, deps) + '</div>';
    }
    var done = allDone(st.exercises);
    var h = '<div class="tcr"><header><div class="row"><h1>' + esc(st.sessionType) + ' · ' + esc(st.date) + '</h1><span class="sp"></span><button data-act="pause" aria-label="Training pausieren und später (auch auf einem anderen Gerät) fortsetzen">Pausieren</button><button data-act="weekopen" aria-label="Wochenbelastung je Muskelgruppe anzeigen">Woche</button><button data-act="noteopen">Notiz</button><button data-act="nlopen">Anweisung</button></div></header>' +
      (view.ui.assess && view.ui.assess.text ? '<div class="note cal" id="tcr-assess" role="status">' + esc(view.ui.assess.text) + '</div>' : '') +
      '<div class="timer" id="tcr-timer"><span class="mu">Pause</span><b id="tcr-tt"></b><span class="sp"></span><button data-act="tsub">−30 s</button><button data-act="tadd">+30 s</button><button data-act="tskip">Überspringen</button></div>' +
      '<div class="tabs">' + st.exercises.map(function (x, i) {
        var canDrag = st.exercises.length > 1;
        var cls = (i === st.cur ? 'on' : '') + (x.rows.length && x.rows.every(function (r) { return r.status === 'skipped'; }) ? ' sk' : '') + (canDrag ? ' drag-ok' : '');
        return '<button data-act="tab" data-i="' + i + '"' + (canDrag ? ' data-drag="1" title="Ziehen, um die Reihenfolge zu ändern"' : '') + ' class="' + cls.trim() + '">' + (canDrag ? '<span class="tcr-grip" aria-hidden="true">⋮⋮</span>' : '') + (i + 1) + ' ' + esc(x.tab) + '</button>';
      }).join('') +
      '<button data-act="addex" class="add">+ Übung</button></div><main>';
    var ex = st.exercises[st.cur];
    var showReport = done && !view.ui.exView; // after the last set the report replaces the exercise card; a tap on a tab goes back to the sets
    if (showReport) h += reportHtml(st, view, deps);
    else h += ex ? exerciseHtml(ex, st.cur, deps, view, st) : '<div class="card"><h2>Keine Übung</h2><div class="mu">Mit „+ Übung“ eine Übung hinzufügen.</div></div>';
    if (done) h += '<div class="card"><div class="acts">' + (view.ui.exView ? '<button data-act="toreport">Zum Report</button>' : '') + '<button data-act="finopen">' + (st.finish.min != null || st.finish.rpe != null ? 'Dauer/RPE ändern' : 'Dauer und RPE eintragen') + '</button>' + (st.finish.sent && !st.finish.aborted ? '<button data-act="reopen">Wieder öffnen</button>' : '') + '<button data-act="close">Einheit schließen</button></div>' + (!st.finish.sent && st.finish.reopened ? '<div class="mu" id="tcr-reopened">Die Einheit ist wieder offen: Satz mit „Ändern“ öffnen oder „+ Satz“, danach wird sie erneut beendet.</div>' : '') + '</div>';
    h += '</main>' + sheetHtml(view.ui.sheet || '', st, view, deps) + '</div>';
    return h;
  }

  // ---------- DOM glue ----------

  /** @param {any} ctx */
  function init(ctx) {
    if (!ctx || !ctx.root) return;
    var root = /** @type {HTMLElement} */ (ctx.root);
    // P2-5: the runner CSS is injected once per document instead of being re-inlined into every render
    var doc = /** @type {any} */ (root.ownerDocument || (typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis).document : null) || null);
    if (doc && typeof doc.createElement === 'function' && !(doc.getElementById && doc.getElementById('tcr-css'))) {
      var styleEl = doc.createElement('style');
      styleEl.id = 'tcr-css';
      styleEl.textContent = CSS;
      (doc.head || doc.documentElement).appendChild(styleEl);
    }
    var g = /** @type {any} */ (globalThis);
    /** @type {State|null} */
    var st = null;
    /** @type {{sheet:string, exView:boolean, wasDone?:boolean, finMin?:string|null, del:{i:number,no:number}|null, swap:{i:number,part:number}|null, swapReason?:string, swapMode?:string, ssFrom:number|null, rpe:number|null, finishContext?:any, fcedit?:boolean, finMsg:string, startMsg:string, addMsg:string, draft:{nn:string, ns:string, nt:string}, rp:any, form:any, pickId:string, pickName:string, repeatOk?:string, nlDraft:string, noteDraft:string, noteMsg:string, nl:{busy:boolean, opId?:string, res:any, err:string, safety:string}|null, week:{state:string, data:any, err:string, seq:number}, assess:{busy:boolean, text:string, verdict:string}|null, assessPopup?:string, ml?:any, handoff?:any, addType?:string}} */
    var ui = { sheet: '', exView: false, del: null, swap: null, ssFrom: null, rpe: null, finMsg: '', startMsg: '', addMsg: '', draft: { nn: '', ns: '', nt: '' }, rp: null, form: null, pickId: '', pickName: '', nlDraft: '', noteDraft: '', noteMsg: '', nl: null, week: { state: '', data: null, err: '', seq: 0 }, assess: null };

    function boot() {
      var b = ctx.bootstrap && ctx.bootstrap();
      if (b) return b;
      try { var raw = ctx.lsGet(BOOT_KEY); var e = raw && JSON.parse(raw); return e && e.data ? e.data : null; } catch { return null; }
    }
    /** D171: the "Übung zuordnen" sheet, one instance per page (TcExMap). @type {any} */
    var exMapUi = null;
    /** @returns {any} the sheet, or null when the module is missing (old bundle) */
    function mapSheet() {
      if (exMapUi) return exMapUi;
      var t = /** @type {any} */ (g).TcExMap;
      if (!t || typeof t.create !== 'function') return null;
      exMapUi = t.create({ doc: g.document, call: ctx.call });
      return exMapUi;
    }
    /** Opens the mapping sheet for an exercise the catalogue does not know. Nothing is persisted here: the alias row on the server is the
     *  truth, so a dismissed popup stays fixable (this card and the Woche hint reopen it). @param {Exercise} ex @param {Deps} d */
    function openMap(ex, d) {
      var sheet = mapSheet();
      if (!sheet || !ex) return;
      sheet.open(ex.name, { onDone: function (/** @type {string} */ msg, /** @type {string} */ targetId) {
        ex.unmapped = false; // the logged names keep their typed text; the alias row makes them count from now on
        var alias = d && d.boot && d.boot.exerciseAlias;
        if (alias && targetId) { try { alias[String(ex.name || '').toLowerCase()] = targetId; } catch { /* frozen bootstrap: the next one carries the alias */ } }
        render();
      } });
    }
    function isOffline() {
      return typeof ctx.isOffline === 'function' ? !!ctx.isOffline() : false;
    }
    /** E-9 Wave 2: deviceCtx of the session gym (links + exerciseDevices + deviceLast), fetched once per gym per page. */
    /** @type {any} */ var devCtx = null;
    var devCtxGym = '';
    /** @param {string} gymId */
    function loadDeviceCtx(gymId) {
      if (!gymId || typeof ctx.call !== 'function' || devCtxGym === gymId || isOffline()) return;
      devCtxGym = gymId;
      Promise.resolve(ctx.call('api_deviceContext', gymId)).then(function (env) {
        if (env && env.ok && env.data) {
          devCtx = env.data;
          var b = boot(); if (b) { try { b.deviceCtx = devCtx; } catch { /* read-only boot copy */ } }
          if (st) render();
        } else devCtxGym = ''; // failed: retry on the next start/resume
      }, function () { devCtxGym = ''; });
    }
    /** @type {any} */ var pickerWeek = null;
    function loadPickerWeek() {
      if (!st || typeof ctx.call !== 'function' || isOffline()) return;
      var date = st.date;
      pickerWeek = null;
      Promise.resolve(ctx.call('api_weekPlan', { date: date })).then(function (/** @type {any} */ env) {
        if (!st || st.date !== date || !env || !env.ok || !env.data) return;
        pickerWeek = env.data;
      }, function () { /* server remains authoritative while offline */ });
    }
    /** @returns {Deps} read lazily: bootstrap and Rules arrive after init */
    function deps() {
      var b = boot();
      if (pickerWeek) b = Object.assign({}, b || {}, { weekPlan: pickerWeek });
      if (b && devCtx && !b.deviceCtx) { try { b.deviceCtx = devCtx; } catch { /* ignore */ } }
      var R = g.Rules || {};
      return { enqueue: function (t, p) { return ctx.queue.enqueue(t, p); }, now: Date.now, random: Math.random,
        rules: { parseWeight: R.parseWeight, nextLoad: R.nextLoad, topSetBackoff: R.topSetBackoff, loadCheck: R.loadCheck }, params: (b && b.params) || {}, boot: b, safety: safetyNow() };
    }
    /** Prinzip 7 state for planning. A modifier from an earlier day is ignored; pain mode carries until the user ends it. @returns {Deps['safety']} */
    function safetyNow() {
      if (typeof ctx.safetyState !== 'function') return null;
      try {
        var s = ctx.safetyState(); if (!s) return null;
        var fresh = !s.date || s.date === ctx.isoToday();
        return { code: fresh && s.code ? String(s.code) : '', modifier: fresh && s.modifier ? s.modifier : { noTopSetIncrease: false, dropSetPerExercise: false }, noProgression: fresh ? !!s.noProgression : !!s.painMode, painMode: s.painMode || null, blocked: !!s.blocked, branch: String(s.branch || '') };
      } catch { return null; }
    }
    /** Today's readiness result for the start panel (code + modifier); a result from an earlier day does not count. @returns {any} */
    function readinessNow() {
      try { var s = typeof ctx.safetyState === 'function' ? ctx.safetyState() : null; return s && (s.painMode || (s.code && (!s.date || s.date === ctx.isoToday()))) ? s : null; } catch { return null; }
    }
    /** @returns {string} why logging is blocked right now ('' = free): session of an earlier day, or the start gate is closed (red flag reported mid-session) */
    function blockReason() {
      if (!st) return '';
      if (st.date !== ctx.isoToday()) return 'Diese Einheit ist vom ' + st.date + ' und noch offen. Bitte beenden, bevor du eine neue startest.';
      if (typeof ctx.canStart === 'function') { var gt = ctx.canStart({ active: true }); if (gt && !gt.ok) return gt.msg || 'Training gesperrt. Bitte „Vor dem Training“ prüfen.'; }
      return '';
    }
    /** @type {FollowUp|null} */
    var fu = null;
    try { var fraw = lsGetMigrated(ctx, FU_KEY, FU_KEY_LEGACY); var fp = fraw && JSON.parse(fraw); if (fp && fp.sessionId && fp.date && !fuTerminal(fp)) { fu = fp; fp.tries = 0; fp.msg = ''; } } catch { fu = null; } // restored: poll afresh (a timed-out follow-up resumes); finished ones are never persisted
    var fuBusy = false;
    function fuSave() { try { ctx.lsSet(FU_KEY, fu && !fuTerminal(fu) ? JSON.stringify(fu) : ''); } catch { /* ignore */ } }
    // ---------- E-7 wave 2: post_review status line on the report card ----------
    /** @type {string} */ var revLine = '';
    var revBusy = false;
    /** Polls the deterministic postrev-<sessionId> job a few times and re-renders the report line. Never throws. */
    function revTick() {
      var doc = /** @type {any} */ (globalThis).document;
      if ((doc && doc.hidden) || isOffline()) return;
      if (!st || !st.finish || !st.finish.sent || st.finish.aborted || revBusy || typeof ctx.call !== 'function') return;
      var jobId = 'JOB_postrev-' + String(st.sessionId || '');
      if (!/^[A-Za-z0-9_.:-]{8,64}$/.test(jobId)) return;
      revBusy = true;
      var polls = 0;
      var isCurrent = function () { return !!(st && st.finish && st.finish.sent && !st.finish.aborted && 'JOB_postrev-' + String(st.sessionId || '') === jobId); };
      var step = function () {
        var currentDoc = /** @type {any} */ (globalThis).document;
        if ((currentDoc && currentDoc.hidden) || isOffline() || !isCurrent()) { revBusy = false; return; }
        ctx.call('api_getJob', jobId).then(function (/** @type {any} */ env) {
          if (!isCurrent()) { revBusy = false; return; }
          var line = reviewLineOf(env);
          if (line !== revLine) { revLine = line; refresh(); }
          var status = env && env.ok && env.data && env.data.job ? String(env.data.job.status) : '';
          if ((status === 'done' || status === 'failed') || ++polls >= 20) { revBusy = false; return; }
          setTimeout(step, 4000);
        }).catch(function () { revBusy = false; });
      };
      step();
    }

    /** Advances the follow-up: arm after the finish went out, wait for the ack, then run (one at a time). */
    function fuTick() {
      var doc = /** @type {any} */ (globalThis).document;
      if ((doc && doc.hidden) || isOffline()) return;
      var next = st ? fuArm(st) : null; // a newer finished session replaces an old (also finished or stuck) follow-up: its own plan job is requested
      if (next && (!fu || fu.sessionId !== next.sessionId)) { fu = next; fuSave(); }
      if (!fu || fuBusy || fuTerminal(fu) || typeof ctx.call !== 'function') return;
      /** @type {'wait'|'go'|'blocked'} */ var gate;
      try { gate = fuGate(fu, ctx.queue.peek(), ctx.queue.rejected()); } catch { return; }
      if (gate === 'wait') return;
      if (gate === 'blocked') { fu.status = 'blocked'; fuSave(); return; }
      fuBusy = true;
      var bootNow = ctx.bootstrap ? ctx.bootstrap() : null, bootTimings = (bootNow && bootNow.timings) || {}; /* P3-2: Config followup_poll_ms / followup_max_polls via bootstrap.timings; undefined offline = fuRun defaults (3000/60) */
      fuRun(fu, ctx.call, { pollMs: bootTimings.followupPollMs, maxPolls: bootTimings.followupMaxPolls, isVisible: function () { return !doc || !doc.hidden; }, onChange: function () { fuSave(); if (!(st && !allDone(st.exercises))) refresh(); } }).then(function () { fuBusy = false; fuSave(); });
    }
    // P2-6: keystrokes persist debounced (800 ms) — typing no longer stringifies the whole session per key. Every discrete
    // action still saves synchronously (and flushes a pending keystroke save first); hidden tab / page hide flush immediately.
    // The ops queue stays the durable record regardless.
    /** @type {any} */ var saveTimer = null; var saveDirty = false;
    function saveSoon() {
      saveDirty = true;
      if (saveTimer || typeof setTimeout !== 'function') return;
      saveTimer = setTimeout(function () { saveTimer = null; saveNow(); }, 800);
    }
    function saveNow() { saveDirty = false; if (st) { try { ctx.lsSet(STATE_KEY, JSON.stringify(st)); } catch { /* storage full: queue still holds the ops */ } schedulePush(); } }
    function save() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } saveNow(); }
    function flushSave() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } if (saveDirty) saveNow(); }
    function clearSaved() {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } saveDirty = false;
      try { if (st && st.sessionId) ctx.lsSet(CLOSED_KEY, String(st.sessionId)); ctx.lsSet(STATE_KEY, ''); } catch { /* ignore */ }
      rs.pending = true; rs.clearing = true; // finished/aborted: the server snapshot goes too (retried until it is gone)
      if (typeof setTimeout === 'function') setTimeout(function () { pushNow(false); }, 0); else pushNow(false);
    }
    // ---- server mirror of the session (ctx.remote: TcRemoteState from workspace_client; absent in the Apps Script deploy) ----
    var remote = typeof ctx.remote === 'function' ? ctx.remote() : null;
    /** @type {{ready:boolean, timer:any, pending:boolean, off:boolean, busy:boolean, again:boolean, againForce:boolean, clearing:boolean, p:Promise<any>|null}} */
    var rs = { ready: false, timer: null, pending: false, off: false, busy: false, again: false, againForce: false, clearing: false, p: null };
    function schedulePush() {
      if (!remote || rs.off) return;
      rs.pending = true;
      if (!rs.ready || rs.timer || typeof setTimeout !== 'function') return;
      rs.timer = setTimeout(function () { rs.timer = null; pushNow(false); }, 1000); // short: a takeover on another device starts from this snapshot
    }
    /** @param {boolean} force @returns {Promise<any>} */
    function pushNow(force) {
      if (!remote || rs.off || !rs.ready) return Promise.resolve();
      if (isOffline()) { rs.pending = true; return Promise.resolve(); }
      if (rs.timer) { clearTimeout(rs.timer); rs.timer = null; }
      if (rs.busy) { rs.again = true; rs.againForce = rs.againForce || !!force; return rs.p || Promise.resolve(); } // review: a forced retry queued while busy must stay forced (else 409 loop)
      rs.pending = false;
      var live = st && !st.closed ? st : null;
      var value = live ? handoffPayload(live, ctx.queue && typeof ctx.queue.peek === 'function' ? ctx.queue.peek() : [], fu, Date.now()) : null;
      var wasClearing = !live;
      rs.busy = true;
      rs.p = Promise.resolve(remote.save('runner', value, { force: !!force })).then(function (/** @type {any} */ r) {
        if (r && r.conflict) onConflict(r.current);
        else if (r && r.status === 413) { rs.off = true; if (typeof ctx.banner === 'function') ctx.banner('handoff-size', 'Training zu groß für die Geräte-Synchronisierung; es bleibt auf diesem Gerät gespeichert.', false); }
        else if (!r || !r.ok) rs.pending = true; // offline / server error: retried on the next save, 'online' or page return
        else if (wasClearing) rs.clearing = false;
      }, function () { rs.pending = true; }).then(function () {
        rs.busy = false;
        if (rs.again) { var f = rs.againForce; rs.again = false; rs.againForce = false; pushNow(f); }
      });
      return rs.p;
    }
    /** @param {any} current the server entry that refused our write */
    function onConflict(current) {
      var d = handoffDecision(current, st, remote ? remote.deviceId : '', ctx.isoToday());
      if (d === 'takenover') { takenOver(current); return; }
      if (d === 'offer') { if (st) rs.off = true; else { rs.clearing = false; ui.handoff = current; render(); } return; } // another device runs a different session: leave its snapshot alone
      pushNow(true); // the server copy is stale (closed / old / ours): overwrite it
    }
    /** @param {any} current */
    function takenOver(current) {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } saveDirty = false;
      st = null; try { ctx.lsSet(STATE_KEY, ''); } catch { /* ignore */ } // the local queue keeps delivering this device's ops
      ui.sheet = ''; ui.handoff = current;
      if (typeof ctx.banner === 'function') ctx.banner('handoff', 'Dieses Training wurde auf einem anderen Gerät übernommen.', false);
      render();
    }
    /** @param {any} cur server entry @param {boolean} claim user tapped "Hier fortsetzen" (takeover + unpause) */
    function adopt(cur, claim) {
      var v = cur && cur.value; if (!v || !v.st) return;
      st = /** @type {State} */ (v.st); backfillOrder(st);
      if (claim) resumePaused(st);
      if (Array.isArray(v.ops) && v.ops.length && ctx.queue && typeof ctx.queue.replay === 'function') ctx.queue.replay(v.ops); // unsent sets of the other device, original opIds
      if (v.fu && !fu) { fu = v.fu; fuSave(); }
      ui.handoff = null; ui.sheet = '';
      try { ctx.lsSet(STATE_KEY, JSON.stringify(st)); } catch { /* storage full */ }
      loadDeviceCtx(String(st.gymId));
      render();
      pushNow(claim);
      if (typeof ctx.kick === 'function') ctx.kick(true);
    }
    function remoteCheck() {
      if (!remote || typeof remote.load !== 'function') return Promise.resolve();
      return Promise.resolve(remote.load()).then(function (/** @type {any} */ items) {
        if (!items || items.offline) { rs.ready = true; if (st || rs.clearing) rs.pending = true; return; }
        rs.ready = true;
        var cur = items.runner || null;
        var closedId = ctx.lsGet(CLOSED_KEY) || '';
        if (cur && cur.value && cur.value.st && closedId && cur.value.st.sessionId === closedId && !st) { rs.clearing = true; if (cur.deviceId === remote.deviceId) pushNow(false); return; } // finished here, the clear never reached the server
        var d = handoffDecision(cur, st, remote.deviceId, ctx.isoToday());
        if (d === 'restore') adopt(cur, false);
        else if (d === 'offer') { if (st) rs.off = true; else { ui.handoff = cur; render(); } }
        else if (d === 'takenover') takenOver(cur);
        else if (d === 'push' || rs.pending) pushNow(false);
      }, function () { rs.ready = true; if (st || rs.clearing) rs.pending = true; });
    }
    /** @returns {{pending:Record<string,boolean>, rejected:Record<string,boolean>}} */
    function queueView() {
      /** @type {Record<string,boolean>} */ var pending = {};
      /** @type {Record<string,boolean>} */ var rejected = {};
      /** @param {Record<string,boolean>} into @param {any} o a queued op: exercise_skip also marks the per-set ids <opId>_<setNo> the cells carry */
      var mark = function (into, o) {
        into[o.opId] = true;
        if (o.type === 'exercise_skip' && o.payload && Array.isArray(o.payload.setNos)) o.payload.setNos.forEach(function (/** @type {number} */ n) { into[o.opId + '_' + n] = true; });
      };
      try { ctx.queue.peek().forEach(function (/** @type {any} */ o) { mark(pending, o); }); ctx.queue.rejected().forEach(function (/** @type {any} */ r) { mark(rejected, r.op); }); } catch { /* no queue view */ }
      return { pending: pending, rejected: rejected };
    }
    /** @returns {{gym:string,bud:string,type:string,readiness:string}} the plan inputs: gym and budget were set by the step before, the type override is typed on the preview */
    function formNow() {
      var f = ui.form || {}, s = safetyNow();
      return { gym: String(f.gym == null ? '' : f.gym).trim(), bud: String(f.bud == null ? '' : f.bud).trim(), type: String(f.type == null ? '' : f.type).trim(), readiness: s && s.code ? String(s.code) : String(f.readiness || '') };
    }
    var rpSeq = 0;
    var nlSeq = 0; // E-2.2: one opId per send attempt
    /**
     * E-2.2 step 2: send the draft to api_nlInput with an 8 s client budget (the server AG-10 call has maxTotalMs 6 s). On
     * TIMEOUT/SCHEMA_FAIL/network the sheet shows "Gerade nicht verfügbar, später erneut" and KEEPS the typed text
     * (ui.nlDraft is untouched; no local guess, D29). Safety shows the safety message and no further call is made.
     */
    function nlSend() {

      if (typeof ctx.call !== 'function') return;
      var text = String(ui.nlDraft || '').trim();
      if (!text) { ui.nl = { busy: false, res: null, err: 'Bitte eine Anweisung eingeben.', safety: '' }; render(); return; }
      var d = deps();
      // start view (no session yet, st === null): session-less context, the server treats it as plan-level (E-2.2)
      var context = st ? nlContextOf(st) : { sessionId: '', exerciseId: '', gymId: String((ui.form && ui.form.gym) || ''), date: ctx.isoToday() };
      var opId = nlOpId(context.sessionId || ('plan' + context.date.replace(/-/g, '')), ++nlSeq, d.random);
      ui.nl = { busy: true, opId: opId, res: null, err: '', safety: '' };
      render();
      var timedOut = false;
      var budget = new Promise(function (res) { var t = setTimeout(function () { timedOut = true; res(null); }, nlBudgetMs(ctx.bootstrap && ctx.bootstrap())); if (t && /** @type {any} */ (t).unref) /** @type {any} */ (t).unref(); });
      Promise.race([Promise.resolve(ctx.call('api_nlInput', opId, text, context)).catch(function () { return null; }), budget]).then(function (env) {
        var h = nlHandleEnv(timedOut ? null : env);
        var cur = ui.nl || { busy: false, res: null, err: '', safety: '' };
        if (h.kind === 'ok') h.res.opId = cur.opId || opId;
        ui.nl = { busy: false, opId: cur.opId || opId, res: h.kind === 'ok' ? h.res : null, err: h.kind === 'err' ? h.msg : '', safety: h.kind === 'safety' ? h.msg : '' };
        render();
      });
    }
    /**
     * C1: "Notiz speichern" -> one queued `note` op (ChatLog row, Role user, Agent note). Same safety phrase gate as the free-text inputs: a pain/danger phrase shows the safety
     * lines and nothing is saved. The draft is cleared only after the op is persisted in the queue (enqueue writes storage before it returns), then the queue is kicked.
     */
    function noteSave() {
      var text = String(ui.noteDraft || '').trim();
      if (!text) { ui.noteMsg = 'Bitte eine Notiz eingeben.'; render(); return; }
      if (text.length > 1000) { ui.noteMsg = 'Die Notiz ist zu lang (max. 1000 Zeichen).'; render(); return; }
      var g = typeof ctx.checkText === 'function' ? ctx.checkText(text) : null;
      if (g && g.blocked) { ui.noteMsg = (g.lines || []).join(' ') || 'Bitte zuerst die Sicherheitsfragen beantworten.'; render(); return; }
      var d = deps();
      /** @type {any} */ var payload = { text: text };
      if (st && st.sessionId) payload.sessionId = st.sessionId;
      d.enqueue('note', payload);
      ui.noteDraft = ''; ui.noteMsg = ''; ui.sheet = '';
      if (typeof ctx.kick === 'function') { try { Promise.resolve(ctx.kick(true)).catch(function () { /* queue retries */ }); } catch { /* queue retries */ } }
      if (typeof ctx.notify === 'function') ctx.notify('Notiz gespeichert.', 'ok');
      render();
    }
    /**
     * E-6 (D154) "Warum?": one sync api_loadCheckWhy call (AG-01, 6 s server budget, 8 s client budget). Any failure or disabled
     * Config -> the deterministic rule's reason_de is shown instead; the banner never blocks. opId-idempotent server-side.
     * @param {State} st @param {number} exIdx @param {Deps} deps
     */
    function loadCheckWhy(st, exIdx, deps) {
      var ex = st.exercises[exIdx];
      var lc = ex && ex.loadCheck;
      if (!lc || lc.whyBusy || typeof ctx.call !== 'function') return;
      var banner = lc; // alias: TS keeps the non-null narrowing inside the async closure below
      lc.whyBusy = true; render();
      var opId = 'OP_lcwhy-' + String(st.sessionId) + '-' + exIdx + '-' + lc.rowNo + '-' + rid(deps.random, 6);
      var payload = { exercise: lc.exerciseName, weightKg: lc.fromKg, reps: null, rir: lc.rir,
        targetRepMin: lc.repRange ? lc.repRange.min : null, targetRepMax: lc.repRange ? lc.repRange.max : null,
        targetRirMin: lc.targetRir.min, targetRirMax: lc.targetRir.max, suggestKg: lc.suggest, direction: lc.direction, reason_de: lc.reason || '' };
      var budget = new Promise(function (res) { var t = setTimeout(function () { res(null); }, 8000); if (t && t.unref) t.unref(); });
      Promise.race([Promise.resolve(ctx.call('api_loadCheckWhy', opId, payload)).catch(function () { return null; }), budget]).then(function (env) {
        var why = (env && env.ok && env.data && env.data.why) ? String(env.data.why) : (banner.reason || '');
        banner.whyBusy = false; banner.why = why; save(); render();
      });
    }
    /**
     * E-2.2 step 4: "Übernehmen". Server-appliable classes (rule_preference, Kind preference) go through
     * api_decideProposal (FN-13); baseRev = the Rev of the fresh PR_NL_ row, which Api_nl.gs creates with Rev 1.
     * Session-local classes (combination/session_edit) are applied with the runner session ops (D105, applyNlLocal) —
     * the server refuses session_edit accepts (APPLY_UNAVAILABLE).
     */
    function nlAccept() {

      if (!ui.nl || ui.nl.busy) return;
      var r = ui.nl.res;
      if (!r) return;
      if (r.class === 'combination' || r.class === 'session_edit') {
        if (!st) { ui.nl = Object.assign({}, ui.nl, { busy: false, err: 'Lokale Planänderung braucht eine gestartete Einheit — der Vorschlag liegt in der Woche.' }); render(); return; }
        var ap = applyNlLocal(st, r, deps());
        if (ap.ok) { ui.sheet = ''; ui.nl = null; ui.nlDraft = ''; save(); render(); }
        else { ui.nl = Object.assign({}, ui.nl, { busy: false, err: ap.msg }); render(); }
        return;
      }
      if (!r.proposalId || typeof ctx.decide !== 'function') return;
      ui.nl = Object.assign({}, ui.nl, { busy: true, err: '' });
      render();
      Promise.resolve(ctx.decide(r.proposalId, 'accept', r.baseRev != null ? r.baseRev : 1)).then(function (env) {
        if (env && env.ok) { ui.sheet = ''; ui.nl = null; ui.nlDraft = ''; render(); return; }
        ui.nl = { busy: false, opId: (ui.nl && ui.nl.opId) || undefined, res: r, err: (env && env.err && env.err.msg) || NL_UNAVAILABLE, safety: '' };
        render();
      }, function () {
        ui.nl = { busy: false, opId: (ui.nl && ui.nl.opId) || undefined, res: r, err: NL_UNAVAILABLE, safety: '' };
        render();
      });
    }
    /** Ask the server planner; `accepted` = proposal ids the user approved. Form values live in ui.rp.in, so a re-render never loses them. @param {string[]} accepted @param {{gym:string,bud:string,type:string,readiness?:string}} [planned] */
    function replan(accepted, planned) {
      var inp = Object.assign({}, planned || formNow(), { readiness: formNow().readiness }); // a proposal toggle re-plans with the inputs it was shown for
      var bud = Number(inp.bud);
      if (!GYM_RE.test(inp.gym) || !(bud >= 10 && bud <= 240)) { ui.rp = { in: inp, err: 'Gym und Zeitbudget (10–240 Min) angeben.', accepted: [] }; render(); return; }
      if (!planned) ui.form = { gym: inp.gym, bud: inp.bud, type: inp.type, readiness: inp.readiness }; // fields typed so far stay what is shown; a toggle does not touch them
      var day = ctx.isoToday();
      if (isOffline()) { ui.rp = { in: inp, offline: true, err: '', accepted: [], day: day }; render(); return; }
      var prev = planned ? ui.rp : null; var seq = ++rpSeq; ui.rp = { in: inp, busy: true, accepted: accepted, day: day, res: prev && prev.res }; render();
      /** @type {any} */ var p = { date: day, gymId: inp.gym, timeBudgetMin: Math.round(bud), accepted: accepted };
      if (inp.readiness) {
        p.readiness = String(inp.readiness).toUpperCase();
        var sf = safetyNow();
        if (sf) p.gate = { blocked: !!sf.blocked, branch: String(sf.branch || ''), painMode: sf.painMode || null, noProgression: !!sf.noProgression };
      }
      var done = function (/** @type {any} */ env) {
        if (seq !== rpSeq || st) return; // superseded, or a session started meanwhile
        if (env && env.ok && env.data && env.data.plan) {
          // proposal ids are positional and the server rebuilds the chain on every call: keep only ids the server reports as applied
          var applied = (env.data.proposals || []).filter(function (/** @type {any} */ x) { return x.applied; }).map(function (/** @type {any} */ x) { return x.id; });
          ui.rp = { in: inp, res: env.data, accepted: accepted.filter(function (x) { return applied.indexOf(x) >= 0; }), day: day };
        } else {
          var detail = env && env.data;
          var warningText = detail && Array.isArray(detail.warnings) ? detail.warnings.map(function (/** @type {any} */ w) { return String(typeof w === 'string' ? w : w.msg || w.code || ''); }).filter(Boolean).join(' · ') : '';
          var msg = (env && env.err && env.err.msg) || (detail && (typeof detail.err === 'string' ? detail.err : detail.err && detail.err.msg)) || warningText || 'Planer nicht erreichbar.';
          // a failed toggle keeps the last good plan, its buttons and approvals; only a failed first plan shows the bare error
          ui.rp = prev && prev.res ? { in: prev.in, res: prev.res, accepted: prev.accepted, day: prev.day, note: msg } : { in: inp, err: msg, accepted: [], day: day };
        }
        render();
      };
      var send = function () {
        try { Promise.resolve(ctx.call('api_planDay', p)).then(done, function () { done(null); }); } catch { done(null); }
      };
      if (inp.readiness && ctx.queue && typeof ctx.queue.pending === 'function' && ctx.queue.pending() > 0 && typeof ctx.kick === 'function') {
        try {
          var kicked = ctx.kick(true);
          if (kicked && typeof kicked.then === 'function') Promise.resolve(kicked).then(function (result) {
            if (result && typeof result.remaining === 'number' && result.remaining > 0) done({ ok: false, err: { msg: 'Die Bereitschaft wurde noch nicht gespeichert. Bitte erneut versuchen.' } });
            else send();
          }, function () { done(null); });
          else send();
        } catch { done(null); }
      } else send();
    }
    function startInfo() {
      var b = boot(); var plan = b && b.session;
      var d = ctx.isoToday();
      var dow = new Date(d + 'T12:00:00Z').getUTCDay();
      var params = (b && b.params) || {};
      var cap = (dow === 0 || dow === 6) ? (params['time.cap.weekend'] || 75) : (params['time.cap.weekday'] || 60);
      return { hasPlan: !!(plan && plan.exercises && plan.exercises.length), count: plan && plan.exercises ? plan.exercises.length : 0, title: plan && (plan.sessionType || plan.unitType),
        gymId: (plan && plan.gymId) || lsGetMigrated(ctx, GYM_KEY, GYM_KEY_LEGACY) || '', budget: (plan && plan.timeBudgetMin) || cap, learningHint: unverifiedHint(plan) };
    }
    function tickTimer() {
      var doc = /** @type {any} */ (globalThis).document;
      if (doc && doc.hidden) return; // Hidden tabs throttle anyway; skip DOM work completely to cut background CPU.
      var t = root.querySelector('#tcr-timer'); var tt = root.querySelector('#tcr-tt');
      if (!t || !tt || !st) return;
      var left = restLeft(st, Date.now());
      /** @type {HTMLElement} */ (t).style.display = left > 0 ? 'flex' : 'none';
      tt.textContent = left > 0 ? mmss(left) : '';
    }
    /** @returns {Array<{key:string,label:string}>|null} session types of the form catalogue (null until it is loaded) */
    /** "+ Übung": the shared picker (session type + gym of the running session); a pick fills the name field and remembers the exercise id. */
    function mountPicker() {
      var P = g.TcPicker; var el = /** @type {HTMLElement|null} */ (root.querySelector('#tcr-picker'));
      if (!P || !el || !st) return;
      var swapMode = ui.sheet === 'swap';
      var applySwapPick = function (/** @type {any} */ sel) {
        var sw = ui.swap;
        var modeSel = ui.swapMode && SWAP_MODES.some(function (m) { return m[0] === ui.swapMode; }) ? ui.swapMode : '';
        if (st && sw && swapExercise(st, sw.i, sw.part, Object.assign({}, sel, { substitutionReason: ui.swapReason || 'other', mode: modeSel || undefined }), deps())) { ui.sheet = ''; ui.swap = null; ui.swapMode = ''; ui.addMsg = ''; save(); noteEdit('Übung getauscht: ' + (sel && sel.name ? sel.name : '')); }
        else ui.addMsg = 'Übung kann nicht getauscht werden: möglicherweise bereits diese Woche trainiert oder für einen anderen Tag geplant.';
        render();
      };
      var createAndSwap = swapMode && typeof ctx.call === 'function' ? function (/** @type {any} */ req) {
        var opId = 'ce_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1e6).toString(36);
        return Promise.resolve(ctx.call('api_createExercise', opId, req.name, req.muscle, '', [{ muscle: req.muscle, role: 'direct' }], req.name)).then(function (/** @type {any} */ env) {
          if (env && env.ok && env.data && env.data.exerciseId) {
            var newId = String(env.data.exerciseId);
            if (typeof P.registerLocal === 'function') P.registerLocal({ exerciseId: newId, name: req.name, primaryMuscles: [req.muscle], gym: st ? st.gymId : '', manufacturer: req.manufacturer || '' });
            if (st && ui.sheet === 'swap' && ui.swap) applySwapPick({ name: req.name, exerciseId: newId, free: false, manufacturer: req.manufacturer || '' });
            return { ok: true, exerciseId: newId };
          }
          var msg = (env && env.err && env.err.msg) || 'Übung konnte nicht im Katalog gespeichert werden.';
          return { err: msg };
        });
      } : undefined;
      var h = P.mount(el, {
        enhanced: swapMode,
        onCreate: createAndSwap,
        catalog: function () { return P.get(); },
        type: function () { return st ? st.sessionType : ''; },
        gym: function () { return st ? st.gymId : ''; },
        musclesOf: function () { var sw = ui.swap; var ex = sw && st ? st.exercises[sw.i] : null; var pt = ex && sw ? ex.parts[sw.part || 0] : null; return pt && pt.exerciseId ? String(pt.exerciseId) : ''; },
        onPick: function (/** @type {any} */ sel) {
          if (swapMode) { applySwapPick(sel); return; }
          var nn = /** @type {HTMLInputElement|null} */ (root.querySelector('#tcr-nn'));
          if (nn) { nn.value = sel.name; var sg = root.querySelector('#tcr-sugs'); if (sg) sg.innerHTML = ''; }
          ui.pickName = sel.name; ui.pickId = sel.exerciseId || '';
        }
      });
      if (typeof ctx.call === 'function') Promise.resolve(P.load(ctx)).then(function () { if ((ui.sheet === 'add' || ui.sheet === 'swap') && root.querySelector('#tcr-picker') === el) h.refresh(); }, function () { /* offline: free text stays */ });
    }
  /** @type {any} */ var assessTimer = null;
  var assessSeq = 0;
  /** @type {string[]} */ var assessPending = [];
  var assessBuffer = AssessBuffer ? AssessBuffer.create({ now: function () { return Date.now(); } }) : null;
  function editingInput() {
    var doc = root.ownerDocument || g.document, el = doc && doc.activeElement;
    return !!(el && root.contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(String(el.tagName || '')));
  }
  /** @param {string} text */
  function showAssess(text) {
    ui.assess = { busy: false, text: text, verdict: '' };
    assessPending.push(text);
    if (!ui.sheet && !editingInput()) render();
  }
  /** @param {number} dueAt @param {string} sessionId */
  function scheduleAssess(dueAt, sessionId) {
    if (assessTimer) clearTimeout(assessTimer);
    assessTimer = setTimeout(function () {
      assessTimer = null;
      if (!st || st.closed || String(st.sessionId) !== sessionId || !assessBuffer) return;
      var item = assessBuffer.flush(sessionId);
      if (item) { runAssess(item.diff, item.callNumber); return; }
      var snap = assessBuffer.snapshot();
      if (snap.pending > 0) scheduleAssess(snap.lastAt + AssessBuffer.WINDOW_MS, sessionId);
    }, Math.max(0, dueAt - Date.now()));
    if (assessTimer && typeof assessTimer.unref === 'function') assessTimer.unref();
  }
  /** @param {string} diff */
  function noteEdit(diff) {
    if (!st || st.closed || !st.sessionId || typeof ctx.call !== 'function' || !assessBuffer) return;
    var sessionId = String(st.sessionId);
    var added = assessBuffer.add(sessionId, diff);
    if (!added.accepted) {
      if (added.reason === 'budget') {
        assessSeq++;
        var text = 'Bewertung nicht verfügbar. ' + fallbackAssess(diff);
        ui.assess = { busy: false, text: text, verdict: 'info' };
      }
      return;
    }
    scheduleAssess(added.dueAt, sessionId);
  }
  /** @param {string} diff @param {number} callNumber */
  function runAssess(diff, callNumber) {
    if (!st || st.closed || !st.sessionId || typeof ctx.call !== 'function' || isOffline()) return;
    var sessionId = String(st.sessionId), seq = ++assessSeq;
    var opId = 'OP_sas-' + Date.now().toString(36) + '-' + Number(callNumber || 1).toString(36) + Math.floor(Math.random() * 1e6).toString(36);
    ui.assess = { busy: true, text: 'Bewertung läuft …', verdict: '' };
    if (!ui.sheet && !editingInput()) render();
    var active = function () { return seq === assessSeq && !!st && !st.closed && String(st.sessionId) === sessionId && !!ui.assess && ui.assess.busy; };
    var fallback = function () { if (!active()) return; showAssess('Bewertung nicht verfügbar. ' + fallbackAssess(diff)); };
    try {
      Promise.resolve(ctx.call('api_enqueueJob', 'session_assess', { sessionId: sessionId, diff: diff }, opId)).then(function (/** @type {any} */ env) {
        if (!active()) return;
        if (!env || !env.ok || !env.data || !env.data.jobId) { fallback(); return; }
        var jobId = String(env.data.jobId);
        try { Promise.resolve(ctx.call('api_processJobs')).catch(function () { /* time trigger is the safety net */ }); } catch { /* ditto */ }
        var tries = 0;
        (function poll() {
          if (!active()) return;
          // #141 (2): a hidden page spends no tries (no server call, the timer is throttled anyway); counting resumes when visible
          var pageDocA = /** @type {any} */ (globalThis).document; if (pageDocA && pageDocA.hidden) { setTimeout(poll, 3000); return; }
          if (tries++ >= 10) { fallback(); return; }
          setTimeout(function () {
            if (!active()) return;
            try {
              Promise.resolve(ctx.call('api_getJob', jobId)).then(function (/** @type {any} */ r) {
                if (!active()) return;
                var job = r && r.ok && r.data && r.data.job;
                if (!job) { poll(); return; }
                if (job.status === 'done') {
                  var sum = job.proposal && job.proposal.summary ? String(job.proposal.summary).trim() : '';
                  if (sum) showAssess(sum); else fallback();
                  return;
                }
                if (job.status === 'failed') { fallback(); return; }
                poll();
              }, function () { if (active()) poll(); });
            } catch { fallback(); }
          }, 3000);
        })();
      }, fallback);
    } catch { fallback(); }
  }
    /** Loads the week volume when the Woche sheet opens (seq-guarded) via api_weekVolume. */
    function loadWeekVol() {
      var w = ui.week; var seq = w.seq = (w.seq || 0) + 1;
      w.state = 'loading'; w.err = '';
      if (typeof ctx.call !== 'function') { w.state = 'err'; w.err = 'Keine Verbindung.'; render(); return; }
      Promise.resolve(ctx.call('api_weekVolume', ctx.isoToday())).then(function (/** @type {any} */ env) {
        if (seq !== ui.week.seq) return;
        if (env && env.ok && env.data) { ui.week.state = 'ok'; ui.week.data = env.data; ui.week.err = ''; }
        else { ui.week.state = 'err'; ui.week.err = (env && env.err && env.err.msg) || 'Konnte nicht geladen werden.'; }
        render();
      }, function () { if (seq === ui.week.seq) { ui.week.state = 'err'; ui.week.err = 'Keine Verbindung.'; render(); } });
    }
    function render() {
      if (drag) clearDrag();
      var openingAssess = false;
      if (st && !ui.sheet && assessPending.length && !editingInput() && !blockReason()) {
        ui.assessPopup = assessPending.shift();
        ui.sheet = 'assess';
        openingAssess = true;
      }
      var nowDone = !!st && allDone(st.exercises);
      if (nowDone && !ui.wasDone) ui.exView = false; // the report shows again each time the last set is finished
      ui.wasDone = nowDone;
      var html = st && st.paused ? pausedHtml(st) : renderHtml(st, Object.assign({ now: Date.now(), ui: ui }, queueView(), { canPlan: typeof ctx.call === 'function', offline: isOffline(), manualOffline: typeof ctx.isManualOffline === 'function' ? !!ctx.isManualOffline() : false, canToggleOffline: typeof ctx.setOfflineMode === 'function', fuLine: fuLine(fu), reviewLine: revLine, startInfo: st ? null : startInfo(), blocked: blockReason(), readiness: st ? '' : readinessLine(readinessNow()) }), deps());
      if (!st && ui.handoff) html = html.replace('<main>', '<main>' + handoffHtml(ui.handoff));
      root.innerHTML = html;
      if (openingAssess) {
        var closeAssess = /** @type {HTMLElement|null} */ (root.querySelector('#tcr-assess-close'));
        if (closeAssess) closeAssess.focus();
      }
      if (st && (ui.sheet === 'add' || ui.sheet === 'swap')) mountPicker();
      if (st && ui.sheet === 'week' && ui.week.state === '') loadWeekVol();
      tickTimer();
      if (typeof ctx.onRender === 'function') { try { ctx.onRender(!!st && !st.paused, !!st && !!st.paused); } catch { /* shell hook must never break the runner */ } } // paused: the app shell (menu, other tabs) is usable again
    }
    function sync(/** @type {boolean} */ open) {
      if (open) ui.sheet = 'finish';
      save(); render();
      fuTick();
      revTick();
      Promise.resolve(ctx.kick()).then(function () { fuTick(); refresh(); }, refresh); // dots follow the real queue state once the flush attempt settled
    }
    /** @type {{from:number,target:number,hoverEl:any,side:'before'|'after'|'',pointerId:number,pointerType:string,startX:number,startY:number,active:boolean,timer:any,el:any,tabsEl:any}|null} */ var drag = null;
    var suppressClick = false;
    /** @type {any} */ var suppressTimer = null;
    function clearDragMarkers() {
      if (!drag) return;
      if (drag.el && drag.el.classList) drag.el.classList.remove('dragging');
      if (drag.tabsEl && drag.tabsEl.classList) drag.tabsEl.classList.remove('is-dragging');
      if (drag.hoverEl && drag.hoverEl.classList) { drag.hoverEl.classList.remove('drag-over-before'); drag.hoverEl.classList.remove('drag-over-after'); }
      drag.hoverEl = null;
      drag.target = -1;
      drag.side = '';
    }
    function clearDrag() {
      if (!drag) return;
      if (drag.timer) { clearTimeout(drag.timer); drag.timer = null; }
      clearDragMarkers();
      if (drag.active && drag.el && typeof drag.el.releasePointerCapture === 'function') {
        try { drag.el.releasePointerCapture(drag.pointerId); } catch { /* capture may already be released */ }
      }
      drag = null;
    }
    function activateDrag() {
      if (!drag || drag.active || !st || st.paused || ui.sheet) return;
      if (st.exercises.length < 2 || !st.exercises[drag.from]) { clearDrag(); return; }
      drag.active = true;
      if (drag.timer) { clearTimeout(drag.timer); drag.timer = null; }
      if (drag.el && drag.el.classList) drag.el.classList.add('dragging');
      if (drag.tabsEl && drag.tabsEl.classList) drag.tabsEl.classList.add('is-dragging');
      if (drag.el && typeof drag.el.setPointerCapture === 'function') {
        try { drag.el.setPointerCapture(drag.pointerId); } catch { /* pointer capture unsupported */ }
      }
      if (drag.pointerType !== 'mouse' && g.navigator && typeof g.navigator.vibrate === 'function') {
        try { g.navigator.vibrate(12); } catch { /* optional haptics */ }
      }
    }
    /** @param {number} clientX */
    function updateDragTarget(clientX) {
      if (!drag || !drag.active || !drag.tabsEl || typeof drag.tabsEl.querySelectorAll !== 'function' || !st) return;
      var btns = Array.prototype.slice.call(drag.tabsEl.querySelectorAll('button[data-act="tab"]'));
      if (btns.length < 2 || btns.length !== st.exercises.length) return;
      var tabsRect = typeof drag.tabsEl.getBoundingClientRect === 'function' ? drag.tabsEl.getBoundingClientRect() : null;
      if (tabsRect) {
        if (clientX < tabsRect.left + 32) drag.tabsEl.scrollLeft = Math.max(0, (drag.tabsEl.scrollLeft || 0) - 10);
        else if (clientX > tabsRect.right - 32) drag.tabsEl.scrollLeft = (drag.tabsEl.scrollLeft || 0) + 10;
      }
      var hoverIdx = -1;
      /** @type {'before'|'after'} */ var side = 'after';
      for (var k = 0; k < btns.length; k++) {
        var r = typeof btns[k].getBoundingClientRect === 'function' ? btns[k].getBoundingClientRect() : null;
        if (!r) continue;
        if (clientX <= r.right || k === btns.length - 1) {
          hoverIdx = k;
          side = clientX < (r.left + r.right) / 2 ? 'before' : 'after';
          break;
        }
      }
      if (hoverIdx < 0) return;
      var to = dropTargetIndex(drag.from, hoverIdx, side, st.exercises.length);
      if (drag.hoverEl && drag.hoverEl.classList) {
        drag.hoverEl.classList.remove('drag-over-before');
        drag.hoverEl.classList.remove('drag-over-after');
      }
      if (to >= 0) {
        drag.target = to;
        drag.side = side;
        drag.hoverEl = btns[hoverIdx];
        if (drag.hoverEl && drag.hoverEl.classList) drag.hoverEl.classList.add(side === 'before' ? 'drag-over-before' : 'drag-over-after');
      } else {
        drag.target = -1;
        drag.side = '';
        drag.hoverEl = null;
      }
    }
    /** Post-kick refresh must not wipe what the user is typing or dragging: skip while a sheet is open, an input has focus, or a tab drag is active. */
    function refresh() {
      var doc = g.document; var ae = doc && doc.activeElement;
      if (st && (ui.sheet || (drag && drag.active))) return;
      if (ae && root.contains && root.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
      render();
    }
    /** @param {{gymId?:string, timeBudgetMin?:number, plan?:Plan, planOverride?:boolean, planOverrideReason?:string, planRevisionCode?:string}} [opts] */
    function start(opts) {
      if (st && !st.closed) return false; // an active session is never overwritten (double tap, Heute start)
      var o = opts || {}; var d = deps(); var b = d.boot;
      var gate = typeof ctx.canStart === 'function' ? ctx.canStart() : { ok: false, msg: 'Start nicht freigegeben.' }; // fails closed: no canStart = no start (D7)
      if (!gate.ok) { ui.startMsg = gate.msg || 'Bitte zuerst „Vor dem Training“ ausfüllen.'; render(); return false; }
      var plan = o.plan || (b && b.session) || null;
      var gymId = String(o.gymId || (plan && plan.gymId) || '').trim();
      var budget = Number(o.timeBudgetMin || (plan && plan.timeBudgetMin));
      if (!GYM_RE.test(gymId)) { ui.startMsg = 'Bitte ein Gym angeben (Buchstaben, Ziffern, - _).'; render(); return false; }
      if (!(budget >= 10 && budget <= 240)) { ui.startMsg = 'Zeitbudget 10–240 Minuten.'; render(); return false; }
      if (plan && plan.gymId && String(plan.gymId) !== gymId) { ui.startMsg = 'Der Plan gehört zu ' + gymLabel(String(plan.gymId)) + ', nicht zu ' + gymLabel(gymId) + ' — bitte zuerst für dieses Gym neu planen.'; render(); return false; } // D168: never start a plan of another gym
      ctx.lsSet(GYM_KEY, gymId);
      st = buildState(plan, { gymId: gymId, timeBudgetMin: Math.round(budget), date: ctx.isoToday(), planOverride: o.planOverride === true, planOverrideReason: String(o.planOverrideReason || ''), planRevisionCode: String(o.planRevisionCode || '') }, d);
      assessPending = [];
      ui = { sheet: '', exView: false, del: null, swap: null, ssFrom: null, rpe: null, finMsg: '', startMsg: '', addMsg: '', draft: { nn: '', ns: '', nt: '' }, rp: null, form: null, pickId: '', pickName: '', nlDraft: '', noteDraft: '', noteMsg: '', nl: null, week: { state: '', data: null, err: '', seq: 0 }, assess: null };
      enqueueStart(st, d);
      rs.off = false; // a new session mirrors again even if an earlier one was left to another device
      loadDeviceCtx(gymId); // E-9: shared-device hint needs the gym's links + device last loads
      sync(false);
      return true;
    }
    var lastSkipAt = 0;
    function resume() {
      var raw = '';
      try {
        raw = ctx.lsGet(STATE_KEY) || '';
        if (!raw) return;
        var s = JSON.parse(raw);
        if (s && typeof s === 'object' && s.v === 1 && typeof s.sessionId === 'string' && s.sessionId && Array.isArray(s.exercises)) {
          if (!s.closed) { st = s; backfillOrder(s); if (allDone(s.exercises) && s.finish && s.finish.shown && !s.finish.sent) ui.sheet = 'finish'; } // app killed with the sheet open: it comes back
          return;
        }
      } catch { /* invalid JSON handled by quarantine below */ }
      st = null;
      try { ctx.lsSet(STATE_KEY + '.corrupt', raw); } catch { /* ignore storage errors */ }
      try { ctx.lsSet(STATE_KEY, ''); } catch { /* ignore storage errors */ }
    }

    /** @param {string} id @returns {string} */
    function val(id) { var el = /** @type {HTMLInputElement|null} */ (root.querySelector('#' + id)); return el ? el.value : ''; }
    root.addEventListener('input', function (/** @type {any} */ ev) {
      var t = ev.target; if (!t) return;
      if (t.id === 'tcr-fmin') { ui.finMin = t.value; return; }
      if (t.id === 'tcr-notetext') { ui.noteDraft = String(t.value == null ? '' : t.value); return; }
      if (t.id === 'tcr-nltext') { ui.nlDraft = String(t.value == null ? '' : t.value); return; } // E-2.2: draft in ui state, re-render writes it back (never persisted in st)
      if (t.id === 'tcr-nn') { if (ui.pickName !== t.value) ui.pickId = ''; var s = root.querySelector('#tcr-sugs'); if (s) s.innerHTML = sugsHtml(t.value, boot()); return; }
      if (t.id === 'tcr-devq') {
        if (!ui.dev) ui.dev = { i: st ? st.cur : 0, part: 0, q: '', man: '', linkGym: true };
        ui.dev.q = String(t.value == null ? '' : t.value);
        var dl = root.querySelector('#tcr-devlist');
        if (dl && st) dl.innerHTML = devListHtml(deps().boot, st, ui.dev.i, ui.dev.part, ui.dev.q, ui.dev.man);
        return;
      }
      if (!st || t.dataset.wi === undefined) return;
      var ex = st.exercises[st.cur]; var row = ex && activeRow(ex); if (!row) return;
      var pi = Number(t.dataset.wi); row.cells[pi].weightRaw = t.value; // typing never re-renders (keeps focus); the hint updates in place
      var h = root.querySelector('#tcr-h' + pi); if (h) h.textContent = weightHint(t.value, deps());
      saveSoon(); // P2-6: keystrokes persist debounced, the next action or page hide flushes
    });
    root.addEventListener('change', function (/** @type {any} */ ev) {
      var t = ev && ev.target; if (!t || !t.dataset) return;
      if (t.dataset.act === 'swapreason') { ui.swapReason = ['availability', 'preference', 'other'].indexOf(String(t.value)) >= 0 ? String(t.value) : 'other'; return; } // in place: no render, the picker below stays untouched
      if (t.dataset.act === 'swapmode') {
        var nextMode = String(t.value || '');
        if (SWAP_MODES.some(function (m) { return m[0] === nextMode; })) {
          ui.swapMode = nextMode;
          var mh = root.querySelector('#tcr-swapmode-hint');
          if (mh) mh.textContent = swapModeHint(nextMode, deps().boot);
        }
        return;
      }
      if (t.dataset.act === 'devlinkchk') { if (ui.dev) ui.dev.linkGym = !!t.checked; return; }
      if (t.dataset.act === 'offlinetoggle') { if (typeof ctx.setOfflineMode === 'function') ctx.setOfflineMode(!!t.checked); render(); return; }
      if (st && t.dataset.act === 'devchk') {
        if (blockReason()) { render(); return; }
        if (setDeviceKnown(st, st.cur, !t.checked)) { save(); render(); }
        return;
      }
    });
    root.addEventListener('focusout', function () {
      if (assessPending.length) setTimeout(function () { if (st && !ui.sheet && !editingInput()) render(); }, 0);
    });
    root.addEventListener('pointerdown', function (/** @type {any} */ ev) {
      if (!st || st.paused || ui.sheet || !ev || ev.isPrimary === false) return;
      if (typeof ev.button === 'number' && ev.button !== 0) return;
      var btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('button[data-act="tab"][data-drag="1"]') : null;
      if (!btn) return;
      var from = Number(btn.dataset.i);
      if (!Number.isInteger(from) || from < 0 || from >= st.exercises.length || st.exercises.length < 2 || !st.exercises[from]) return;
      clearDrag();
      var tabsEl = typeof btn.closest === 'function' ? btn.closest('.tabs') : null;
      var pt = String(ev.pointerType || 'mouse');
      drag = { from: from, target: -1, hoverEl: null, side: '', pointerId: ev.pointerId, pointerType: pt, startX: Number(ev.clientX) || 0, startY: Number(ev.clientY) || 0, active: false, timer: null, el: btn, tabsEl: tabsEl };
      if (pt !== 'mouse') {
        drag.timer = setTimeout(activateDrag, 220);
        if (drag.timer && typeof drag.timer.unref === 'function') drag.timer.unref();
      }
    });
    root.addEventListener('pointermove', function (/** @type {any} */ ev) {
      if (!drag || !ev || ev.pointerId !== drag.pointerId) return;
      if (drag.active && drag.pointerType === 'mouse' && typeof ev.buttons === 'number' && ev.buttons === 0) { finishDrag(ev, false); return; }
      var x = Number(ev.clientX) || 0, y = Number(ev.clientY) || 0;
      if (!drag.active) {
        var dx = Math.abs(x - drag.startX), dy = Math.abs(y - drag.startY);
        if (drag.pointerType === 'mouse') {
          if (dx > 6 || dy > 6) activateDrag();
        } else if (dx > 8 || dy > 8) {
          clearDrag();
          return;
        }
      }
      if (!drag || !drag.active) return;
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      updateDragTarget(x);
    });
    /** @param {any} ev @param {boolean} cancel */
    function finishDrag(ev, cancel) {
      if (!drag || (ev && ev.pointerId !== drag.pointerId)) return;
      var d0 = drag;
      clearDrag();
      if (!cancel && d0.active) {
        suppressClick = true;
        if (suppressTimer) clearTimeout(suppressTimer);
        suppressTimer = setTimeout(function () { suppressClick = false; suppressTimer = null; }, 400);
        if (suppressTimer && typeof suppressTimer.unref === 'function') suppressTimer.unref();
        if (st && d0.target >= 0 && d0.target !== d0.from && reorderExercise(st, d0.from, d0.target)) {
          save(); render();
        }
      }
    }
    root.addEventListener('pointerup', function (/** @type {any} */ ev) { finishDrag(ev, false); });
    root.addEventListener('pointercancel', function (/** @type {any} */ ev) { finishDrag(ev, true); });
    root.addEventListener('click', function (/** @type {any} */ ev) {
      if (suppressClick) {
        suppressClick = false;
        if (suppressTimer) { clearTimeout(suppressTimer); suppressTimer = null; }
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        return;
      }
      var t = ev.target && ev.target.closest && ev.target.closest('button'); if (!t) return;
      var act = t.dataset.act; if (!act) return;
      var d = deps();
      if (!st && act === 'replan') { replan([]); return; }
      if (!st && act === 'revisiontoggle') {
        if (!ui.rp || !ui.rp.res || !ui.rp.res.originalResult) return;
        ui.rp.showOriginal = !ui.rp.showOriginal;
        ui.startMsg = '';
        render(); return;
      }
      if (!st && act === 'prop') {
        var cur = (ui.rp && ui.rp.accepted) || []; var pid = String(t.dataset.id || '');
        if (!ui.rp || ui.rp.busy || !ui.rp.res) return;
        // every proposal is individually selectable: the server applies each accepted id on its own (a cut is one set of that exercise, a swap swaps that exercise)
        var knownIds = (ui.rp.res.proposals || []).map(function (/** @type {any} */ x) { return x.id; });
        if (knownIds.indexOf(pid) < 0) return;
        var next = cur.indexOf(pid) >= 0 ? cur.filter(function (/** @type {string} */ x) { return x !== pid; }) : cur.concat([pid]);
        next = next.filter(function (/** @type {string} */ x) { return knownIds.indexOf(x) >= 0; }); // ids the answer no longer lists are not re-sent
        replan(next, ui.rp.in); return;
      }
      if (act === 'start' || act === 'override' || act === 'startoffline') {
        // D168: never start a plan of another gym - a mismatched bootstrap plan is refused, the shown plan must match the form
        var fm = formNow();
        var g = startPlanGate({ form: fm, rp: ui.rp, bootPlan: boot() && boot().session, today: ctx.isoToday(), canPlan: typeof ctx.call === 'function', override: act === 'override', offline: isOffline(), allowOfflineFallback: act === 'startoffline' });
        if (!g.start) { ui.startMsg = g.msg; if (g.replan) replan([]); render(); return; }
        start({ gymId: fm.gym, timeBudgetMin: Number(fm.bud), plan: g.plan, planOverride: g.override === true, planOverrideReason: g.msg, planRevisionCode: g.revisionCode || '' }); return;
      }
      // E-2.2: the Anweisung sheet also works on the start view (no session yet) — handle its acts before the !st guard
      if (act === 'weekopen') { ui.sheet = 'week'; ui.week = { state: '', data: ui.week && ui.week.data, err: '', seq: ui.week ? ui.week.seq : 0 }; loadWeekVol(); render(); return; }
      if (act === 'weekreload') { ui.week.state = ''; loadWeekVol(); render(); return; }
      if (act === 'nlopen') { ui.sheet = 'nl'; render(); return; }
      if (act === 'noteopen') { ui.sheet = 'note'; ui.noteMsg = ''; render(); return; }
      if (act === 'notesave') { noteSave(); return; }
      if (act === 'nlsend') { nlSend(); return; }
      if (act === 'nlaccept') { nlAccept(); return; }
      if (act === 'nledit') { if (ui.nl) ui.nl = { busy: false, opId: ui.nl.opId, res: null, err: '', safety: '' }; render(); return; }
      if (act === 'nldiscard') { ui.sheet = ''; ui.nl = null; ui.nlDraft = ''; render(); return; }
      if (act === 'closesheet') { ui.sheet = ''; render(); return; }
      if (act === 'handoffyes') { if (!st && ui.handoff) adopt(ui.handoff, true); return; }
      if (act === 'handoffno') { ui.handoff = null; render(); return; }
      if (!st) return;
      if (act === 'pause') { pauseSession(st, Date.now()); ui.sheet = ''; save(); render(); pushNow(false); if (typeof ctx.kick === 'function') Promise.resolve(ctx.kick(true)).then(function () { pushNow(false); }, function () { /* offline: the snapshot carries the ops */ }); return; }
      if (act === 'unpause') { resumePaused(st); save(); render(); return; }
      if (act === 'maxload') { ui.ml = { i: st.cur, w: '', reps: '', rir: '0', pv: null, err: '', busy: false, done: null }; ui.sheet = 'maxload'; render(); return; }
      if (act === 'mlpreview' || act === 'mlsave') {
        var mls = ui.ml, mlex = mls && st.exercises[mls.i], mlId = mlex && mlex.parts[0] && mlex.parts[0].exerciseId;
        if (!mls || !mlId || mls.busy || typeof ctx.call !== 'function') return;
        var mlW0 = mls.w, mlR0 = mls.reps, mlI0 = mls.rir;
        mls.w = val('tcr-mw'); mls.reps = val('tcr-mr'); mls.rir = val('tcr-mi');
        if (act === 'mlsave' && (mls.w !== mlW0 || mls.reps !== mlR0 || mls.rir !== mlI0)) { mls.pv = null; mls.err = 'Eingaben geändert — bitte den Faktor neu berechnen.'; render(); return; } // never save a factor the shown inputs no longer produce
        if (act === 'mlpreview') { mls.pv = null; mls.undone = null; }
        var mlW = Number(String(mls.w).replace(',', '.')), mlR = Number(mls.reps), mlI = mls.rir === '' ? 0 : Number(mls.rir);
        if (!(mlW > 0) || !Number.isInteger(mlR) || mlR < 1 || mlR > 5 || !Number.isInteger(mlI) || mlI < 0) { mls.err = 'Bitte Gewicht, Wdh. (1–5) und RIR (0 oder mehr) eingeben.'; render(); return; }
        mls.busy = true; mls.err = ''; render();
        var mlSave = act === 'mlsave';
        Promise.resolve(ctx.call('api_maxLoad', mlId, mlW, mlR, mlI, st.date, mlSave)).then(function (env) {
          mls.busy = false;
          if (env && env.ok && env.data) { if (mlSave) { mls.done = env.data; mls.undone = null; mls.undo = null; } else mls.pv = env.data; } else mls.err = (env && env.err && env.err.msg) || 'Max-Load konnte nicht berechnet werden.';
          render();
        }, function () { mls.busy = false; mls.err = 'Keine Verbindung — bitte erneut versuchen.'; render(); });
        return;
      }
      if (act === 'mlundo' || act === 'mlundoyes') { // C4: undo = a cancelling ChangeLog row; the preview names the scale, the confirm pins it by changeId
        var mus = ui.ml, muex = mus && st.exercises[mus.i], muId = muex && muex.parts[0] && muex.parts[0].exerciseId;
        if (!mus || !muId || mus.busy || typeof ctx.call !== 'function') return;
        var muYes = act === 'mlundoyes';
        if (muYes && !mus.undo) return;
        mus.w = val('tcr-mw'); mus.reps = val('tcr-mr'); mus.rir = val('tcr-mi'); // keep the typed measurement across the re-render
        mus.busy = true; mus.err = ''; render();
        Promise.resolve(ctx.call('api_maxLoadUndo', muId, muYes ? mus.undo.changeId : '', muYes)).then(function (env) {
          mus.busy = false;
          if (env && env.ok && env.data) { if (muYes) { mus.undone = env.data; mus.undo = null; mus.done = null; mus.pv = null; } else mus.undo = env.data; } else { mus.undo = null; mus.err = (env && env.err && env.err.msg) || 'Rückgängig machen fehlgeschlagen.'; }
          render();
        }, function () { mus.busy = false; mus.err = 'Keine Verbindung — bitte erneut versuchen.'; render(); });
        return;
      }
      if (act === 'abort') { if (st.paused) resumePaused(st); ui.sheet = 'abort'; render(); return; } // P17: in-app confirm sheet (window.confirm is blocked in the sandboxed iframe)
      if (act === 'abortyes') { abortSession(st, d); clearSaved(); st = null; ui.sheet = ''; sync(false); return; }
      if (blockReason()) { render(); return; }
      var i = st.cur; var ex = st.exercises[i]; var row = ex && activeRow(ex);
      if (act === 'toreport') { ui.exView = false; render(); return; }
      if (act === 'tab') { st.cur = Number(t.dataset.i); ui.exView = true; save(); render(); return; }
      if (act === 'ok') { var r = confirmRow(st, i, d); if (r.ok) sync(r.openFinish); return; }
      if (act === 'lcaccept') { var ra = acceptLoadCheck(st, i, d); if (ra.ok) { save(); sync(false); } else render(); return; } // E-6 "Übernehmen": remaining sets + Lastanpassung note with Deviation
      if (act === 'lckeep') { if (dismissLoadCheck(st, i)) { save(); } render(); return; } // E-6 "Bleibt": stores nothing
      if (act === 'lcwhy') { loadCheckWhy(st, i, d); return; } // E-6 (D154) "Warum?": LLM explanation, fallback = rule reason_de
      if ((act === 'skipset' || act === 'skipex') && Date.now() - lastSkipAt < 500) return; // double tap guard
      if (act === 'skipset' || act === 'skipex') lastSkipAt = Date.now();
      if (act === 'skipset') { var r2 = skipRow(st, i, d); if (r2.ok) { noteEdit('Satz übersprungen: ' + (ex ? ex.name : '')); sync(r2.openFinish); } return; }
      if (act === 'skipex') { var r3 = skipExercise(st, i, d); if (r3.ok) { noteEdit('Übung übersprungen: ' + (ex ? ex.name : '')); sync(r3.openFinish); } return; }
      if (act === 'swapex') {
        loadPickerWeek(); ui.addMsg = ''; ui.sheet = 'swap';
        var swPart = Number(t.dataset.part) || 0;
        var swEx = st && st.exercises[i];
        var swPt = swEx && (swEx.parts[swPart] || swEx.parts[0]);
        ui.swap = { i: i, part: swPart }; ui.swapReason = 'other'; ui.swapMode = detectSwapMode(swEx, swPt);
        render(); return;
      }
      if (act === 'devopen') { ui.dev = { i: i, part: Number(t.dataset.part) || 0, q: '', man: '', linkGym: true }; ui.sheet = 'devpick'; render(); return; }
      if (act === 'devman') { if (!ui.dev) ui.dev = { i: i, part: 0, q: '', man: '', linkGym: true }; ui.dev.man = String(t.dataset.man || ''); render(); return; }
      if (act === 'devpick') {
        var dv = ui.dev || { i: i, part: 0, linkGym: true };
        var pickedEq = String(t.dataset.eq || '');
        setPartDevice(st, dv.i, dv.part, pickedEq);
        if (pickedEq && dv.linkGym !== false) {
          var dc = (d.boot && d.boot.deviceCtx) || devCtx;
          var alreadyLinked = !!(dc && Array.isArray(dc.links) && dc.links.some(function (/** @type {any} */ l) {
            return String(l.gymId || '') === String(st.gymId || '') && String(l.equipmentId || '') === pickedEq && String(l.present || 'yes').toLowerCase() !== 'no';
          }));
          if (!alreadyLinked) {
            if (dc && Array.isArray(dc.links)) dc.links.push({ gymId: st.gymId, equipmentId: pickedEq, present: 'yes', loadShare: 'own' });
            if (typeof ctx.call === 'function') { try { Promise.resolve(ctx.call('api_linkDevices', st.gymId, [pickedEq])).catch(function () { /* offline-safe: session override still holds */ }); } catch { /* ignore */ } }
          }
        }
        ui.sheet = '';
        save(); render(); return;
      }
      if (act === 'ssopen') { ui.sheet = 'ssmerge'; ui.ssFrom = i; render(); return; }
      if (act === 'ssdo') { var made2 = makeSuperset(st, ui.ssFrom == null ? -1 : ui.ssFrom, Number(t.dataset.j), d); ui.sheet = ''; ui.ssFrom = null; if (made2) { save(); noteEdit('Supersatz gebildet'); } render(); return; }
      if (act === 'sssplit') { var sp = splitSuperset(st, i); if (sp) { save(); } render(); return; } // D156: superset back to two singles (only when unstarted)
      if (act === 'delrow') {
        var delNo = Number(t.dataset.no), drow = st.exercises[i] && st.exercises[i].rows.filter(function (r) { return r.no === delNo; })[0];
        if (!drow) return;
        if (drow.status === 'pending') { var r5 = deleteRow(st, i, delNo, d); if (r5.ok) { noteEdit('Satz entfernt: ' + (ex ? ex.name : '') + ' Satz ' + delNo); sync(r5.openFinish); } return; } // nothing saved yet: no confirm needed
        ui.sheet = 'delrow'; ui.del = { i: i, no: delNo }; render(); return;
      }
      if (act === 'delyes') { var dd = ui.del; ui.sheet = ''; ui.del = null; if (dd) { var r6 = deleteRow(st, dd.i, dd.no, d); if (r6.ok) noteEdit('Satz entfernt: ' + (st.exercises[dd.i] ? st.exercises[dd.i].name : '') + ' Satz ' + dd.no); sync(r6.ok && r6.openFinish); } else render(); return; }
      if (act === 'nextex') { var ni = nextExIdx(st, i); if (ni >= 0) { st.cur = ni; ui.exView = true; save(); render(); } return; }
      if (act === 'rirstep' && row && ex) {
        var rc = row.cells[Number(t.dataset.part)]; if (!rc) return;
        var rpt = ex.parts[Number(t.dataset.part)];
        rc.rir = stepRir(rc.rir, Number(t.dataset.d), (rpt && rpt.targetRir) || ex.targetRir || null); save(); render(); return;
      }
      if (act === 'rirset' && row && ex) {
        var rc2 = row.cells[Number(t.dataset.part)]; if (!rc2) return;
        var rv = Number(t.dataset.v);
        if (isFinite(rv)) { rc2.rir = Math.max(0, Math.min(5, Math.round(rv))); save(); render(); }
        return;
      }
      if (act === 'copylast' && row && ex && ex.kind === 'single' && row.cells[0]) {
        for (var ci = ex.rows.length - 1; ci >= 0; ci--) {
          var prev = ex.rows[ci];
          if (prev !== row && prev.status === 'done' && prev.cells[0] && prev.cells[0].rir != null) {
            row.cells[0].weightRaw = prev.cells[0].weightRaw;
            row.cells[0].reps = prev.cells[0].reps;
            row.cells[0].rir = prev.cells[0].rir;
            save(); render();
            break;
          }
        }
        return;
      }
      if (act === 'addset') { if (addRow(st, i, t.dataset.part === undefined ? undefined : Number(t.dataset.part))) { save(); noteEdit('Satz hinzugefügt: ' + (ex ? ex.name : '')); render(); } return; }
      if (act === 'edit') { if (startEdit(st, i, Number(t.dataset.no))) { save(); render(); } return; }
      if (act === 'canceledit') { cancelEdit(st, i, Number(t.dataset.no)); save(); render(); return; }
      if (act === 'exup' || act === 'exdown') { if (moveExercise(st, i, act === 'exup' ? -1 : 1)) { save(); render(); } return; }
      if (act === 'rep' && row) { var c = row.cells[Number(t.dataset.part)]; c.reps = Math.max(0, Math.min(50, c.reps + Number(t.dataset.d))); save(); render(); return; }
      if (act === 'wstep' && row && ex) {
        var pi = Number(t.dataset.part); var cell = row.cells[pi]; var pw = d.rules.parseWeight;
        var w = pw ? pw({ raw: cell.weightRaw, assistedOk: true }, weightParams(d)) : null;
        var base = w && w.num != null ? w.num : (cell.weightRaw.trim() === '' ? 0 : null);
        if (base !== null) { cell.weightRaw = fmtNum(base + Number(t.dataset.d) * ex.parts[pi].plateStep); save(); render(); }
        return;
      }
      if (act === 'tsub') { st.timerEnd = Math.max(0, st.timerEnd - 30 * 1000); save(); tickTimer(); return; }
      if (act === 'tadd') { addRest(st, Date.now(), 30); save(); tickTimer(); return; }
      if (act === 'tskip') { st.timerEnd = 0; save(); tickTimer(); return; }
      if (act === 'addex') { loadPickerWeek(); ui.sheet = 'add'; ui.addMsg = ''; ui.repeatOk = ''; ui.draft = { nn: '', ns: '', nt: '' }; ui.pickId = ''; ui.pickName = ''; ui.addType = 'std'; render(); return; }
      if (act === 'addtype') { var tt = String(t.dataset.t || ''); if (!ADD_SCHEMES.some(function (x) { return x[0] === tt; })) return; ui.draft = { nn: val('tcr-nn'), ns: val('tcr-ns'), nt: val('tcr-nt') }; ui.addType = tt; render(); return; } // keeps what was typed
      if (act === 'map') { var me = st && st.exercises[Number(t.dataset.ex)]; if (me) openMap(me, d); return; }
      if (act === 'sug') { var nn = /** @type {HTMLInputElement|null} */ (root.querySelector('#tcr-nn')); if (nn) { nn.value = t.dataset.name; var sg = root.querySelector('#tcr-sugs'); if (sg) sg.innerHTML = sugsHtml(nn.value, d.boot); } return; }
      if (act === 'nsets') { var ns = /** @type {HTMLInputElement|null} */ (root.querySelector('#tcr-ns')); if (ns) ns.value = String(Math.max(1, Math.min(10, (Number(ns.value) || 3) + Number(t.dataset.d)))); return; }
      if (act === 'doadd') {
        var dn = val('tcr-nn'), ds = val('tcr-ns'), dt = val('tcr-nt');
        var gt = gateTexts([dn, dt], ctx.checkText);
        if (gt.blocked) { ui.sheet = 'add'; ui.addMsg = gt.lines.join(' '); ui.draft = { nn: dn, ns: ds, nt: dt }; render(); return; }
        ui.repeatOk = '';
        var made = addExercise(st, { name: dn, sets: Number(ds), note: dt, exerciseId: ui.pickName === dn.trim() ? ui.pickId : '', scheme: ui.addType || 'std' }, d);
        if (made) { ui.sheet = ''; ui.addMsg = ''; save(); noteEdit('Übung hinzugefügt: ' + dn + ' (' + ds + ' Sätze)'); render(); if (made.unmapped) openMap(made, d); }
        else { ui.addMsg = 'Übung kann nicht hinzugefügt werden: Name fehlt.'; ui.draft = { nn: dn, ns: ds, nt: dt }; render(); } // D171: a name the catalogue does not know gets its mapping popup right away
        return;
      }
      if (act === 'rpe') { ui.rpe = Number(t.dataset.v); render(); return; }
      if (['fcnormal', 'fcdetails', 'fcedit', 'fcflag'].indexOf(act) >= 0) {
        var currentContext = Object.assign({ provided: false, interrupted: null, illness: null, unusualStress: null, travel: null }, ui.finishContext || st.finish.context || {});
        if (act === 'fcnormal' || act === 'fcdetails') {
          currentContext = { provided: true, interrupted: false, illness: false, unusualStress: false, travel: false };
          ui.fcedit = act === 'fcdetails';
        } else if (act === 'fcedit') ui.fcedit = true;
        else if (['interrupted', 'illness', 'unusualStress', 'travel'].indexOf(String(t.dataset.v)) >= 0) {
          currentContext.provided = true;
          var flagName = String(t.dataset.v);
          currentContext[flagName] = currentContext[flagName] !== true;
          ui.fcedit = true;
        }
        ui.finishContext = currentContext; render(); return;
      }
      if (act === 'reopen') { ui.exView = true; reopenSession(st, d); fu = null; fuSave(); save(); sync(false); return; }
      if (act === 'finopen') { ui.sheet = 'finish'; ui.finMin = null; ui.rpe = st.finish.rpe; ui.finishContext = Object.assign({ provided: false, interrupted: null, illness: null, unusualStress: null, travel: null }, st.finish.context || {}); ui.fcedit = false; render(); return; }
      if (act === 'finlater') { autoFinish(st, d); ui.sheet = ''; ui.finMsg = ''; ui.finMin = null; sync(false); return; } // skipping is allowed; the finish then goes out with empty values
      if (act === 'finsave') {
        var pf = parseFinishInput(ui.finMin != null ? ui.finMin : val('tcr-fmin'), ui.rpe != null ? ui.rpe : st.finish.rpe);
        if (!pf.ok) { ui.finMsg = pf.msg; render(); return; }
        saveFinish(st, Object.assign({}, pf, { context: ui.finishContext || st.finish.context || null }), d); ui.sheet = ''; ui.finMsg = ''; ui.finMin = null; sync(false); return;
      }
      if (act === 'close') { autoFinish(st, d); /* a reopened session must not stay open on the server */ st.closed = true; clearSaved(); st = null; render(); return; }
    });

    resume();
    if (st) loadDeviceCtx(String(/** @type {State} */ (st).gymId)); // E-9: a resumed session gets its deviceCtx too
    render();
    remoteCheck(); // other device / crash with lost storage / server copy of a pause
    fuTick(); // a follow-up restored from storage (offline finish, reload) continues without waiting for the next sync()
    var fuHandle = /** @type {any} */ (setInterval(fuTick, 15000)); // retry of a waiting/lock-busy follow-up; fuTick is a no-op when nothing is due
    if (fuHandle && typeof fuHandle.unref === 'function') fuHandle.unref();
    var timerHandle = /** @type {any} */ (setInterval(tickTimer, 1000));
    if (timerHandle && typeof timerHandle.unref === 'function') timerHandle.unref();
    var pageDoc = /** @type {any} */ (g.document); // P2-6: a debounced save must not die with the page
    if (pageDoc && typeof pageDoc.addEventListener === 'function') {
      pageDoc.addEventListener('visibilitychange', function () {
        if (pageDoc.hidden) { flushSave(); if (rs.pending || rs.timer) pushNow(false); }
        else { tickTimer(); fuTick(); revTick(); if (rs.ready) remoteCheck(); } // back on the page: another device may have taken over
      });
      var pageWin = /** @type {any} */ (g.window || pageDoc.defaultView || pageDoc);
      if (pageWin !== pageDoc && typeof pageWin.addEventListener === 'function') { pageWin.addEventListener('pagehide', flushSave); pageWin.addEventListener('online', function () { if (rs.pending) pushNow(false); }); }
      else if (pageWin === pageDoc && typeof pageWin.addEventListener === 'function') pageWin.addEventListener('pagehide', flushSave); // test double: only the doc object exists
    }
    /**
     * Gym and time budget from the step before the plan (and preload on app open): store them and ask the planner in the background.
     * Ignored while a session is active. `opts.replan === false` only stores. Same inputs as the last plan do not re-ask; `force` re-checks after a readiness commit.
     * @param {{gymId?:string, timeBudgetMin?:number|string, readiness?:string}} inp @param {{replan?:boolean,force?:boolean}} [opts]
     */
    function setPlanInput(inp, opts) {
      if (st) return;
      var f = ui.form || { gym: '', bud: '', type: '', readiness: '' };
      var gym = String(inp && inp.gymId != null ? inp.gymId : f.gym).trim(); var bud = String(inp && inp.timeBudgetMin != null ? inp.timeBudgetMin : f.bud).trim();
      var readiness = String(inp && inp.readiness != null ? inp.readiness : (f.readiness || '')).trim().toUpperCase();
      ui.form = { gym: gym, bud: bud, type: f.type || '', readiness: readiness };
      if (opts && opts.replan === false) return;
      var cur = ui.rp, currentReadiness = formNow().readiness;
      if ((!opts || !opts.force) && cur && cur.in && cur.in.gym === gym && cur.in.bud === bud && cur.in.type === ui.form.type && String(cur.in.readiness || '') === currentReadiness && cur.day === ctx.isoToday() && !cur.err && (cur.busy || cur.res)) return;
      replan([]);
    }
    /**
     * One-click workout start for normal readiness: starts immediately offline or with a fresh cached plan;
     * online fetches api_planDay (with short timeout) and falls back seamlessly to local logging on disconnect.
     * Safety/override warnings are never bypassed: they drop to the plan review card instead.
     * @param {{gymId:string, timeBudgetMin:number, readiness?:string}} opts
     * @returns {Promise<{started:boolean, offline?:boolean, needsReview?:boolean}>}
     */
    function quickStart(opts) {
      if (st && !st.closed) return Promise.resolve({ started: true });
      var o = opts || { gymId: '', timeBudgetMin: 60 };
      var gymId = String(o.gymId || '').trim();
      var bud = Math.round(Number(o.timeBudgetMin));
      var rd = String(o.readiness || formNow().readiness || '').trim().toUpperCase();
      if (!GYM_RE.test(gymId) || !(bud >= 10 && bud <= 240)) return Promise.resolve({ started: false });
      var fm = { gym: gymId, bud: String(bud), type: '', readiness: rd };
      ui.form = fm;
      var day = ctx.isoToday();
      var bp = boot() && boot().session;
      var fallbackPlan = (bp && (!bp.gymId || String(bp.gymId) === gymId) && !bp.learningScopeMismatch) ? bp : undefined;
      if (isOffline() || typeof ctx.call !== 'function') {
        var startedOff = start({ gymId: gymId, timeBudgetMin: bud, plan: fallbackPlan });
        return Promise.resolve({ started: startedOff, offline: true });
      }
      var existing = startPlanGate({ form: fm, rp: ui.rp, bootPlan: bp, today: day, canPlan: true });
      if (existing.start && existing.plan && !existing.override) {
        return Promise.resolve({ started: start({ gymId: gymId, timeBudgetMin: bud, plan: existing.plan }) });
      }
      var seq = ++rpSeq;
      ui.rp = { in: fm, busy: true, accepted: [], day: day };
      render();
      /** @type {any} */ var p = { date: day, gymId: gymId, timeBudgetMin: bud, accepted: [] };
      if (rd) {
        p.readiness = rd;
        var sf = safetyNow();
        if (sf) p.gate = { blocked: !!sf.blocked, branch: String(sf.branch || ''), painMode: sf.painMode || null, noProgression: !!sf.noProgression };
      }
      var startLocalFallback = function () {
        if (st && !st.closed) return { started: true };
        var okLocal = start({ gymId: gymId, timeBudgetMin: bud, plan: fallbackPlan });
        if (okLocal && typeof ctx.notify === 'function') ctx.notify('Keine Verbindung: Training lokal gestartet.', '');
        return { started: okLocal, offline: true };
      };
      var kickFirst = (rd && ctx.queue && typeof ctx.queue.pending === 'function' && ctx.queue.pending() > 0 && typeof ctx.kick === 'function')
        ? Promise.race([
            Promise.resolve(ctx.kick(true)).catch(function () { return null; }),
            new Promise(function (res) { var t = setTimeout(function () { res(null); }, 4000); if (t && /** @type {any} */ (t).unref) /** @type {any} */ (t).unref(); })
          ])
        : Promise.resolve(null);
      return kickFirst.then(function () {
        if (st && !st.closed) return { started: true };
        if (isOffline()) return startLocalFallback();
        var timedOut = false;
        var budget = new Promise(function (res) { var t = setTimeout(function () { timedOut = true; res(null); }, 6000); if (t && /** @type {any} */ (t).unref) /** @type {any} */ (t).unref(); });
        return Promise.race([Promise.resolve(ctx.call('api_planDay', p)).catch(function () { return null; }), budget]).then(function (env) {
          if (seq !== rpSeq || st) return { started: !!st };
          if (!timedOut && env && env.ok && env.data && env.data.plan) {
            ui.rp = { in: fm, res: env.data, accepted: [], day: day };
            var g2 = startPlanGate({ form: fm, rp: ui.rp, bootPlan: bp, today: day, canPlan: true });
            if (g2.start && g2.plan && !g2.override) {
              return { started: start({ gymId: gymId, timeBudgetMin: bud, plan: g2.plan }) };
            }
            ui.startMsg = g2.msg || '';
            render();
            return { started: false, needsReview: true };
          }
          return startLocalFallback();
        });
      });
    }
    TcRunner.setPlanInput = setPlanInput;
    TcRunner.start = start;
    TcRunner.quickStart = quickStart;
    TcRunner.isActive = function () { return !!st && !st.paused; };
    TcRunner.isPaused = function () { return !!st && !!st.paused; };
    TcRunner.rerender = function () { render(); }; // the shell changed what the panel shows (readiness committed)
  }

  return {
    init: init,
    /** Runner stylesheet, injected once per document (P2-5) — no longer inlined into every render. */
    CSS: CSS,
    /** @type {((opts?:{gymId?:string, timeBudgetMin?:number, plan?:Plan, planOverride?:boolean, planOverrideReason?:string, planRevisionCode?:string})=>boolean)|undefined} */ start: undefined,
    /** @type {((opts:{gymId:string, timeBudgetMin:number, readiness?:string})=>Promise<{started:boolean, offline?:boolean, needsReview?:boolean}>)|undefined} */ quickStart: undefined,
    GYM_RE: GYM_RE, GYM_KEY: GYM_KEY, gymLabel: gymLabel,
    /** @type {(()=>boolean)|undefined} */ isActive: undefined,
    /** @type {(()=>boolean)|undefined} */ isPaused: undefined,
    /** @type {(()=>void)|undefined} */ rerender: undefined,
    /** @type {((inp:{gymId?:string, timeBudgetMin?:number|string, readiness?:string}, opts?:{replan?:boolean,force?:boolean})=>void)|undefined} */ setPlanInput: undefined,
    logic: { targetText: targetText, finishSummary: finishSummary, finishSummaryHtml: finishSummaryHtml, abortConfirmText: abortConfirmText, prevRoundHtml: prevRoundHtml, moveExercise: moveExercise, reorderExercise: reorderExercise, dropTargetIndex: dropTargetIndex, backfillOrder: backfillOrder, fuArm: fuArm, fuGate: fuGate, fuRun: fuRun, fuLine: fuLine, fuTerminal: fuTerminal, reviewLineOf: reviewLineOf, esc: esc, fmtNum: fmtNum, buildState: buildState, enqueueStart: enqueueStart, activeIdx: activeIdx, activeRow: activeRow, canConfirm: canConfirm, canEdit: canEdit, finishDue: finishDue, checkFinish: checkFinish,
      planListHtml: planListHtml, startPlanGate: startPlanGate, unverifiedHint: unverifiedHint, reportData: reportData, reportHtml: reportHtml, deleteRow: deleteRow, swapExercise: swapExercise, makeSuperset: makeSuperset, allDone: allDone, autoFinish: autoFinish, saveFinish: saveFinish, parseFinishInput: parseFinishInput, confirmRow: confirmRow, skipRow: skipRow, skipExercise: skipExercise, addRow: addRow, startEdit: startEdit,
      cancelEdit: cancelEdit, abortSession: abortSession, reopenSession: reopenSession, gateTexts: gateTexts, loadCap: loadCap, addExercise: addExercise, addRepeats: addRepeats, usedCells: usedCells, setDeviceKnown: setDeviceKnown, restLeft: restLeft, addRest: addRest, weightHint: weightHint, renderHtml: renderHtml, replanHtml: replanHtml, revisionHtml: revisionHtml, llmReviewHtml: llmReviewHtml, sugsHtml: sugsHtml, mmss: mmss,
      addSchemeShape: addSchemeShape, addSchemeHint: addSchemeHint, ADD_SCHEMES: ADD_SCHEMES, SWAP_MODES: SWAP_MODES, detectSwapMode: detectSwapMode, swapModeHint: swapModeHint, pauseSession: pauseSession, resumePaused: resumePaused, handoffPayload: handoffPayload, handoffDecision: handoffDecision, pausedHtml: pausedHtml, handoffHtml: handoffHtml,
      runLoadCheck: runLoadCheck, loadCheckHtml: loadCheckHtml, acceptLoadCheck: acceptLoadCheck, dismissLoadCheck: dismissLoadCheck,
      sharedDeviceAt: sharedDeviceAt, sharedDeviceHint: sharedDeviceHint, deviceNameFor: deviceNameFor, effectiveEquipmentId: effectiveEquipmentId, setPartDevice: setPartDevice, devOptionsFor: devOptionsFor, devListHtml: devListHtml, lastRows: lastRows, splitSuperset: splitSuperset, humanIds: humanIds,
      nlContextOf: nlContextOf, nlOpId: nlOpId, nlClassDe: nlClassDe, nlHandleEnv: nlHandleEnv, nlBudgetMs: nlBudgetMs, nlResultHtml: nlResultHtml, applyNlLocal: applyNlLocal, NL_UNAVAILABLE: NL_UNAVAILABLE }
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcRunner;
