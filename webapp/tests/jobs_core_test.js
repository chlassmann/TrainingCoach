// @ts-check
'use strict';
/** MIG-40 jobs core (server/jobs_core.js): enqueue idempotency, lease, attempts. Usage: node tests/jobs_core_test.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const JobsCore = require('../server/jobs_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).message)); }
}
const T0 = Date.parse('2026-11-11T10:00:00Z');
/** @param {string} id @param {string} op @returns {any} */
const enq = (id, op) => /** @type {any} */ (JobsCore.enqueue([], { type: 'daily_plan', opId: op, nowIso: '2026-11-11T09:00:00Z', jobId: id }));

test('enqueue is idempotent by Op_ID: same op returns the existing job, no second row', () => {
  const first = enq('J1', 'op1');
  assert.strictEqual(first.created, true);
  const again = /** @type {any} */ (JobsCore.enqueue([first.job], { type: 'daily_plan', opId: 'op1', nowIso: 'x', jobId: 'J2' }));
  assert.strictEqual(again.created, false);
  assert.strictEqual(again.job.Job_ID, 'JOB_J1');
});

test('enqueue rejects an unknown type or a missing Op_ID; types equal the TAB-17 enum', () => {
  assert.ok(/** @type {any} */ (JobsCore.enqueue([], { type: 'nope', opId: 'o', nowIso: 'x', jobId: 'J' })).error);
  assert.ok(/** @type {any} */ (JobsCore.enqueue([], { type: 'daily_plan', opId: '', nowIso: 'x', jobId: 'J' })).error);
  const tabs = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
  assert.deepStrictEqual(JobsCore.TYPES, tabs.find((/** @type {any} */ t) => t.tab === 'Jobs').columns.find((/** @type {any} */ c) => c.name === 'Type').enum);
});

test('WP4 session_assess: ten jobs per session is a hard server-side cap; idempotent replay and other sessions still work', () => {
  /** @type {any[]} */ const jobs = [];
  for (let i = 0; i < 10; i++) {
    const made = /** @type {any} */ (JobsCore.enqueue(jobs, { type: 'session_assess', params: { sessionId: 'SES1', diff: 'Tausch ' + i }, opId: 'sa' + i, nowIso: '2026-11-11T09:00:00Z', jobId: 'SA' + i }));
    assert.strictEqual(made.created, true, JSON.stringify(made));
    jobs.push(made.job);
  }
  const blocked = /** @type {any} */ (JobsCore.enqueue(jobs, { type: 'session_assess', params: { sessionId: 'SES1', diff: 'Tausch 11' }, opId: 'sa10', nowIso: '2026-11-11T09:00:00Z', jobId: 'SA10' }));
  assert.ok(blocked.error.includes('10'));
  const replay = /** @type {any} */ (JobsCore.enqueue(jobs, { type: 'session_assess', params: { sessionId: 'SES1', diff: 'Tausch 0' }, opId: 'sa0', nowIso: '2026-11-11T09:00:00Z', jobId: 'SA0' }));
  assert.strictEqual(replay.created, false);
  const other = /** @type {any} */ (JobsCore.enqueue(jobs, { type: 'session_assess', params: { sessionId: 'SES2', diff: 'Tausch' }, opId: 'sa-other', nowIso: '2026-11-11T09:00:00Z', jobId: 'SA_OTHER' }));
  assert.strictEqual(other.created, true);
});

test('claim: leases a queued job; a running job with a live lease is not picked twice', () => {
  const j = enq('J1', 'op1').job;
  const c1 = /** @type {any} */ (JobsCore.claim([j], T0)).job;
  assert.strictEqual(c1.Status, 'running');
  assert.strictEqual(c1.Attempts, 1);
  assert.strictEqual(JobsCore.claim([c1], T0 + 60000).job, null, 'lease still valid');
});

test('claim: expired lease (worker died) is picked again with attempts+1; no attempts left -> failed', () => {
  const run = Object.assign(enq('J1', 'op1').job, { Status: 'running', Attempts: 1, Lease_Until: new Date(T0 - 1).toISOString() });
  const c = /** @type {any} */ (JobsCore.claim([run], T0)).job;
  assert.strictEqual(c.Status, 'running');
  assert.strictEqual(c.Attempts, 2);
  const last = Object.assign({}, run, { Attempts: 3 });
  assert.strictEqual(/** @type {any} */ (JobsCore.claim([last], T0)).job.Status, 'failed');
});

test('fail: back to queued while attempts remain, failed at Max_Attempts; complete clears the lease', () => {
  const j = Object.assign(enq('J1', 'op1').job, { Status: 'running', Attempts: 1, Lease_Until: 'x' });
  assert.strictEqual(JobsCore.fail(j, T0, 'boom').Status, 'queued');
  assert.strictEqual(JobsCore.fail(Object.assign({}, j, { Attempts: 3 }), T0, 'boom').Status, 'failed');
  const d = JobsCore.complete(j, T0, 'PROP_1');
  assert.deepStrictEqual([d.Status, d.Result_Ref, d.Lease_Until], ['done', 'PROP_1', '']);
});

test('claim takes the oldest queued job first', () => {
  const a = Object.assign(enq('JA', 'a').job, { Created_At: '2026-11-11T08:00:00Z' });
  const b = Object.assign(enq('JB', 'b').job, { Created_At: '2026-11-11T07:00:00Z' });
  assert.strictEqual(/** @type {any} */ (JobsCore.claim([a, b], T0)).job.Job_ID, 'JOB_JB');
});

test('claim: blank/unparsable Lease_Until on a running job counts as expired; Rev starts at 1 and increments per transition', () => {
  const j = enq('J1', 'op1').job;
  assert.strictEqual(j.Rev, 1);
  const stuck = Object.assign({}, j, { Status: 'running', Attempts: 1, Lease_Until: '' });
  const c = /** @type {any} */ (JobsCore.claim([stuck], T0)).job;
  assert.strictEqual(c.Attempts, 2);
  assert.strictEqual(c.Rev, 2);
  assert.strictEqual(JobsCore.complete(c, T0).Rev, 3);
  assert.strictEqual(JobsCore.fail(c, T0, 'x').Rev, 3);
});

test('review: holdsLease - a worker whose lease was taken over (attempt moved on) must not complete/fail the job', () => {
  const j = enq('J1', 'op1').job;
  const w1 = /** @type {any} */ (JobsCore.claim([j], T0)).job;                       // worker 1 claims (attempt 1)
  const w2 = /** @type {any} */ (JobsCore.claim([w1], T0 + JobsCore.LEASE_MS + 1)).job; // lease expired -> worker 2 (attempt 2)
  assert.strictEqual(JobsCore.holdsLease(w2, w1), false, 'stored row is worker 2\'s');
  assert.strictEqual(JobsCore.holdsLease(w2, w2), true);
  assert.strictEqual(JobsCore.holdsLease(JobsCore.complete(w2, T0), w2), false, 'already done');
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
