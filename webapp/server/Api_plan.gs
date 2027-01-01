// MIG-35 Apps Script adapter of the plan generator (docs/webapp/09-plan-generator.md). I/O ONLY: plan logic is PlanCore, daily review/revision is PlanReviewCore + PlanRevisionCore.
// Reuses Api.gs helpers (Api_guardCall_, Api_ss_, Api_sheet_, Api_readTail_, Api_params_, Api_log_; one shared Apps Script global scope). All helpers start with ApiPlan_.
// Client function: api_planDay. api_bootstrap fills `session` through ApiPlan_baseSession_ (never throws, never blocks the bootstrap).
var API_PLAN_TEMPLATE_ROWS = 500;     // PlanSessions: legacy history, only read by the post-review for sessions without a plan snapshot
var API_PLAN_ALIAS_ROWS = 2000;       // ExerciseAlias
var API_PLAN_CATALOGUE_ROWS = 1000;   // Exercises
var API_PLAN_MUSCLE_ROWS = 3000;      // ExerciseMuscle
var API_PLAN_WEEKPLAN_ROWS = 60;       // WeekPlan (D209): one row per week, the newest ~year
var API_PLAN_LOCK_WAIT_MS = typeof API_INTERACTIVE_LOCK_WAIT_MS === 'number' ? API_INTERACTIVE_LOCK_WAIT_MS : 250;

function ApiPlan_learningCacheValid_(cached, context) { return typeof ApiLearning_cacheValid_ === 'function' ? ApiLearning_cacheValid_(cached, context) : true; }
function ApiPlan_learningRemember_(ss, built, params, result, context, options) {
  if (typeof ApiLearning_rememberPlan_ !== 'function') return result;
  var out = ApiLearning_rememberPlan_(ss, built, params, result, context, options);
  // issue #124 Q4: name the concrete reason a plan is left out of the duration calibration (client shows it in the start view)
  if (out && out.plan && typeof LearningCore !== 'undefined' && typeof LearningCore.unverifiedReason === 'function') {
    var reason = LearningCore.unverifiedReason(out, context);
    if (reason) out.plan.learningReason = reason; else delete out.plan.learningReason;
  }
  return out;
}
function ApiPlan_learningScope_(built, params, result, applied) { return typeof ApiLearning_enforceDurationScope_ === 'function' ? ApiLearning_enforceDurationScope_(built, params, result, applied) : { result: result, applied: applied || [] }; }
function ApiPlan_learningRememberRevision_(ss, built, params, result, context) {
  var original = result && result.originalResult;
  if (original) delete result.originalResult;
  var out = ApiPlan_learningRemember_(ss, built, params, result, context);
  if (original) out.originalResult = ApiPlan_learningRemember_(ss, built, params, original, context, { preservePlan: true });
  return out;
}

/**
 * @param {{date:string, gymId?:string, timeBudgetMin?:number, accepted?:string[], readiness?:string, gate?:object}} params
 * Response data: {ok, plan, proposals, estMin, weekAfter, validation, warnings, gymId, timeBudgetMin, llmReview?, revision?}.
 * No plannable catalogue exercise -> error PLAN_FAILED (msg = PlanCore reason), not retryable.
 * @param {{buildId:string, schemaV:number}=} clientVersion
 */
function api_planDay(params, clientVersion) {
  return Api_guardCall_(function () {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    var p = params || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.date))) return { err: { code: 'VALIDATION', msg: 'Datum muss JJJJ-MM-TT sein.' } };
    var readiness = String(p.readiness == null ? '' : p.readiness).trim().toUpperCase();
    if (readiness && !/^[A-C][1-3]!?$/.test(readiness)) return { err: { code: 'VALIDATION', msg: 'Bereitschaft muss ein Code wie A1, B2 oder C3 sein.' } };
    p = Object.assign({}, p, { readiness: readiness });
    var res = ApiPlan_run_(Api_ss_(), p);
    if (!res.plan) return { err: { code: 'PLAN_FAILED', msg: String(res.err || 'Kein Plan erzeugt.') } };
    return { data: res };
  }, 'planDay');
}

/**
 * The plan-shaped sheet inputs (PlanSessions with ISO dates, Exercises, ExerciseMuscle, GymEquipment, Gyms) as header-keyed objects. One reader for
 * api_planDay, api_formCatalog and the jobs loader, so a changed row limit or date normalisation cannot drift between them.
 * @param {any} ss @param {(d: Date) => string} fmt @param {string[]=} only keys to read (default all); the others come back as [] and their tabs are not read @returns {{templates:object[], exercises:object[], exerciseMuscle:object[], gymEquipment:object[], gyms:object[], equipmentCatalog:object[]}}
 */
function ApiPlan_readPlanInputs_(ss, fmt, only) {
  var want = function (k) { return !only || only.indexOf(k) >= 0; };
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? Api_readTail_(sh, n) : { header: [], rows: [] }; };
  var objs = function (t) { return t.header.length ? Rules.tableObjects(t) : []; };
  return {
    templates: want('templates') ? objs(opt('PlanSessions', API_PLAN_TEMPLATE_ROWS)).filter(function (r) { try { r.Date = Rules.isoDateCell(r.Date, fmt); return true; } catch (e) { return false; } }) : [], // P1-5: a row with a bad date is skipped, never aborts the read (same pattern for every dated read)
    exercises: want('exercises') ? objs(opt('Exercises', API_PLAN_CATALOGUE_ROWS)) : [], exerciseMuscle: want('exerciseMuscle') ? objs(opt('ExerciseMuscle', API_PLAN_MUSCLE_ROWS)) : [],
    gymEquipment: want('gymEquipment') ? objs(opt('GymEquipment', 500)) : [], gyms: want('gyms') ? objs(opt('Gyms', 50)) : [],
    equipmentCatalog: want('equipmentCatalog') ? objs(opt('EquipmentCatalog', 2000)) : [] // D170: device labels for the form catalogue (api_formCatalog)
  };
}

/** P1-5 (corrected review B1): filters out rows whose Date (and Week_Start, when present) is not a parseable date, so one
 *  bad row skips itself (WARN log) instead of aborting the whole plan read — buildVolumeInput's isoDateCell map and the
 *  reviewRows date pass would otherwise throw before the per-row guards. No re-indexing: the returned table keeps the
 *  original row order, so vi.rows and setObjs stay aligned.
 * @param {{header:string[], rows:any[][]}} t @param {(d:any)=>string} fmt @param {string} tab @returns {{header:string[], rows:any[][]}} */
function ApiPlan_dateSafeRows_(t, fmt, tab) {
  if (!t.header.length) return t;
  var di = t.header.indexOf('Date'), wi = t.header.indexOf('Week_Start'), dropped = 0;
  if (di < 0) return t;
  var rows = t.rows.filter(function (r) {
    var ok = true;
    try { Rules.isoDateCell(r[di], fmt); } catch (e) { ok = false; }
    if (ok && wi >= 0 && String(r[wi]) !== '') { try { Rules.isoDateCell(r[wi], fmt); } catch (e2) { ok = false; } }
    if (!ok) dropped++;
    return ok;
  });
  if (dropped) Api_log_('WARN', 'planInput', tab + ': ' + dropped + ' Zeile(n) mit unlesbarem Datum übersprungen (P1-5, kein Abbruch).', { tab: tab, dropped: dropped });
  return { header: t.header, rows: rows };
}

/** B2/F4: today in the spreadsheet time zone (script clock), never a request date: the shared Api_todayIso_ of Api.gs. @param {any} ss @returns {string} yyyy-mm-dd */
function ApiPlan_today_(ss) { return Api_todayIso_(ss); }

/**
 * D209 phase 1 (before the input exists): decide reuse/recompute for the week from the WeekPlan tab.
 * Never throws: a missing tab or an unreadable row means "no freeze" (the week is planned live like before D209).
 * @param {any} ss @param {(d:Date)=>string} fmt @param {string} weekStart @param {any} weekPlan outlook training days of this week (null = unknown)
 * @param {any[]} outRows ISO-dated OutlookDays rows
 * @returns {{enabled:boolean, hash:string, action:string, reason:string, rev:number, frozen:any, previous:any, rowIndex:number, created:string, warn:Array<{code:string,msg:string}>}}
 */
function ApiPlan_freezeLoad_(ss, fmt, weekStart, weekPlan, outRows, plannerConfig, today) {
  var weekEnd = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
  var out = { enabled: false, hash: '', action: 'recompute', reason: 'new_week', rev: 1, frozen: null, previous: null, rowIndex: 0, storedRev: 0, created: '', devPart: '', warn: [], stale: false, today: String(today || ApiPlan_today_(ss)), historical: false };
  out.historical = weekEnd < out.today; // B1: a finished week is never rewritten
  if (!weekPlan) return out; // no outlook plan -> nothing to freeze
  try {
    var sh = ss.getSheetByName('WeekPlan');
    if (!sh) { out.warn.push({ code: 'week_freeze_off', msg: 'Tab WeekPlan fehlt - Wochenplan wird nicht eingefroren (Schema-Kit ausführen).' }); return out; }
    out.enabled = true;
    out.hash = PlanCore.weekInputHash(weekStart, outRows, plannerConfig);
    var t = ApiJobs_readTable_(sh, API_PLAN_WEEKPLAN_ROWS);
    var stored = null;
    t.rows.forEach(function (r, i) {
      var ws = ''; try { ws = Rules.isoDateCell(r.Week_Start, fmt); } catch (e) { ws = ''; }
      if (ws === weekStart) { stored = Object.assign({}, r, { Week_Start: ws }); out.rowIndex = t.firstRow + i; out.storedRev = Number(r.Rev) || 0; out.created = String(r.Created_At || ''); out.devPart = String(r.Outlook_Hash || '').split('.')[2] || ''; }
    });
    var d = PlanCore.freezeDecision({ weekStart: weekStart, hash: out.hash, stored: stored, historical: out.historical });
    out.action = d.action; out.reason = d.reason; out.rev = d.rev; out.frozen = d.frozen || null;
    if (d.reason === 'unhashed' && stored && String(stored.Reason || '')) out.reason = String(stored.Reason); // F6: the first plan over an accepted-day row keeps its reason
    if (!out.frozen && stored) { try { out.previous = JSON.parse(String(stored.Plan_Json)).planWeek || null; } catch (e) { out.previous = null; } }
  } catch (e) {
    out.enabled = false; out.frozen = null;
    out.warn.push({ code: 'week_freeze_off', msg: 'Eingefrorener Wochenplan nicht lesbar - Wochenplan wird live berechnet.' });
    try { Api_log_('WARN', 'weekFreezeRead', String(e && e.message || e)); } catch (e2) { /* logging never blocks the plan */ }
  }
  return out;
}

/**
 * D219: write the WeekPlan row (upsert by Week_Start) under the script lock. Returns '' on success, else the reason it was not saved.
 * F5: when `fz.storedRev` is a number the row is re-read under the lock and only written if its Rev still is that number - an accept (or another
 * re-plan) that landed after the load is never overwritten; the reason is then 'Rev geändert' (ApiPlan_buildInput_ re-reads and plans again).
 * @param {any} ss @param {any} fz @param {string} weekStart @param {string} json @param {string} hash full Outlook_Hash (outlook.config[.deviation]) @param {number} rev @param {string} reason
 * @returns {string}
 */
function ApiPlan_freezeSave_(ss, fz, weekStart, json, hash, rev, reason) {
  if (json.length > 49000) return 'zu gross';
  try {
    var res = ApiJobs_withLock_(function () {
      var sh = Api_sheet_(ss, 'WeekPlan'), header = Api_header_(sh), now = new Date().toISOString();
      var table = ApiJobs_readTable_(sh, API_PLAN_WEEKPLAN_ROWS), rowIndex = 0, created = fz.created || '', curRev = 0;
      var fmt = function (d) { return Utilities.formatDate(d, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd'); };
      table.rows.forEach(function (r, i) {
        var storedWeek = '';
        try { storedWeek = Rules.isoDateCell(r.Week_Start, fmt); } catch (e) { storedWeek = ''; }
        if (storedWeek === weekStart) { rowIndex = table.firstRow + i; created = created || String(r.Created_At || ''); curRev = Number(r.Rev) || 0; }
      });
      if (typeof fz.storedRev === 'number' && curRev !== fz.storedRev) return { ok: false, stale: true };
      var row = { Week_Start: weekStart, Outlook_Hash: hash, Plan_Json: json, Rev: rev, Reason: reason, Created_At: created || now, Updated_At: now };
      if (rowIndex) {
        var values = header.map(function (/** @type {string} */ h) { return ApiCore.safeText(ApiJobs_cell_(row[h]), 50000); });
        Api_writeRowValues_(sh, 'WeekPlan', header, rowIndex, values);
      } else ApiJobs_appendRows_(ss, 'WeekPlan', [row]);
      return { ok: true };
    }, API_PLAN_LOCK_WAIT_MS);
    if (res && res.busy) return 'Sperre belegt';
    if (res && res.stale) return 'Rev geändert';
    fz.storedRev = rev;
  } catch (e) {
    try { Api_log_('WARN', 'weekFreezeWrite', String(e && e.message || e)); } catch (e2) { /* logging never blocks the plan */ }
    return 'Schreibfehler';
  }
  return '';
}

/**
 * D219: deviation of the logged week from the frozen plan (load / readiness / gym / time), from sheet data only. Only for the
 * script-today (a replayed past date never re-plans). Fail-soft: any error = no deviation.
 * @param {any} ss @param {any} input @param {Record<string,any>} params @param {any} frozen {weekPlan, planWeek} @param {boolean} [anyDate] true = fresh freeze (key of the script-today whatever date was requested)
 * @returns {{part:string, kinds:string[], missing:string[], today:string}|null}
 */
function ApiPlan_deviation_(ss, input, params, frozen, anyDate) {
  try {
    var tz = ss.getSpreadsheetTimeZone(), today = ApiPlan_today_(ss);
    if (!anyDate && input.date !== today) return null;
    var code = '', flag = false;
    var shR = ss.getSheetByName('Readiness');
    if (shR) {
      var rt = Api_readTail_(shR, API_READINESS_WINDOW_ROWS), fmt = function (/** @type {Date} */ d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
      var rrows = rt.header.length ? Rules.tableObjects(rt) : [], superseded = {};
      rrows.forEach(function (/** @type {any} */ r) { if (r.Supersedes_ID) superseded[String(r.Supersedes_ID)] = true; });
      rrows.forEach(function (/** @type {any} */ r) {
        var d = ''; try { d = Rules.isoDateCell(r.Date, fmt); } catch (e) { d = ''; }
        if (d === today && !superseded[String(r.Readiness_ID)]) { code = String(r.Code || ''); flag = r.Flag === true || String(r.Flag).toUpperCase() === 'TRUE'; }
      });
    }
    var d2 = PlanCore.weekDeviation({ input: input, params: params, frozen: frozen, today: today, sessions: input.weekSessions || [], readinessCode: code, readinessFlag: flag });
    return { part: d2.part, kinds: d2.kinds, missing: d2.missing, today: today };
  } catch (e) {
    try { Api_log_('WARN', 'weekDeviation', String(e && e.message || e)); } catch (e2) { /* logging never blocks the plan */ }
    return null;
  }
}

/**
 * D209 phase 2 (input built): attach `input.frozenWeek` - the stored week plan on reuse, else a fresh PlanCore.planWeek that is
 * written to the WeekPlan tab (upsert by Week_Start, Rev+1) under the script lock. A busy lock or write failure keeps the fresh
 * plan for this request only (warning week_freeze_unsaved); it is recomputed on the next request.
 * D219: on reuse, a NEW deviation (key differs from the stored 3rd hash segment) re-plans only the rest of the week (days from today on);
 * past days stay as frozen. A cleared deviation does not re-plan. Missing deviation RuleParams only warn.
 * @param {any} ss @param {any} input @param {Record<string,any>} params @param {any} fz result of ApiPlan_freezeLoad_ @param {any} weekPlan @param {string} weekStart
 */
function ApiPlan_freezeApply_(ss, input, params, fz, weekPlan, weekStart) {
  if (fz.warn.length) input.splitWarnings = (input.splitWarnings || []).concat(fz.warn);
  if (!weekPlan) return;
  if (fz.frozen) {
    input.frozenWeek = fz.frozen.planWeek;
    var dev = ApiPlan_deviation_(ss, input, params, fz.frozen);
    if (!dev) return weekPlan;
    var missingW = dev.missing.length ? [{ code: 'week_replan_params_missing', msg: 'Abweichungsprüfung unvollständig, RuleParams fehlen: ' + dev.missing.join(', ') }] : [];
    if (!dev.part || dev.part === fz.devPart) { if (missingW.length) input.frozenWeek = Object.assign({}, input.frozenWeek, { warnings: (input.frozenWeek.warnings || []).concat(missingW) }); return weekPlan; }
    var hasRest = (fz.frozen.planWeek.days || []).some(function (/** @type {any} */ d) { return String(d.date) >= dev.today; });
    if (!hasRest) return weekPlan; // week is over / no outlook days left: nothing to re-plan
    var rest = PlanCore.replanFrom(input, params, { from: dev.today, previousDays: fz.frozen.planWeek.days });
    if (!rest || !rest.ok) { input.splitWarnings = (input.splitWarnings || []).concat([{ code: 'week_replan_failed', msg: 'Neuplanung der Restwoche nicht möglich, eingefrorener Plan bleibt.' }]); return weekPlan; }
    var merged = Object.assign({}, rest, { weekStart: fz.frozen.planWeek.weekStart || weekStart }); // replanFrom returns the whole week: settled past days + fixed days + the re-planned rest
    var reason = 'deviation_' + dev.kinds[0], rev2 = fz.rev + 1;
    var uns = ApiPlan_freezeSave_(ss, fz, weekStart, JSON.stringify({ version: 2, weekPlan: fz.frozen.weekPlan, planWeek: merged }), fz.hash + '.' + dev.part, rev2, reason);
    if (uns === 'Sperre belegt') { // F5: a busy lock keeps the stored week (it exists) for this call; the deviation is re-planned on the next one
      input.frozenWeek = Object.assign({}, fz.frozen.planWeek, { warnings: (fz.frozen.planWeek.warnings || []).concat([{ code: 'week_freeze_stale', msg: 'Neuplanung nicht gespeichert (Sperre belegt); der gespeicherte Wochenplan wird verwendet.' }]).concat(missingW) });
      return weekPlan;
    }
    if (uns === 'Rev geändert') fz.stale = true;
    if (uns) merged.warnings = (merged.warnings || []).concat([{ code: 'week_freeze_unsaved', msg: 'Neuplanung nicht gespeichert (' + uns + '); sie wird beim nächsten Aufruf neu berechnet.' }]);
    else { fz.rev = rev2; fz.reason = reason; fz.devPart = dev.part; }
    input.frozenWeek = missingW.length ? Object.assign({}, merged, { warnings: (merged.warnings || []).concat(missingW) }) : merged;
    return weekPlan;
  }
  // D209 review: freeze the WHOLE week. B2: planning starts at max(script-today, week start) - days before it reserve nothing and stay empty/`missed`;
  // B3: explicitly accepted (fixed) days of the stored row are carried over. A finished week is never planned or written here.
  if (fz.historical) return weekPlan;
  var from = fz.today > weekStart ? fz.today : weekStart;
  var wp = PlanCore.replanFrom(input, params, { from: from, previousDays: fz.previous && Array.isArray(fz.previous.days) ? fz.previous.days : [] });
  if (!wp || !wp.ok) return weekPlan; // planDay plans the day alone
  wp.weekStart = weekStart;
  // B3: an accepted (fixed) day stays a scheduled training day in the stored outlook even if the live outlook no longer lists it
  weekPlan = (weekPlan || []).slice();
  (wp.days || []).forEach(function (/** @type {any} */ d) {
    if (d.fixed === true && !weekPlan.some(function (/** @type {any} */ x) { return String(x.date) === String(d.date); })) weekPlan.push({ date: d.date, gymId: d.gymId || '', minutes: d.minutes || 0 });
  });
  input.frozenWeek = wp;
  if (!fz.enabled) return weekPlan;
  // D219: remember the current deviation so a fresh plan does not re-plan again at once (its inputs already include the logged week)
  var dev0 = ApiPlan_deviation_(ss, input, params, { weekPlan: weekPlan, planWeek: wp }, true);
  var hashFull = fz.hash + (dev0 && dev0.part ? '.' + dev0.part : '');
  var unsaved = ApiPlan_freezeSave_(ss, fz, weekStart, JSON.stringify({ version: 2, weekPlan: weekPlan, planWeek: wp }), hashFull, fz.rev, fz.reason);
  if (unsaved === 'Sperre belegt' && fz.previous && Array.isArray(fz.previous.days) && fz.previous.days.length) { // F5: a busy lock falls back to the stored week when one exists
    input.frozenWeek = Object.assign({}, fz.previous, { warnings: (fz.previous.warnings || []).concat([{ code: 'week_freeze_stale', msg: 'Wochenplan nicht neu eingefroren (Sperre belegt); der gespeicherte Wochenplan wird verwendet.' }]) });
  } else if (unsaved) {
    if (unsaved === 'Rev geändert') fz.stale = true;
    wp.warnings = (wp.warnings || []).concat([{ code: 'week_freeze_unsaved', msg: 'Wochenplan nicht eingefroren (' + unsaved + '); er wird beim nächsten Aufruf neu berechnet.' }]);
  }
  return weekPlan;
}

/**
 * Shared input builder for api_planDay / api_weekPlan: reads the tabs, resolves gym/budget/weekPlan of the week of p.date.
 * The only planning days are the outlook days with Training=yes; `weekView` skips the "no training today" short cut.
 * @returns {{noTraining?:object, input:any, params:Record<string,any>, weekPlan:any, weekStart:string, gymId:string, budget:number, setDates:Set<string>, reviewRows:any}}
 */
function ApiPlan_buildInput_(ss, p) {
  var tz = ss.getSpreadsheetTimeZone();
  var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? Api_readTail_(sh, n) : { header: [], rows: [] }; };
  var objs = function (t) { return t.header.length ? Rules.tableObjects(t) : []; };
  var pin = ApiPlan_readPlanInputs_(ss, fmt, ['exercises', 'exerciseMuscle', 'gymEquipment', 'gyms', 'equipmentCatalog']);
  var aliasMap = {};
  objs(opt('ExerciseAlias', API_PLAN_ALIAS_ROWS)).forEach(function (r) { aliasMap[String(r.Alias_Norm || '').toLowerCase().replace(/\s+/g, ' ').trim()] = String(r.Exercise_ID || ''); });
  var sets = ApiPlan_dateSafeRows_(opt('Sets', API_SETS_WINDOW_ROWS), fmt, 'Sets'), sess = ApiPlan_dateSafeRows_(opt('Sessions', API_SESSIONS_WINDOW_ROWS), fmt, 'Sessions');
  var params = Api_params_(opt('RuleParams', 500));
  var weekStart = Rules.weekOf(p.date);

  // weekRows: Sets of the current Fri-Thu week (same adapter as the volume cross check) with Session_Type joined from Sessions
  var typeOf = {}, gymToday = '';
  objs(sess).forEach(function (r) {
    typeOf[String(r.Session_ID)] = String(r.Session_Type);
    if (Rules.isoDateCell(r.Date, fmt) === p.date && r.Gym_ID) gymToday = String(r.Gym_ID);
  });
  var vi = Rules.buildVolumeInput({ Sets: sets, ExerciseAlias: { header: [], rows: [] }, ExerciseMuscle: { header: [], rows: [] }, RuleParams: { header: [], rows: [] } }, { formatDate: fmt });
  var setObjs = objs(sets);
  var weekRows = [];
  /** @type {Set<string>} */ var setDates = new Set();
  vi.rows.forEach(function (r, i) {
    var so = setObjs[i]; /* P1-5: guarded — a shorter Sets table must not throw here */
    try { setDates.add(Rules.isoDateCell(so && so.Date, fmt)); } catch (e) { /* unparseable date: never aborts the read */ }
    if (Rules.weekOf(r.Date) !== weekStart) return;
    r.Session_Type = typeOf[String(so && so.Session_ID)] || '';
    weekRows.push(r);
  });

  // D219: sessions of the week (date/gym/minutes/status) for the deviation check; unreadable dates are skipped
  var weekSessions = [];
  objs(sess).forEach(function (r) {
    var d = ''; try { d = Rules.isoDateCell(r.Date, fmt); } catch (e) { d = ''; }
    if (d && Rules.weekOf(d) === weekStart) weekSessions.push({ Date: d, Gym_ID: String(r.Gym_ID || ''), Session_Min: r.Session_Min, Status: String(r.Status || '') });
  });

  // E-10 (D139): the outlook day row is the default for gym/minutes; an explicit client param (per-session override) wins.
  // Training=no -> no session that day (the plan comes back empty with the noTraining flag, not as an error).
  var outRow = null;
  var outRows = [];
  var shOut = ss.getSheetByName('OutlookDays');
  if (shOut) {
    outRows = ApiJobs_readTable_(shOut, API_OUTLOOK_READ_ROWS).rows; // P2-4: bounded — only the row of p.date is picked
    outRows.forEach(function (r) {
      try { r.Date = Rules.isoDateCell(r.Date, fmt); } catch (e) { r.Date = ''; }
    });
    outRows.forEach(function (r) { if (r.Date === p.date) outRow = r; });
  }
  // Default gym (last session's active gym, else first active gym) & default time budget (RuleParams time.cap.*, clamped 30..90)
  var sessObjs = objs(sess);
  var hasOutlookCore = typeof OutlookCore !== 'undefined' && typeof OutlookCore.resolveDefaultGym === 'function';
  var activeGymIds = hasOutlookCore
    ? OutlookCore.activeGymIds(pin.gyms || [])
    : (pin.gyms || []).filter(function (g) { return !g.Active || String(g.Active).toUpperCase() === 'TRUE' || String(g.Active).trim() === '1'; }).map(function (g) { return String(g.Gym_ID || '').trim(); }).filter(Boolean);
  var lastGym = hasOutlookCore ? OutlookCore.lastActiveGym(sessObjs, activeGymIds) : '';
  if (!hasOutlookCore) {
    for (var sIdx = sessObjs.length - 1; sIdx >= 0; sIdx--) {
      var sg = String(sessObjs[sIdx] && sessObjs[sIdx].Gym_ID || '').trim();
      if (sg && /^GYM_[A-Za-z0-9_.:-]+$/.test(sg) && (!activeGymIds.length || activeGymIds.indexOf(sg) >= 0)) { lastGym = sg; break; }
    }
  }
  var firstActiveGym = activeGymIds[0] || '';
  var defaultGym = hasOutlookCore
    ? OutlookCore.resolveDefaultGym([gymToday, lastGym, firstActiveGym], activeGymIds)
    : ([gymToday, lastGym, firstActiveGym].filter(function (g) { return g && /^GYM_[A-Za-z0-9_.:-]+$/.test(g) && (!activeGymIds.length || activeGymIds.indexOf(g) >= 0); })[0] || '');
  if (!defaultGym) defaultGym = String(gymToday || lastGym || firstActiveGym || '');
  var defaultMinutesFor = function (/** @type {string} */ isoDate) {
    if (typeof OutlookCore !== 'undefined' && typeof OutlookCore.defaultMinutesFor === 'function') {
      return OutlookCore.defaultMinutesFor(isoDate, params);
    }
    var rawCap = (typeof OutlookCore !== 'undefined' && typeof OutlookCore.capFor === 'function')
      ? OutlookCore.capFor(isoDate, params)
      : (function () {
          var dw = new Date(Date.parse(String(isoDate) + 'T00:00:00Z')).getUTCDay();
          var v = Number(params[(dw === 0 || dw === 6) ? 'time.cap.weekend' : 'time.cap.weekday']);
          return isFinite(v) && v > 0 ? v : 90;
        })();
    return Math.max(30, Math.min(90, Math.round(Number(rawCap) || 90)));
  };
  var hasConfiguredCapFor = function (/** @type {string} */ isoDate) {
    if (typeof OutlookCore !== 'undefined' && typeof OutlookCore.hasCapFor === 'function') {
      return OutlookCore.hasCapFor(isoDate, params);
    }
    var dw = new Date(Date.parse(String(isoDate) + 'T00:00:00Z')).getUTCDay();
    var v = Number(params[(dw === 0 || dw === 6) ? 'time.cap.weekend' : 'time.cap.weekday']);
    return isFinite(v) && v > 0;
  };
  // the training days of this week are exactly the outlook days with Training=yes; PlanCore plans them as a whole
  var weekEnd = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
  var resolved = OutlookCore.applyToDays([], outRows.filter(function (r) { return r.Date >= weekStart && r.Date <= weekEnd; }));
  var weekPlan = resolved.days.map(function (d) {
    return {
      date: d.date,
      gymId: d.gymId || defaultGym,
      minutes: Number(d.minutes) > 0 ? Number(d.minutes) : defaultMinutesFor(d.date)
    };
  });
  var splitWarnings = (resolved.warnings || []).filter(function (w) {
    if (w && w.code === 'outlook_gym_missing' && defaultGym) return false;
    if (w && w.code === 'outlook_budget_missing') {
      var mDate = /^(\d{4}-\d{2}-\d{2}):/.exec(String(w.msg || ''));
      if (mDate && hasConfiguredCapFor(mDate[1])) return false;
    }
    return true;
  });
  var lowerMuscles = [];
  try {
    lowerMuscles = JSON.parse(Api_configRequired_(ss, 'plan.lower_muscles'));
    if (!Array.isArray(lowerMuscles) || !lowerMuscles.length) throw new Error('not an array');
  } catch (e) {
    var ce = new Error('Config-Key "plan.lower_muscles" fehlt oder ist kein JSON-Array (kein Default im Code).');
    ce.code = 'CONFIG_MISSING'; ce.key = 'plan.lower_muscles'; throw ce;
  }
  var prefs = objs(opt('Preferences', 200));
  var muscleRows = ApiScreens_muscleGroups_(ss);
  var coreGroups = muscleRows.filter(function (g) { return g.Core === true || String(g.Core).toUpperCase() === 'TRUE'; }).map(function (g) { return g.Muscle; });
  var muscleGroups = muscleRows.map(function (g) { return { Muscle: g.Muscle, Name_DE: g.Name_DE }; });
  var plannerConfig = {
    lowerMuscles: lowerMuscles, aliasMap: aliasMap, params: params, preferences: prefs,
    exercises: pin.exercises, exerciseMuscle: pin.exerciseMuscle, gymEquipment: pin.gymEquipment, gyms: pin.gyms,
    coreGroups: coreGroups, muscleGroups: muscleGroups
  }; // B1: NO weekRows/recentRows here - logged sets are history, not planner config. A logged set must never change the fingerprint (log-driven re-planning = weekDeviation).
  // Re-plan a frozen week whenever any input that can change its concrete exercises or sets changes.
  var today = ApiPlan_today_(ss);
  var freeze = ApiPlan_freezeLoad_(ss, fmt, weekStart, weekPlan, outRows, plannerConfig, today);
  if (freeze.frozen && Array.isArray(freeze.frozen.weekPlan)) {
    weekPlan = freeze.frozen.weekPlan.map(function (d) {
      return {
        date: d.date,
        gymId: d.gymId || defaultGym,
        minutes: Number(d.minutes) > 0 ? Number(d.minutes) : defaultMinutesFor(d.date)
      };
    });
  }
  var weekDay = null;
  (weekPlan || []).forEach(function (d) { if (d.date === p.date) weekDay = d; });
  if (!p.weekView && outRow && String(outRow.Training).toLowerCase() === 'no') {
    return { noTraining: { plan: { date: p.date, sessionType: '', exercises: [], noTraining: true }, ok: true, proposals: [], estMin: 0, warnings: [{ code: 'outlook_no_training', msg: 'Ausblick: kein Training am ' + p.date + '.' }], gymId: '', timeBudgetMin: 0 } };
  }
  var outGym = outRow ? String(outRow.Gym_ID || '') : '';
  var outMin = outRow && outRow.Time_Budget_Min !== '' && outRow.Time_Budget_Min != null ? Number(outRow.Time_Budget_Min) : null;

  // gym: explicit param, else the outlook row, else the gym of today's session, else the last session's gym / first active gym
  var gymId = String(p.gymId || outGym || gymToday || defaultGym || '');
  if (!gymId) gymId = lastGym;
  // time budget: explicit param, else the outlook row, else the weekday/weekend cap from RuleParams (CLAUDE.md: Mo-Fr 60, Sa/So 75)
  var dow = new Date(Date.parse(p.date + 'T00:00:00Z')).getUTCDay();
  var capKey = (dow === 0 || dow === 6) ? 'time.cap.weekend' : 'time.cap.weekday';
  var cap = Number(params[capKey]);
  if (!(isFinite(cap) && cap > 0)) { var ce2 = new Error('RuleParams "' + capKey + '" fehlt oder ist ungültig (kein Default im Code).'); ce2.code = 'CONFIG_MISSING'; ce2.key = capKey; throw ce2; }
  var budget = Number(p.timeBudgetMin) || (outMin != null && isFinite(outMin) ? Math.min(outMin, cap) : cap);

  var reviewRows = null;
  if (p.readiness) {
    var dateRows = function (/** @type {any[]} */ rows) {
      return rows.map(function (/** @type {any} */ r) {
        var copy = Object.assign({}, r);
        try { copy.Date = Rules.isoDateCell(r.Date, fmt); } catch (e) { copy.Date = ''; }
        return copy;
      });
    };
    reviewRows = {
      sessions: dateRows(objs(sess)), sets: ApiScale_applyLoose_(ss, dateRows(setObjs)), /* C4-2: review LLM sees weights on today's basis */ readinessRows: dateRows(objs(opt('Readiness', API_READINESS_WINDOW_ROWS))),
      outlookRows: outRows
    };
  }

  var input = {
    date: p.date, gymId: gymId, timeBudgetMin: budget, lowerMuscles: lowerMuscles, aliasMap: aliasMap,
    exercises: pin.exercises, exerciseMuscle: pin.exerciseMuscle,
    gymEquipment: pin.gymEquipment, gyms: pin.gyms, prefs: prefs,
    coreGroups: coreGroups, muscleGroups: muscleGroups, // rest_min_hours: resolve a German Scope_Value to catalogue keys
    splitWarnings: splitWarnings, // outlook diagnostics, forwarded by planWeek
    weekSessions: weekSessions, // D219 deviation check
    weekRows: weekRows, recentRows: vi.rows, accepted: Array.isArray(p.accepted) ? p.accepted : [], weekPlan: weekPlan, // recentRows: whole Sets window (rest_min_hours needs yesterday even across the week boundary)
    rules: { estimateMinutes: Rules.estimateMinutes, volumeWeek: Rules.volumeWeek, validatePlan: Rules.validatePlan, weekOf: Rules.weekOf }
  };
  // D217: session-RPE week-volume modifier, ONLY in learning mode active (rpeVolMod additionally needs its RuleParams); any failure = no modifier
  try { if (typeof ApiLearning_mode_ === 'function' && ApiLearning_mode_(ss) === 'active') input.rpeSessions = objs(sess); } catch (e) { delete input.rpeSessions; }
  var mergedPlan = ApiPlan_freezeApply_(ss, input, params, freeze, weekPlan, weekStart);
  if (freeze.stale && !p.staleRetry) return ApiPlan_buildInput_(ss, Object.assign({}, p, { staleRetry: true })); // F5: the row changed between load and save (an accept): read it again and plan around it
  if (mergedPlan) { // F7: fixed days of the stored row that the live outlook no longer lists belong to the returned schedule too
    weekPlan = mergedPlan;
    weekDay = null;
    weekPlan.forEach(function (d) { if (d.date === p.date) weekDay = d; });
  }
  if (reviewRows && input.frozenWeek) reviewRows.frozenWeek = { weekStart: weekStart, rev: freeze.rev, reason: freeze.reason, days: input.frozenWeek.days };
  var baselineInput = input, baselineParams = params;
  var learning = typeof ApiLearning_runtime_ === 'function' ? ApiLearning_runtime_(ss, input, params, p.date) : { input: input, params: params, context: { mode: 'off', key: 'off' }, applied: [] };
  if (learning.context) { input = learning.input; params = learning.params; }
  return { input: input, params: params, baselineInput: baselineInput, baselineParams: baselineParams, learningContext: learning.context, learningApplied: learning.applied || [],
    weekPlan: weekPlan, weekStart: weekStart, historical: freeze.historical, gymId: gymId, budget: budget,
    plannedGymId: String(outGym || (weekDay && weekDay.gymId) || gymToday || lastGym || ''), plannedBudgetMin: outMin != null && isFinite(outMin) && outMin >= 10 && outMin <= 240 ? outMin : cap, /* same rule as the client's applyOutlookDefaults (raw outlook minutes, uncapped) */ weekDay: weekDay, setDates: setDates, reviewRows: reviewRows };
}

/** @param {any} ss @param {string} opId @param {string} opType @returns {any|null} */
function ApiPlan_dedupCached_(ss, opId, opType) {
  var sh = ss.getSheetByName('OpsDedup');
  if (!sh) return null;
  var t = Api_readTail_(sh, API_OPS_WINDOW_ROWS);
  var oi = t.header.indexOf('Op_ID'), ti = t.header.indexOf('Op_Type'), ri = t.header.indexOf('Result_Json');
  if (oi < 0 || ti < 0 || ri < 0) return null;
  for (var i = t.rows.length - 1; i >= 0; i--) {
    var row = t.rows[i];
    if (String(row[oi]) !== opId || String(row[ti]) !== opType) continue;
    try { return JSON.parse(String(row[ri])); } catch (e) { return null; }
  }
  return null;
}

/** @param {any} ss @param {string} opId @returns {any|null} */
function ApiPlan_reviewCached_(ss, opId) {
  var value = ApiPlan_dedupCached_(ss, opId, 'plan_day_review');
  return value && value.state === 'done' ? value : null;
}

/** @param {any} ss @param {string} opId @returns {any|null} */
function ApiPlan_revisionCached_(ss, opId) {
  var value = ApiPlan_dedupCached_(ss, opId, 'plan_day_revision');
  return value && value.result && value.result.plan ? value : null;
}

/** @param {any} ss @param {string} opId @param {string} opType @param {any} value @returns {boolean} */
function ApiPlan_dedupRemember_(ss, opId, opType, value) {
  var json = JSON.stringify(value);
  if (json.length > 45000) return false;
  // D194/M1: check-then-append under the script lock (Api_append_ reads getLastRow()+1); a parallel call that stored the same op first wins.
  // Locks are not reentrant: take it only when this execution does not hold it already.
  var lock = LockService.getScriptLock(), release = false;
  if (!(typeof lock.hasLock === 'function' && lock.hasLock())) {
    var waitMs = typeof API_PLAN_LOCK_WAIT_MS === 'number' ? API_PLAN_LOCK_WAIT_MS : 250;
    if (!lock.tryLock(waitMs)) { Api_log_('WARN', 'planDedup', 'lock busy, ' + opType + ' not remembered', { opId: String(opId).slice(0, 64) }); return false; }
    release = true;
  }
  try {
    if (ApiPlan_dedupCached_(ss, opId, opType) !== null) return true;
    var sh = Api_sheet_(ss, 'OpsDedup'), header = Api_header_(sh);
    var row = ApiCore.toRow({
      Op_ID: opId, Op_Type: opType, Result_Json: ApiCore.safeText(json, 50000), Processed_At: new Date().toISOString()
    }, header);
    Api_append_(sh, [row], 'OpsDedup', header);
    return true;
  } finally {
    if (release) { try { lock.releaseLock(); } catch (e) { /* not held */ } }
  }
}

/** @param {any} ss @param {string} opId @param {any} review @returns {boolean} */
function ApiPlan_reviewRemember_(ss, opId, review) {
  return ApiPlan_dedupRemember_(ss, opId, 'plan_day_review', review);
}

/** @param {any} ss @param {string} opId @param {any} revision @returns {boolean} */
function ApiPlan_revisionRemember_(ss, opId, revision) {
  return ApiPlan_dedupRemember_(ss, opId, 'plan_day_revision', revision);
}

/** @param {any} b @param {any} result @param {any=} input @returns {any} */
function ApiPlan_repairResult_(b, result, input) {
  var base = input || b.input;
  /** @type {Record<string,boolean>} */
  var unique = {};
  (base.accepted || []).concat(PlanRevisionCore.autoAcceptIds(result)).forEach(function (/** @type {string} */ id) { unique[String(id)] = true; });
  var repaired = PlanCore.planDay(Object.assign({}, base, { accepted: Object.keys(unique) }), b.params);
  repaired.gymId = b.gymId;
  repaired.timeBudgetMin = b.budget;
  return repaired;
}

/** @param {any} plan @returns {string} */
function ApiPlan_draftText_(plan) {
  return ((plan && plan.exercises) || []).slice(0, 14).map(function (/** @type {any} */ e) {
    var parts = Array.isArray(e.parts) && e.parts.length ? e.parts : [e];
    return parts.map(function (/** @type {any} */ part, /** @type {number} */ index) {
      var sets = e.kind === 'superset' ? (e.rounds || []).filter(function (/** @type {any} */ round) { return round.parts && round.parts[index]; }).length : (e.sets || []).length;
      return sets + 'x ' + String(part.exerciseId || part.name || '?');
    }).join(' + ');
  }).join('; ');
}

/**
 * @param {any} ss @param {any} b @param {any} p @param {any} current @param {any} lastReview @param {any} context @param {string} opId
 * @returns {any}
 */
function ApiPlan_llmRevision_(ss, b, p, current, lastReview, context, opId) {
  /** @type {any[]} */
  var findings = [{ rule: 'Aktueller-Entwurf', fix: ('Beibehalten, soweit die Befunde nichts anderes verlangen: ' + ApiPlan_draftText_(current.plan)).slice(0, 600) }];
  /** @type {Record<string,boolean>} */
  var seen = {};
  var add = function (/** @type {any} */ finding) {
    if (findings.length >= 8 || !finding) return;
    var rule = String(finding.rule || finding.code || 'validation').slice(0, 40);
    var fix = String(finding.fix || finding.msg_de || finding.msg || '').slice(0, 600);
    var key = rule + '|' + fix;
    if (!fix || seen[key]) return;
    seen[key] = true;
    findings.push({ rule: rule, fix: fix });
  };
  ((lastReview && lastReview.findings) || []).forEach(add);
  PlanRevisionCore.validationFindings(current).forEach(add);
  var loaded = ApiJobs_loadRaw_(ss, Object.assign({}, p, {
    date: p.date, dayOverride: { gymId: current.plan.gymId, timeBudgetMin: current.plan.timeBudgetMin }, findings: findings // B5: current date, gym and budget; the session type is derived, not passed
  }));
  loaded.raw = typeof ApiJobs_learningRaw_ === 'function' ? ApiJobs_learningRaw_(ss, loaded.raw, p.date) : loaded.raw;
  loaded.raw.coachContext = {
    completedTrainings: context.completedTrainings, readinessToday: context.readinessToday,
    outlookNextDays: context.outlookNextDays, weekAfter: context.weekAfter
  };
  var input = AgentsCore.assembleDailyInput(loaded.raw);
  var cachedPlanner = ApiPlan_dedupCached_(ss, opId, 'plan_day_planner');
  if (cachedPlanner && !ApiPlan_learningCacheValid_(cachedPlanner, b.learningContext)) cachedPlanner = null;
  var revisionBudgetMs = PlanRevisionCore.budgetMs(undefined);
  try { revisionBudgetMs = PlanRevisionCore.budgetMs(ApiConfig_read_(ss)['plan.revision_budget_ms']); } catch (e) { /* optional key, default 90 s stands */ }
  var planned = cachedPlanner && cachedPlanner.planned ? cachedPlanner.planned : AgentsCore.runPlanner('daily', input, {
    llmCall: function (/** @type {any} */ req) { return ApiLlm_call_(req); },
    rules: { validatePlan: Rules.validatePlan, estimateMinutes: Rules.estimateMinutes },
    opId: opId, jobParams: p, isRevision: true, maxRepairs: 0, allowFallback: false, sync: true, maxTotalMs: revisionBudgetMs
  });
  if (!cachedPlanner && planned.ok) {
    try { ApiPlan_dedupRemember_(ss, opId, 'plan_day_planner', { planned: planned, learningContextKey: b.learningContext && b.learningContext.key || 'off' }); } catch (e) { Api_log_('WARN', 'planPlannerDedup', 'dedup write failed: ' + String(e).slice(0, 80), {}); }
  }
  if (!planned.ok) return { ok: false, code: planned.code, msg: planned.msg };
  var converted = PlanRevisionCore.inputFromDraft(planned.proposal.payload.plan, b.input, current);
  if (!converted.ok) return { ok: false, code: converted.code, msg: converted.msg };
  var revised = PlanCore.planDay(converted.input, b.params);
  if (!revised.plan) return { ok: false, code: 'PLAN_FAILED', msg: String(revised.err || 'Der überarbeitete Plan konnte nicht erzeugt werden.') };
  if (revised.ok === false) revised = ApiPlan_repairResult_(b, revised, converted.input);
  revised.gymId = b.gymId;
  revised.timeBudgetMin = b.budget;
  revised.source = 'llm_revision';
  return { ok: true, result: revised, summary_de: planned.proposal.summary_de, usage: planned.usage };
}

/**
 * B3 (user decision): an APPROVED LLM revision of today/a future day is saved at once as a fixed day (`fixedBy:'revision'`) in the WeekPlan row,
 * so the day view and the week view stay consistent and later re-plans keep it. Fail-soft: no WeekPlan tab, a day in the past, a conflict
 * (e.g. an exercise already planned on another day) or any error leaves the row untouched and never blocks the plan.
 * F3: kind (multi/iso) and supersets of the revised plan are kept; exercises may repeat across different days of the week.
 * @param {any} ss @param {{date:string}} p @param {any} res planDay result with source 'llm_revision' and revision.state 'approved' @param {any} b ApiPlan_buildInput_ result of the request (required: a full input build outside the lock could freeze/write WeekPlan itself) @returns {boolean} true when saved
 */
function ApiPlan_persistRevision_(ss, p, res, b) {
  try {
    if (!res || res.source !== 'llm_revision' || !res.revision || res.revision.state !== 'approved' || !res.plan || !/^\d{4}-\d{2}-\d{2}$/.test(String(p.date))) return false;
    if (!b || !b.input) { try { Api_log_('WARN', 'planRevisionPersist', 'request input missing, revision not saved', {}); } catch (e2) { /* logging never blocks the plan */ } return false; }
    if (String(p.date) < ApiPlan_today_(ss) || !ss.getSheetByName('WeekPlan')) return false;
    var summary = ApiPlan_summarizeExercises_(res.plan.exercises).filter(function (/** @type {any} */ e) { return e.exerciseId && e.sets > 0; });
    if (!summary.length) return false;
    var performedDates = PlanCore.performedDates(b.input);
    var saved = ApiJobs_withLock_(function () {
      var sh = Api_sheet_(ss, 'WeekPlan'), header = Api_header_(sh), tz = ss.getSpreadsheetTimeZone();
      var fmt = function (/** @type {Date} */ d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
      var weekStart = Rules.weekOf(p.date), table = ApiJobs_readTable_(sh, API_PLAN_WEEKPLAN_ROWS), rowIndex = 0, stored = null;
      table.rows.forEach(function (/** @type {any} */ r, /** @type {number} */ i) {
        var ws = ''; try { ws = Rules.isoDateCell(r.Week_Start, fmt); } catch (e) { ws = ''; }
        if (ws === weekStart) { rowIndex = table.firstRow + i; stored = Object.assign({}, r, { Week_Start: ws }); }
      });
      var opt = function (/** @type {string} */ name, /** @type {number} */ n) { var t = ss.getSheetByName(name); return t ? Api_readTail_(t, n) : { header: [], rows: [] }; };
      var objs = function (/** @type {any} */ t) { return t.header.length ? Rules.tableObjects(t) : []; };
      var ctx = { weekPlanRow: stored, validateDailyPlan: function () { return null; }, dailyPlanSchedule: { date: p.date, gymId: String(res.gymId || ''), minutes: Number(res.timeBudgetMin) || 0 },
        exerciseMuscle: objs(opt('ExerciseMuscle', 5000)), ruleParams: objs(opt('RuleParams', 500)), weekExerciseDates: performedDates };
      var exercises = summary.map(function (/** @type {any} */ e) {
        var multi = ctx.exerciseMuscle.some(function (/** @type {any} */ m) { return String(m.Exercise_ID) === e.exerciseId && String(m.Role) === 'indirect'; });
        return { exerciseId: e.exerciseId, sets: e.sets, kind: multi ? 'multi' : 'iso', supersetGroup: e.group || '' };
      });
      var w = ProposalCore.weekWrite({ date: p.date, gym: String(res.gymId || ''), minutes: Number(res.timeBudgetMin) || 0, exercises: exercises, fixedBy: 'revision' }, ctx, { nowIso: new Date().toISOString() }, false);
      if (!w || !w.row) return { ok: false, why: w && w.err && w.err.code || 'write' };
      var row = w.row, values = header.map(function (/** @type {string} */ h) { return ApiCore.safeText(ApiJobs_cell_(row[h]), 50000); });
      if (values.join('').length > 49000) return { ok: false, why: 'zu gross' };
      if (rowIndex) Api_writeRowValues_(sh, 'WeekPlan', header, rowIndex, values); else ApiJobs_appendRows_(ss, 'WeekPlan', [row]);
      return { ok: true };
    }, API_PLAN_LOCK_WAIT_MS);
    return !!(saved && saved.ok);
  } catch (e) {
    try { Api_log_('WARN', 'planRevisionPersist', String(e && e.message || e).slice(0, 120), {}); } catch (e2) { /* logging never blocks the plan */ }
    return false;
  }
}

/** Reads the tabs, calls PlanCore.planDay and, after a readiness check-in, reviews and if needed revises the suggestion. @returns {object} the planDay result plus gymId and timeBudgetMin (the effective inputs). */
function ApiPlan_run_(ss, p) {
  var b = ApiPlan_buildInput_(ss, p);
  if (b.noTraining) return b.noTraining;
  var res = PlanCore.planDay(b.input, b.params);
  res.gymId = b.gymId;
  res.timeBudgetMin = b.budget;
  res.learningContextKey = b.learningContext && b.learningContext.key || 'off';
  var need = p.readiness && res.plan ? PlanReviewCore.reviewNeed({
    readiness: p.readiness, gate: p.gate || {}, weekDay: b.weekDay, plannedGymId: b.plannedGymId, gymId: p.gymId,
    plannedBudgetMin: b.plannedBudgetMin, budgetMin: p.timeBudgetMin, valid: res.ok !== false
  }) : null;
  if (need && !need.needed) {
    res.llmReview = { state: 'not_requested', coachApproval: 'not_requested', reason: 'no_deviation', summary_de: need.reason_de };
    try { Api_log_('INFO', 'planReview', 'no deviation, review skipped', { date: p.date }); } catch (e) { /* logging never blocks the plan */ }
  } else if (p.readiness && res.plan) {
    if (need && need.reasons.length) res.reviewReasons = need.reasons;
    var raw = b.reviewRows || {};
    var contextFor = function (/** @type {any} */ candidate) {
      return PlanReviewCore.buildContext({
        date: p.date, planResult: candidate, readiness: p.readiness, gate: p.gate || {},
        sessions: raw.sessions || [], sets: raw.sets || [], readinessRows: raw.readinessRows || [],
        outlookRows: raw.outlookRows || [], frozenWeek: raw.frozenWeek || null, preferences: b.input.prefs || []
      });
    };
    var revisionOpId = PlanRevisionCore.opIdFor(contextFor(res), {
      plannerPromptId: AgentsCore.PROMPT_ID, plannerPromptVersion: AgentsCore.PROMPT_VERSION, reviewPromptVersion: PlanReviewCore.PROMPT_VERSION
    });
    var cached = ApiPlan_revisionCached_(ss, revisionOpId);
    if (cached && !ApiPlan_learningCacheValid_(cached, b.learningContext)) cached = null;
    if (cached) {
      var replay = cached.result;
      replay.gymId = b.gymId;
      replay.timeBudgetMin = b.budget;
      if (replay.revision) replay.revision = Object.assign({}, replay.revision, { duplicate: true });
      return ApiPlan_learningRememberRevision_(ss, b, b.params, replay, b.learningContext);
    }
    var reviewBudgetMs = PlanReviewCore.budgetMs(undefined);
    try { reviewBudgetMs = PlanReviewCore.budgetMs(ApiConfig_read_(ss)['plan.review_budget_ms']); } catch (e) { /* issue #141: optional key, the default stands */ }
    var reviewDeps = {
      maxTotalMs: reviewBudgetMs,
      llmCall: function (/** @type {any} */ req) { return ApiLlm_call_(req); },
      getCached: function (/** @type {string} */ opId) { var value = ApiPlan_reviewCached_(ss, opId); return ApiPlan_learningCacheValid_(value, b.learningContext) ? value : null; },
      putCached: function (/** @type {string} */ opId, /** @type {any} */ review) { ApiPlan_reviewRemember_(ss, opId, Object.assign({}, review, { learningContextKey: b.learningContext && b.learningContext.key || 'off' })); }
    };
    var out = PlanRevisionCore.run(res, {
      contextFor: contextFor,
      review: function (/** @type {any} */ context) { return PlanReviewCore.review(context, reviewDeps); },
      repairDeterministic: function (/** @type {any} */ candidate) { return ApiPlan_repairResult_(b, candidate, b.input); },
      reviseWithPlanner: function (/** @type {any} */ candidate, /** @type {any} */ lastReview, /** @type {any} */ context) {
        return ApiPlan_llmRevision_(ss, b, p, candidate, lastReview, context, revisionOpId + '-ag02');
      }
    });
    res = out.result;
    if (out.originalResult) res.originalResult = out.originalResult;
    res.gymId = b.gymId;
    res.timeBudgetMin = b.budget;
    res.learningContextKey = b.learningContext && b.learningContext.key || 'off';
    res.llmReview = out.llmReview;
    if (out.revision) {
      res.revision = out.revision;
      if (res.source === 'llm_revision' && !res.revision.duplicate && ApiPlan_persistRevision_(ss, p, res, b)) res.revision.saved = true;
      var cacheable = out.revision.state === 'approved' || ['hard_fail', 'revise', 'reject', 'coach_rejected'].indexOf(String(out.revision.code)) >= 0;
      if (cacheable) try { ApiPlan_revisionRemember_(ss, revisionOpId, { result: res }); } catch (e) { Api_log_('WARN', 'planRevisionDedup', 'dedup write failed: ' + String(e).slice(0, 80), {}); }
    }
  }
  return ApiPlan_learningRememberRevision_(ss, b, b.params, res, b.learningContext);
}

/** Compact exercise list of one planned day for the week-plan popup: one line per exercise, superset members flagged. @param {any[]} exercises plan.exercises @returns {Array<{exerciseId:string, name:string, sets:number, superset:boolean, unavailable?:boolean}>} */
function ApiPlan_summarizeExercises_(exercises) {
  /** @type {any[]} */ var out = [];
  (exercises || []).forEach(function (/** @type {any} */ e) {
    var superset = e.kind === 'superset';
    (superset ? (e.parts || []) : [e]).forEach(function (/** @type {any} */ x, /** @type {number} */ i) {
      var sets = superset ? (e.rounds || []).filter(function (/** @type {any} */ r) { return r.parts && r.parts[i]; }).length : (e.sets || []).length;
      out.push({ exerciseId: String(x.exerciseId || ''), name: String(x.name || x.exerciseId || ''), sets: sets, superset: superset, group: superset ? (e.parts || []).map(function (/** @type {any} */ q) { return String(q.exerciseId || ''); }).sort().join('+') : '', unavailable: x.unavailable || e.unavailable || undefined });
    });
  });
  return out;
}

/**
 * D179 week-plan popup data: every outlook day of the week of `date`, future days with the full planned session
 * (PlanCore.planDay per day, so each day shows the same plan the runner would get), past days flagged past/logged.
 * @param {any} ss @param {string} date yyyy-mm-dd (reference: days before it are past) @returns {{weekStart:string, weekEnd:string, days:Array<any>, warnings:Array<{code:string,msg:string}>}}
 */
function ApiPlan_weekPlan_(ss, date) {
  var b = ApiPlan_buildInput_(ss, { date: date, accepted: [], weekView: true });
  var weekStart = b.weekStart;
  var weekEnd = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
  // week-level warnings of the week plan (reference = the requested date, exactly like planDay)
  var wp = b.input.frozenWeek && b.input.frozenWeek.ok ? b.input.frozenWeek : PlanCore.planWeek(b.input, b.params); // D209: the frozen week plan, not a fresh one
  /** @type {Array<{code:string,msg:string}>} */ var warnings = wp && wp.ok ? wp.warnings.slice() : [];
  /** @type {any[]} */ var days = [];
  /** @type {string[]} */ var plannedTop = [];
  (b.weekPlan || []).forEach(function (/** @type {any} */ d) {
    var iso = String(d.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso < weekStart || iso > weekEnd) return;
    var entry = { date: iso, dow: new Date(Date.parse(iso + 'T00:00:00Z')).getUTCDay(), type: '', gymId: String(d.gymId || ''),
      minutes: Number(d.minutes) || 0, past: iso < date, logged: b.setDates.has(iso) };
    if (!entry.past) {
      // first pass: collect the time-fit proposal ids, second pass: accept them all so estMin reflects the budget-trimmed plan
      var dayInput = Object.assign({}, b.input, { plannedTopIds: plannedTop.slice(), date: iso, gymId: entry.gymId || b.gymId, timeBudgetMin: entry.minutes || b.budget });
      var dayBuilt = Object.assign({}, b, { input: dayInput, gymId: entry.gymId || b.gymId, budget: entry.minutes || b.budget });
      var r0 = PlanCore.planDay(dayInput, b.params), scoped0 = ApiPlan_learningScope_(dayBuilt, b.params, r0, b.learningApplied || []);
      r0 = scoped0.result;
      var dayParams = r0.learningParams || b.params;
      var autoAccept = (r0.proposals || []).filter(function (/** @type {any} */ p) { return p.kind === 'superset' || p.kind === 'time_cut' || p.kind === 'drop_exercise'; }).map(function (/** @type {any} */ p) { return p.id; });
      var r = PlanCore.planDay(Object.assign({}, dayInput, { accepted: autoAccept }), dayParams), scoped = ApiPlan_learningScope_(dayBuilt, dayParams, r, scoped0.applied);
      r = scoped.result;
      r.warnings = (r0.warnings || []).filter(function (/** @type {any} */ warning) { return warning.code === 'learning_scope_mismatch'; }).concat(r.warnings || []);
      (r.topIds || []).forEach(function (/** @type {string} */ id) { if (plannedTop.indexOf(id) < 0) plannedTop.push(id); }); // P8: the weekly top-set minimum is met once per week, not once per planned day
      entry.ok = !!r.ok;
      entry.source = r.source || '';
      entry.estMin = r.estMin;
      entry.gymId = r.gymId || entry.gymId;
      entry.type = (r.plan && r.plan.sessionType) || '';
      entry.exercises = r.plan ? ApiPlan_summarizeExercises_(r.plan.exercises) : [];
      entry.warnings = (r.warnings || []).map(function (/** @type {any} */ w) { return { code: w.code, msg: w.msg }; });
      if (r.err) entry.err = String(r.err);
    }
    days.push(entry);
  });
  days.sort(function (a, c) { return a.date < c.date ? -1 : 1; });
  return { weekStart: weekStart, weekEnd: weekEnd, days: days, warnings: warnings };
}

/**
 * D179: week plan for the Woche-tab popup ("Wochenplan" button): the week's outlook days with the planned session per day.
 * @param {{date?:string}=} params reference date (default: today, script timezone)
 * Response data: {weekStart, weekEnd, days:[{date, dow, type, gymId, minutes, past, logged, ok?, source?, estMin?, exercises?, warnings?, err?}], warnings}
 * @param {{buildId:string, schemaV:number}=} clientVersion
 */
function api_weekPlan(params, clientVersion) {
  return Api_guardCall_(function () {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    var p = params || {};
    var date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) ? String(p.date) : Api_todayIso_(Api_ss_());
    try {
      return { data: ApiPlan_weekPlan_(Api_ss_(), date) };
    } catch (e) {
      return { err: { code: 'PLAN_FAILED', msg: 'Wochenplan konnte nicht erstellt werden: ' + String((e && e.message) || e), retryable: true } };
    }
  }, 'weekPlan');
}

/**
 * Base plan for api_bootstrap: PlanCore result for today with accepted = [] (no proposal applied). Returns the plan or null.
 * A failure (nothing plannable) is logged (Cloud Logging, reason) and yields null: the bootstrap must still succeed.
 */
function ApiPlan_baseSession_(sessionDate) {
  try {
    var res = ApiPlan_run_(Api_ss_(), { date: sessionDate, accepted: [] });
    if (!res.plan) {
      Api_log_('INFO', 'bootstrap', 'no base plan: ' + String(res.err || 'unknown'), { date: sessionDate, gymId: res.gymId || '' });
      return null;
    }
    return res.plan;
  } catch (e) {
    Api_log_('WARN', 'bootstrap', 'base plan failed: ' + String(e), { date: sessionDate });
    return null;
  }
}

