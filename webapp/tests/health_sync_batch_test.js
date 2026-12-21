'use strict';
const assert = require('assert');
const ApiCore = require('../server/api_core.js');
const ScreensCore = require('../server/screens_core.js');
const HealthSyncCore = require('../server/health_sync_core.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { applyReadiness } = require('../rules/applyReadiness.js');
const { weekOf } = require('../rules/volumeWeek.js');
const tabs = require('../schema/tabs.json');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** @type {Record<string,string[]>} */
const columns = {};
for (const tab of tabs.tabs) columns[tab.tab] = tab.columns.map((/** @type {{name:string}} */ column) => column.name);
const NOW = '2026-12-21T10:00:00.000Z';
const DATE = '2026-12-10';
const WEEK = weekOf(DATE);
const VALUES = { weight: 69.65, kcal: 2400, protein: 140 };
const flagRow = HealthSyncCore.planAppends([{ day: DATE, values: VALUES, hint: 'Bitte prüfen' }], [], NOW).rows[0];
const schema = { params: {}, rules: { parseWeight, applyReadiness, weekOf }, assistedIds: {} };
const state = () => /** @type {any} */ ({ opIds: {}, naturalKeys: [], body: {}, bodyFailed: {} });
const context = (rows = [flagRow]) => ({ columns, schema, nowIso: NOW, screensCore: ScreensCore, healthFlags: rows });
/** @param {string} opId @param {string} mode @param {any} values @param {boolean} [confirm] */
const bodyOp = (opId, mode, values, confirm = true) => ({ opId, type: 'body_week', payload: { weekStart: WEEK, days: { [DATE]: values }, source: 'healthsync', confirm, healthFlagId: flagRow.DQ_ID, healthFlagMode: mode } });

test('accept writes BodyMetrics and resolves the flag only after a successful body_week', () => {
  const plan = ApiCore.planBatch([bodyOp('OP_accept_1', 'accept', VALUES)], state(), context());
  assert.strictEqual(plan.results[0].status, 'acked', JSON.stringify(plan.results[0]));
  assert.strictEqual((plan.appends.BodyMetrics || []).length, 1);
  assert.deepStrictEqual(plan.updates.filter((update) => update.tab === 'DataQuality'), [{ tab: 'DataQuality', keyCol: 'DQ_ID', key: flagRow.DQ_ID, values: { Status: 'resolved' } }]);
  assert.strictEqual(plan.dedupRows.length, 1);
});

test('accept with changed values is rejected without any write', () => {
  const plan = ApiCore.planBatch([bodyOp('OP_accept_2', 'accept', { ...VALUES, kcal: 2401 })], state(), context());
  assert.strictEqual(plan.results[0].status, 'rejected');
  assert.match(String(plan.results[0].err && plan.results[0].err.msg), /Korrigieren/);
  assert.deepStrictEqual(plan.appends, {});
  assert.deepStrictEqual(plan.updates, []);
  assert.deepStrictEqual(plan.dedupRows, []);
});

test('correct allows edited values but a soft rejection leaves the flag open', () => {
  const soft = ApiCore.planBatch([bodyOp('OP_correct_1', 'correct', { kcal: 1390 }, false)], state(), context());
  assert.strictEqual(soft.results[0].status, 'rejected');
  assert.strictEqual(soft.results[0].err && soft.results[0].err.confirmable, true);
  assert.deepStrictEqual(soft.updates, []);
  const confirmed = ApiCore.planBatch([bodyOp('OP_correct_2', 'correct', { kcal: 1390 }, true)], state(), context());
  assert.strictEqual(confirmed.results[0].status, 'acked', JSON.stringify(confirmed.results[0]));
  assert.strictEqual(confirmed.updates.filter((update) => update.tab === 'DataQuality')[0].values.Status, 'resolved');
});

/** @param {string} opId @param {string} flagStatus */
function crashedAccept(opId, flagStatus) {
  const op = bodyOp(opId, 'accept', VALUES);
  const first = ApiCore.planBatch([op], state(), context());
  assert.strictEqual(first.results[0].status, 'acked', JSON.stringify(first.results[0]));
  const row = /** @type {any} */ ({});
  columns.BodyMetrics.forEach((name, index) => { row[name] = first.appends.BodyMetrics[0][index]; });
  assert.strictEqual(row.ID, 'B_' + opId + '_20261210');
  const current = ScreensCore.latestBodyWeeks([row])[0];
  const st = state();
  st.body[WEEK] = ScreensCore.bodyState([current], WEEK);
  return { op, st, rows: [{ ...flagRow, Status: flagStatus }] };
}

test('a crash after BodyMetrics before flag resolution replays the real day row and heals OpsDedup', () => {
  const crashed = crashedAccept('OP_accept_3', 'open');
  const plan = ApiCore.planBatch([crashed.op], crashed.st, context(crashed.rows));
  assert.strictEqual(plan.results[0].status, 'duplicate', JSON.stringify(plan.results[0]));
  assert.strictEqual(plan.results[0].stored.rowRef.id, 'B_OP_accept_3_20261210');
  assert.deepStrictEqual(plan.appends, {});
  assert.strictEqual(plan.dedupRows.length, 1);
  assert.deepStrictEqual(plan.updates, [{ tab: 'DataQuality', keyCol: 'DQ_ID', key: flagRow.DQ_ID, values: { Status: 'resolved' } }]);
});

test('a crash after flag resolution before OpsDedup is accepted without writing the flag twice', () => {
  const crashed = crashedAccept('OP_accept_4', 'resolved');
  const plan = ApiCore.planBatch([crashed.op], crashed.st, context(crashed.rows));
  assert.strictEqual(plan.results[0].status, 'duplicate', JSON.stringify(plan.results[0]));
  assert.deepStrictEqual(plan.appends, {});
  assert.deepStrictEqual(plan.updates, []);
  assert.strictEqual(plan.dedupRows.length, 1);
});

test('a changed retry never masquerades as a crash replay', () => {
  const crashed = crashedAccept('OP_accept_5', 'resolved');
  const changed = bodyOp('OP_accept_5', 'correct', { ...VALUES, weight: 70.25 });
  const plan = ApiCore.planBatch([changed], crashed.st, context(crashed.rows));
  assert.strictEqual(plan.results[0].status, 'rejected');
  assert.deepStrictEqual(plan.appends, {});
  assert.deepStrictEqual(plan.updates, []);
  assert.deepStrictEqual(plan.dedupRows, []);
});

test('discard is idempotent per opId and per already ignored flag', () => {
  const op = { opId: 'OP_discard_1', type: 'health_flag_discard', payload: { flagId: flagRow.DQ_ID } };
  const first = ApiCore.planBatch([op], state(), context());
  assert.strictEqual(first.results[0].status, 'acked', JSON.stringify(first.results[0]));
  assert.deepStrictEqual(first.updates, [{ tab: 'DataQuality', keyCol: 'DQ_ID', key: flagRow.DQ_ID, values: { Status: 'ignored' } }]);
  assert.deepStrictEqual(first.appends, {});
  const replay = ApiCore.planBatch([op], { ...state(), opIds: { [op.opId]: first.results[0].stored } }, context());
  assert.strictEqual(replay.results[0].status, 'duplicate');
  assert.deepStrictEqual(replay.updates, []);
  const second = ApiCore.planBatch([{ ...op, opId: 'OP_discard_2' }], state(), context([{ ...flagRow, Status: 'ignored' }]));
  assert.strictEqual(second.results[0].status, 'acked');
  assert.deepStrictEqual(second.updates, []);
  const resolved = ApiCore.planBatch([{ ...op, opId: 'OP_discard_3' }], state(), context([{ ...flagRow, Status: 'resolved' }]));
  assert.strictEqual(resolved.results[0].status, 'rejected');
});

test('unknown flags and malformed discard ids never write', () => {
  const missing = ApiCore.planBatch([{ opId: 'OP_discard_4', type: 'health_flag_discard', payload: { flagId: 'DQ-HS-2026-12-10-deadbeef' } }], state(), context());
  assert.strictEqual(missing.results[0].status, 'rejected');
  assert.strictEqual(missing.results[0].err && missing.results[0].err.code, 'NOT_FOUND');
  const invalid = ApiCore.planBatch([{ opId: 'OP_discard_5', type: 'health_flag_discard', payload: { flagId: '-bad' } }], state(), context());
  assert.strictEqual(invalid.results[0].status, 'rejected');
  assert.deepStrictEqual(invalid.updates, []);
});

if (failed) { console.error(failed + ' health_sync_batch tests FAILED'); process.exit(1); }
console.log('all health_sync_batch tests passed');
