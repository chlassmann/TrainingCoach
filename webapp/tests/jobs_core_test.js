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

test('WP4 session_assess: the persistent ten-call cap survives tail eviction and replays without a reservation bypass', () => {
  /** @type {any[]} */ const jobs = [];
  /** @param {number|string} id @param {string} [sessionId] */
  const args = (id, sessionId = 'SES1') => ({ type: 'session_assess', params: { sessionId, diff: 'Tausch ' + id }, opId: 'sa' + id, nowIso: '2026-11-11T09:00:00Z', jobId: 'SA' + id });
  let stored = null;
  for (let i = 0; i < 10; i++) {
    const made = JobsCore.reserveSessionAssess(jobs, args(i), stored);
    assert.strictEqual(made.created, true, JSON.stringify(made));
    assert.strictEqual(made.append, true);
    jobs.push(made.job);
    stored = JSON.stringify(JobsCore.sessionAssessSeen(made.value, 'sa' + i, made.job));
  }
  const blocked = JobsCore.reserveSessionAssess(jobs, args(10), stored);
  assert.ok(blocked.error.includes('10'));
  stored = JSON.stringify(blocked.value);
  const evicted = JobsCore.reserveSessionAssess([], args(11), stored);
  assert.ok(evicted.error.includes('10'), 'evicting all ten tail rows does not reset the cap');
  const replay = JobsCore.reserveSessionAssess([], args(0), stored);
  assert.strictEqual(replay.created, false);
  assert.strictEqual(replay.append, false);
  assert.strictEqual(replay.job.Job_ID, 'JOB_SA0');
  const other = JobsCore.reserveSessionAssess([], args('other', 'SES2'), null);
  assert.strictEqual(other.created, true);
  assert.ok(/** @type {any} */ (JobsCore.enqueue([], args(12))).error.includes('Reservierung'), 'direct session_assess enqueue fails closed');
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

test('P8 weekPlanJob: Friday-early trigger -> one horizon_update per Fri-Thu week (opId carries the week start)', () => {
  const fri = JobsCore.weekPlanJob('2026-11-27'); // Friday
  assert.deepStrictEqual(fri, { type: 'horizon_update', params: { date: '2026-11-27' }, opId: 'weekplan_2026-11-27', weekStart: '2026-11-27' });
  assert.strictEqual(JobsCore.weekPlanJob('2026-12-03').opId, 'weekplan_2026-11-27', 'Thursday still belongs to the week that started on Friday');
  assert.strictEqual(JobsCore.weekPlanJob('2026-11-29').opId, 'weekplan_2026-11-27', 'Sunday');
  assert.strictEqual(JobsCore.weekPlanJob('2026-12-04').opId, 'weekplan_2026-12-04', 'next Friday starts the next week');
  assert.ok(/^[A-Za-z0-9_.:-]{8,60}$/.test(fri.opId), 'passes the api_enqueueJob opId rule');
  assert.throws(() => JobsCore.weekPlanJob('nope'));
});

test('config-driven week_start_day: parseWeekStartDay, isWeekStartDay, and custom weekPlanJob', () => {
  assert.strictEqual(JobsCore.parseWeekStartDay('mon'), 1);
  assert.strictEqual(JobsCore.parseWeekStartDay('Montag'), 1);
  assert.strictEqual(JobsCore.parseWeekStartDay('fri'), 5);
  assert.strictEqual(JobsCore.parseWeekStartDay('So'), 0);
  assert.strictEqual(JobsCore.parseWeekStartDay('7'), 0);
  assert.strictEqual(JobsCore.parseWeekStartDay('invalid'), null, 'unknown day returns null');
  // 2026-11-30 is Monday, 2026-11-27 is Friday
  assert.strictEqual(JobsCore.isWeekStartDay('2026-11-30', 1), true);
  assert.strictEqual(JobsCore.isWeekStartDay('2026-11-29', 1), false);
  assert.strictEqual(JobsCore.isWeekStartDay('2026-11-27', 5), true);
  const monJob = JobsCore.weekPlanJob('2026-12-02', 1); // Wednesday in Monday-start week -> 2026-11-30
  assert.strictEqual(monJob.weekStart, '2026-11-30');
  assert.strictEqual(monJob.opId, 'weekplan_2026-11-30');
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
