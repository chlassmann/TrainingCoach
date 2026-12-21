// @ts-check
'use strict';
/**
 * MIG-40 Jobs core (TAB-17). PURE state transitions on plain row objects; the Apps Script adapter (trigger, lock, Sheet I/O) is MIG-41 together with the
 * first agent that runs as a job. Decided in spikes.md MIG-03: the safety-net trigger ticks no faster than every 2 min (billed avg 2,67 s per tick).
 * Global `JobsCore` (build.mjs ships server/*_core.js as JobsCore.gs).
 */
var JobsCore = (function () {
  var TYPES = ['daily_plan', 'horizon_update', 'plan_review', 'weekly_review', 'research_run', 'exercise_mapping', 'log_parse', 'nightly_explain', 'backup_export', 'eval_run', 'screenshot_extract', 'post_review', 'session_assess', 'learning_review', 'health_sync']; // post_review: E-7, server-enqueued only (ApiJobs_afterFinish_); session_assess: AG-12, client-enqueued from the runner
  var LEASE_MS = 5 * 60 * 1000;   // longer than one job step (a call is <= 50 s; steps < 4 min, 05 3.5)
  var MAX_ATTEMPTS = 3;           // 05 3.5: job-level retry up to 3 attempts
  var MAX_SESSION_ASSESS = 10;

  /**
   * Idempotent enqueue: the same Op_ID returns the existing job, never a second one.
   * @param {any[]} jobs existing rows @param {{type:string, params?:any, opId:string, nowIso:string, jobId:string, maxAttempts?:number}} a
   * @returns {{job:any, created:boolean}|{error:string}}
   */
  function enqueue(jobs, a) {
    if (TYPES.indexOf(a.type) < 0) return { error: 'Unbekannter Job-Typ: ' + a.type };
    if (!a.opId) return { error: 'Op_ID required' };
    for (var i = 0; i < jobs.length; i++) if (String(jobs[i].Op_ID) === 'OP_' + a.opId) return { job: jobs[i], created: false };
    if (a.type === 'session_assess') {
      var sessionId = String(a.params && a.params.sessionId || '');
      var assessCount = jobs.filter(function (row) {
        if (String(row.Type) !== 'session_assess') return false;
        try { return String(JSON.parse(String(row.Params_Json || '{}')).sessionId || '') === sessionId; } catch { return false; }
      }).length;
      if (assessCount >= MAX_SESSION_ASSESS) return { error: 'Maximal 10 Bewertungen pro Einheit erreicht.' };
    }
    var job = { Job_ID: 'JOB_' + a.jobId, Type: a.type, Status: 'queued', Params_Json: JSON.stringify(a.params || {}), Result_Ref: '', Attempts: 0, Max_Attempts: a.maxAttempts || MAX_ATTEMPTS, Created_At: a.nowIso, Started_At: '', Finished_At: '', Lease_Until: '', Error: '', Op_ID: 'OP_' + a.opId, Rev: 1 };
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
  return { holdsLease: holdsLease, TYPES: TYPES, LEASE_MS: LEASE_MS, MAX_SESSION_ASSESS: MAX_SESSION_ASSESS, enqueue: enqueue, claim: claim, complete: complete, fail: fail, defer: defer };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = JobsCore;
