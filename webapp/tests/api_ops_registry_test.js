// @ts-check
'use strict';
/**
 * P7-1 gate: op types, implemented list and handler registry stay in step. Each Phase 7 op PR moves its type from PLANNED to the
 * handler table (and IMPLEMENTED); this test fails if one of the three drifts. Usage: node tests/api_ops_registry_test.js
 */
const assert = require('assert');
const ApiCore = require('../server/api_core.js');
const ApiOpsCore = require('../server/api_ops_core.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { applyReadiness } = require('../rules/applyReadiness.js');
const { weekOf } = require('../rules/volumeWeek.js');
const tabs = require('../schema/tabs.json');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** Decided in P7-0 (docs/webapp/reviews/p7-0-op-types-inventory.md) and not built yet. Remove an entry when its op ships. */
const PLANNED = ['exercise_skip', 'exercise_add', 'note', 'pref_save', 'proposal_decide'];
/** Decided "no op" in P7-0: they must not be accepted as op types. */
const DROPPED = ['exercise_reorder', 'new_device_baseline', 'exercise_free_text'];

/** @type {Record<string, string[]>} */
const columns = {};
for (const t of tabs.tabs) columns[t.tab] = t.columns.map((/** @type {{name:string}} */ c) => c.name);
const schema = { params: { 'hard_set.max_rir': 4 }, rules: { parseWeight, applyReadiness, weekOf }, assistedIds: /** @type {Record<string, boolean>} */ ({}) };
const NOW = '2026-11-10T10:00:00.000Z';
const state = () => ({ opIds: /** @type {Record<string, string>} */ ({}), naturalKeys: /** @type {string[]} */ ([]) });
const setLog = { opId: 'o1', type: 'set_log', createdAt: NOW, payload: { sessionId: 'SES1', slotId: 'SL1', date: '2026-11-10', setNo: 1, exerciseId: 'EX_bench', exerciseTyped: 'Bankdrücken', role: 'top', weightRaw: '62,5', reps: 8, rir: 2 } };

test('every implemented op type has exactly one handler, and nothing else has', () => {
  assert.deepStrictEqual(Object.keys(ApiOpsCore.HANDLERS).sort(), ApiCore.IMPLEMENTED.slice().sort());
  for (const [type, h] of Object.entries(ApiOpsCore.HANDLERS)) assert.strictEqual(typeof h, 'function', type);
});

test('OP_TYPES = IMPLEMENTED + PLANNED, no duplicates', () => {
  assert.deepStrictEqual(ApiCore.OP_TYPES.slice().sort(), ApiCore.IMPLEMENTED.concat(PLANNED).sort());
  assert.strictEqual(new Set(ApiCore.OP_TYPES).size, ApiCore.OP_TYPES.length);
});

test('types decided "no op" are not accepted', () => {
  for (const t of DROPPED) {
    assert.ok(!ApiCore.OP_TYPES.includes(t), t);
    const r = ApiCore.planBatch([{ opId: 'x_' + t, type: t, payload: {} }], state(), { columns, schema, nowIso: NOW }).results[0];
    assert.strictEqual(r.status, 'rejected');
    assert.strictEqual(r.err && r.err.code, 'VALIDATION');
  }
});

test('planned types are rejected NOT_IMPLEMENTED until their handler exists', () => {
  for (const t of PLANNED) {
    const r = ApiCore.planBatch([{ opId: 'y_' + t, type: t, payload: {} }], state(), { columns, schema, nowIso: NOW }).results[0];
    assert.strictEqual(r.err && r.err.code, 'NOT_IMPLEMENTED', t);
  }
});

test('planBatch dispatches through ctx.opHandlers (injected, like screensCore)', () => {
  /** @type {string[]} */ const seen = [];
  const handlers = { set_log: (/** @type {any} */ b) => { seen.push(b.t + ':' + b.opId); return { stored: { injected: true } }; } };
  const plan = ApiCore.planBatch([setLog], state(), { columns, schema, nowIso: NOW, opHandlers: handlers });
  assert.deepStrictEqual(seen, ['set_log:o1']);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.deepStrictEqual(plan.results[0].stored, { injected: true });
  assert.strictEqual(plan.dedupRows.length, 1);
});

test('a handler answering {result} is passed through as is: no dedup row, no ack', () => {
  const final = { opId: 'o1', status: 'rejected', err: { code: 'VALIDATION', msg: 'nope', retryable: false } };
  const plan = ApiCore.planBatch([setLog], state(), { columns, schema, nowIso: NOW, opHandlers: { set_log: () => ({ result: final }) } });
  assert.deepStrictEqual(plan.results, [final]);
  assert.strictEqual(plan.dedupRows.length, 0);
  assert.deepStrictEqual(plan.appends, {});
});

test('a throwing handler becomes failed/INTERNAL (retryable) and does not stop the next op', () => {
  const two = [setLog, Object.assign({}, setLog, { opId: 'o2', type: 'set_skip' })];
  const handlers = { set_log: () => { throw new Error('boom'); }, set_skip: () => ({ stored: { ok: 1 } }) };
  const plan = ApiCore.planBatch(two, state(), { columns, schema, nowIso: NOW, opHandlers: handlers });
  assert.deepStrictEqual(plan.results.map((r) => r.status), ['failed', 'acked']);
  assert.strictEqual(plan.results[0].err && plan.results[0].err.code, 'INTERNAL');
  assert.strictEqual(plan.results[0].err && plan.results[0].err.retryable, true);
  assert.strictEqual(plan.dedupRows.length, 1);
});

test('an implemented type without a handler in ctx is NOT_IMPLEMENTED, not a crash', () => {
  const plan = ApiCore.planBatch([setLog], state(), { columns, schema, nowIso: NOW, opHandlers: {} });
  assert.strictEqual(plan.results[0].status, 'rejected');
  assert.strictEqual(plan.results[0].err && plan.results[0].err.code, 'NOT_IMPLEMENTED');
  assert.strictEqual(plan.dedupRows.length, 0);
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('all ok');
