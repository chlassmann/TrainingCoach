// MIG-35 Apps Script adapter of the plan generator (docs/webapp/09-plan-generator.md). I/O ONLY: all logic is PlanCore (plan_core.js -> dist/PlanCore.gs).
// Reuses Api.gs helpers (guard, Api_ss_, Api_sheet_, Api_readTail_, Api_params_, Api_log_; one shared Apps Script global scope). All helpers start with ApiPlan_.
// Client function: api_planDay. api_bootstrap fills `session` through ApiPlan_baseSession_ (never throws, never blocks the bootstrap).
var API_PLAN_HORIZON_ROWS = 600;       // HorizonTargets: ~10 muscle groups x 5 sessions x a few weeks
var API_PLAN_TEMPLATE_ROWS = 500;     // PlanSessions: header + line rows of all templates (~60 today)
var API_PLAN_CATALOGUE_ROWS = 1000;   // Exercises
var API_PLAN_MUSCLE_ROWS = 3000;      // ExerciseMuscle

/**
 * @param {{date:string, sessionType?:string, gymId?:string, timeBudgetMin?:number, accepted?:string[]}} params
 * Response data: {ok, plan, proposals, estMin, weekAfter, validation, warnings, sessionKey?, gymId, timeBudgetMin}.
 * No template / unknown catalogue entries -> error PLAN_FAILED (msg = PlanCore reason), not retryable.
 * @param {{buildId:string, schemaV:number}=} clientVersion
 */
function api_planDay(params, clientVersion) {
  return guard(function () {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    var p = params || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.date))) return { err: { code: 'VALIDATION', msg: 'Datum muss JJJJ-MM-TT sein.' } };
    var res = ApiPlan_run_(Api_ss_(), p);
    if (!res.plan) return { err: { code: 'PLAN_FAILED', msg: String(res.err || 'Kein Plan erzeugt.') } };
    return { data: res };
  }, 'planDay');
}

/**
 * The plan-shaped sheet inputs (PlanSessions with ISO dates, Exercises, ExerciseMuscle, GymEquipment, Gyms) as header-keyed objects. One reader for
 * api_planDay, api_formCatalog and the jobs loader, so a changed row limit or date normalisation cannot drift between them.
 * @param {any} ss @param {(d: Date) => string} fmt @param {string[]=} only keys to read (default all); the others come back as [] and their tabs are not read @returns {{templates:object[], exercises:object[], exerciseMuscle:object[], gymEquipment:object[], gyms:object[], horizon:object[], equipmentCatalog:object[]}}
 */
function ApiPlan_readPlanInputs_(ss, fmt, only) {
  var want = function (k) { return !only || only.indexOf(k) >= 0; };
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? Api_readTail_(sh, n) : { header: [], rows: [] }; };
  var objs = function (t) { return t.header.length ? Rules.tableObjects(t) : []; };
  return {
    templates: want('templates') ? objs(opt('PlanSessions', API_PLAN_TEMPLATE_ROWS)).map(function (r) { r.Date = Rules.isoDateCell(r.Date, fmt); return r; }) : [],
    exercises: want('exercises') ? objs(opt('Exercises', API_PLAN_CATALOGUE_ROWS)) : [], exerciseMuscle: want('exerciseMuscle') ? objs(opt('ExerciseMuscle', API_PLAN_MUSCLE_ROWS)) : [],
    gymEquipment: want('gymEquipment') ? objs(opt('GymEquipment', 500)) : [], gyms: want('gyms') ? objs(opt('Gyms', 50)) : [],
    equipmentCatalog: want('equipmentCatalog') ? objs(opt('EquipmentCatalog', 2000)) : [], // D170: device labels for the form catalogue (api_formCatalog)
    // HorizonTargets (D103): Week_Start as ISO text; a missing tab means no horizon (PlanCore falls back to the template and warns)
    horizon: want('horizon') ? objs(opt('HorizonTargets', API_PLAN_HORIZON_ROWS)).filter(function (r) { try { r.Week_Start = Rules.isoDateCell(r.Week_Start, fmt); return true; } catch (e) { return false; } }) : [] // a row with a blank/text date is skipped, never aborts the read
  };
}

/** Reads the tabs, calls PlanCore.planDay. @returns {object} the planDay result plus gymId and timeBudgetMin (the effective inputs). */
function ApiPlan_run_(ss, p) {
  var tz = ss.getSpreadsheetTimeZone();
  var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? Api_readTail_(sh, n) : { header: [], rows: [] }; };
  var objs = function (t) { return t.header.length ? Rules.tableObjects(t) : []; };
  var pin = ApiPlan_readPlanInputs_(ss, fmt);
  var tpl = pin.templates;
  var sets = opt('Sets', API_SETS_WINDOW_ROWS), sess = opt('Sessions', API_SESSIONS_WINDOW_ROWS);
  var params = Api_params_(opt('RuleParams', 500));
  var weekStart = Rules.weekOf(p.date);

  // weekRows: Sets of the current Fri-Thu week (same adapter as the volume cross check) with Session_Type joined from Sessions
  var typeOf = {}, gymOfSession = {}, gymToday = '';
  objs(sess).forEach(function (r) {
    typeOf[String(r.Session_ID)] = String(r.Session_Type);
    gymOfSession[String(r.Session_ID)] = String(r.Gym_ID);
    if (Rules.isoDateCell(r.Date, fmt) === p.date && r.Gym_ID) gymToday = String(r.Gym_ID);
  });
  var vi = Rules.buildVolumeInput({ Sets: sets, ExerciseAlias: { header: [], rows: [] }, ExerciseMuscle: { header: [], rows: [] }, RuleParams: { header: [], rows: [] } }, { formatDate: fmt });
  var setObjs = objs(sets);
  var weekRows = [];
  vi.rows.forEach(function (r, i) {
    if (Rules.weekOf(r.Date) !== weekStart) return;
    r.Session_Type = typeOf[String(setObjs[i].Session_ID)] || '';
    weekRows.push(r);
  });

  // E-10 (D139): the outlook day row is the default for gym/minutes/session type; an explicit client param (per-session override) wins.
  // Training=no -> no session that day (the plan comes back empty with the noTraining flag, not as an error).
  var outRow = null;
  var outRows = [];
  var shOut = ss.getSheetByName('OutlookDays');
  if (shOut) {
    outRows = ApiJobs_readTable_(shOut, Math.max(shOut.getLastRow(), 1)).rows;
    outRows.forEach(function (r) {
      try { if (Rules.isoDateCell(r.Date, fmt) === p.date) outRow = r; } catch (e) { /* unparseable date row: skipped, never aborts the plan */ }
    });
  }
  // D176: the whole outlook plan of the current week (split days overlaid with OutlookDays, like the horizon_update job),
  // so PlanCore checks before every session what the remaining week still covers; fail-soft, the planner falls back without it
  var weekPlan = null;
  try {
    var split = Api_cycleSplit_(ss) || {};
    var days = ReviewCore.horizonDays(weekStart, 7, split);
    if (outRows.length) {
      outRows.forEach(function (r) { try { r.Date = Rules.isoDateCell(r.Date, fmt); } catch (e) { r.Date = ''; } });
      days = OutlookCore.applyToDays(days, outRows).days;
    }
    weekPlan = days.map(function (d) { return { date: d.date, type: d.type, gymId: d.gymId || '', minutes: d.minutes }; });
  } catch (e) { weekPlan = null; }
  if (outRow && String(outRow.Training).toLowerCase() === 'no') {
    return { plan: { date: p.date, sessionType: '', exercises: [], noTraining: true }, ok: true, proposals: [], estMin: 0, warnings: [{ code: 'outlook_no_training', msg: 'Ausblick: kein Training am ' + p.date + '.' }], gymId: '', timeBudgetMin: 0 };
  }
  var outGym = outRow ? String(outRow.Gym_ID || '') : '';
  var outMin = outRow && outRow.Time_Budget_Min !== '' && outRow.Time_Budget_Min != null ? Number(outRow.Time_Budget_Min) : null;
  var outType = outRow ? String(outRow.Session_Type_Override || '') : '';

  // gym: explicit param, else the outlook row, else the gym of today's session, else the planned gym of the template dated today, else the last session's gym
  var gymId = String(p.gymId || outGym || gymToday || '');
  if (!gymId) {
    tpl.forEach(function (r) { if (r.Date === p.date && Number(r.Pos) === 0 && r.Gym_ID) gymId = String(r.Gym_ID); });
  }
  if (!gymId) {
    var ids = Object.keys(gymOfSession);
    if (ids.length) gymId = gymOfSession[ids[ids.length - 1]];
  }
  // time budget: explicit param, else the outlook row, else the weekday/weekend cap from RuleParams (CLAUDE.md: Mo-Fr 60, Sa/So 75)
  var dow = new Date(Date.parse(p.date + 'T00:00:00Z')).getUTCDay();
  var capKey = (dow === 0 || dow === 6) ? 'time.cap.weekend' : 'time.cap.weekday';
  var cap = Number(params[capKey]);
  if (!(isFinite(cap) && cap > 0)) { var ce2 = new Error('RuleParams "' + capKey + '" fehlt oder ist ungültig (kein Default im Code).'); ce2.code = 'CONFIG_MISSING'; ce2.key = capKey; throw ce2; }
  var budget = Number(p.timeBudgetMin) || (outMin != null && isFinite(outMin) ? Math.min(outMin, cap) : cap);

  // lower-body muscle groups for the region label: Config plan.lower_muscles (sheet), strict - missing/invalid = CONFIG_MISSING, no code default
  var lowerMuscles = [];
  try {
    lowerMuscles = JSON.parse(Api_configRequired_(ss, 'plan.lower_muscles'));
    if (!Array.isArray(lowerMuscles) || !lowerMuscles.length) throw new Error('not an array');
  } catch (e) {
    var ce = new Error('Config-Key "plan.lower_muscles" fehlt oder ist kein JSON-Array (kein Default im Code).');
    ce.code = 'CONFIG_MISSING'; ce.key = 'plan.lower_muscles'; throw ce;
  }

  var input = {
    date: p.date, sessionType: p.sessionType || (outType || undefined), gymId: gymId, timeBudgetMin: budget, templates: tpl, horizon: pin.horizon, lowerMuscles: lowerMuscles,
    exercises: pin.exercises, exerciseMuscle: pin.exerciseMuscle,
    gymEquipment: pin.gymEquipment, gyms: pin.gyms, prefs: objs(opt('Preferences', 200)),
    coreGroups: ApiScreens_muscleGroups_(ss).filter(function (g) { return g.Core === true || String(g.Core).toUpperCase() === 'TRUE'; }).map(function (g) { return g.Muscle; }),
    muscleGroups: ApiScreens_muscleGroups_(ss).map(function (g) { return { Muscle: g.Muscle, Name_DE: g.Name_DE }; }), // rest_min_hours: resolve a German Scope_Value to catalogue keys
    weekRows: weekRows, recentRows: vi.rows, accepted: Array.isArray(p.accepted) ? p.accepted : [], weekPlan: weekPlan, // recentRows: whole Sets window (rest_min_hours needs yesterday even across the week boundary)
    rules: { estimateMinutes: Rules.estimateMinutes, volumeWeek: Rules.volumeWeek, validatePlan: Rules.validatePlan, weekOf: Rules.weekOf }
  };
  var res = PlanCore.planDay(input, params);
  res.gymId = gymId;
  res.timeBudgetMin = budget;
  return res;
}

/**
 * Base plan for api_bootstrap: PlanCore result for today with accepted = [] (no proposal applied). Returns the plan or null.
 * A missing template / any failure is logged (AppLog, reason) and yields null: the bootstrap must still succeed.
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

/** Editor entry (the editor shows no return values): select planLog, Run, read the execution log. Today's plan, summarised. */
function planLog() {
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var env = api_planDay({ date: today, accepted: [] });
  if (!env.ok) { Logger.log('planLog: ' + JSON.stringify(env.err)); return; }
  var d = env.data;
  var lines = (d.plan.exercises || []).map(function (e, i) {
    var parts = (e.parts || [e]).map(function (x) { return x.exerciseId || x.name || ''; });
    return (i + 1) + '. ' + e.kind + ' ' + parts.join(' + ') + (e.unavailable ? ' [UNAVAILABLE]' : '');
  });
  Logger.log([
    'planLog ' + today + ' ' + d.plan.sessionType + ' @ ' + d.gymId + ' | ok=' + d.ok + ' est=' + d.estMin + ' min, budget=' + d.timeBudgetMin,
    lines.join('\n'),
    'proposals (' + d.proposals.length + '): ' + d.proposals.map(function (x) { return x.id + ' ' + x.kind + ' -' + x.minSaved + 'min'; }).join('; '),
    'warnings (' + d.warnings.length + '): ' + d.warnings.map(function (w) { return w.code; }).join(', '),
    'weekAfter: ' + JSON.stringify(d.weekAfter)
  ].join('\n'));
}
