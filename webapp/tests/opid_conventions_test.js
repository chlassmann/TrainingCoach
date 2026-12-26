// @ts-check
'use strict';
/** Op_ID conventions: ensureOpPrefix (no OP_OP_), bounded learning ids (<=64, deterministic, idOk). Usage: node tests/opid_conventions_test.js */
const assert = require('assert');
const JobsCore = require('../server/jobs_core.js');
const LearningCore = require('../server/learning_core.js');
const ApiCore = require('../server/api_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).message)); } }

test('ensureOpPrefix prepends OP_ only when missing', () => {
  assert.strictEqual(JobsCore.ensureOpPrefix('OP_x'), 'OP_x');
  assert.strictEqual(JobsCore.ensureOpPrefix('x'), 'OP_x');
});

test('job enqueue never yields OP_OP_ (Op_ID, Job_ID, lookup)', () => {
  const first = /** @type {any} */ (JobsCore.enqueue([], { type: 'daily_plan', opId: 'OP_abc', nowIso: '2026-11-11T09:00:00Z', jobId: 'J1' }));
  assert.strictEqual(first.job.Op_ID, 'OP_abc');
  const again = /** @type {any} */ (JobsCore.enqueue([first.job], { type: 'daily_plan', opId: 'abc', nowIso: 'x', jobId: 'J2' }));
  assert.strictEqual(again.created, false, 'abc and OP_abc are the same op');
  const sa = /** @type {any} */ (JobsCore.enqueue([], { type: 'session_assess', opId: 'OP_s1', params: { sessionId: 's1' }, nowIso: '2026-11-11T09:00:00Z', jobId: 'J3' }));
  assert.ok(!JSON.stringify(sa).includes('OP_OP_'));
});

test('lookup still finds legacy OP_OP_ rows (no duplicate job for a retry across the deploy)', () => {
  const legacy = { Job_ID: 'JOB_OP_nl-1', Type: 'daily_plan', Status: 'queued', Op_ID: 'OP_OP_nl-1', Params_Json: '{}' };
  const r = /** @type {any} */ (JobsCore.enqueue([legacy], { type: 'daily_plan', opId: 'OP_nl-1', nowIso: 'x', jobId: 'J9' }));
  assert.strictEqual(r.created, false);
  assert.ok(JobsCore.opIdIs('OP_nl-1', 'OP_nl-1') && JobsCore.opIdIs('OP_nl-1', 'nl-1') && !JobsCore.opIdIs('OP_other', 'nl-1'));
});

test('learningReviewOpId: <=64 incl. OP_, deterministic, idOk, distinct per proposal and rev', () => {
  const pid = 'P'.repeat(128);
  const a = LearningCore.learningReviewOpId(pid, 3);
  assert.ok(('OP_' + a).length <= 64, a);
  assert.strictEqual(a, LearningCore.learningReviewOpId(pid, 3));
  assert.notStrictEqual(a, LearningCore.learningReviewOpId(pid, 4));
  assert.notStrictEqual(a, LearningCore.learningReviewOpId('Q'.repeat(128), 3));
  assert.ok(ApiCore.idOk('OP_' + a));
});

test('learningReviewRef bounded to 64 and unchanged for short Job_IDs', () => {
  assert.strictEqual(LearningCore.learningReviewRef('JOB_OP_x'), 'LEARNING_REVIEW_JOB_OP_x');
  const long = LearningCore.learningReviewRef('JOB_OP_' + 'z'.repeat(64));
  assert.ok(long.length <= 64 && ApiCore.idOk(long), long);
  assert.strictEqual(long, LearningCore.learningReviewRef('JOB_OP_' + 'z'.repeat(64)));
});

test('one rule per opId: every public api_* validates opId via ApiCore.idOk, no own regex', () => {
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..', 'server');
  /** @type {string[]} */
  const offenders = [];
  fs.readdirSync(dir).filter((f) => f.endsWith('.gs')).forEach((f) => {
    fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (/\.test\(\s*String\(\s*opId\b/.test(line)) offenders.push(f + ':' + (i + 1));
    });
  });
  assert.deepStrictEqual(offenders, [], 'own opId regex instead of ApiCore.idOk');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('opid_conventions tests passed');
