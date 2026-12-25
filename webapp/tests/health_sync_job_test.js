'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const AgentsCore = require('../server/agents_core.js');
const ReviewCore = require('../server/review_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}
const source = fs.readFileSync(path.join(__dirname, '../server/Api_drive_import.gs'), 'utf8');

function harness() {
  /** @type {Record<string,string>} */
  const values = {};
  let held = false;
  const flushes = { n: 0, atFlush: /** @type {any[]} */ ([]) };
  const lock = { tryLock: () => { if (held) return false; held = true; return true; }, releaseLock: () => { held = false; } };
  const ctx = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ key) => values[key] || null,
      setProperty: (/** @type {string} */ key, /** @type {string} */ value) => { values[key] = value; }, deleteProperty: (/** @type {string} */ key) => { delete values[key]; } }) },
    LockService: { getScriptLock: () => lock }, Date, JSON, String, Number, Object, Array,
    Api_log_: () => {}, ApiJobs_todayIso_: () => '2026-12-21', Api_flushErrorLog_: () => { flushes.n++; flushes.atFlush.push({ lock: held, lease: values.HEALTHSYNC_RUN_LEASE }); },
  });
  vm.runInContext(source, ctx);
  return { ctx, values, lock: () => held, flushes };
}

test('runExclusive defers an overlapping run and always clears its lease', () => {
  const h = harness();
  let runs = 0;
  /** @type {any} */
  let overlap = null;
  h.ctx.ApiDriveImport_runImpl_ = () => {
    runs++;
    overlap = vm.runInContext('ApiDriveImport_runExclusive_', h.ctx)({ daysBack: 2, runId: 'other' });
    return { processed: 1, results: [] };
  };
  const first = vm.runInContext('ApiDriveImport_runExclusive_', h.ctx)({ daysBack: 2, runId: 'first' });
  assert.strictEqual(first.processed, 1);
  assert.strictEqual(runs, 1);
  assert.strictEqual(overlap.deferred, true);
  assert.strictEqual(h.flushes.n, 1, 'error-only sheet log flushed once after the run; the deferred overlap flushes nothing');
  assert.deepStrictEqual(h.flushes.atFlush[0], { lock: false, lease: undefined }, 'the flush runs after the lock and the lease are released');
  assert.strictEqual(h.values.HEALTHSYNC_RUN_LEASE, undefined);
  assert.strictEqual(h.lock(), false);
});

test('runExclusive takes over a stale lease and clears the flag after an exception', () => {
  const h = harness();
  h.values.HEALTHSYNC_RUN_LEASE = JSON.stringify({ owner: 'dead', startedAt: Date.now() - 360001 });
  h.ctx.ApiDriveImport_runImpl_ = () => { throw new Error('simulated'); };
  assert.throws(() => vm.runInContext('ApiDriveImport_runExclusive_', h.ctx)({ daysBack: 2, runId: 'new' }), /simulated/);
  assert.strictEqual(h.flushes.n, 1, 'flushed even when the run threw');
  assert.strictEqual(h.values.HEALTHSYNC_RUN_LEASE, undefined);
  assert.strictEqual(h.lock(), false);
});

test('a deferred nightly direct run is handed to the health_sync job queue', () => {
  const h = harness();
  h.values.HEALTHSYNC_RUN_LEASE = JSON.stringify({ owner: 'manual', startedAt: Date.now() });
  /** @type {any[]} */
  const enqueued = [];
  h.ctx.ApiJobs_enqueue_ = (/** @type {string} */ type, /** @type {any} */ params, /** @type {string} */ opId) => {
    enqueued.push({ type, params, opId }); return { ok: true, jobId: 'JOB_nightly' };
  };
  const out = vm.runInContext('ApiDriveImport_run_', h.ctx)(2);
  assert.strictEqual(out.deferred, true);
  assert.strictEqual(out.jobId, 'JOB_nightly');
  assert.strictEqual(JSON.stringify(enqueued), JSON.stringify([{ type: 'health_sync', params: { daysBack: 2, nightly: true }, opId: 'healthsync-nightly-2026-12-21' }]));
});

test('the nightly trigger keeps the planned 05:45 schedule', () => {
  assert.match(source, /everyDays\(1\)\.atHour\(5\)\.nearMinute\(45\)/);
  assert.ok(source.includes('daily at 05:45 installed'));
});

test('client allow-list validates health_sync days and rejects invalid selections', () => {
  assert.deepStrictEqual(ReviewCore.sanitizeEnqueue('health_sync', { days: ['2026-12-11', '2026-12-10', '2026-12-11'] }, undefined), { ok: true, type: 'health_sync', params: { days: ['2026-12-10', '2026-12-11'] } });
  assert.strictEqual(ReviewCore.sanitizeEnqueue('health_sync', { days: [] }, undefined).ok, false);
  assert.strictEqual(ReviewCore.sanitizeEnqueue('health_sync', { days: ['bad'] }, undefined).ok, false);
  assert.strictEqual(ReviewCore.sanitizeEnqueue('health_sync', { days: ['2026-02-30'] }, undefined).ok, false);
});

test('AgentsCore dispatches health_sync to the pure executor and stores its compact result', () => {
  /** @type {any} */
  let request = null;
  const job = { Job_ID: 'JOB_hs1', Op_ID: 'OP_hs1', Type: 'health_sync', Params_Json: JSON.stringify({ days: ['2026-12-10'] }), Attempts: 1, Max_Attempts: 3 };
  const result = AgentsCore.executeJob(job, {
    llmCall: () => { throw new Error('not used'); }, nowIso: () => '2026-12-21T10:00:00.000Z', nowMs: () => Date.parse('2026-12-21T10:00:00Z'),
    todayIso: () => '2026-12-21', healthSyncRun: (/** @type {any} */ _job, /** @type {any} */ req) => { request = req; return { processed: 1, held: 1, results: [] }; },
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(request.runId, 'JOB_hs1');
  assert.deepStrictEqual(request.days, ['2026-12-10']);
  assert.deepStrictEqual(JSON.parse(result.resultRef), { days: 1, held: 1, skippedDecided: 0, files: 0, ops: 0, errors: 0, deferred: 0 });
});

test('a deferred sync backs off without consuming attempts and cannot retry inside the same tick', () => {
  let now = Date.parse('2026-12-21T10:00:00Z');
  let job = { Job_ID: 'JOB_hs_lock', Op_ID: 'OP_hs_lock', Type: 'health_sync', Status: 'queued', Params_Json: '{"daysBack":2}', Result_Ref: '', Attempts: 0, Max_Attempts: 3, Created_At: '2026-12-21T09:00:00Z', Started_At: '', Finished_At: '', Lease_Until: '', Error: '', Rev: 1 };
  let runs = 0;
  const io = /** @type {any} */ ({
    lock: (/** @type {Function} */ fn) => fn(), readJobs: () => [job], readJob: () => job,
    writeJob: (/** @type {any} */ row) => { job = row; }, nowMs: () => now,
    run: () => { runs++; return { ok: false, error: 'LOCK_BUSY: Health Sync läuft bereits', permanent: false, deferred: true, retryMs: 60000 }; }
  });
  AgentsCore.tick(io, { maxJobs: 3, budgetMs: 240000 });
  assert.strictEqual(runs, 1, 'the same job is not claimed repeatedly in one tick');
  assert.strictEqual(job.Status, 'running');
  assert.strictEqual(job.Attempts, 0, 'a collision consumes no attempt');
  assert.ok(Date.parse(job.Lease_Until) > now);
  AgentsCore.tick(io, { maxJobs: 3, budgetMs: 240000 });
  assert.strictEqual(runs, 1, 'the live backoff lease blocks an immediate retry');
  now += 60001;
  io.run = () => { runs++; return { ok: true, resultRef: '{"days":1,"held":0,"skippedDecided":0,"files":0,"ops":0,"errors":0,"deferred":0}' }; };
  assert.strictEqual(AgentsCore.tick(io).outcome, 'done');
  assert.strictEqual(runs, 2);
  assert.strictEqual(job.Attempts, 1);
});

if (failed) { console.error(failed + ' health_sync_job tests FAILED'); process.exit(1); }
console.log('all health_sync_job tests passed');
