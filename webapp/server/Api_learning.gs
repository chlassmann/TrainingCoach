// Continuous-learning sheet adapter. All public-looking helpers are private by trailing underscore; rules live in LearningCore/LearningEvalCore.
var API_LEARNING_TABS = ['Sessions', 'Sets', 'Readiness', 'Proposals', 'EvidenceLog', 'LearningExperiments', 'SafetyEvents', 'PlanSessions', 'HorizonTargets', 'Preferences', 'RuleParams', 'Principles', 'Exercises', 'ExerciseMuscle', 'GymEquipment', 'EquipmentCatalog', 'Gyms', 'Cycle'];
// Bounded reads (P2-1, MIG-03 doctrine): every learning read is a tail window, mirrored from the bootstrap constants where the same tab is read there.
// ChangeLog is deliberately NOT pre-read here: it grows unboundedly (one row per op) and only the flush needs it, which re-reads it bounded. (Max-load scales are the exception: ApiScale_rows_ reads only the Change_ID column in bulk.)
var API_LEARNING_SESSIONS_ROWS = typeof API_SESSIONS_WINDOW_ROWS === 'number' ? API_SESSIONS_WINDOW_ROWS : 200;
var API_LEARNING_SETS_ROWS = typeof API_SETS_WINDOW_ROWS === 'number' ? API_SETS_WINDOW_ROWS : 800;
var API_LEARNING_READINESS_ROWS = typeof API_READINESS_WINDOW_ROWS === 'number' ? API_READINESS_WINDOW_ROWS : 60;
var API_LEARNING_TAB_LIMITS = {
  Sessions: API_LEARNING_SESSIONS_ROWS, Sets: API_LEARNING_SETS_ROWS, Readiness: API_LEARNING_READINESS_ROWS,
  Proposals: API_LEARNING_PROPOSAL_WINDOW_ROWS, EvidenceLog: 500, LearningExperiments: 300, SafetyEvents: 200,
  PlanSessions: 400, HorizonTargets: 50, Preferences: 50, RuleParams: 500, Principles: 50,
  Exercises: 1000, ExerciseMuscle: 1000, GymEquipment: 500, EquipmentCatalog: 500, Gyms: 50, Cycle: 50
};
var API_LEARNING_EXPERIMENT_WINDOW_ROWS = API_LEARNING_TAB_LIMITS.LearningExperiments;
var API_LEARNING_CHANGELOG_WINDOW_ROWS = 500; // flush re-read: enough for the idempotency check of one flush round
var API_LEARNING_DATE_COLUMNS = { Date: true, Week_Start: true, Valid_From: true, Stated_On: true, Created_At: false, Updated_At: false };
var API_LEARNING_KEY_CACHE_S = 3600; // context key cache, invalidated by Api_bumpVersion_ (the key lives under the dataVersion it was computed for)
var API_LEARNING_PROPOSAL_WINDOW_ROWS = typeof API_JOBS_PROPOSAL_WINDOW_ROWS === 'number' ? API_JOBS_PROPOSAL_WINDOW_ROWS : 300;
/** Issue #124: the plan-time snapshot used the 250 ms interactive wait, so any concurrent bootstrap/preload/queue call (each holds the lock for a full learning-table read) made it return busy -> 'nicht verifiziert' although learning was on. Waits longer; still fail-open. */
var API_LEARNING_SNAPSHOT_LOCK_WAIT_MS = 4000;
var API_LEARNING_BACKGROUND_LOCK_WAIT_MS = typeof API_JOBS_BACKGROUND_LOCK_WAIT_MS === 'number' ? API_JOBS_BACKGROUND_LOCK_WAIT_MS : 8000;

function ApiLearning_cell_(tab, column, value) {
  var v = ApiJobs_cell_(value);
  if (API_LEARNING_DATE_COLUMNS[column] && /^\d{4}-\d{2}-\d{2}T/.test(v)) return v.slice(0, 10);
  if (/^(TRUE|FALSE)$/i.test(v)) return v.toUpperCase();
  return v;
}

function ApiLearning_readTables_(ss) {
  var tables = {};
  API_LEARNING_TABS.forEach(function (tab) {
    var sh = ss.getSheetByName(tab);
    if (!sh) { tables[tab] = []; return; }
    var table = ApiJobs_readTable_(sh, API_LEARNING_TAB_LIMITS[tab] || 100);
    tables[tab] = table.rows.map(function (row) {
      var out = {};
      table.header.forEach(function (column) { out[column] = ApiLearning_cell_(tab, column, row[column]); });
      return out;
    });
  });
  tables.Sets = ApiScale_applyLoose_(ss, tables.Sets || []); // C4-2: learning compares weights on today's basis (a max-load scale changes the evidence revision, intended)
  return tables;
}

function ApiLearning_mode_(ss) {
  var value = ApiConfig_str_(ApiConfig_read_(ss), 'learning_mode'); // P3-1: the ONE Config parser; modeOf lowercases
  return LearningCore.modeOf(value);
}

function ApiLearning_params_(tables) {
  var params = {};
  (tables.RuleParams || []).forEach(function (row) {
    if (row.Status && row.Status !== 'active') return;
    var value = Number(row.Value);
    params[String(row.Param_ID)] = isNaN(value) ? row.Value : value;
  });
  return params;
}

function ApiLearning_muscleCaps_(ss, params) {
  var validMuscles = ApiScreens_muscleGroups_(ss).map(function (group) { return String(group.Muscle); }), caps = {};
  validMuscles.forEach(function (muscle) {
    var value = params['cap.week.' + muscle.toLowerCase().replace(/ /g, '_')];
    if (typeof value === 'number') caps[muscle] = value;
  });
  return { validMuscles: validMuscles, caps: caps };
}

function ApiLearning_revisions_(tables) {
  var baselineRows = [];
  ['Sessions', 'Sets', 'Readiness'].forEach(function (tab) {
    (tables[tab] || []).forEach(function (row) { baselineRows.push({ tab: tab, row: LearningCore.cleanRow(row) }); });
  });
  return Object.assign(LearningCore.revisions(tables), { baselineRevision: LearningCore.revisionOfRows(baselineRows) });
}

/**
 * P4-6 (user decision 2026-12-22): the learning gate reads ONLY Cycle.Gate_State — SafetyEvents is a manual log with no
 * writer, so an empty unresolved-event scan could never fire on real data and only cost a read. Manual SafetyEvents rows
 * still flow into the LLM proposal context (ApiLearning_proposalContext_ ctx.safetyEvents) and the session exclusions in
 * LearningCore; they just no longer hard-block the learning pipeline. Gate_State mode !== 'none' (and unparseable Gate_State,
 * which parses as mode 'unknown' upstream) still blocks.
 * @param {{Cycle?: any[]}} tables tab snapshots
 * @returns {boolean} false = safety stop (learning blocked)
 */
function ApiLearning_safetyActive_(tables) {
  var gate = {};
  (tables.Cycle || []).forEach(function (row) { if (String(row.Key) === 'Gate_State') { try { gate = JSON.parse(String(row.Value || '{}')); } catch (e) { gate = { mode: 'unknown' }; } } });
  if (gate.mode && gate.mode !== 'none') return false;
  return true;
}

function ApiLearning_available_(tables) {
  var out = {}, exercises = tables.Exercises || [], links = tables.GymEquipment || [], catalog = tables.EquipmentCatalog || [];
  var exMap = {};
  exercises.forEach(function (row) { exMap[String(row.Exercise_ID)] = { Equipment_Type: String(row.Equipment_Type || ''), Gym_Bound: Api_isTrue_(row.Gym_Bound), Mapping_Status: String(row.Mapping_Status || '') }; });
  (tables.Gyms || []).forEach(function (gym) {
    var gymId = String(gym.Gym_ID), ids = [];
    exercises.forEach(function (row) { if (!Api_isTrue_(row.Gym_Bound) && String(row.Mapping_Status) === 'mapped') ids.push(String(row.Exercise_ID)); });
    var atGym = {};
    try { atGym = DevicesCore.exerciseDevicesAtGym(exMap, links, catalog, gymId) || {}; } catch (e) { atGym = {}; }
    Object.keys(atGym).forEach(function (id) { if (atGym[id] && ids.indexOf(id) < 0) ids.push(id); });
    out[gymId] = ids.sort();
  });
  return out;
}

function ApiLearning_changeLog_(row, before, nowIso, reason) {
  var id = 'CH_LE_' + LearningHashCore.sha256Hex(String(row.Experiment_ID) + '|' + String(row.Rev)).slice(0, 32);
  return { Change_ID: id, Ts: nowIso, Entity: 'learning_experiment', Entity_ID: String(row.Experiment_ID), Action: 'update', Before_Json: before ? JSON.stringify(before) : '', After_Json: JSON.stringify(row), Source: 'system', Proposal_ID: String(row.Proposal_ID || ''), Reason: String(reason || 'Learning-Status').slice(0, 500) };
}

/** Idempotent experiment+ChangeLog append; updates the cached tables so a retry in the same lock cannot duplicate either row. */
function ApiLearning_appendSuccessor_(ss, tables, row, before, nowIso, reason) {
  tables.LearningExperiments = tables.LearningExperiments || []; tables.ChangeLog = tables.ChangeLog || [];
  var change = ApiLearning_changeLog_(row, before, nowIso, reason);
  if (JSON.stringify(row).length > 45000 || before && JSON.stringify(before).length > 45000) throw new Error('Learning status exceeds the cell limit');
  var experimentExists = (tables.LearningExperiments || []).some(function (candidate) { return String(candidate.Experiment_ID) === String(row.Experiment_ID) && Number(candidate.Rev) === Number(row.Rev); });
  var appendedExperiment = false, appendedChange = false;
  if (!experimentExists) { ApiJobs_appendRow_(ss, 'LearningExperiments', row); tables.LearningExperiments.push(row); appendedExperiment = true; }
  var changeExists = (tables.ChangeLog || []).some(function (candidate) { return String(candidate.Change_ID) === String(change.Change_ID); });
  if (!changeExists) { ApiJobs_appendRow_(ss, 'ChangeLog', change); tables.ChangeLog.push(change); appendedChange = true; }
  return { experiment: appendedExperiment, change: appendedChange };
}

/** PURE read+compute, no sheet writes and no lock (P2-1): call OUTSIDE the script lock. The pending successor rows are returned
 *  in pendingWrites and flushed separately by ApiLearning_flushPending_ (lock + fresh existence check). */
function ApiLearning_readContext_(ss, nowIso) {
  var tables = ApiLearning_readTables_(ss), revisions = ApiLearning_revisions_(tables), mode = ApiLearning_mode_(ss), safetyActive = ApiLearning_safetyActive_(tables), params = ApiLearning_params_(tables);
  var rows = (tables.LearningExperiments || []).map(function (row) { return Object.assign({}, row, { __currentBaselineRevision: LearningCore.currentBaselineRevision(row, tables) }); });
  var outcomeSuccessors = mode === 'off' || !safetyActive ? [] : LearningCore.outcomes({ mode: mode, tables: tables, params: params, revisions: revisions, nowIso: nowIso });
  var derived = rows.concat(outcomeSuccessors).map(function (row) { return Object.assign({}, row, { __currentBaselineRevision: LearningCore.currentBaselineRevision(row, tables) }); });
  var gateContext = { nowIso: nowIso, evidenceRevision: revisions.evidenceRevision, baselineRevision: revisions.baselineRevision, planRevision: revisions.planRevision, globalActive: safetyActive && mode === 'active' };
  var invalidations = mode === 'off' ? [] : LearningEvalCore.invalidationSuccessors(derived, gateContext), gated = derived.concat(invalidations);
  var gate = mode === 'active' ? LearningEvalCore.gateExperiments(gated, gateContext) : { overrides: [], rejected: [] };
  var key = LearningCore.revisionOfRows([{ mode: mode, revisions: revisions, safetyActive: safetyActive, overrides: gate.overrides.map(function (override) { return { id: override.row.Experiment_ID, rev: override.row.Rev, change: override.change }; }) }]);
  var changeLogRetry = LearningEvalCore.latestExperiments(tables.LearningExperiments || []).filter(function (row) { return Number(row.Rev || 0) > 1; });
  var context = { mode: mode, tables: tables, params: params, revisions: revisions, rows: gated, overrides: gate.overrides, rejected: gate.rejected,
    safetyActive: safetyActive, availableExerciseIds: ApiLearning_available_(tables), outcomeSuccessors: outcomeSuccessors, invalidations: invalidations, key: key, nowIso: nowIso,
    pendingWrites: outcomeSuccessors.length + invalidations.length + changeLogRetry.length };
  return context;
}

/** Flushes the pending successor rows (outcomes, invalidations, missing ChangeLog entries) under the script lock; the existence check
 *  RE-READS LearningExperiments/ChangeLog (bounded) so two parallel readers can never duplicate a row. Safe when the caller already
 *  holds the lock (proposal decide runs it inline). @returns {{busy:boolean, wrote:boolean}} */
function ApiLearning_flushPending_(ss, context) {
  if (!context || !context.pendingWrites) return { busy: false, wrote: false };
  var flush = function () {
    var readTail = function (tab, maxRows) {
      var t = ApiJobs_readTable_(Api_sheet_(ss, tab), maxRows);
      return t.rows.map(function (row) { var out = {}; t.header.forEach(function (column) { out[column] = ApiLearning_cell_(tab, column, row[column]); }); return out; });
    };
    context.tables.LearningExperiments = readTail('LearningExperiments', API_LEARNING_EXPERIMENT_WINDOW_ROWS);
    context.tables.ChangeLog = readTail('ChangeLog', API_LEARNING_CHANGELOG_WINDOW_ROWS);
    var wrote = false;
    context.outcomeSuccessors.concat(context.invalidations).forEach(function (successor) {
      try {
        var before = context.rows.filter(function (row) { return String(row.Experiment_ID) === String(successor.Experiment_ID) && Number(row.Rev) === Number(successor.Rev) - 1; })[0];
        var appended = ApiLearning_appendSuccessor_(ss, context.tables, successor, before, context.nowIso, successor.Invalidation_Reason || 'Prospective outcome');
        if (appended.experiment || appended.change) wrote = true;
      } catch (e) { Api_log_('WARN', 'learning_status', 'Status write failed; derived gate remains authoritative', { experimentId: String(successor.Experiment_ID), error: String(e).slice(0, 120) }); }
    });
    LearningEvalCore.latestExperiments(context.tables.LearningExperiments || []).forEach(function (row) {
      if (Number(row.Rev || 0) <= 1) return;
      var change = ApiLearning_changeLog_(row, null, context.nowIso, row.Invalidation_Reason || 'Learning-Status');
      var exists = (context.tables.ChangeLog || []).some(function (candidate) { return String(candidate.Change_ID) === String(change.Change_ID); });
      if (exists) return;
      try {
        var before = (context.tables.LearningExperiments || []).filter(function (candidate) { return String(candidate.Experiment_ID) === String(row.Experiment_ID) && Number(candidate.Rev) === Number(row.Rev) - 1; })[0];
        var appended = ApiLearning_appendSuccessor_(ss, context.tables, row, before, context.nowIso, row.Invalidation_Reason || 'Learning-Status');
        if (appended.experiment || appended.change) wrote = true;
      } catch (e) { Api_log_('WARN', 'learning_status', 'ChangeLog retry failed; derived gate remains authoritative', { experimentId: String(row.Experiment_ID) }); }
    });
    return wrote;
  };
  var hasLock = false;
  try { var lock = LockService.getScriptLock(); hasLock = !!(typeof lock.hasLock === 'function' && lock.hasLock()); } catch (e) { hasLock = false; }
  if (hasLock) { var wroteInline = flush(); if (wroteInline) Api_bumpVersion_(); return { busy: false, wrote: wroteInline }; }
  var out = ApiJobs_withLock_(function () { return flush(); }, API_LEARNING_BACKGROUND_LOCK_WAIT_MS);
  if (out && out.busy) return { busy: true, wrote: false };
  var wrote = !!out;
  if (wrote) Api_bumpVersion_(); // a flush changes the context (new experiment rows): the next read must recompute
  return { busy: false, wrote: wrote };
}

/** Combined read+flush for callers that need the side effects now (proposal decide already holds the lock; the flush detects that and runs inline). */
function ApiLearning_context_(ss, nowIso) {
  var context = ApiLearning_readContext_(ss, nowIso);
  ApiLearning_flushPending_(ss, context);
  return context;
}

/** Write-path context (rememberPlan_, runJob_): read + compute UNDER the script lock, so the callback's writes and the
 *  verified stamp see exactly the state the lock protects (P2-1 review — the read is bounded, the lock no longer waits on
 *  full-tab reads). @param {any} ss @param {(context:any)=>any} fn @param {number=} waitMs */
function ApiLearning_withContext_(ss, fn, waitMs) {
  var out = ApiJobs_withLock_(function () {
    var context = ApiLearning_readContext_(ss, new Date().toISOString());
    var flushed = ApiLearning_flushPending_(ss, context);
    if (flushed.busy) return { busy: true };
    return fn(context);
  }, waitMs);
  return out && out.busy ? { busy: true } : out;
}

function ApiLearning_cacheValid_(cached, context) {
  if (!cached || !context) return false;
  var cachedKey = String(cached.learningContextKey || cached.result && cached.result.learningContextKey || '');
  var expected = context.mode === 'off' ? 'off' : String(context.key || '');
  return !!expected && cachedKey === expected;
}

/** Context key cache (P2-1): keyed by the data version, which Api_bumpVersion_ invalidates on every API write — so a hit is exact,
 *  not a TTL guess. Manual sheet edits bypass it (same exposure as the bootstrap payload cache). @returns {string} */
function ApiLearning_keyVersion_() { return typeof Api_dataVersion_ === 'function' ? String(Api_dataVersion_()) : 'none'; }
function ApiLearning_keyCacheGet_() {
  try { var raw = CacheService.getScriptCache().get('learnkey:' + ApiLearning_keyVersion_()); return raw ? String(raw) : ''; } catch (e) { return ''; }
}
function ApiLearning_keyCachePut_(value) {
  try { CacheService.getScriptCache().put('learnkey:' + ApiLearning_keyVersion_(), String(value), API_LEARNING_KEY_CACHE_S); } catch (e) { /* cache is best effort */ }
}
/** Cached {mode,key} lookup: the mode itself is re-read fresh (one small Config cell), only the expensive revision hash comes from the cache. */
function ApiLearning_cachedKey_(mode) {
  var raw = ApiLearning_keyCacheGet_();
  if (!raw) return null;
  try { var d = JSON.parse(raw); if (d && (d.mode === 'active' || d.mode === 'shadow') && d.mode === mode && d.key) return String(d.key); } catch (e) { /* recompute */ }
  return null;
}

/** Fresh key computation (pure read, NO flush — pending successors are written by the write paths or the nightly job, and a
 *  flush here would put the script lock back into the bootstrap key path). @returns {{mode:string, key:string}} */
function ApiLearning_freshKey_(ss, nowIso) {
  var context = ApiLearning_readContext_(ss, nowIso);
  var entry = { mode: context.mode, key: String(context.key || '') };
  ApiLearning_keyCachePut_(JSON.stringify(entry));
  return entry;
}

function ApiLearning_snapshotContext_(ss, nowIso) {
  var mode = ApiLearning_mode_(ss);
  if (mode === 'off') return { mode: 'off', key: 'off' };
  var cached = ApiLearning_cachedKey_(mode);
  if (cached) return { mode: mode, key: cached };
  return ApiLearning_freshKey_(ss, nowIso);
}

function ApiLearning_cleanSessions_(tables) {
  return (tables.Sessions || []).filter(function (session) { return String(session.Status) === 'finished' && LearningCore.cleanContext(LearningCore.contextOf(session)); }).map(function (session) { return { date: String(session.Date).slice(0, 10), sessionId: String(session.Session_ID) }; });
}

/** Adds the current locked learning context to ProposalCore's apply context. Caller holds the lock. */
function ApiLearning_proposalContext_(ss, ctx) {
  var context = ApiLearning_context_(ss, new Date().toISOString());
  ctx.learningMode = context.mode;
  ctx.learningSafetyActive = context.safetyActive;
  ctx.learningRevisions = context.revisions;
  ctx.learningExperiments = context.rows;
  ctx.tables = context.tables;
  ctx.availableExerciseIds = context.availableExerciseIds;
  ctx.cleanSessions = ApiLearning_cleanSessions_(context.tables);
  ctx.sessions = context.tables.Sessions;
  ctx.sets = context.tables.Sets;
  ctx.readiness = context.tables.Readiness;
  ctx.proposals = context.tables.Proposals;
  ctx.evidenceLog = context.tables.EvidenceLog;
  ctx.safetyEvents = context.tables.SafetyEvents;
  ctx.planSessions = context.tables.PlanSessions;
  ctx.principles = context.tables.Principles;
  ctx.gymEquipment = context.tables.GymEquipment;
  ctx.exerciseMuscle = context.tables.ExerciseMuscle;
  var muscles = ApiLearning_muscleCaps_(ss, context.params);
  ctx.validMuscles = muscles.validMuscles;
  ctx.caps = muscles.caps;
  ctx.params.session_cap = typeof context.params['session.group_cap'] === 'number' ? context.params['session.group_cap'] : undefined;
  ctx.params.week_max = typeof context.params['corridor.ok.max'] === 'number' ? context.params['corridor.ok.max'] : undefined;
  ctx.params.week_min = typeof context.params['corridor.ok.min'] === 'number' ? context.params['corridor.ok.min'] : undefined;
  return ctx;
}

/** Lock-free runtime path (P2-1): the read+compute runs outside the script lock, NO flush here (the write paths and the
 *  nightly job persist pending successors; the derived gate is authoritative regardless). */
function ApiLearning_runtime_(ss, input, params, date) {
  if (ApiLearning_mode_(ss) === 'off') return { input: input, params: params, context: { mode: 'off', key: 'off', overrides: [] }, applied: [] };
  var context = ApiLearning_readContext_(ss, new Date().toISOString());
  var valid = [], muscles = ApiLearning_muscleCaps_(ss, context.params);
  context.overrides.forEach(function (override) {
    var change = override.change || {}, type = String(change.type || '');
    if (type === 'duration_calibration' && Number.isFinite(Number(change.minutes)) && Math.abs(Number(change.minutes)) <= 10) valid.push(override);
    if (type === 'volume_adjust') {
      var check = ProposalCore.validateLearningChange({ change: change, baseline: {} }, { horizonTargets: context.tables.HorizonTargets, validMuscles: muscles.validMuscles,
        caps: muscles.caps, params: { session_cap: context.params['session.group_cap'], week_max: context.params['corridor.ok.max'], week_min: context.params['corridor.ok.min'] } });
      if (check.ok) valid.push({ row: override.row, change: check.change });
    }
    if (type === 'substitution_preference') {
      var compatible = LearningCore.compatibility({ tables: context.tables, revisions: context.revisions, availableExerciseIds: context.availableExerciseIds }, String(change.plannedExerciseId), String(change.alternativeExerciseId), String(change.gymId || ''));
      if (compatible.ok && String(change.planRevision) === String(context.revisions.planRevision)) valid.push(override);
    }
  });
  var applied = LearningEvalCore.applyRuntimeOverrides(input, params, valid, date);
  return { input: applied.input, params: applied.params, context: context, applied: valid };
}

function ApiLearning_planItems_(plan, exerciseMuscle) {
  var items = [], count = 0;
  (plan.exercises || []).forEach(function (exercise) {
    var parts = exercise.kind === 'superset' ? (exercise.parts || []) : [exercise];
    parts.forEach(function (part) {
      var direct = (exerciseMuscle || []).filter(function (row) { return String(row.Exercise_ID) === String(part.exerciseId) && String(row.Role) === 'direct'; }).map(function (row) { return String(row.Muscle); });
      var sets = exercise.kind === 'superset' ? (exercise.rounds || []).filter(function (round) { return !round.solo || (round.parts || []).length === 1; }).length : (exercise.sets || []).length;
      count += sets;
      items.push({ exerciseId: String(part.exerciseId || ''), directMuscles: direct, muscle: direct[0] || '', targetRir: part.targetRir || exercise.targetRir || undefined, repRange: part.repRange || exercise.repRange || undefined, sets: sets });
    });
  });
  return { items: items, count: count };
}

function ApiLearning_planStructure_(result) {
  return (result.plan.exercises || []).map(function (exercise) { return [exercise.kind || 'single', exercise.topSet ? 'top' : 'straight', exercise.kind === 'superset' ? 'superset' : 'solo'].join(':'); }).join(',');
}

function ApiLearning_resultScopeKey_(result, built) {
  var structure = String(result.source || 'plan') + '|' + ApiLearning_planStructure_(result);
  return 'duration|' + [result.plan.sessionType, result.gymId || built.gymId, structure, result.timeBudgetMin || built.budget].join('|');
}

function ApiLearning_enforceDurationScope_(built, params, result, applied) {
  var current = applied || [], mismatch = current.some(function (override) {
    return String(override.change && override.change.type || '') === 'duration_calibration' && String(override.row.Scope_Key) !== ApiLearning_resultScopeKey_(result, built);
  });
  if (!mismatch) {
    result.learningParams = params;
    return { result: result, applied: current };
  }
  var baselineParams = Object.assign({}, params);
  delete baselineParams['learning.runtime.calibration.min'];
  var fallback = PlanCore.planDay(built.input, baselineParams);
  var remaining = current.filter(function (override) { return String(override.change && override.change.type || '') !== 'duration_calibration'; });
  if (!fallback || !fallback.plan) {
    // D202: the plan keeps a duration calibration of a foreign scope and no safe fallback exists, so it stays locked.
    // A distinct flag keeps that block separate from the snapshot provenance flag, which never blocks a start (§5.3).
    result.plan.learningScopeMismatch = true;
    result.plan.learningVerified = false;
    result.warnings = (result.warnings || []).concat([{ code: 'learning_scope_mismatch', msg: 'Die Dauer-Kalibrierung passt nicht zum Planumfang; der Plan ist gesperrt und muss neu geladen werden.' }]);
    return { result: result, applied: remaining };
  }
  fallback.gymId = result.gymId || built.gymId;
  fallback.timeBudgetMin = result.timeBudgetMin || built.budget;
  fallback.warnings = (fallback.warnings || []).concat([{ code: 'learning_scope_mismatch', msg: 'Die Dauer-Kalibrierung passte nicht zum Planumfang; stattdessen gilt der sicher geprüfte Basisplan.' }]);
  fallback.learningDurationSkipped = true;
  fallback.learningParams = baselineParams;
  return { result: fallback, applied: remaining };
}

function ApiLearning_unverifiedResult_(result, code, msg, stale) {
  if (!result) return result;
  if (result.plan) {
    delete result.plan.learningSnapshotId;
    result.plan.learningVerified = false;
    result.plan.learningSnapshotUnverified = true;
    if (stale) result.plan.learningStale = true;
    else delete result.plan.learningStale;
  }
  result.learningSnapshotId = '';
  result.learningVerified = false;
  result.learningContextKey = '';
  if (code) result.warnings = (result.warnings || []).concat([{ code: code, msg: msg }]);
  return result;
}

/** Stores a server-side estimate snapshot and attaches its id to the exact plan the client received. */
function ApiLearning_rememberPlan_(ss, built, params, result, previousContext, options) {
  if (!result || !result.plan) return result;
  if (previousContext && previousContext.mode === 'off') {
    var offResult = ApiLearning_unverifiedResult_(result, '', '', false);
    offResult.learningContextKey = 'off';
    return offResult;
  }
  try {
    var out = ApiLearning_withContext_(ss, function (context) {
      var scoped = options && options.preservePlan ? { result: result, applied: built.learningApplied || context.overrides } : ApiLearning_enforceDurationScope_(built, params, result, built.learningApplied || context.overrides);
      result = scoped.result;
      var applied = scoped.applied;
      var details = ApiLearning_planItems_(result.plan, built.input.exerciseMuscle);
      var structure = ApiLearning_planStructure_(result);
      var verified = !!(previousContext && previousContext.key && previousContext.mode === context.mode && String(previousContext.key) === String(context.key));
      var packed = LearningCore.planSnapshot({ plan: result.plan, date: built.input.date, sessionType: result.plan.sessionType, gymId: result.gymId || built.gymId, timeBudgetMin: result.timeBudgetMin || built.budget,
        estimatedMinutes: result.estMin, baselineEstimatedMinutes: result.baselineEstMin == null ? result.estMin : result.baselineEstMin, params: result.learningParams || params,
        estimateRuleVersion: 'RM-06+clboot.v1', planStructure: String(result.source || 'plan') + '|' + structure, plannedSetCount: details.count, planItems: details.items,
        acceptedProposalIds: (result.proposals || []).filter(function (proposal) { return proposal.applied; }).map(function (proposal) { return String(proposal.id); }),
        revisions: context.revisions, experimentIds: applied.map(function (override) { return String(override.row.Experiment_ID); }), verified: verified, learningContextKey: context.key });
      result.learningExperimentIds = applied.map(function (override) { return String(override.row.Experiment_ID); });
      var serialized = JSON.stringify(packed);
      if (serialized.length > 45000) return ApiLearning_unverifiedResult_(result, 'learning_snapshot_too_large', 'Der Plan-Snapshot ist zu groß und wird nicht gespeichert; diese Einheit wird nicht zum Lernen verwendet.', false);
      var existing = ApiPlan_dedupCached_(ss, packed.id, 'plan_snapshot');
      if (existing) {
        var identical = existing.id === packed.id && existing.verified === packed.verified && existing.snapshot && LearningCore.snapshotId(existing.snapshot) === packed.id && LearningCore.canonicalJson(existing.snapshot) === LearningCore.canonicalJson(packed.snapshot);
        if (!identical) return ApiLearning_unverifiedResult_(result, 'learning_snapshot_conflict', 'Der gespeicherte Plan-Snapshot ist widersprüchlich; die Einheit startet, wird aber nicht zum Lernen verwendet.', true);
      } else ApiJobs_appendRow_(ss, 'OpsDedup', { Op_ID: packed.id, Op_Type: 'plan_snapshot', Result_Json: serialized, Processed_At: context.nowIso });
      result.plan.learningSnapshotId = packed.id;
      result.plan.learningVerified = verified;
      result.plan.learningSnapshotUnverified = !verified;
      result.learningSnapshotId = packed.id;
      result.learningVerified = verified;
      result.learningContextKey = context.key;
      if (!verified) {
        result.warnings = (result.warnings || []).concat([{ code: 'learning_snapshot_stale', msg: 'Der Plan-Kontext wurde zwischendurch geändert; der Snapshot ist für die Kalibrierung unverifiziert.' }]);
        result.plan.learningStale = true;
      } else delete result.plan.learningStale;
      return result;
    }, API_LEARNING_SNAPSHOT_LOCK_WAIT_MS);
    return out && !out.busy ? out : ApiLearning_unverifiedResult_(result, 'learning_snapshot_busy', 'Der Lernkontext konnte nicht geprüft werden; die Einheit startet, wird aber nicht zum Lernen verwendet.', true);
  } catch (e) {
    Api_log_('WARN', 'learning_snapshot', 'Snapshot failed open; plan remains usable but unverified', { error: String(e).slice(0, 120) });
    return ApiLearning_unverifiedResult_(result, 'learning_snapshot_error', 'Der Plan-Snapshot konnte nicht geprüft werden; die Einheit startet, wird aber nicht zum Lernen verwendet.', true);
  }
}

/** Lock-free (P2-1): the bootstrap key no longer needs the script lock — the read is a consistent snapshot and the pending
 *  successor flush takes its own short lock. A cached key (per data version) means zero sheet reads here. */
function ApiLearning_cacheKey_(ss) {
  var mode = ApiLearning_mode_(ss);
  if (mode === 'off') return 'off';
  var cached = ApiLearning_cachedKey_(mode);
  if (cached) return cached;
  return ApiLearning_freshKey_(ss, new Date().toISOString()).key;
}

function ApiLearning_enqueueReview_(ss, opId, params) {
  var mode = ApiLearning_mode_(ss);
  if (mode === 'off') return { ok: true, skipped: true };
  return ApiJobs_enqueue_('learning_review', params, opId, false);
}

/** Deterministic learning_review executor; no LLM and no nested locks. */
function ApiLearning_runJob_(ss, job) {
  var ref = LearningCore.learningReviewRef(job.Job_ID);
  var out = ApiLearning_withContext_(ss, function (context) {
    var existing = ApiPlan_dedupCached_(ss, ref, 'learning_review');
    if (existing) return existing.result || { ok: true, resultRef: ref, duplicate: true, llm: false };
    var input = { mode: context.mode, tables: context.tables, params: context.params, revisions: context.revisions, nowIso: context.nowIso, jobId: String(job.Job_ID),
      nextWeekStart: new Date(Date.parse(Rules.weekOf(context.nowIso.slice(0, 10)) + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10), availableExerciseIds: context.availableExerciseIds, skipOutcomes: true };
    var result = LearningCore.review(input), proposalIds = [], outcomeCount = context.outcomeSuccessors.length + result.outcomeSuccessors.length;
    var existingProposalIds = {};
    ApiJobs_readTable_(Api_sheet_(ss, 'Proposals'), API_LEARNING_PROPOSAL_WINDOW_ROWS).rows.forEach(function (row) { existingProposalIds[String(row.Proposal_ID)] = true; });
    var newProposals = [];
    result.proposals.forEach(function (row) {
      if (JSON.stringify(row).length > 45000) { Api_log_('WARN', 'learning_review', 'Proposal exceeds cell limit and was not written', { proposalId: String(row.Proposal_ID) }); return; }
      if (existingProposalIds[String(row.Proposal_ID)]) return;
      existingProposalIds[String(row.Proposal_ID)] = true;
      newProposals.push(row);
      context.tables.Proposals = context.tables.Proposals || [];
      context.tables.Proposals.push(row);
      proposalIds.push(row.Proposal_ID);
    });
    ApiJobs_appendRows_(ss, 'Proposals', newProposals);
    result.outcomeSuccessors.forEach(function (successor) {
      var before = context.rows.filter(function (row) { return String(row.Experiment_ID) === String(successor.Experiment_ID) && Number(row.Rev) === Number(successor.Rev) - 1; })[0];
      ApiLearning_appendSuccessor_(ss, context.tables, successor, before, context.nowIso, 'Prospective outcome');
    });
    var artifact = { mode: result.mode, artifacts: result.artifacts, questions: result.questions, collisions: result.collisions, proposalIds: proposalIds, outcomes: outcomeCount };
    var json = JSON.stringify(artifact);
    if (json.length > 45000) {
      json = JSON.stringify({ mode: result.mode, truncated: true, artifactCounts: { artifacts: result.artifacts.length, questions: result.questions.length }, proposalIds: proposalIds,
        digests: result.artifacts.map(function (entry) { return entry && entry.artifact_digest || null; }) });
      Api_log_('WARN', 'learning_review', 'Large artifact stored as explicit digest summary', { jobId: String(job.Job_ID) });
    }
    var jobResult = { ok: true, resultRef: ref, proposalIds: proposalIds, outcomes: outcomeCount, questions: result.questions.length, llm: false };
    ApiJobs_appendRow_(ss, 'OpsDedup', { Op_ID: ref, Op_Type: 'learning_review', Result_Json: JSON.stringify({ artifact: JSON.parse(json), result: jobResult }), Processed_At: context.nowIso });
    if (proposalIds.length || outcomeCount) Api_bumpVersion_();
    return jobResult;
  }, API_LEARNING_BACKGROUND_LOCK_WAIT_MS);
  if (out.busy) return { ok: false, error: 'LOCK_BUSY: Learning-Review ist gerade blockiert.', permanent: false };
  return out;
}
