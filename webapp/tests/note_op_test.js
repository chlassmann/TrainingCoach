// @ts-check
'use strict';
/**
 * P7-6: note = queue op that appends ONE ChatLog row (TAB-31, Role user, Session_ID), no schema change. Usage: node tests/note_op_test.js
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
const schema = { params: {}, rules: { parseWeight, applyReadiness, weekOf }, assistedIds: /** @type {Record<string, boolean>} */ ({}) };
const NOW = '2026-11-10T10:00:00.000Z';
const ctx = { columns, schema, nowIso: NOW };
/** @param {string} opId @param {Record<string, any>} [over] */
const noteOp = (opId, over) => ({ opId, type: 'note', createdAt: NOW, payload: Object.assign({ text: 'Schulter zwickt beim Bankdrücken', sessionId: 'S_1' }, over || {}) });
/** @param {string[]} [msgIds] @param {Record<string, any>} [opIds] */
const state = (msgIds, opIds) => ({ opIds: Object.assign({}, opIds || {}), naturalKeys: /** @type {string[]} */ ([]), chatMsgIds: msgIds || [] });
/** @param {any[][]} rows */
const objs = (rows) => (rows || []).map((r) => Object.fromEntries(columns.ChatLog.map((c, i) => [c, r[i]])));

test('note is implemented', () => {
  assert.ok(ApiCore.OP_TYPES.includes('note') && ApiCore.IMPLEMENTED.includes('note'));
});

test('validation: text required (capped 1000, formula guard), sessionId optional but id-shaped', () => {
  const v = (/** @type {any} */ over) => ApiCore.validateOp(noteOp('o_1', over), schema);
  assert.strictEqual(v({}).ok, true);
  assert.strictEqual(v({ sessionId: undefined }).ok, true);
  for (const bad of [{ text: '' }, { text: '   ' }, { text: undefined }, { sessionId: '-x' }]) {
    const r = v(bad);
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
    assert.strictEqual(/** @type {any} */ (r).err.code, 'VALIDATION');
  }
  assert.strictEqual(/** @type {any} */ (v({ text: 'x'.repeat(2000) })).p.text.length, 1000);
  assert.strictEqual(/** @type {any} */ (v({ text: '=1+1' })).p.text, "'=1+1");
});

test('ack: one ChatLog row (Role user, Session_ID), one OpsDedup row, nothing else', () => {
  const plan = ApiCore.planBatch([noteOp('op-n1')], state(), ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.deepStrictEqual(plan.results[0].stored, { rowRef: { tab: 'ChatLog', id: 'CL_op-n1' } });
  assert.deepStrictEqual(Object.keys(plan.appends), ['ChatLog']);
  const row = objs(plan.appends.ChatLog);
  assert.strictEqual(row.length, 1);
  assert.deepStrictEqual([row[0].Msg_ID, row[0].Role, row[0].Session_ID, row[0].Text, row[0].Ts], ['CL_op-n1', 'user', 'S_1', 'Schulter zwickt beim Bankdrücken', NOW]);
  assert.strictEqual(plan.dedupRows.length, 1);
  assert.deepStrictEqual(plan.updates, []);
});

test('note without sessionId stores an empty Session_ID', () => {
  const plan = ApiCore.planBatch([noteOp('op-n2', { sessionId: undefined })], state(), ctx);
  assert.strictEqual(objs(plan.appends.ChatLog)[0].Session_ID, '');
});

test('retry: the same opId twice appends once (OpsDedup), also within one batch', () => {
  const op = noteOp('op-n3');
  const first = ApiCore.planBatch([op], state(), ctx);
  /** @type {Record<string, string>} */ const known = {};
  first.dedupRows.forEach((r) => { known[r[columns.OpsDedup.indexOf('Op_ID')]] = r[columns.OpsDedup.indexOf('Result_Json')]; });
  const second = ApiCore.planBatch([op], state([], known), ctx);
  assert.strictEqual(second.results[0].status, 'duplicate');
  assert.deepStrictEqual(second.appends, {});
  const inBatch = ApiCore.planBatch([op, op], state(), ctx);
  assert.deepStrictEqual(inBatch.results.map((r) => r.status), ['acked', 'duplicate']);
  assert.strictEqual(inBatch.appends.ChatLog.length, 1);
});

test('crash between the ChatLog append and the OpsDedup row: retry answers duplicate, no second line', () => {
  const plan = ApiCore.planBatch([noteOp('op-n4')], state(['CL_op-n4']), ctx);
  assert.strictEqual(plan.results[0].status, 'duplicate');
  assert.deepStrictEqual(plan.appends, {});
  assert.strictEqual(plan.dedupRows.length, 1);
});

test('missing ChatLog tab or state fails only that op, retryable', () => {
  const plan = ApiCore.planBatch([noteOp('op-n5')], { opIds: {}, naturalKeys: [] }, ctx);
  assert.strictEqual(plan.results[0].status, 'failed');
  assert.strictEqual(plan.results[0].err && plan.results[0].err.retryable, true);
});

test('Api.gs wiring: ChatLog Msg_ID tail read only when the batch has a note', () => {
  const gs = fs.readFileSync(path.join(__dirname, '../server/Api.gs'), 'utf8');
  assert.ok(/hasNote = ops\.some\(function \(op\) \{ return op && op\.type === 'note'/.test(gs));
  assert.ok(/if \(noteNeedsChatLog\) tabs\.push\('ChatLog'\)/.test(gs));
  assert.ok(/state\.chatMsgIds = Api_columnTail_\(Api_sheet_\(ss, 'ChatLog'\), columns\.ChatLog, 'Msg_ID', API_OPS_WINDOW_ROWS\)/.test(gs));
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all ok');
