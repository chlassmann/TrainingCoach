'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const JobsCore = require('../server/jobs_core.js');

const source = fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8');
let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

function harness() {
  /** @type {any[]} */
  let jobs = [];
  /** @type {Record<string,string>} */
  const values = {};
  /** @type {any[]} */
  const appends = [];
  /** @type {((row:any)=>void)|null} */
  let appendHook = null;
  /** @type {((key:string,value:string)=>void)|null} */
  let beforeWrite = null;
  const props = {
    getProperty: (/** @type {string} */ key) => Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null,
    setProperty: (/** @type {string} */ key, /** @type {string} */ value) => { if (beforeWrite) beforeWrite(key, value); values[key] = String(value); }
  };
  const ctx = vm.createContext({ JobsCore, ReviewCore: { resolveOpId: (/** @type {any[]} */ _jobs, /** @type {string} */ opId) => opId }, PropertiesService: { getScriptProperties: () => props }, console });
  vm.runInContext(source, ctx, { filename: 'Api_jobs.gs' });
  ctx.Api_ss_ = () => ({});
  ctx.ApiJobs_withLock_ = (/** @type {Function} */ fn) => fn();
  ctx.ApiJobs_readJobs_ = () => jobs.map((/** @type {any} */ row) => Object.assign({}, row));
  ctx.ApiJobs_appendRows_ = (/** @type {any} */ _ss, /** @type {string} */ _tab, /** @type {any[]} */ rows) => { rows.forEach((/** @type {any} */ row) => { if (appendHook) appendHook(row); appends.push(row); jobs.push(row); }); };
  return { ctx, values, appends,
    setJobs: (/** @type {any[]} */ rows) => { jobs = rows; },
    setAppendHook: (/** @type {((row:any)=>void)|null} */ fn) => { appendHook = fn; },
    setBeforeWrite: (/** @type {((key:string,value:string)=>void)|null} */ fn) => { beforeWrite = fn; }
  };
}

/** @param {any} h @param {string} opId @param {string} [sessionId] */
function enqueue(h, opId, sessionId = 'SES1') {
  return h.ctx.ApiJobs_enqueue_('session_assess', { sessionId, diff: 'Änderung ' + opId }, opId);
}
/** @param {any} h @returns {any} */
function stored(h) { return JSON.parse(h.values[JobsCore.sessionAssessKey('SES1')]); }

test('AG-12 adapter initializes a full tail, persists the cap on rejection and survives eviction', () => {
  const h = harness();
  h.setJobs(Array.from({ length: 10 }, (_, i) => ({ Job_ID: 'JOB_old' + i, Op_ID: 'OP_old' + i, Type: 'session_assess', Status: 'done', Params_Json: JSON.stringify({ sessionId: 'SES1', diff: 'old' }) })));
  const blocked = enqueue(h, 'new-op');
  assert.strictEqual(blocked.ok, false);
  assert.ok(blocked.msg.includes('10'));
  assert.strictEqual(stored(h).count, 10, 'the rejection persists the initialized counter');
  h.setJobs([]);
  const afterEviction = enqueue(h, 'later-op');
  assert.strictEqual(afterEviction.ok, false);
  assert.ok(afterEviction.msg.includes('10'));
  const replay = enqueue(h, 'old0');
  assert.strictEqual(replay.ok, true, JSON.stringify(replay));
  assert.strictEqual(replay.created, false);
  assert.strictEqual(h.appends.length, 0);
});

test('AG-12 crash before Job append retries the reservation without consuming a second call', () => {
  const h = harness();
  h.setAppendHook(() => { throw new Error('append crash'); });
  assert.throws(() => enqueue(h, 'sa0'), /append crash/);
  assert.strictEqual(stored(h).count, 1);
  assert.strictEqual(stored(h).ops.OP_sa0.seen, false);
  h.setAppendHook(null);
  const retry = enqueue(h, 'sa0');
  assert.strictEqual(retry.ok, true, JSON.stringify(retry));
  assert.strictEqual(retry.created, false);
  assert.strictEqual(h.appends.length, 1);
  assert.strictEqual(stored(h).count, 1);
  assert.strictEqual(stored(h).ops.OP_sa0.seen, true);
  h.setJobs([]);
  const replay = enqueue(h, 'sa0');
  assert.strictEqual(replay.ok, true);
  assert.strictEqual(replay.created, false);
  assert.strictEqual(h.appends.length, 1, 'an evicted seen reservation is never appended again');
  assert.strictEqual(stored(h).count, 1);
});

test('AG-12 crash after Job append before Seen write neither duplicates the job nor the count', () => {
  const h = harness();
  let writes = 0;
  h.setBeforeWrite(() => { writes++; if (writes === 2) throw new Error('seen crash'); });
  assert.throws(() => enqueue(h, 'sa0'), /seen crash/);
  assert.strictEqual(h.appends.length, 1);
  assert.strictEqual(stored(h).ops.OP_sa0.seen, false);
  h.setBeforeWrite(null);
  const retry = enqueue(h, 'sa0');
  assert.strictEqual(retry.ok, true, JSON.stringify(retry));
  assert.strictEqual(retry.created, false);
  assert.strictEqual(h.appends.length, 1);
  assert.strictEqual(stored(h).count, 1);
  assert.strictEqual(stored(h).ops.OP_sa0.seen, true);
});

test('AG-12 batch persists every reservation before one append block and marks all seen afterwards', () => {
  const h = harness();
  /** @type {any[]} */ const events = [];
  h.setBeforeWrite((/** @type {string} */ _key, /** @type {string} */ value) => events.push({ kind: 'property', value: JSON.parse(value) }));
  h.setAppendHook((/** @type {any} */ row) => events.push({ kind: 'append', row }));
  const out = h.ctx.ApiJobs_enqueueMany_([
    { type: 'session_assess', params: { sessionId: 'SES1', diff: 'one' }, opId: 'sa-batch-1' },
    { type: 'session_assess', params: { sessionId: 'SES1', diff: 'two' }, opId: 'sa-batch-2' }
  ]);
  assert.strictEqual(out.results.length, 2); assert.strictEqual(out.results[0].created, true); assert.strictEqual(out.results[1].created, true);
  assert.strictEqual(h.appends.length, 2);
  assert.deepStrictEqual(events.map((/** @type {any} */ event) => event.kind), ['property', 'append', 'append', 'property']);
  assert.strictEqual(events[0].value.count, 2);
  assert.strictEqual(events[0].value.ops['OP_sa-batch-1'].seen, false); assert.strictEqual(events[0].value.ops['OP_sa-batch-2'].seen, false);
  assert.strictEqual(events[3].value.ops['OP_sa-batch-1'].seen, true); assert.strictEqual(events[3].value.ops['OP_sa-batch-2'].seen, true);
  assert.strictEqual(stored(h).count, 2);
});

test('non-assessment jobs keep the existing enqueue path without an AG-12 property', () => {
  const h = harness();
  const out = h.ctx.ApiJobs_enqueue_('daily_plan', { date: '2026-11-11' }, 'daily-op');
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(out.created, true);
  assert.strictEqual(h.appends.length, 1);
  assert.strictEqual(h.values[JobsCore.sessionAssessKey('SES1')], undefined);
});

test('ApiJobs_withLock_ uses 250 ms by default and preserves the explicit 8000 ms background budget', () => {
  /** @type {number[]} */ const waits = [];
  const ctx = vm.createContext({ console, LockService: { getScriptLock: () => ({
    tryLock: (/** @type {number} */ waitMs) => { waits.push(waitMs); return true; },
    releaseLock: () => {}
  }) } });
  vm.runInContext(source, ctx, { filename: 'Api_jobs.gs' });
  assert.strictEqual(ctx.ApiJobs_withLock_(() => ({ ok: true })).ok, true);
  assert.strictEqual(ctx.ApiJobs_withLock_(() => ({ ok: true }), ctx.API_JOBS_BACKGROUND_LOCK_WAIT_MS).ok, true);
  assert.deepStrictEqual(waits, [250, 8000]);
});

if (failed) { console.error(failed + ' jobs_assess_adapter tests FAILED'); process.exit(1); }
console.log('all jobs_assess_adapter tests passed');
