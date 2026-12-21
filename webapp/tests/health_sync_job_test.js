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
  const lock = { tryLock: () => { if (held) return false; held = true; return true; }, releaseLock: () => { held = false; } };
  const ctx = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ key) => values[key] || null,
      setProperty: (/** @type {string} */ key, /** @type {string} */ value) => { values[key] = value; }, deleteProperty: (/** @type {string} */ key) => { delete values[key]; } }) },
    LockService: { getScriptLock: () => lock }, Date, JSON, String, Number, Object, Array,
    Api_log_: () => {}, Api_logBatch_: (/** @type {Function} */ fn) => fn(), ApiJobs_todayIso_: () => '2026-12-21',
  });
  vm.runInContext(source, ctx);
  return { ctx, values, lock: () => held };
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
  assert.strictEqual(h.values.HEALTHSYNC_RUN_LEASE, undefined);
  assert.strictEqual(h.lock(), false);
});

test('runExclusive takes over a stale lease and clears the flag after an exception', () => {
  const h = harness();
  h.values.HEALTHSYNC_RUN_LEASE = JSON.stringify({ owner: 'dead', startedAt: Date.now() - 360001 });
  h.ctx.ApiDriveImport_runImpl_ = () => { throw new Error('simulated'); };
  assert.throws(() => vm.runInContext('ApiDriveImport_runExclusive_', h.ctx)({ daysBack: 2, runId: 'new' }), /simulated/);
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
  assert.deepStrictEqual(JSON.parse(result.resultRef), { days: 1, held: 1, skippedDecided: 0, files: 0, ops: 0, errors: 0 });
});

if (failed) { console.error(failed + ' health_sync_job tests FAILED'); process.exit(1); }
console.log('all health_sync_job tests passed');
