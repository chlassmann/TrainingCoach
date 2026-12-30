// MIG-41 stage 1 Apps Script adapter of the job runner (05 FN-10, 3.5; spikes.md MIG-03). I/O ONLY: all logic is AgentsCore (agents_core.js -> dist/AgentsCore.gs)
// and JobsCore (jobs_core.js). Reuses Api.gs helpers (Api_ss_, Api_sheet_, Api_readTail_, Api_append_, Api_params_, Api_log_) and Api_llm.gs (ApiLlm_call_).
// One shared Apps Script global scope: all helpers start with ApiJobs_. Client-callable (guard envelope, owner check): api_enqueueJob, api_getJob, api_processJobs (stage 2).
//
// LOCKING CONTRACT (do not break; this resolves the open question of MIG-40):
//   * ApiLlm_writeUsage_ takes LockService.getScriptLock() itself (Api_append_ reads getLastRow()+1). Locks are NOT reentrant: the worker therefore NEVER
//     calls the gateway while holding the script lock. AgentsCore.tick does: (1) claim under the lock, write the row, release; (2) run the job OUTSIDE the
//     lock (gateway call, LlmUsage write under its own short lock, Proposals append under its own short lock); (3) re-read the row under the lock and write
//     complete/fail ONLY if JobsCore.holdsLease(stored, claimed) (a worker that outlived its 5 min lease must not overwrite the second claim).
//   * Every lock use here is short (one sheet read + one write) and never nests another lock.
//
// Jobs/Proposals rows are stored as plain TEXT (no entry in ApiCore.TYPED_COLUMNS => Api_append_ formats every column '@'): ISO timestamps and Lease_Until must
// round-trip as exact strings (holdsLease compares them), the sheet must not turn them into Date cells. Updates also write strings into '@' cells.
var API_JOBS_WINDOW_ROWS = 300;          // Jobs tail window (never a full-sheet read, MIG-03); the queue is short, finished rows age out of the window
var API_JOBS_PROPOSAL_WINDOW_ROWS = 300; // Proposals tail window for the per-job idempotency lookup
var API_JOBS_LOCK_WAIT_MS = typeof API_INTERACTIVE_LOCK_WAIT_MS === 'number' ? API_INTERACTIVE_LOCK_WAIT_MS : 250;
var API_JOBS_BACKGROUND_LOCK_WAIT_MS = typeof API_BACKGROUND_LOCK_WAIT_MS === 'number' ? API_BACKGROUND_LOCK_WAIT_MS : 8000;
var API_JOBS_CELL_MAX = 49000;           // Sheets cell limit is 50 000 characters
var API_JOBS_TICK_FN = 'jobsTick_'; /* trailing _ keeps the handler off the google.script.run surface (CLAUDE.md P22); the time trigger calls it directly */
var API_JOBS_TICK_MINUTES = 5;           // spikes.md MIG-03: >= 2 min (billed 2,67 s per tick); ClockTriggerBuilder.everyMinutes only accepts 1, 5, 10, 15, 30
var API_JOBS_TICK_MAX_JOBS = 5;          // D148 chaining: queued follow-up jobs (plan_review after daily_plan, post_review) run in the same tick ...
var API_JOBS_TICK_BUDGET_MS = 240000;    // ... while the tick budget lasts (< 270 s per-job deadline, buffer to the 360 s Apps Script limit)

/** Runs fn under the script lock; returns {busy:true} when the lock is not obtained. Never nested. */
function ApiJobs_withLock_(fn, waitMs) {
  var lock = LockService.getScriptLock();
  var timeoutMs = waitMs === undefined ? API_JOBS_LOCK_WAIT_MS : waitMs;
  if (!lock.tryLock(timeoutMs)) return { busy: true };
  try {
    return fn();
  } finally { lock.releaseLock(); }
}

/** Sheet cell -> string (a Date cell, if someone formatted the column, becomes its ISO instant). */
function ApiJobs_cell_(v) { return v instanceof Date ? v.toISOString() : v === undefined || v === null ? '' : String(v); }

/** @returns {{header:string[], rows:object[], firstRow:number}} the tail window as objects; firstRow = sheet row number of rows[0] (rows are in sheet order). */
function ApiJobs_readTable_(sh, maxRows) {
  var t = Api_readTail_(sh, maxRows);
  if (!t.header.length) return { header: [], rows: [], firstRow: 2 };
  var rows = t.rows.map(function (r) {
    var o = {};
    t.header.forEach(function (h, i) { o[h] = ApiJobs_cell_(r[i]); });
    return o;
  });
  return { header: t.header, rows: rows, firstRow: sh.getLastRow() - rows.length + 1 };
}

function ApiJobs_readJobs_(ss) { return ApiJobs_readTable_(Api_sheet_(ss, 'Jobs'), API_JOBS_WINDOW_ROWS).rows; }

/** Rewrites the row with row[keyCol] in `tab` in place (all header columns, as text). Caller holds the lock. Throws when the row is outside the tail window. */
function ApiJobs_writeRow_(ss, tab, keyCol, row, windowRows) {
  var sh = Api_sheet_(ss, tab);
  var t = ApiJobs_readTable_(sh, windowRows);
  for (var i = t.rows.length - 1; i >= 0; i--) {
    if (String(t.rows[i][keyCol]) !== String(row[keyCol])) continue;
    var vals = t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(row[h]), 50000); });
    var changed = false;
    for (var c = 0; c < t.header.length; c++) if (!Api_cellEqual_(t.rows[i][t.header[c]], vals[c])) { changed = true; break; }
    if (changed) Api_writeRowValues_(sh, tab, t.header, t.firstRow + i, vals);
    return;
  }
  throw new Error(tab + ' row not found in the tail window: ' + row[keyCol]);
}

function ApiJobs_writeJob_(ss, job) { ApiJobs_writeRow_(ss, 'Jobs', 'Job_ID', job, API_JOBS_WINDOW_ROWS); }

/** Proposal row by id (tail window) or null. */
function ApiJobs_getProposal_(ss, id) {
  var sh = ss.getSheetByName('Proposals');
  if (!sh) return null;
  var rows = ApiJobs_readTable_(sh, API_JOBS_PROPOSAL_WINDOW_ROWS).rows;
  for (var i = rows.length - 1; i >= 0; i--) if (String(rows[i].Proposal_ID) === String(id)) return rows[i];
  return null;
}

/** Review result into a still-pending proposal (Validation_Json, Summary_DE, Rev+1) under one short lock. Never touches Payload_Json or Status. Returns true when written. */
function ApiJobs_updateProposal_(ss, id, patch, waitMs) {
  if (String(patch.Validation_Json || '').length > API_JOBS_CELL_MAX) throw new Error('validation exceeds the cell limit');
  var out = ApiJobs_withLock_(function () {
    var cur = ApiJobs_getProposal_(ss, id);
    if (!cur || String(cur.Status) !== 'pending') return { ok: false };
    var next = {};
    Object.keys(cur).forEach(function (k) { next[k] = cur[k]; });
    next.Validation_Json = patch.Validation_Json;
    if (patch.Summary_DE !== undefined) next.Summary_DE = patch.Summary_DE;
    next.Rev = (Number(cur.Rev) || 0) + 1;
    ApiJobs_writeRow_(ss, 'Proposals', 'Proposal_ID', next, API_JOBS_PROPOSAL_WINDOW_ROWS);
    return { ok: true };
  }, waitMs);
  if (out.busy) throw new Error('Proposals lock busy'); // transient: the review job is retried
  return out.ok;
}

function ApiJobs_appendRows_(ss, tab, rows) {
  if (!rows || !rows.length) return;
  var sh = Api_sheet_(ss, tab);
  var header = Api_header_(sh);
  var values = rows.map(function (row) { return header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(row[h]), 50000); }); });
  Api_append_(sh, values, tab, header);
}

function ApiJobs_appendRow_(ss, tab, row) {
  ApiJobs_appendRows_(ss, tab, [row]);
}

/** Once-only Proposals append: the Proposal_ID lookup and the append are ONE locked step (a second worker that finished the same job after the start lookup must not write a duplicate). Returns {appended:boolean}. */
function ApiJobs_appendProposalOnce_(ss, row, waitMs) {
  var out = ApiJobs_withLock_(function () {
    if (ApiJobs_getProposal_(ss, row.Proposal_ID)) return { appended: false };
    ApiJobs_appendRow_(ss, 'Proposals', row);
    return { appended: true };
  }, waitMs);
  if (out.busy) throw new Error('Proposals lock busy'); // transient: the job is retried, the once-only append prevents a duplicate row
  return out;
}

/**
 * Idempotent enqueue (05 FN-10: job_id = opId; a second enqueue with the same Op_ID returns the existing job). The existence check and the append are
 * ONE locked step. @param {string} type Jobs.Type @param {object} params small values/ids only @param {string} opId @param {boolean=} retryFailed new key for a failed job (FL-08)
 * @param {number=} maxAttempts overrides JobsCore.MAX_ATTEMPTS (D181: a sliced research question needs more attempts)
 * @returns {{ok:boolean, jobId?:string, created?:boolean, status?:string, code?:string, msg?:string}}
 */
function ApiJobs_enqueue_(type, params, opId, retryFailed, maxAttempts, waitMs) {
  var out = ApiJobs_enqueueMany_([{ type: type, params: params, opId: opId, retryFailed: retryFailed, maxAttempts: maxAttempts }], waitMs);
  return out.busy ? { ok: false, code: 'LOCK_BUSY' } : out.results[0];
}

function ApiJobs_enqueueMany_(requests, waitMs) {
  if (!requests || !requests.length) return { results: [] };
  var ss = Api_ss_();
  var out = ApiJobs_withLock_(function () {
    var jobs = ApiJobs_readJobs_(ss), newRows = [], results = [], props = null;
    var propertyValues = {}, beforeTouched = {}, assessmentRows = [];
    requests.forEach(function (request) {
      var type = request.type, params = request.params, opId = request.opId;
      var key = request.retryFailed ? ReviewCore.resolveOpId(jobs, opId) : opId;
      var args = { type: type, params: params, opId: key, nowIso: new Date().toISOString(), jobId: key, maxAttempts: request.maxAttempts };
      var res;
      if (String(type) === 'session_assess') {
        if (!props) props = PropertiesService.getScriptProperties();
        var property = JobsCore.sessionAssessKey(String(params && params.sessionId || ''));
        if (!Object.prototype.hasOwnProperty.call(propertyValues, property)) propertyValues[property] = props.getProperty(property);
        res = JobsCore.reserveSessionAssess(jobs, args, propertyValues[property]);
        if (res.value) {
          propertyValues[property] = JSON.stringify(res.value);
          if (res.changed) beforeTouched[property] = true;
        }
        if (res.error) { results.push({ ok: false, code: 'VALIDATION', msg: res.error }); return; }
        if (res.append) {
          newRows.push(res.job);
          jobs.push(res.job);
          assessmentRows.push({ property: property, key: key, job: res.job });
          propertyValues[property] = JSON.stringify(JobsCore.sessionAssessSeen(res.value, key, res.job));
        }
      } else {
        res = JobsCore.enqueue(jobs, args);
        if (res.error) { results.push({ ok: false, code: 'VALIDATION', msg: res.error }); return; }
        if (res.created) { newRows.push(res.job); jobs.push(res.job); }
      }
      results.push({ ok: true, jobId: String(res.job.Job_ID), created: res.created, status: String(res.job.Status) });
    });
    var beforeProperties = {}, afterProperties = {};
    Object.keys(beforeTouched).forEach(function (property) {
      var value = JSON.parse(propertyValues[property]);
      assessmentRows.forEach(function (item) {
        if (item.property !== property) return;
        value = JobsCore.sessionAssessSeen(value, item.key, item.job);
        value.ops[JobsCore.ensureOpPrefix(item.key)].seen = false;
      });
      beforeProperties[property] = JSON.stringify(value);
    });
    assessmentRows.forEach(function (item) {
      var value = afterProperties[item.property] ? JSON.parse(afterProperties[item.property]) : JSON.parse(propertyValues[item.property]);
      afterProperties[item.property] = JSON.stringify(JobsCore.sessionAssessSeen(value, item.key, item.job));
    });
    if (props) Object.keys(beforeProperties).forEach(function (key) { props.setProperty(key, beforeProperties[key]); });
    ApiJobs_appendRows_(ss, 'Jobs', newRows);
    if (props) Object.keys(afterProperties).forEach(function (key) { props.setProperty(key, afterProperties[key]); });
    return { results: results };
  }, waitMs);
  return out.busy ? { busy: true } : out;
}

/** Proposal rows of one job (idempotency: a retry after a lost lease must not write a second proposal). */
function ApiJobs_findProposalByJob_(ss, jobId) {
  var sh = ss.getSheetByName('Proposals');
  if (!sh) return null;
  var rows = ApiJobs_readTable_(sh, API_JOBS_PROPOSAL_WINDOW_ROWS).rows;
  for (var i = rows.length - 1; i >= 0; i--) if (String(rows[i].Job_ID) === String(jobId)) return rows[i];
  return null;
}

/** yyyy-mm-dd + 1 day (UTC arithmetic on the date string). */
function ApiJobs_nextDay_(iso) { return new Date(Date.parse(iso + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10); }

/** Complete performed history and concrete saved weeks for agent uniqueness checks. */
function ApiJobs_planningContext_(ss, fromDate, endDate, fmt) {
  var firstWeek = Rules.weekOf(fromDate), lastWeek = Rules.weekOf(endDate);
  var setSheet = ss.getSheetByName('Sets'), weekSheet = ss.getSheetByName('WeekPlan');
  if (!setSheet || !weekSheet) throw new Error('Trainingshistorie oder Wochenplan fehlt.');
  var sets = ApiJobs_readTable_(setSheet, typeof API_SETS_WINDOW_ROWS === 'number' ? API_SETS_WINDOW_ROWS : 800).rows;
  var aliasesSheet = ss.getSheetByName('ExerciseAlias');
  var aliases = {};
  if (aliasesSheet) ApiJobs_readTable_(aliasesSheet, 2000).rows.forEach(function (r) { aliases[String(r.Alias_Norm || '').trim().toLowerCase().replace(/\s+/g, ' ')] = String(r.Exercise_ID || ''); });
  var superseded = {}, dates = {};
  sets.forEach(function (r) { if (r.Supersedes_ID) superseded[String(r.Supersedes_ID)] = true; });
  sets.forEach(function (r) {
    if (superseded[String(r.Set_ID)] || String(r.Role || '').toLowerCase() === 'warmup' || ['skipped', 'deleted'].indexOf(String(r.Status || '').toLowerCase()) >= 0) return;
    var date; try { date = Rules.isoDateCell(r.Date, fmt); } catch (e) { throw new Error('Trainingshistorie enthält ein unlesbares Datum.'); }
    var week = Rules.weekOf(date);
    if (week < firstWeek || week > lastWeek) return;
    var id = String(r.Exercise_ID || '') || aliases[String(r.Exercise_Typed || '').trim().toLowerCase().replace(/\s+/g, ' ')];
    if (!id) return; // an unmapped typed exercise cannot collide with a catalogue ID
    var values = dates[id] = dates[id] || [];
    if (values.indexOf(date) < 0) values.push(date);
  });
  var weeks = {};
  ApiJobs_readTable_(weekSheet, 60).rows.forEach(function (r) {
    var week; try { week = Rules.isoDateCell(r.Week_Start, fmt); } catch (e) { return; }
    if (week < firstWeek || week > lastWeek) return;
    try { var payload = JSON.parse(String(r.Plan_Json || '')); weeks[week] = payload && payload.planWeek; } catch (e) { weeks[week] = null; }
  });
  var days = [];
  Object.keys(weeks).forEach(function (week) {
    var plan = weeks[week];
    if (!plan || plan.ok !== true || !Array.isArray(plan.days) || plan.days.some(function (d) { return !Array.isArray(d.exercises); })) return; // pre-catalogue row: ignored like a missing week
    days = days.concat(plan.days);
  });
  return { frozenWeek: { days: days }, weekExerciseDates: dates };
}

/**
 * Raw table rows for AgentsCore.assembleDailyInput / assembleHorizonInput (reads only; same inputs as api_planDay / the volume cross check).
 * p: {date, sessionType?, gymId?, readiness?, timeBudgetMin?, deload?, findings?:[{rule,fix}]}. objs/opt are returned for the deload loader.
 */
function ApiJobs_loadRaw_(ss, p, horizon) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.date))) throw new Error('params.date must be yyyy-mm-dd');
  var tz = ss.getSpreadsheetTimeZone();
  var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? Api_readTail_(sh, n) : { header: [], rows: [] }; };
  var objs = function (t) { return t.header.length ? Rules.tableObjects(t) : []; };
  var ruleParams = Api_params_(opt('RuleParams', 500));
  var tables = { Sets: opt('Sets', API_SETS_WINDOW_ROWS), ExerciseAlias: opt('ExerciseAlias', 2000), ExerciseMuscle: opt('ExerciseMuscle', 3000), RuleParams: opt('RuleParams', 500) };
  var vi = Rules.buildVolumeInput(tables, { formatDate: fmt });
  var coreGroups = ApiScreens_muscleGroups_(ss).filter(function (g) { return g.Core === true || String(g.Core).toUpperCase() === 'TRUE'; }).map(function (g) { return g.Muscle; });
  var vparams = {};
  Object.keys(vi.params).forEach(function (k) { vparams[k] = vi.params[k]; });
  vparams.core_groups = coreGroups;
  var weekVolume = Rules.volumeWeek({ rows: vi.rows, aliasMap: vi.aliasMap, exerciseMap: vi.exerciseMap, weekStart: Rules.weekOf(p.date) }, vparams).byGroup;
  var cycle = {};
  var ct = opt('Cycle', 200);
  var ki = ct.header.indexOf('Key'), vi2 = ct.header.indexOf('Value');
  if (ki >= 0 && vi2 >= 0) ct.rows.forEach(function (r) { cycle[String(r[ki])] = r[vi2]; });
  var gate = AgentsCore.parseGate(cycle.Gate_State); // fails CLOSED: a missing/garbled Gate_State is mode 'unknown' and blocks the planner (D7)
  var day = OutlookCore.applyToDays([], ApiJobs_outlookRows_(ss)).days.filter(function (d) { return horizon ? d.date > p.date : d.date === p.date; })[0];
  var dayCtx = PlanRevisionCore.dayContext(day || null, horizon ? {} : (p.dayOverride || {})); // B5: a revision's explicit p.dayOverride (gym/budget) wins over the outlook row; a horizon always plans from the outlook
  if (!dayCtx.ok) throw new Error(dayCtx.err);
  var pin = ApiPlan_readPlanInputs_(ss, fmt, ['exercises', 'exerciseMuscle', 'gyms']);
  var gym = null;
  pin.gyms.forEach(function (g) { if (String(g.Gym_ID) === dayCtx.gymId) gym = g; });
  if (!gym) throw new Error('Gym im Ausblick ist unbekannt.');
  var endDate = horizon ? new Date(Date.parse(p.date + 'T00:00:00Z') + 14 * 86400000).toISOString().slice(0, 10) : p.date;
  var planContext = ApiJobs_planningContext_(ss, p.date, endDate, fmt);
  var findings = (Array.isArray(p.findings) ? p.findings : []).slice(0, 8).map(function (f) { return { rule: String(f.rule || '').slice(0, 40), fix: String(f.fix || '').slice(0, 600) }; }); // D164: 600 — a prompt adjust carries the current draft as one finding
  var pack = (typeof REPORT_DATA !== 'undefined' && REPORT_DATA && Array.isArray(REPORT_DATA.candidates)) ? REPORT_DATA : null; // D184: shipped evidence pack (report_data.gs); absent bundle copy = no candidates, planner runs unchanged
  return {
    raw: {
      date: p.date, params: ruleParams, prefs: objs(opt('Preferences', 200)), exercises: pin.exercises, muscles: pin.exerciseMuscle,
      gym: gym, gymId: dayCtx.gymId, sessionType: '' /* B5: the unit type is derived, never a planning input */, frozenWeek: planContext.frozenWeek, weekExerciseDates: planContext.weekExerciseDates, weekVolume: weekVolume, coreGroups: coreGroups, readiness: p.readiness,
      timeBudgetMin: dayCtx.minutes, gate: gate, deload: p.deload === true, revisionFindings: findings,
      evidenceCandidates: pack ? pack.candidates : [], evidencePack: pack
    },
    objs: objs, opt: opt
  };
}

/** D184: the shipped evidence pack (REPORT_DATA global of report_data.gs) for the proposal retry path, where no planner input is loaded. Null when the bundle copy is missing. */
function ApiJobs_loadEvidencePack_() {
  return (typeof REPORT_DATA !== 'undefined' && REPORT_DATA && Array.isArray(REPORT_DATA.candidates)) ? REPORT_DATA : null;
}

/** Applies the same central learning gate to job and LLM-revision inputs. */
function ApiJobs_learningRaw_(ss, raw, date) {
  if (typeof ApiLearning_runtime_ !== 'function') return raw;
  var applied = ApiLearning_runtime_(ss, raw, raw.params || {}, date);
  var out = applied.input || raw;
  out.params = applied.params || raw.params || {};
  out.learningContext = applied.context || null;
  return out;
}

/** Explicit outlook rows, normalized for every job path. */
function ApiJobs_outlookRows_(ss) {
  var sh = ss.getSheetByName('OutlookDays');
  if (!sh) return [];
  var rows = ApiJobs_readTable_(sh, API_OUTLOOK_READ_ROWS).rows;
  var fmt = function (d) { return Utilities.formatDate(d, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd'); };
  rows.forEach(function (row) { try { row.Date = Rules.isoDateCell(row.Date, fmt); } catch (e) { row.Date = ''; } });
  return rows;
}

/** AgentsCore input for daily_plan / horizon_update (the job type decides the scope). */
function ApiJobs_loadInput_(ss, p, type) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(p.date))) ApiWeekPlan_ensureOrThrow_(ss, p.date, type === 'horizon_update' ? ApiWeekPlan_addDays_(p.date, 14) : p.date); // B4: every needed week exists before the stored plan is read
  var r = ApiJobs_loadRaw_(ss, p, type === 'horizon_update');
  if (type === 'horizon_update') {
    var days = ReviewCore.horizonDays(ApiJobs_nextDay_(p.date), 14, ApiJobs_outlookRows_(ss));
    if (!days.length || days.some(function (day) { return !r.raw.frozenWeek.days.some(function (planned) { return planned.date === day.date && planned.gymId === day.gymId && Number(planned.minutes) === day.minutes; }); })) throw new Error('Konkreter Wochenplan für den Ausblick fehlt oder ist veraltet.');
    r.raw.days = days;
    return AgentsCore.assembleHorizonInput(ApiJobs_learningRaw_(ss, r.raw, p.date));
  }
  if (!r.raw.frozenWeek.days.some(function (planned) { return planned.date === p.date && planned.gymId === r.raw.gymId && Number(planned.minutes) === r.raw.timeBudgetMin; })) throw new Error('Konkreter Wochenplan für den Ausblick fehlt oder ist veraltet.');
  if (p.revisionOf) { // D164 prompt adjust: the planner gets the draft it revises as an explicit finding (otherwise it re-plans from the horizon)
    var src = null;
    try { src = ApiJobs_getProposal_(ss, String(p.revisionOf)); } catch (e) { src = null; }
    var srcPl = null; try { srcPl = src ? JSON.parse(String(src.Payload_Json || '{}')) : null; } catch (e) { srcPl = null; }
    var sp = srcPl && srcPl.plan && Array.isArray(srcPl.plan.sessions) ? srcPl.plan : srcPl;
    var sess = sp && Array.isArray(sp.sessions) ? sp.sessions[0] : null;
    if (sess && Array.isArray(sess.rows) && sess.rows.length) {
      var draft = sess.rows.slice(0, 14).map(function (r) { return String(r.sets || '?') + 'x ' + String(r.exercise_id || '?') + (r.reps ? ' ' + String(r.reps) + ' Wdh.' : ''); }).join('; ');
      r.raw.revisionFindings = (r.raw.revisionFindings || []).concat([{ rule: 'Aktueller-Entwurf', fix: ('Beibehalten, soweit die Anweisung nichts anderes verlangt: ' + draft).slice(0, 600) }]);
    }
  }
  return AgentsCore.assembleDailyInput(ApiJobs_learningRaw_(ss, r.raw, p.date));
}

/**
 * Deload uses the next explicit outlook days and their persisted concrete WeekPlan exercises.
 */
function ApiJobs_loadDeloadInput_(ss, p) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(p.date))) ApiWeekPlan_ensureOrThrow_(ss, p.date, ApiWeekPlan_addDays_(p.date, 7)); // B4: the next 5 split days may reach into the following week
  var r = ApiJobs_loadRaw_(ss, p, true);
  var days = ReviewCore.horizonDays(ApiJobs_nextDay_(p.date), 7, ApiJobs_outlookRows_(ss)).slice(0, 5);
  var inp = AgentsCore.assembleHorizonInput(Object.assign({}, r.raw, { days: days }));
  var sh = ss.getSheetByName('WeekPlan');
  if (!sh) throw new Error('Gespeicherter Wochenplan fehlt.');
  var weeks = {};
  ApiJobs_readTable_(sh, 400).rows.forEach(function (row) {
    var date; try { date = Rules.isoDateCell(row.Week_Start, function (d) { return Utilities.formatDate(d, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd'); }); } catch (e) { return; }
    try { var payload = JSON.parse(String(row.Plan_Json || '')); if (payload && payload.planWeek && Array.isArray(payload.planWeek.days)) weeks[date] = payload.planWeek.days; } catch (e) { /* refuse missing plan below */ }
  });
  var setRows = ApiScale_apply_(ss, r.objs(r.opt('Sets', API_SETS_WINDOW_ROWS)));
  days.forEach(function (day) {
    var planned = (weeks[Rules.weekOf(day.date)] || []).filter(function (d) { return d.date === day.date; })[0];
    if (!day.gymId || !day.minutes || !planned || !Array.isArray(planned.exercises) || planned.gymId !== day.gymId || Number(planned.minutes) !== day.minutes) throw new Error('Konkreter Wochenplan oder Ausblick für ' + day.date + ' fehlt oder ist veraltet.');
    day.rows = planned.exercises.map(function (e) { return { exercise_id: e.exerciseId, sets: e.sets, reps: e.reps }; });
    day.lastLoads = ReviewCore.pickLastLoads({ day: day.rows }, inp.exerciseMap, setRows, day.gymId, Rules.lastLoad);
  });
  return { days: days, rowsByType: {}, lastLoads: {}, exerciseMap: inp.exerciseMap, params: r.raw.params, gate: r.raw.gate };
}

/**
 * Input of the weekly review (AG-04): code tables for the Fri-Thu week (params.weekStart, else the week of params.date, else last week): week volume, e1RM per anchor
 * exercise/gym/week (Rules.e1rm over Sets), BodyMetrics rows, Readiness codes -> deload signals. UNVERIFIED in Apps Script (user check): the Sets column names
 * Weight_Kg/Reps/RIR/Role/Status and the BodyMetrics/Readiness tail reads.
 */
function ApiJobs_loadWeeklyInput_(ss, p) {
  var lastWeek = Utilities.formatDate(new Date(Date.now() - 7 * 86400000), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  var weekStart = p.weekStart ? String(p.weekStart) : ReviewCore.weekStartOf(String(p.date || lastWeek));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) throw new Error('weekStart must be yyyy-mm-dd');
  var r = ApiJobs_loadRaw_(ss, { date: weekStart });
  var w = ReviewCore.buildWeeklyTables({
    weekStart: weekStart, sets: ApiScale_apply_(ss, r.objs(r.opt('Sets', API_SETS_WINDOW_ROWS))), exercises: r.raw.exercises, body: r.objs(r.opt('BodyMetrics', 200)),
    readiness: r.objs(r.opt('Readiness', 300)), e1rmFn: Rules.e1rm, params: r.raw.params, volume: r.raw.weekVolume
  });
  var weekEnd = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
  // E-10: future outlook days (incl. free-text note) are context for the weekly review, not an instruction (the prompt marks the data block as information)
  var outDays = [];
  try {
    outDays = ApiJobs_readTable_(Api_sheet_(ss, 'OutlookDays'), 800).rows.map(function (row) {
      return { date: String(row.Date || '').slice(0, 10), training: String(row.Training || ''), gym: String(row.Gym_ID || ''), minutes: row.Time_Budget_Min, type: String(row.Session_Type_Override || ''), note: String(row.Note || '') };
    }).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d.date) && d.date >= weekStart; }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }).slice(0, 14);
  } catch (e) { outDays = []; }
  return { weekStart: weekStart, weekEnd: weekEnd, tables: w.tables, signals: w.signals, missing: w.missing, ctx: { outlook_days: outDays }, gate: r.raw.gate };
}

/** The io object of AgentsCore.tick / the env of AgentsCore.executeJob, wired to the sheet. */
function ApiJobs_io_(ss) {
  var env = {
    loadInput: function (params, type) { return ApiJobs_loadInput_(ss, params, type); },
    loadDeloadInput: function (params) { return ApiJobs_loadDeloadInput_(ss, params); },
    loadWeeklyInput: function (params) { return ApiJobs_loadWeeklyInput_(ss, params); },
    llmCall: ApiLlm_call_,   // takes the script lock for its usage rows: tick() calls run() outside any lock
    rules: { validatePlan: Rules.validatePlan, estimateMinutes: Rules.estimateMinutes, deloadSets: Rules.deloadSets, checkDeload: Rules.checkDeload },
    findProposalByJob: function (jobId) { return ApiJobs_findProposalByJob_(ss, jobId); },
    loadExerciseMap: function () { // D149: alias proposals on the retry path (the main path uses input.exerciseMap)
      var ex = ApiJobs_readTable_(Api_sheet_(ss, 'Exercises'), 3000).rows;
      var mu = ApiJobs_readTable_(Api_sheet_(ss, 'ExerciseMuscle'), 3000).rows;
      return AgentsCore.buildExerciseMap(ex, mu);
    },
    cellMax: API_JOBS_CELL_MAX,
    shot: ApiShot_env_(), // MIG-44 screenshot_extract: Drive I/O (Api_shot.gs)
    appendProposal: function (row) { return ApiJobs_appendProposalOnce_(ss, row, API_JOBS_BACKGROUND_LOCK_WAIT_MS); },
    getProposal: function (id) { return ApiJobs_getProposal_(ss, id); },
    updateProposal: function (id, patch) { return ApiJobs_updateProposal_(ss, id, patch, API_JOBS_BACKGROUND_LOCK_WAIT_MS); },
    enqueueJob: function (type, params, opId, maxAttempts) { // chained jobs (plan_review, revision re-plan, research slices): own short lock, idempotent by opId; a failed enqueue throws so the caller leaves the state 'queued'
      var res = ApiJobs_enqueue_(type, params, opId, false, maxAttempts, API_JOBS_BACKGROUND_LOCK_WAIT_MS);
      if (!res.ok) throw new Error('enqueue failed: ' + String(res.code || res.msg));
      return res;
    },
    nowIso: function () { return new Date().toISOString(); },
    todayIso: function () { return ApiJobs_todayIso_(); },
    healthSyncRun: function (job, request) { return ApiDriveImport_runExclusive_(request); },
    loadPostReviewInput: function (params) { return ApiJobs_loadPostReviewInput_(ss, params); }, // E-7
    learningReview: function (job) { return ApiLearning_runJob_(ss, job); },
    catalogSync: function (job) { return ApiCat_runJob_(ss, job); }, // P5 (Api_model_catalog.gs)
    listPendingReviewFindings: function () {
      return ApiJobs_readTable_(Api_sheet_(ss, 'Proposals'), API_JOBS_PROPOSAL_WINDOW_ROWS).rows.filter(function (r) {
        return String(r.Kind) === 'review_finding' && (String(r.Status) === 'pending' || String(r.Status) === 'deferred');
      });
    }, // E-7 dedupe
    listPendingProposals: function () { // D184: dedupe source for report-candidate proposals (any kind carrying payload.candidateId)
      return ApiJobs_readTable_(Api_sheet_(ss, 'Proposals'), API_JOBS_PROPOSAL_WINDOW_ROWS).rows.filter(function (r) {
        return String(r.Status) === 'pending' || String(r.Status) === 'deferred';
      });
    },
    loadEvidencePack: function () { return ApiJobs_loadEvidencePack_(); }, // D184
    research: ApiResearch_env_(ss) // MIG-42 (Api_research.gs)
  };
  return {
    lock: function (fn) { return ApiJobs_withLock_(fn, API_JOBS_BACKGROUND_LOCK_WAIT_MS); },
    readJobs: function () { return ApiJobs_readJobs_(ss); },
    readJob: function (id) { var j = ApiJobs_readJobs_(ss).filter(function (x) { return String(x.Job_ID) === String(id); }); return j.length ? j[0] : null; },
    writeJob: function (row) { ApiJobs_writeJob_(ss, row); },
    nowMs: function () { return Date.now(); },
    run: function (job) { return AgentsCore.executeJob(job, env); },
    onExhausted: function (job) { ResearchCore.exhaustedFollowUp(job, env.enqueueJob); } // time-limit kill on the last attempt: the report must still be queued
  };
}

/** One worker tick (D148 chaining): claims, runs and finishes up to API_JOBS_TICK_MAX_JOBS queued jobs while API_JOBS_TICK_BUDGET_MS lasts (see the locking contract above). Also called right after an enqueue (05 FN-10 processNextJob_). */
function ApiJobs_processNext_() {
  var ss = Api_ss_();
  var res = AgentsCore.tick(ApiJobs_io_(ss), { maxJobs: API_JOBS_TICK_MAX_JOBS, budgetMs: API_JOBS_TICK_BUDGET_MS });
  var results = res.results && res.results.length ? res.results : [{ jobId: res.jobId, outcome: res.outcome }];
  results.forEach(function (r) {
    if (r.ran || r.outcome === 'exhausted') {
      var failedJob = r.outcome === 'failed' || r.outcome === 'exhausted'; // error-only sheet log: a failed job is an ERROR row with its type and Error text (metadata only, no prompt/answer text)
      var jrow = null;
      if (failedJob && r.jobId) { try { jrow = ApiJobs_readJobs_(ss).filter(function (x) { return String(x.Job_ID) === String(r.jobId); })[0] || null; } catch (e) { jrow = null; } }
      var expectedFail = jrow && /^(BUDGET|NOT_CONFIGURED|NO_ROUTE|GATE_BLOCKED|DECISION_PENDING)\b/.test(String(jrow.Error || '')); // expected permanent codes stay WARN (same split as Api_llm.gs), so an exhausted budget does not write one ERROR row per job
      Api_log_(r.outcome === 'done' ? 'INFO' : failedJob && !expectedFail ? 'ERROR' : 'WARN', 'jobs_tick', 'job ' + (r.jobId || '') + ' -> ' + r.outcome + (jrow ? ' (' + String(jrow.Type) + '): ' + String(jrow.Error || '').slice(0, 200) : ''), { jobId: r.jobId || '', outcome: r.outcome });
    }
    if (r.outcome === 'done' && r.jobId) { // E-7 D141: actively notify after a finished post_review
      var j = ApiJobs_readJobs_(ss).filter(function (x) { return String(x.Job_ID) === String(r.jobId); })[0];
      if (j && String(j.Type) === 'post_review') ApiJobs_notifyPostReview_(ss, String(r.jobId));
    }
  });
  return res;
}

/** Today as yyyy-mm-dd in the spreadsheet's time zone. */
function ApiJobs_todayIso_() { return Api_todayIso_(Api_ss_()); }

/**
 * FL-08, server side: called by api_batchWrite AFTER it released the script lock (ApiJobs_enqueueMany_ takes it again). One daily_plan job per finished session,
 * key ReviewCore.fl08Key (idempotent). NO retryFailed here: a replayed finish must never re-create a failed (possibly paid) job; the user asks again via api_enqueueJob.
 * Date: from the batch's session_start ops (knownDates), else the Sessions row; a plan day already in the past (late replay/backfill) is skipped.
 * Never throws: the finish is already stored. @param {string[]} sessionIds @param {Record<string,string>=} knownDates
 */
function ApiJobs_afterFinish_(sessionIds, knownDates) {
  try {
    if (!sessionIds || !sessionIds.length) return;
    var dates = knownDates || {};
    var t = null;
    var today = ApiJobs_todayIso_();
    var ss = Api_ss_();
    var configValues = ApiJobs_configValues_(ss, ['post_review_enabled', 'learning_mode']);
    var reviewEnabled = Api_isTrue_(configValues.post_review_enabled); // P3-1: no more uppercase drift; Api_isTrue_ accepts every sheet spelling
    var learningMode = String(configValues.learning_mode || '').toLowerCase(), learningSessions = null;
    var requests = [], requestMeta = [];
    sessionIds.forEach(function (id) {
      var date = dates[id] || '';
      if (!date) {
        if (!t) t = Api_readTail_(Api_sheet_(Api_ss_(), 'Sessions'), 200);
        var ii = t.header.indexOf('Session_ID'), di = t.header.indexOf('Date');
        for (var i = t.rows.length - 1; ii >= 0 && di >= 0 && i >= 0; i--) if (String(t.rows[i][ii]) === id) { var v = t.rows[i][di]; date = v instanceof Date ? Utilities.formatDate(v, Api_ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd') : String(v); break; }
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { Api_log_('WARN', 'fl08', 'session date not found, no plan job', { sessionId: id }); return; }
      var chk = ReviewCore.sanitizeEnqueue('daily_plan', { afterDate: date }, ApiJobs_outlookRows_(Api_ss_()));
      var key = ReviewCore.fl08Key(id);
      if (chk.ok && key && chk.params.date >= today) {
        requests.push({ type: chk.type, params: chk.params, opId: key, retryFailed: false });
        requestMeta.push({ fn: 'fl08', sessionId: id });
      } else Api_log_('WARN', 'fl08', 'kein zukünftiger bestätigter Trainingstag, kein Planjob', { sessionId: id });
      // E-7 (D133): one post_review job per finished session, idempotent by postrev-<sessionId>, only when enabled
      if (reviewEnabled) {
        var prKey = ReviewCore.postReviewKey(id);
        if (prKey) {
          requests.push({ type: 'post_review', params: { sessionId: id }, opId: prKey, retryFailed: false });
          requestMeta.push({ fn: 'post_review', sessionId: id });
        }
      }
      if ((learningMode === 'shadow' || learningMode === 'active') && typeof ApiLearning_enqueueReview_ === 'function') {
        if (!learningSessions) learningSessions = ApiJobs_readTable_(Api_sheet_(ss, 'Sessions'), API_SESSIONS_WINDOW_ROWS).rows;
        var learningRow = null;
        learningSessions.forEach(function (row) { if (String(row.Session_ID) === String(id)) learningRow = row; });
        var learningRev = learningRow ? Number(learningRow.Rev) || 1 : 1;
        requests.push({ type: 'learning_review', params: { sessionId: id }, opId: 'learning-session-' + id + '-' + learningRev, retryFailed: false });
        requestMeta.push({ fn: 'learning_review', sessionId: id });
      }
    });
    var logEnqueueError = function (meta, code) {
      var context = { sessionId: meta.sessionId };
      if (meta.fn === 'learning_review') Api_log_('WARN', meta.fn, 'enqueue after finish failed ' + code, context);
      else Api_log_('WARN', meta.fn, 'enqueue failed ' + code, context);
    };
    if (requests.length) {
      var enqueued = ApiJobs_enqueueMany_(requests, API_JOBS_BACKGROUND_LOCK_WAIT_MS);
      if (enqueued.busy) requestMeta.forEach(function (meta) { logEnqueueError(meta, 'LOCK_BUSY'); });
      else {
        enqueued.results.forEach(function (res, i) {
          if (!res.ok) logEnqueueError(requestMeta[i], res.code);
        });
      }
    }
  } catch (e) { Api_log_('ERROR', 'fl08', 'afterFinish failed: ' + String(e).slice(0, 120), {}); }
}

/** Config value by key (P3-1: delegates to the ONE Config parser, Api_config.gs; missing -> '', NO case folding). @param {any} ss @param {string} key @returns {string} */
function ApiJobs_configValue_(ss, key) {
  return ApiConfig_str_(ApiConfig_read_(ss), key);
}

/** One Config read for several keys (P3-1: Api_config.gs, no case folding; missing keys -> ''). @param {any} ss @param {string[]} keys @returns {Record<string,string>} */
function ApiJobs_configValues_(ss, keys) {
  var m = ApiConfig_read_(ss), out = {};
  keys.forEach(function (key) { out[key] = ApiConfig_str_(m, key); });
  return out;
}

/**
 * E-7 input for the post_review job: the session row, its Sets, the plan items of the same date+type, RuleParams,
 * safety keywords (Config safety_keywords, safetyGate object or legacy array, flattened by ReviewFactsCore.keywordList) and the week volume vs corridor. Read-only.
 * @param {any} ss @param {{sessionId:string}} p @returns {{session:any, sets:any[], planItems:any[], params:Record<string,any>, safetyKeywords:string[], weekVolume:{total:number,min:number,max:number}|null}}
 */
function ApiJobs_loadPostReviewInput_(ss, p) {
  var sessionId = String(p.sessionId || '');
  var fmt = function (d) { return Utilities.formatDate(d, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd'); };
  var objs = function (t) { return t.header.length ? Rules.tableObjects(t) : []; };
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? Api_readTail_(sh, n) : { header: [], rows: [] }; };
  var sess = objs(opt('Sessions', API_SESSIONS_WINDOW_ROWS));
  var session = null;
  sess.forEach(function (r) { if (String(r.Session_ID) === sessionId) session = r; });
  if (!session) throw new Error('Session nicht gefunden: ' + sessionId);
  var date = '';
  try { date = Rules.isoDateCell(session.Date, fmt); } catch (e) { throw new Error('Session-Datum unlesbar.'); }
  var setsTable = opt('Sets', API_SETS_WINDOW_ROWS);
  var sets = objs(setsTable).filter(function (r) { return String(r.Session_ID) === sessionId; });
  var planSnapshot = null;
  if (session.Plan_Snapshot_Json) {
    try { planSnapshot = JSON.parse(String(session.Plan_Snapshot_Json)); } catch (e) { throw new Error('Session-Plan-Snapshot unlesbar.'); }
    if (!planSnapshot || !Array.isArray(planSnapshot.exercises)) throw new Error('Session-Plan-Snapshot ungültig.');
  }
  // plan tabs only via ApiPlan_readPlanInputs_ (guard test in server_plan_test.js)
  var planItems = planSnapshot ? [] : ApiPlan_readPlanInputs_(ss, fmt, ['templates']).templates.filter(function (r) {
    try { return Rules.isoDateCell(r.Date, fmt) === date && String(r.Session_Type) === String(session.Session_Type); } catch (e) { return false; }
  });
  var paramsTable = opt('RuleParams', 500);
  var params = Api_params_(paramsTable);
  var kwRaw = ApiJobs_configValue_(ss, 'safety_keywords');
  /** @type {string[]} */ var safetyKeywords = [];
  if (kwRaw) { try { safetyKeywords = ReviewFactsCore.keywordList(JSON.parse(kwRaw.toLowerCase())); } catch (e) { Api_log_('WARN', 'post_review', 'Config safety_keywords ist kein gültiges JSON; Review ohne Schmerz-Keywords', {}); } } // D194/H2: the Config value is the safetyGate OBJECT, not an array
  // week volume vs corridor (Fr-Do week of the session); real ExerciseAlias/ExerciseMuscle tabs so sets map to muscle groups (empty maps counted every week as 0)
  var weekStart = Rules.weekOf(date);
  var vi = Rules.buildVolumeInput({ Sets: setsTable, ExerciseAlias: opt('ExerciseAlias', 2000), ExerciseMuscle: opt('ExerciseMuscle', 3000), RuleParams: paramsTable }, { formatDate: fmt });
  var weekRows = [];
  vi.rows.forEach(function (r) { if (Rules.weekOf(r.Date) === weekStart) weekRows.push(Object.assign({}, r, { Session_Type: '' })); });
  var wv = Rules.volumeWeek({ rows: weekRows, aliasMap: vi.aliasMap, exerciseMap: vi.exerciseMap, weekStart: weekStart }, vi.params);
  var total = 0; Object.keys(wv.byGroup || {}).forEach(function (g) { total += Number(wv.byGroup[g]) || 0; });
  return {
    session: session, sets: sets, planItems: planItems, planSnapshot: planSnapshot, params: params, safetyKeywords: safetyKeywords,
    weekVolume: { total: total, min: Number(params['corridor.ok.min']) || 0, max: Number(params['corridor.ok.max']) || 0 }
  };
}

/**
 * E-7 D141: after a post_review job finishes, actively notify — in-app via the report/review_finding proposals (inbox) plus,
 * when Config post_review_notify includes mail, one German MailApp mail to the script owner (needs the script.send_mail scope).
 * Never throws; quota 100/day is ample for one mail per session. @param {any} ss @param {string} jobId
 */
/**
 * LlmUsage rows of one job (Job_ID or Op_ID match), newest first, capped — client job feedback (model/cost/latency/status).
 * Never throws. @param {any} ss @param {string} jobId @returns {any[]}
 */
function ApiJobs_llmForJob_(ss, jobId) {
  try {
    var t = Api_readTail_(Api_sheet_(ss, 'LlmUsage'), API_LLM_USAGE_WINDOW_ROWS);
    var h = t.header, ji = h.indexOf('Job_ID'), oi = h.indexOf('Op_ID');
    if (ji < 0 && oi < 0) return [];
    var col = function (r, name) { var i = h.indexOf(name); return i < 0 ? '' : r[i]; };
    var out = [];
    for (var i = t.rows.length - 1; i >= 0 && out.length < 8; i--) {
      var r = t.rows[i];
      if (String(r[ji]) === jobId || String(r[oi]) === jobId) out.push({
        task: String(col(r, 'Task_Key') || ''), model: String(col(r, 'Model') || ''),
        costEur: Number(col(r, 'Cost_EUR')) || 0, latencyMs: Number(col(r, 'Latency_ms')) || 0,
        status: String(col(r, 'Status') || ''), fallback: /^(true|TRUE|1)$/.test(String(col(r, 'Fallback_Used') || ''))
      });
    }
    return out;
  } catch (e) {
    Api_log_('WARN', 'job_feedback', 'LlmUsage für Job nicht lesbar: ' + String(e).slice(0, 120), { jobId: jobId });
    return [];
  }
}

function ApiJobs_notifyPostReview_(ss, jobId) {
  try {
    var notify = ApiJobs_configValue_(ss, 'post_review_notify');
    if (String(notify).toLowerCase().indexOf('mail') < 0) return; // 'banner+mail' — P3-1: case-insensitive here, the parser no longer uppercases
    var owner = PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL');
    if (!owner) { Api_log_('WARN', 'post_review', 'notify: OWNER_EMAIL fehlt, keine Mail', { jobId: jobId }); return; }
    var job = ApiJobs_readJobs_(ss).filter(function (j) { return String(j.Job_ID) === jobId; })[0];
    if (!job) return;
    var props = ApiJobs_readTable_(Api_sheet_(ss, 'Proposals'), API_JOBS_PROPOSAL_WINDOW_ROWS).rows.filter(function (r) { return String(r.Job_ID) === jobId; });
    var lines = props.map(function (r) { return String(r.Summary_DE || r.Kind); });
    var body = 'Nach-Einheit-Review fuer Job ' + jobId + ' (Params: ' + String(job.Params_Json || '') + '):\n' +
      (lines.length ? lines.join('\n') : 'Keine Auffälligkeiten.');
    MailApp.sendEmail(owner, 'Trainingscoach: Auswertung ' + String(job.Params_Json || jobId), body);
    Api_log_('INFO', 'post_review', 'notify mail sent', { jobId: jobId, findings: lines.length });
  } catch (e) {
    Api_log_('WARN', 'post_review', 'notify failed: ' + String(e).slice(0, 120), { jobId: jobId }); // mail failure must not fail the job
  }
}

// ---------- client API (FN-10; Api_guardCall_() = owner check + envelope; Jobs are NOT offline-queue ops, api_core OP_TYPES stay untouched) ----------

/** type daily_plan|horizon_update|weekly_review; params {date|afterDate, gymId?, sessionType?, readiness?, timeBudgetMin?, deload?, afterSessionId?}; opId = client idempotency key (8-64 chars). */
function api_enqueueJob(type, params, opId) {
  return Api_guardCall_(function () {
    if (String(type) === 'research_run' && params && typeof params === 'object' && !params.runId) {
      // D155 fallback: older cached clients send no runId — derive it from the opId (deterministic, idempotent per click) so the job never dies with BAD_INPUT
      params = Object.assign({}, params, { runId: String(opId || '').replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 40) });
    }
    var chk = ReviewCore.sanitizeEnqueue(type, params, ApiJobs_outlookRows_(Api_ss_()));
    if (!chk.ok) {
      Api_log_('WARN', 'enqueueJob', 'rejected enqueue: ' + String(type), { type: String(type), opId: String(opId || ''), reason: String(chk.msg || '').slice(0, 200) });
      return { err: { code: 'VALIDATION', msg: chk.msg } };
    }
    var after = params && params.afterSessionId ? String(params.afterSessionId) : '';
    if (after && !ReviewCore.fl08Key(after)) return { err: { code: 'VALIDATION', msg: 'Einheiten-ID ungültig.' } };
    var key = after ? ReviewCore.fl08Key(after) : String(opId || ''); // FL-08: one follow-up plan per finished session, however often the client retries
    if (!/^[A-Za-z0-9_.:-]{8,60}$/.test(key)) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } }; // 60 + JOB_/OP_-Präfix = max 64 Zeichen in Job_ID/Op_ID
    if (chk.type === 'horizon_update' && /^\d{4}-\d{2}-\d{2}$/.test(String(chk.params && chk.params.date))) { // B4 manual re-plan: create the needed weeks first, report the real outcome
      var weeks = ApiWeekPlan_ensure_(Api_ss_(), chk.params.date, ApiWeekPlan_addDays_(chk.params.date, chk.params.deload === true ? 7 : 14));
      if (!weeks.ok) return { err: { code: 'PLAN_FAILED', msg: weeks.weeks.filter(function (w) { return !w.ok; }).map(function (w) { return w.msg; }).join(' ') }, retryable: true };
    }
    var retryFailed = !!after || chk.params.deload === true; // deload: the user taps again after a failure (done/queued of the same day stay idempotent)
    var res = ApiJobs_enqueue_(chk.type, chk.params, key, retryFailed);
    if (!res.ok && res.code === 'VALIDATION') Api_log_('WARN', 'enqueueJob', 'rejected enqueue: ' + String(chk.type), { type: String(chk.type), opId: key, reason: String(res.msg || '').slice(0, 200) });
    if (!res.ok) return res.code === 'LOCK_BUSY' ? { err: { code: 'LOCK_BUSY' }, retryable: true } : { err: { code: res.code || 'INTERNAL', msg: res.msg } };
    return { data: { jobId: res.jobId, created: res.created, status: res.status } };
  }, 'enqueueJob');
}

/** Job state + the summary of its proposal (no params, no payload). Polled by the client. */
function api_getJob(jobId) {
  return Api_guardCall_(function () {
    var id = String(jobId || '');
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) return { err: { code: 'VALIDATION', msg: 'Job-ID ungültig.' } };
    var ss = Api_ss_();
    var rows = ApiJobs_readJobs_(ss).filter(function (j) { return String(j.Job_ID) === id; });
    if (!rows.length) return { err: { code: 'NOT_FOUND', msg: 'Job nicht gefunden (Retention).' }, quiet: true }; /* expected after retention cleanup: the client treats NOT_FOUND as done, no WARN spam */
    var view = ReviewCore.jobView(rows[0], rows[0].Type === 'screenshot_extract' ? null : ApiJobs_findProposalByJob_(ss, id));
    view.llm = ApiJobs_llmForJob_(ss, id); // job feedback: the job's LLM calls (model, cost, latency, status) from LlmUsage
    return { data: { job: ApiShot_attachResult_(view, rows[0]) } }; // screenshot_extract: + result (MIG-44)
  }, 'getJob');
}

/** MIG-43 proposal inbox (read; decisions go through api_decideProposal, Api_proposals.gs): pending/deferred proposals of the tail window with the AG-03 review (Validation_Json.review), the re-plan job state and read-only reports (Kind report). No payload, no params. */
function api_listProposals() {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    var proposals = ApiJobs_readTable_(Api_sheet_(ss, 'Proposals'), API_JOBS_PROPOSAL_WINDOW_ROWS).rows;
    var needJobs = proposals.some(function (p) { return String(p.Status) === 'pending' && String(p.Validation_Json).indexOf('revise') >= 0; }); // re-plan state only matters for a 'revise' verdict
    return { data: ReviewCore.inboxView(proposals, needJobs ? ApiJobs_readJobs_(ss) : [], ProposalCore.decisionsFor) };
  }, 'listProposals');
}

/** True when at least one queued job or expired running lease waits in the Jobs tab. */
function ApiJobs_hasPending_(ss) {
  try {
    var now = Date.now();
    return ApiJobs_readJobs_(ss).some(function (j) {
      if (String(j.Status) === 'queued') return true;
      if (String(j.Status) === 'running') {
        var lease = Date.parse(String(j.Lease_Until || ''));
        return isNaN(lease) || lease <= now;
      }
      return false;
    });
  } catch (e) {
    return false;
  }
}

/** Drain up to maxJobs queued/expired jobs synchronously on demand. */
function ApiJobs_drain_(maxJobs) {
  var cap = Math.max(1, Math.min(10, Number(maxJobs) || 5));
  var processed = 0, lastOutcome = '';
  for (var i = 0; i < cap; i++) {
    var res = ApiJobs_processNext_();
    if (!res || !res.ran) break;
    processed++;
    lastOutcome = String(res.outcome || '');
  }
  return { ran: processed > 0, processed: processed, outcome: lastOutcome };
}

/** Configured first day of the training week from Config.week_start_day (0=Sun..6=Sat; fallback 5=Fri if absent in legacy sheets). */
function ApiJobs_weekStartDow_(ss) {
  var raw = (typeof ApiConfig_read_ === 'function' && typeof ApiConfig_str_ === 'function')
    ? ApiConfig_str_(ApiConfig_read_(ss), 'week_start_day')
    : '';
  if (!raw) return 5;
  var parsed = JobsCore.parseWeekStartDay(raw);
  if (parsed === null) {
    Api_log_('WARN', 'weekplan_tick', 'Config week_start_day="' + raw + '" ungültig — Fallback fri (Freitag).', {});
    return 5;
  }
  return parsed;
}

/** On-demand worker trigger called by the app when jobs are queued; Firestore performance makes background polling unnecessary. */
function api_processJobs(maxJobs) {
  return Api_guardCall_(function () {
    var res = Number(maxJobs) > 1 ? ApiJobs_drain_(Number(maxJobs)) : ApiJobs_processNext_();
    return { data: { ran: !!res.ran, processed: res.processed !== undefined ? res.processed : (res.ran ? 1 : 0), outcome: res.outcome || '' } };
  }, 'processJobs');
}

// ---------- on-demand / app-start handlers ----------

/** On-demand job tick handler (parameterless for Apps Script trigger compatibility). Never throws without a trace. */
function jobsTick_() {
  var out = { ran: false, processed: 0, outcome: '' };
  try { out = ApiJobs_processNext_(); } catch (e) { console.error('jobsTick_: ' + String(e && e.stack ? e.stack : e)); Api_log_('ERROR', 'jobs_tick', String(e).slice(0, 200), {}); }
  Api_flushErrorLog_(); // error-only sheet log: failed jobs and tick errors of this execution
  return out;
}

// ---------- editor entries (the user runs them; the editor shows no return values, read the execution log) ----------
// P22: editor entries must be parameterless AND without a trailing underscore, otherwise the editor dropdown does not list them.

/** Installs the safety-net trigger once (idempotent: removes an existing jobsTick_ trigger first). */
function jobsInstallTrigger() {
  jobsRemoveTrigger();
  ScriptApp.newTrigger(API_JOBS_TICK_FN).timeBased().everyMinutes(API_JOBS_TICK_MINUTES).create();
  console.log('jobsInstallTrigger: ' + API_JOBS_TICK_FN + ' every ' + API_JOBS_TICK_MINUTES + ' min installed');
}

/** Removes the safety-net trigger (also cleans pre-rename 'jobsTick' triggers). Editor entry. */
function jobsRemoveTrigger() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === API_JOBS_TICK_FN || t.getHandlerFunction() === 'jobsTick') { ScriptApp.deleteTrigger(t); n++; } /* also cleans pre-rename 'jobsTick' triggers */ });
  console.log('jobsRemoveTrigger: removed ' + n);
}

// ---------- P8 week-start handler: triggered on app start on the configured 1st day of the week (Config.week_start_day) ----------

var API_JOBS_WEEKPLAN_FN = 'weekPlanTick_';
var API_JOBS_WEEKPLAN_HOUR = 4; // Legacy GAS trigger hour (runs on the script clock)

/**
 * Config-driven week-start planner runner: reads Config.week_start_day (not hard-coded).
 * When onlyOnFirstDay=true (App Start hook), exits immediately on every other day of the week.
 * @param {boolean=} onlyOnFirstDay
 */
function ApiJobs_weekPlanRun_(onlyOnFirstDay) {
  var result = { triggered: false, alreadyQueued: false, reason: '', today: '', weekStart: '', weekStartDow: 5, created: false, jobId: '' };
  try {
    var ss = Api_ss_();
    var today = ApiJobs_todayIso_();
    var startDow = ApiJobs_weekStartDow_(ss);
    result.today = today;
    result.weekStartDow = startDow;
    if (onlyOnFirstDay === true && !JobsCore.isWeekStartDay(today, startDow)) {
      result.reason = 'not_week_start';
      return result;
    }
    var job = JobsCore.weekPlanJob(today, startDow);
    result.weekStart = job.weekStart;
    if (typeof ApiWeekPlan_ensure_ === 'function' && typeof ApiWeekPlan_addDays_ === 'function') {
      var weeks = ApiWeekPlan_ensure_(ss, today, ApiWeekPlan_addDays_(today, 14)); // B4: plan the weeks of the horizon first; a failure is logged and the job still runs, so the Jobs tab shows the real error
      var staleWeeks = weeks.weeks.filter(function (w) { return w.ok && w.stale; });
      if (staleWeeks.length) Api_log_('WARN', 'weekplan_tick', 'stored plan served, deviation re-plan postponed (lock busy): ' + staleWeeks.map(function (w) { return w.weekStart; }).join(', '), { opId: job.opId });
      if (!weeks.ok) Api_log_('WARN', 'weekplan_tick', 'weeks not planned: ' + weeks.weeks.filter(function (w) { return !w.ok; }).map(function (w) { return w.weekStart + ' ' + w.code; }).join(', '), { opId: job.opId });
    }
    var enq = ApiJobs_enqueue_(job.type, job.params, job.opId, true /* retryFailed: a failed week-start job must not block this week for good; done/queued stay idempotent */, undefined, API_JOBS_BACKGROUND_LOCK_WAIT_MS);
    if (!enq.ok) {
      Api_log_('WARN', 'weekplan_tick', 'enqueue failed: ' + String(enq.code || enq.msg || '').slice(0, 120), { opId: job.opId });
      result.reason = String(enq.code || 'enqueue_failed');
      return result;
    }
    result.triggered = true;
    result.created = !!enq.created;
    result.alreadyQueued = enq.created === false;
    result.jobId = String(enq.jobId || '');
    ApiJobs_processNext_();
  } catch (e) {
    console.error('weekPlanTick_: ' + String(e && e.stack ? e.stack : e));
    Api_log_('ERROR', 'weekplan_tick', String(e).slice(0, 200), {});
    result.reason = String(e && e.message ? e.message : e).slice(0, 120);
  }
  Api_flushErrorLog_();
  return result;
}

/**
 * Legacy Apps Script trigger handler (trigger hour runs on the script clock; parameterless for GAS compatibility).
 * Delegates to ApiJobs_weekPlanRun_(false), reading Config.week_start_day.
 */
function weekPlanTick_() {
  return ApiJobs_weekPlanRun_(false);
}

/** Installs the Friday week-planning trigger once (idempotent). Editor entry. */
function weekPlanInstallTrigger() {
  weekPlanRemoveTrigger();
  ScriptApp.newTrigger(API_JOBS_WEEKPLAN_FN).timeBased().onWeekDay(ScriptApp.WeekDay.FRIDAY).atHour(API_JOBS_WEEKPLAN_HOUR).create();
  console.log('weekPlanInstallTrigger: ' + API_JOBS_WEEKPLAN_FN + ' every Friday at ' + API_JOBS_WEEKPLAN_HOUR + ':00 installed');
}

/** Removes the Friday week-planning trigger. Editor entry. */
function weekPlanRemoveTrigger() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === API_JOBS_WEEKPLAN_FN) { ScriptApp.deleteTrigger(t); n++; } });
  console.log('weekPlanRemoveTrigger: removed ' + n);
}

/** Runs the week-planning job for today once (same idempotent opId as the trigger). Editor entry. */
function weekPlanRunNow() { weekPlanTick_(); console.log('weekPlanRunNow: done, see the Jobs tab and the proposal inbox'); }

/** Jobs queue summary (counts per status, newest 5 rows without params). Editor entry. */
function jobsStatusLog() {
  var rows = ApiJobs_readJobs_(Api_ss_());
  var by = {};
  rows.forEach(function (r) { by[r.Status] = (by[r.Status] || 0) + 1; });
  console.log(JSON.stringify({ window: rows.length, byStatus: by, triggers: ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === API_JOBS_TICK_FN || t.getHandlerFunction() === 'jobsTick'; }).length }));
  rows.slice(-5).forEach(function (r) { console.log(JSON.stringify({ id: r.Job_ID, type: r.Type, status: r.Status, attempts: r.Attempts, err: r.Error, ref: r.Result_Ref })); });
}

/** Enqueues ONE daily_plan job for today (unique Op_ID per run, so every run is a new job and a new proposal), runs one tick (a real planner call, a few cents) and logs the result. */
function jobsDailyPlanLog() {
  var today = ApiJobs_todayIso_();
  var enq = ApiJobs_enqueue_('daily_plan', { date: today }, 'jobs-log-daily-' + Date.now(), false, undefined, API_JOBS_BACKGROUND_LOCK_WAIT_MS);
  console.log('enqueue: ' + JSON.stringify(enq));
  if (!enq.ok) return;
  var res = ApiJobs_processNext_();
  console.log('tick: ' + JSON.stringify(res));
  ApiJobs_readJobs_(Api_ss_()).forEach(function (r) { if (r.Job_ID === enq.jobId) console.log('job: ' + JSON.stringify({ status: r.Status, attempts: r.Attempts, err: r.Error })); });
  var p = ApiJobs_findProposalByJob_(Api_ss_(), enq.jobId);
  console.log('proposal: ' + (p ? JSON.stringify({ id: p.Proposal_ID, status: p.Status, summary: p.Summary_DE, validation: JSON.parse(p.Validation_Json).passed }) : 'none (see the job Error column)'));
}
