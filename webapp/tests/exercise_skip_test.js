// @ts-check
'use strict';
/**
 * P7-2: exercise_skip = skip several sets of one exercise slot in one op. Rows are Sets rows (Status skipped, Set_ID S_<opId>_<setNo>),
 * deduplicated by opId and per set by the same skip natural key as set_skip. Usage: node tests/exercise_skip_test.js
 */
const assert = require('assert');
const ApiCore = require('../server/api_core.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { applyReadiness } = require('../rules/applyReadiness.js');
const { weekOf } = require('../rules/volumeWeek.js');
const tabs = require('../schema/tabs.json');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** @type {Record<string, string[]>} */
const columns = {};
for (const t of tabs.tabs) columns[t.tab] = t.columns.map((/** @type {{name:string}} */ c) => c.name);
const schema = { params: { 'hard_set.max_rir': 4 }, rules: { parseWeight, applyReadiness, weekOf }, assistedIds: /** @type {Record<string, boolean>} */ ({}) };
const NOW = '2026-11-10T10:00:00.000Z';
const ctx = { columns, schema, nowIso: NOW };
const state = () => ({ opIds: /** @type {Record<string, string>} */ ({}), naturalKeys: /** @type {string[]} */ ([]) });
/** @param {string} opId @param {Record<string, any>} [over] */
const exSkip = (opId, over) => ({ opId, type: 'exercise_skip', createdAt: NOW, payload: Object.assign({ sessionId: 'SES1', slotId: 'SL1', date: '2026-11-10', setNos: [2, 3, 4], exerciseId: 'EX_bench', exerciseTyped: 'Bankdrücken', role: 'work', exerciseOrder: 1, blockWeek: 3 }, over || {}) });
/** @param {any} op */
const validate = (op) => ApiCore.validateOp(op, schema);
/** @param {any} plan @returns {Record<string, any>[]} */
const setRows = (plan) => (plan.appends.Sets || []).map((/** @type {any[]} */ arr) => Object.fromEntries(columns.Sets.map((c, i) => [c, arr[i]])));

test('exercise_skip is an implemented op type', () => {
  assert.ok(ApiCore.OP_TYPES.includes('exercise_skip'));
  assert.ok(ApiCore.IMPLEMENTED.includes('exercise_skip'));
});

test('validation: setNos must be 1..20 distinct integers within 1..50', () => {
  for (const bad of [undefined, null, 'x', [], [0], [51], [1.5], ['a'], [2, 2], Array.from({ length: 21 }, (_, i) => i + 1)]) {
    const r = validate(exSkip('v1', { setNos: bad }));
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
    assert.strictEqual(!r.ok && r.err.code, 'VALIDATION', JSON.stringify(bad));
  }
  const ok = validate(exSkip('v2', { setNos: [3, 2, 4] }));
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.ok && ok.p.setNos, [2, 3, 4], 'sorted');
  assert.strictEqual(ok.ok && ok.p.status, 'skipped');
});

test('validation: the shared set fields are checked like set_skip', () => {
  assert.strictEqual(validate(exSkip('v3', { sessionId: '' })).ok, false);
  assert.strictEqual(validate(exSkip('v4', { slotId: undefined })).ok, false);
  assert.strictEqual(validate(exSkip('v5', { date: '10.11.2026' })).ok, false);
  assert.strictEqual(validate(exSkip('v6', { role: 'nope' })).ok, false);
});

test('a skip never carries supersedesId (deleting a logged set stays a set_skip)', () => {
  const r = validate(exSkip('v7', { supersedesId: 'S_old' }));
  assert.strictEqual(r.ok && r.p.supersedesId, '');
});

test('planBatch: one skipped Sets row per set, one OpsDedup row, one ack', () => {
  const plan = ApiCore.planBatch([exSkip('e1')], state(), ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  const rows = setRows(plan);
  assert.deepStrictEqual(rows.map((r) => r.Set_ID), ['S_e1_2', 'S_e1_3', 'S_e1_4']);
  assert.deepStrictEqual(rows.map((r) => r.Set_No), [2, 3, 4]);
  for (const r of rows) {
    assert.strictEqual(r.Status, 'skipped'); assert.strictEqual(r.Op_ID, 'e1'); assert.strictEqual(r.Hard_Set, false);
    assert.strictEqual(r.Session_ID, 'SES1'); assert.strictEqual(r.Slot_ID, 'SL1'); assert.strictEqual(r.Exercise_ID, 'EX_bench');
    assert.strictEqual(r.Week_Start, weekOf('2026-11-10')); assert.strictEqual(r.Supersedes_ID, ''); assert.strictEqual(r.Reps, '');
  }
  assert.strictEqual(plan.dedupRows.length, 1);
  assert.deepStrictEqual(plan.results[0].stored.rowRefs, [{ tab: 'Sets', id: 'S_e1_2' }, { tab: 'Sets', id: 'S_e1_3' }, { tab: 'Sets', id: 'S_e1_4' }]);
  assert.strictEqual(plan.results[0].stored.skipped, 3);
  assert.strictEqual(plan.results[0].stored.alreadySkipped, 0);
});

test('replay of the same opId is a duplicate and writes nothing', () => {
  const st = state();
  const first = ApiCore.planBatch([exSkip('e2')], st, ctx);
  st.opIds['e2'] = 'acked';
  const again = ApiCore.planBatch([exSkip('e2')], st, ctx);
  assert.strictEqual(first.results[0].status, 'acked');
  assert.strictEqual(again.results[0].status, 'duplicate');
  assert.strictEqual(setRows(again).length, 0);
});

test('a re-keyed retry with the same sets is a duplicate (natural key), no rows', () => {
  const st = state();
  st.naturalKeys = ['skip:SES1|SL1|2', 'skip:SES1|SL1|3', 'skip:SES1|SL1|4'];
  const plan = ApiCore.planBatch([exSkip('e3')], st, ctx);
  assert.strictEqual(plan.results[0].status, 'duplicate');
  assert.strictEqual(plan.results[0].stored.duplicateOf, 'natural_key');
  assert.strictEqual(setRows(plan).length, 0);
});

test('partial overlap appends only the missing sets', () => {
  const st = state();
  st.naturalKeys = ['skip:SES1|SL1|3'];
  const plan = ApiCore.planBatch([exSkip('e4')], st, ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.deepStrictEqual(setRows(plan).map((r) => r.Set_No), [2, 4]);
  assert.strictEqual(plan.results[0].stored.skipped, 2);
  assert.strictEqual(plan.results[0].stored.alreadySkipped, 1);
});

test('two skips of the same slot in one batch: the second only adds what the first did not', () => {
  const plan = ApiCore.planBatch([exSkip('e5', { setNos: [1, 2] }), exSkip('e6', { setNos: [2, 3] })], state(), ctx);
  assert.deepStrictEqual(setRows(plan).map((r) => r.Set_ID), ['S_e5_1', 'S_e5_2', 'S_e6_3']);
});

test('a skip does not block a logged set of the same slot and number (separate namespace)', () => {
  const log = { opId: 'l1', type: 'set_log', createdAt: NOW, payload: { sessionId: 'SES1', slotId: 'SL1', date: '2026-11-10', setNo: 2, exerciseId: 'EX_bench', exerciseTyped: 'Bankdrücken', role: 'work', weightRaw: '60', reps: 8, rir: 2 } };
  const plan = ApiCore.planBatch([exSkip('e7'), log], state(), ctx);
  assert.deepStrictEqual(plan.results.map((r) => r.status), ['acked', 'acked']);
});

test('a skipped set can be superseded by a delete skip: Supersedes_ID = S_<opId>_<setNo>', () => {
  const del = { opId: 'd1', type: 'set_skip', createdAt: NOW, payload: { sessionId: 'SES1', slotId: 'SL1', date: '2026-11-10', setNo: 2, exerciseId: 'EX_bench', exerciseTyped: 'Bankdrücken', role: 'work', supersedesId: 'S_e8_2', notes: 'deleted' } };
  const plan = ApiCore.planBatch([exSkip('e8'), del], state(), ctx);
  assert.strictEqual(plan.results[1].status, 'acked');
  assert.strictEqual(setRows(plan)[3].Supersedes_ID, 'S_e8_2');
});

test('a superset skip writes Round = set number per row (payload round is the first row\'s)', () => {
  const plan = ApiCore.planBatch([exSkip('e9', { supersetGroup: 'A', round: 1, setNos: [1, 2, 3] })], state(), ctx);
  assert.deepStrictEqual(setRows(plan).map((r) => r.Round), [1, 2, 3]);
  assert.deepStrictEqual(setRows(ApiCore.planBatch([exSkip('e10', { setNos: [1, 2] })], state(), ctx)).map((r) => r.Round), ['', '']);
});

test('missing provenance column: the ack carries the warning like set_skip', () => {
  const cols = Object.assign({}, columns, { Sets: columns.Sets.filter((c) => c !== 'Feedback_Source') });
  const plan = ApiCore.planBatch([exSkip('e11')], state(), Object.assign({}, ctx, { columns: cols }));
  assert.strictEqual(plan.results[0].stored.warnings[0].code, 'learning_provenance_column_missing');
});

test('Api.gs reads exercise_skip ops when it loads the natural keys of touched sessions', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server', 'Api.gs'), 'utf8');
  const m = /function Api_naturalKeys_[\s\S]*?\n\}/.exec(src);
  assert.ok(m, 'Api_naturalKeys_ found');
  assert.ok(/exercise_skip/.test(m ? m[0] : ''), 'exercise_skip is among the op types that load keys');
});

if (failed) { console.log('\n' + failed + ' test(s) failed'); process.exit(1); }
console.log('\nall exercise_skip tests passed');
