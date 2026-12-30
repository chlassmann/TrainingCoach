// @ts-check
'use strict';
/**
 * MIG-40 Jobs core (TAB-17). PURE state transitions on plain row objects; the Apps Script adapter (trigger, lock, Sheet I/O) is MIG-41 together with the
 * first agent that runs as a job. Decided in spikes.md MIG-03: the safety-net trigger ticks no faster than every 2 min (billed avg 2,67 s per tick).
 * Global `JobsCore` (build.mjs ships server/*_core.js as JobsCore.gs).
 */
var JobsCore = (function () {
  var TYPES = ['daily_plan', 'horizon_update', 'plan_review', 'weekly_review', 'research_run', 'exercise_mapping', 'log_parse', 'nightly_explain', 'backup_export', 'eval_run', 'screenshot_extract', 'post_review', 'session_assess', 'learning_review', 'health_sync', 'catalog_sync']; // post_review: E-7, server-enqueued only (ApiJobs_afterFinish_); session_assess: AG-12, client-enqueued from the runner
  var LEASE_MS = 5 * 60 * 1000;   // longer than one job step (a call is <= 50 s; steps < 4 min, 05 3.5)
  var MAX_ATTEMPTS = 3;           // 05 3.5: job-level retry up to 3 attempts
  var MAX_SESSION_ASSESS = 10;
  var ASSESS_PROPERTY = 'AG12_ASSESS_';

  /** @param {string} sessionId @returns {string} */
  function sessionAssessKey(sessionId) { return ASSESS_PROPERTY + String(sessionId || ''); }
  /** @param {any} job @returns {any} */
  function assessJobSummary(job) { return { Job_ID: String(job && job.Job_ID || ''), Status: String(job && job.Status || '') }; }
  /** @param {any} row @returns {any} */
  function assessParams(row) { try { return JSON.parse(String(row && row.Params_Json || '{}')); } catch { return {}; } }
  /** @param {string|null} text @returns {{count:number,ops:Record<string,any>}} */
  function parseAssessValue(text) {
    if (!text) return { count: 0, ops: {} };
    var parsed = JSON.parse(String(text));
    if (!parsed || !Number.isInteger(parsed.count) || parsed.count < 0 || !parsed.ops || typeof parsed.ops !== 'object' || Array.isArray(parsed.ops)) throw new Error('invalid AG-12 counter');
    return { count: parsed.count, ops: parsed.ops };
  }

  /**
   * Reserves one persistent AG-12 call. The returned value must be written before append; sessionAssessSeen marks it afterwards.
   * @param {any[]} jobs @param {any} a @param {string|null} stored @returns {any}
   */
  function reserveSessionAssess(jobs, a, stored) {
    var sessionId = String(a && a.params && a.params.sessionId || '');
    var opId = String(a && a.opId || '');
    if (!sessionId || !opId) return { error: 'AG-12-Reservierung fehlt oder ist ungültig.' };
    /** @type {any} */
    var original;
    try { original = parseAssessValue(stored); } catch { return { error: 'AG-12-Zähler ungültig.' }; }
    var value = JSON.parse(JSON.stringify(original));
    var rows = Array.isArray(jobs) ? jobs : [];
    var tail = rows.filter(function (row) { return String(row.Type) === 'session_assess' && String(assessParams(row).sessionId || '') === sessionId; });
    value.count = Math.max(value.count, tail.length);
    tail.forEach(function (row) {
      var id = String(row.Op_ID || '');
      if (id) value.ops[id] = { job: assessJobSummary(row), seen: true };
    });
    var fullId = ensureOpPrefix(opId);
    var existing = rows.filter(function (row) { return opIdIs(row.Op_ID, opId); })[0];
    /** @type {any} */
    var out;
    if (existing) out = { job: existing, created: false, append: false, value: value };
    else if (Object.prototype.hasOwnProperty.call(value.ops, fullId)) {
      var reservation = value.ops[fullId];
      if (!reservation || !reservation.job || !reservation.job.Job_ID) return { error: 'AG-12-Reservierung ungültig.', value: value, changed: true };
      out = { job: reservation.job, created: false, append: reservation.seen !== true, value: value };
    } else if (value.count >= MAX_SESSION_ASSESS) out = { error: 'Maximal 10 Bewertungen pro Einheit erreicht.', value: value };
    else {
      var made = /** @type {any} */ (enqueue(rows, Object.assign({}, a, { assessReservation: { opId: opId, sessionId: sessionId, count: value.count + 1 } })));
      if (made.error) out = { error: made.error, value: value };
      else {
        value.count++;
        value.ops[fullId] = { job: made.job, seen: false };
        out = { job: made.job, created: true, append: true, value: value };
      }
    }
    out.changed = JSON.stringify(value) !== JSON.stringify(original);
    return out;
  }

  /** @param {any} value @param {string} opId @param {any} job @returns {any} */
  function sessionAssessSeen(value, opId, job) {
    var next = JSON.parse(JSON.stringify(value || { count: 0, ops: {} }));
    next.ops[ensureOpPrefix(opId)] = { job: assessJobSummary(job), seen: true };
    return next;
  }

  /**
   * Idempotent enqueue: the same Op_ID returns the existing job, never a second one.
   * @param {any[]} jobs existing rows @param {{type:string, params?:any, opId:string, nowIso:string, jobId:string, maxAttempts?:number, assessReservation?:any}} a
   * @returns {{job:any, created:boolean}|{error:string}}
   */
  function enqueue(jobs, a) {
    if (TYPES.indexOf(a.type) < 0) return { error: 'Unbekannter Job-Typ: ' + a.type };
    if (!a.opId) return { error: 'Op_ID required' };
    for (var i = 0; i < jobs.length; i++) if (opIdIs(jobs[i].Op_ID, a.opId)) return { job: jobs[i], created: false };
    if (a.type === 'session_assess') {
      var sessionId = String(a.params && a.params.sessionId || '');
      var reservation = a.assessReservation;
      if (!reservation || reservation.opId !== a.opId || reservation.sessionId !== sessionId || !Number.isInteger(reservation.count) || reservation.count < 1 || reservation.count > MAX_SESSION_ASSESS) return { error: 'AG-12-Reservierung fehlt oder ist ungültig.' };
    }
    var job = { Job_ID: 'JOB_' + a.jobId, Type: a.type, Status: 'queued', Params_Json: JSON.stringify(a.params || {}), Result_Ref: '', Attempts: 0, Max_Attempts: a.maxAttempts || MAX_ATTEMPTS, Created_At: a.nowIso, Started_At: '', Finished_At: '', Lease_Until: '', Error: '', Op_ID: ensureOpPrefix(a.opId), Rev: 1 };
    return { job: job, created: true };
  }

  /**
   * Picks one job to run: the oldest queued job, or a running job whose lease expired (worker died). Returns a NEW row (the caller writes it under a lock);
   * a job with no attempts left is returned as failed. @param {any[]} jobs @param {number} nowMs @returns {{job:any}|{job:null}}
   */
  function claim(jobs, nowMs) {
    var sorted = jobs.slice().sort(function (x, y) { return String(x.Created_At) < String(y.Created_At) ? -1 : 1; });
    for (var i = 0; i < sorted.length; i++) {
      var j = sorted[i];
      var leaseExpired = j.Status === 'running' && !(Date.parse(String(j.Lease_Until)) > nowMs); // blank/unparsable lease = expired
      if (j.Status !== 'queued' && !leaseExpired) continue;
      var next = Object.assign({}, j);
      if (Number(j.Attempts) >= Number(j.Max_Attempts)) { // nothing left to try
        next.Rev = Number(j.Rev || 0) + 1; next.Status = 'failed'; next.Error = String(j.Error || 'Zeitüberschreitung, keine Versuche mehr übrig'); next.Finished_At = new Date(nowMs).toISOString(); next.Lease_Until = '';
        return { job: next };
      }
      next.Rev = Number(j.Rev || 0) + 1; next.Status = 'running'; next.Attempts = Number(j.Attempts) + 1; next.Started_At = new Date(nowMs).toISOString(); next.Lease_Until = new Date(nowMs + LEASE_MS).toISOString(); next.Finished_At = '';
      return { job: next };
    }
    return { job: null };
  }

  /** @param {any} job @param {number} nowMs @param {string=} resultRef @returns {any} */
  function complete(job, nowMs, resultRef) {
    return Object.assign({}, job, { Rev: Number(job.Rev || 0) + 1, Status: 'done', Result_Ref: resultRef || '', Finished_At: new Date(nowMs).toISOString(), Lease_Until: '', Error: '' });
  }
  /** Failed attempt: back to queued while attempts are left, else failed. @param {any} job @param {number} nowMs @param {string} error @returns {any} */
  function fail(job, nowMs, error) {
    var retry = Number(job.Attempts) < Number(job.Max_Attempts);
    return Object.assign({}, job, { Rev: Number(job.Rev || 0) + 1, Status: retry ? 'queued' : 'failed', Error: String(error).slice(0, 500), Lease_Until: '', Finished_At: retry ? '' : new Date(nowMs).toISOString() });
  }
  /** @param {any} job @param {number} nowMs @param {string} error @param {number} retryMs @returns {any} */
  function defer(job, nowMs, error, retryMs) {
    var delay = Number(retryMs);
    if (!isFinite(delay) || delay <= 0) delay = 60000;
    delay = Math.max(1000, Math.min(900000, delay));
    return Object.assign({}, job, { Rev: Number(job.Rev || 0) + 1, Status: 'running', Attempts: Math.max(0, Number(job.Attempts || 0) - 1),
      Error: String(error).slice(0, 500), Lease_Until: new Date(nowMs + delay).toISOString(), Finished_At: '' });
  }

  /**
   * Ownership check for the adapter (MIG-41), run under the script lock before writing complete()/fail(): the STORED row must still be the claim this worker took
   * (running, same attempt and lease). A worker that outlived its lease (execution limit 6 min > LEASE_MS 5 min) must not overwrite the second claim.
   * @param {any} stored row as currently in the sheet @param {any} claimed row returned by claim() to this worker @returns {boolean}
   */
  function holdsLease(stored, claimed) {
    return !!stored && !!claimed && stored.Status === 'running' && Number(stored.Attempts) === Number(claimed.Attempts) && String(stored.Lease_Until) === String(claimed.Lease_Until);
  }
  /**
   * P8 week-start trigger: the planning job the Friday-early time trigger enqueues. The week runs Friday to Thursday (Rules.weekOf), the opId carries the
   * week start so a trigger that fires twice (or a manual rerun) never creates a second job. The result is an ordinary horizon proposal that the user
   * approves on the next app start.
   * @param {string} todayIso yyyy-mm-dd (script timezone) @returns {{type:string, params:{date:string}, opId:string, weekStart:string}}
   */
  /** @type {Record<string, number>} */
  var WEEK_DAY_MAP = { sun: 0, sunday: 0, so: 0, sonntag: 0, '0': 0, '7': 0, mon: 1, monday: 1, mo: 1, montag: 1, '1': 1, tue: 2, tuesday: 2, di: 2, dienstag: 2, '2': 2, wed: 3, wednesday: 3, mi: 3, mittwoch: 3, '3': 3, thu: 4, thursday: 4, do: 4, donnerstag: 4, '4': 4, fri: 5, friday: 5, fr: 5, freitag: 5, '5': 5, sat: 6, saturday: 6, sa: 6, samstag: 6, '6': 6 };
  /** Parse Config week_start_day into getUTCDay() (0=Sun..6=Sat), or null. @param {any} raw @returns {number|null} */
  function parseWeekStartDay(raw) { if (raw === null || raw === undefined) return null; var k = String(raw).trim().toLowerCase(); return k && Object.prototype.hasOwnProperty.call(WEEK_DAY_MAP, k) ? WEEK_DAY_MAP[k] : null; }
  /** True when todayIso falls on weekStartDow (0=Sun..6=Sat, default 5=Fri). @param {string} todayIso @param {number=} weekStartDow @returns {boolean} */
  function isWeekStartDay(todayIso, weekStartDow) { var d = new Date(Date.parse(String(todayIso) + 'T00:00:00Z')); if (isNaN(d.getTime())) throw new Error('isWeekStartDay: date invalid: ' + todayIso); var s = typeof weekStartDow === 'number' && weekStartDow >= 0 && weekStartDow <= 6 ? Math.floor(weekStartDow) : 5; return d.getUTCDay() === s; }
  /** @param {string} todayIso yyyy-mm-dd @param {number=} weekStartDow @returns {{type:string, params:{date:string}, opId:string, weekStart:string}} */
  function weekPlanJob(todayIso, weekStartDow) {
    var d = new Date(Date.parse(String(todayIso) + 'T00:00:00Z'));
    if (isNaN(d.getTime())) throw new Error('weekPlanJob: date invalid: ' + todayIso);
    var startDow = typeof weekStartDow === 'number' && weekStartDow >= 0 && weekStartDow <= 6 ? Math.floor(weekStartDow) : 5;
    var back = (d.getUTCDay() - startDow + 7) % 7;
    var weekStart = new Date(d.getTime() - back * 86400000).toISOString().slice(0, 10);
    return { type: 'horizon_update', params: { date: String(todayIso) }, opId: 'weekplan_' + weekStart, weekStart: weekStart };
  }
  /** Op_IDs of jobs carry one OP_ prefix; callers may pass it with or without (never OP_OP_). @param {any} id @returns {string} */
  function ensureOpPrefix(id) { var s = String(id); return s.indexOf('OP_') === 0 ? s : 'OP_' + s; }
  /** True when a stored Op_ID belongs to id: the single-prefix form or the legacy double-prefix row (OP_OP_x) written before ensureOpPrefix. @param {any} stored @param {any} id @returns {boolean} */
  function opIdIs(stored, id) { var s = String(stored); return s === ensureOpPrefix(id) || s === 'OP_' + String(id); }
  return { opIdIs: opIdIs, ensureOpPrefix: ensureOpPrefix, parseWeekStartDay: parseWeekStartDay, isWeekStartDay: isWeekStartDay, weekPlanJob: weekPlanJob, holdsLease: holdsLease, TYPES: TYPES, LEASE_MS: LEASE_MS, MAX_SESSION_ASSESS: MAX_SESSION_ASSESS,
    sessionAssessKey: sessionAssessKey, reserveSessionAssess: reserveSessionAssess, sessionAssessSeen: sessionAssessSeen,
    enqueue: enqueue, claim: claim, complete: complete, fail: fail, defer: defer };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = JobsCore;
