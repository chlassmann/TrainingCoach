// @ts-check
'use strict';
/**
 * P7-3: exercise_add = declare an unplanned exercise slot of a session. Writes ONE ChangeLog row (Entity plan, Action update, Source user)
 * and NO Sets rows: placeholder rows would be counted by the volume reader. The sets arrive later as set_add ops under the same Slot_ID.
 * Usage: node tests/exercise_add_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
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
/** @param {Record<string, any>} [over] */
const state = (over) => Object.assign({ opIds: /** @type {Record<string, string>} */ ({}), naturalKeys: /** @type {string[]} */ ([]), changeLog: /** @type {any[]} */ ([]), exerciseAlias: /** @type {Record<string, string>} */ ({}) }, over || {});
/** @param {string} opId @param {Record<string, any>} [over] */
const exAdd = (opId, over) => ({ opId, type: 'exercise_add', createdAt: NOW, payload: Object.assign({ sessionId: 'SES1', slotId: 'xSL1', exerciseId: 'EX_curl', exerciseTyped: 'Bizepscurl', sets: 3 }, over || {}) });
/** @param {any} op */
const validate = (op) => ApiCore.validateOp(op, schema);
/** @param {any} plan @param {string} tab @returns {Record<string, any>[]} */
const rowsOf = (plan, tab) => (plan.appends[tab] || []).map((/** @type {any[]} */ arr) => Object.fromEntries(columns[tab].map((c, i) => [c, arr[i]])));

test('exercise_add is an implemented op type', () => {
  assert.ok(ApiCore.OP_TYPES.includes('exercise_add'));
  assert.ok(ApiCore.IMPLEMENTED.includes('exercise_add'));
});

test('validation: sessionId and slotId are required ids', () => {
  assert.strictEqual(validate(exAdd('v1', { sessionId: '' })).ok, false);
  assert.strictEqual(validate(exAdd('v2', { slotId: undefined })).ok, false);
  assert.strictEqual(validate(exAdd('v3', { slotId: 'a b' })).ok, false);
});

test('validation: an exerciseId or a typed name is required', () => {
  assert.strictEqual(validate(exAdd('v4', { exerciseId: undefined, exerciseTyped: undefined })).ok, false);
  assert.strictEqual(validate(exAdd('v5', { exerciseId: '', exerciseTyped: '   ' })).ok, false);
  assert.strictEqual(validate(exAdd('v6', { exerciseId: undefined })).ok, true, 'typed name alone');
  assert.strictEqual(validate(exAdd('v7', { exerciseTyped: undefined })).ok, true, 'id alone');
});

test('validation: sets must be an integer 1..10', () => {
  for (const bad of [0, 11, 2.5, 'x', null, undefined, -1]) assert.strictEqual(validate(exAdd('v8', { sets: bad })).ok, false, String(bad));
  for (const good of [1, 3, 10, '4']) assert.strictEqual(validate(exAdd('v9', { sets: good })).ok, true, String(good));
});

test('validation: typed text is trimmed and capped, sets are normalised to a number', () => {
  const r = validate(exAdd('v10', { exerciseTyped: '  Bizeps\u0000curl  ', sets: '4' }));
  assert.ok(r.ok);
  assert.strictEqual(r.ok && typeof r.p.sets, 'number');
  assert.ok(r.ok && r.p.exerciseTyped.length <= 200 && r.p.exerciseTyped === r.p.exerciseTyped.trim());
});

test('planBatch: exactly one ChangeLog row and no Sets rows', () => {
  const plan = ApiCore.planBatch([exAdd('a1')], state(), ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.strictEqual((plan.appends.Sets || []).length, 0);
  const ch = rowsOf(plan, 'ChangeLog');
  assert.strictEqual(ch.length, 1);
  assert.strictEqual(ch[0].Entity, 'plan');
  assert.strictEqual(ch[0].Action, 'update');
  assert.strictEqual(ch[0].Source, 'user');
  assert.strictEqual(ch[0].Entity_ID, 'SES1');
  assert.strictEqual(ch[0].Proposal_ID, '');
  assert.strictEqual(ch[0].Ts, NOW);
  assert.ok(ch[0].Reason && ch[0].Reason.length > 0);
  const after = JSON.parse(ch[0].After_Json);
  assert.deepStrictEqual(after.exerciseAdd, { slotId: 'xSL1', exerciseId: 'EX_curl', exerciseTyped: 'Bizepscurl', sets: 3, scheme: 'std', mapped: true });
  assert.strictEqual(plan.dedupRows.length, 1);
});

test('the Change_ID is derived from session and slot, not from the opId', () => {
  const a = rowsOf(ApiCore.planBatch([exAdd('a2')], state(), ctx), 'ChangeLog')[0];
  const b = rowsOf(ApiCore.planBatch([exAdd('a3')], state(), ctx), 'ChangeLog')[0];
  assert.strictEqual(a.Change_ID, b.Change_ID);
  assert.ok(/^CHG_ADD_/.test(a.Change_ID));
  assert.ok(a.Change_ID.indexOf('SES1') > 0 && a.Change_ID.indexOf('xSL1') > 0);
  assert.ok(/^[A-Za-z0-9_.:-]+$/.test(a.Change_ID));
});

test('the ack reports the change id and whether the exercise is mapped', () => {
  const stored = ApiCore.planBatch([exAdd('a4')], state(), ctx).results[0].stored;
  assert.strictEqual(stored.rowRef.tab, 'ChangeLog');
  assert.strictEqual(stored.mapped, true);
  assert.strictEqual(stored.exerciseId, 'EX_curl');
});

test('replay of the same opId is a duplicate and writes nothing', () => {
  const st = state();
  const first = ApiCore.planBatch([exAdd('r1')], st, ctx);
  st.opIds['r1'] = 'acked';
  const again = ApiCore.planBatch([exAdd('r1')], st, ctx);
  assert.strictEqual(first.results[0].status, 'acked');
  assert.strictEqual(again.results[0].status, 'duplicate');
  assert.strictEqual((again.appends.ChangeLog || []).length, 0);
});

test('a re-keyed retry (new opId, same session+slot) is a duplicate via the ChangeLog state', () => {
  const st = state();
  st.changeLog = rowsOf(ApiCore.planBatch([exAdd('r2')], state(), ctx), 'ChangeLog');
  const plan = ApiCore.planBatch([exAdd('r3')], st, ctx);
  assert.strictEqual(plan.results[0].status, 'duplicate');
  assert.strictEqual(plan.results[0].stored.duplicateOf, 'change_id');
  assert.strictEqual((plan.appends.ChangeLog || []).length, 0);
});

test('two adds of the same slot in one batch write one ChangeLog row', () => {
  const plan = ApiCore.planBatch([exAdd('b1'), exAdd('b2')], state(), ctx);
  assert.deepStrictEqual(plan.results.map((r) => r.status), ['acked', 'duplicate']);
  assert.strictEqual(rowsOf(plan, 'ChangeLog').length, 1);
});

test('two different slots in one session write two ChangeLog rows', () => {
  const plan = ApiCore.planBatch([exAdd('c1'), exAdd('c2', { slotId: 'xSL2' })], state(), ctx);
  assert.deepStrictEqual(plan.results.map((r) => r.status), ['acked', 'acked']);
  assert.strictEqual(rowsOf(plan, 'ChangeLog').length, 2);
});

test('typed name without id: an exact alias hit maps it (case and spacing normalised)', () => {
  const st = state({ exerciseAlias: { 'bizeps curl': 'EX_curl' } });
  const plan = ApiCore.planBatch([exAdd('t1', { exerciseId: undefined, exerciseTyped: '  Bizeps   CURL ' })], st, ctx);
  const stored = plan.results[0].stored;
  assert.strictEqual(stored.mapped, true);
  assert.strictEqual(stored.exerciseId, 'EX_curl');
  const after = JSON.parse(rowsOf(plan, 'ChangeLog')[0].After_Json);
  assert.strictEqual(after.exerciseAdd.exerciseId, 'EX_curl');
  assert.strictEqual(after.exerciseAdd.mapped, true);
});

test('typed name without id: no alias hit stays unmapped (empty id), still acked', () => {
  const plan = ApiCore.planBatch([exAdd('t2', { exerciseId: undefined, exerciseTyped: 'Zottelcurl' })], state(), ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.strictEqual(plan.results[0].stored.mapped, false);
  assert.strictEqual(plan.results[0].stored.exerciseId, '');
  const after = JSON.parse(rowsOf(plan, 'ChangeLog')[0].After_Json);
  assert.strictEqual(after.exerciseAdd.mapped, false);
  assert.strictEqual(after.exerciseAdd.exerciseId, '');
});

test('a typed name starting with a formula character still hits its alias (safeText guard undone for the lookup)', () => {
  const st = state({ exerciseAlias: { '-curl': 'EX_curl' } });
  const plan = ApiCore.planBatch([exAdd('t4', { exerciseId: undefined, exerciseTyped: '-Curl' })], st, ctx);
  assert.strictEqual(plan.results[0].stored.exerciseId, 'EX_curl');
});

test('without an alias table in the state a typed name is unmapped, not an error', () => {
  const st = state({ exerciseAlias: undefined });
  const plan = ApiCore.planBatch([exAdd('t3', { exerciseId: undefined })], st, ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.strictEqual(plan.results[0].stored.mapped, false);
});

test('missing ChangeLog column: failed INTERNAL retryable, nothing written, no OpsDedup row', () => {
  const cols = Object.assign({}, columns); delete cols.ChangeLog;
  const plan = ApiCore.planBatch([exAdd('m1')], state(), Object.assign({}, ctx, { columns: cols }));
  assert.strictEqual(plan.results[0].status, 'failed');
  assert.strictEqual(plan.results[0].err && plan.results[0].err.code, 'INTERNAL');
  assert.strictEqual(plan.results[0].err && plan.results[0].err.retryable, true);
  assert.strictEqual(plan.dedupRows.length, 0);
});

test('Api.gs loads ChangeLog (and ExerciseAlias) for exercise_add batches, independent of other ops', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'Api.gs'), 'utf8');
  const start = src.indexOf("var tabs = ['Sets'");
  assert.ok(start > 0, 'tabs block found');
  const block = src.slice(start, src.indexOf('var state = {', start) + 2000);
  assert.ok(/exercise_add/.test(block), 'exercise_add is checked');
  assert.ok(/ExerciseAlias/.test(block), 'ExerciseAlias is read');
  assert.ok(/state\.exerciseAlias\s*=/.test(block), 'state.exerciseAlias is set');
  assert.ok(/state\.changeLog\s*=/.test(block));
  assert.ok(/getSheetByName\('ChangeLog'\)/.test(block) && /getSheetByName\('ExerciseAlias'\)/.test(block), 'missing tabs degrade per op instead of failing the whole batch');
  assert.ok(/!op\.payload\.exerciseId/.test(block), 'the alias table is read only for typed names');
  // ChangeLog must not be pushed twice (outlook_save + exercise_add in one batch) and must not sit in a mutually exclusive else-if chain
  assert.ok(!/else if \(ops\.some\(function \(op\) \{ return op && op\.type === 'session_start'/.test(block), 'no else-if chain for the ChangeLog tab');
});

if (failed) { console.log('\n' + failed + ' test(s) failed'); process.exit(1); }
console.log('\nall exercise_add tests passed');
