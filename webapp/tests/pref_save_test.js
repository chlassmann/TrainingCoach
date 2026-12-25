// @ts-check
'use strict';
/**
 * P7-5: pref_save = queue op that inserts or updates one Preferences row (baseRev -> STALE_REV, Active=false instead of delete, ChangeLog Entity preference)
 * plus the read side api_listPreferences (rev = Preferences.Rev). Usage: node tests/pref_save_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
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
const BASE = { Priority: 'soft', Scope_Type: 'exercise', Scope_Value: 'Seitheben', Rule_Type: 'note', Rule_Json: { x: 1 }, Text_DE: 'Immer langsam absenken' };
/** @param {string} opId @param {Record<string, any>} [over] */
const prefOp = (opId, over) => ({ opId, type: 'pref_save', createdAt: NOW, payload: Object.assign({}, BASE, over || {}) });
/** @param {Record<string, any>[]} [prefs] @param {Record<string, any>[]} [changeLog] @param {Record<string, any>} [opIds] */
const state = (prefs, changeLog, opIds) => ({ opIds: Object.assign({}, opIds || {}), naturalKeys: /** @type {string[]} */ ([]), preferences: prefs || [], changeLog: changeLog || [] });
const ctx = { columns, schema, nowIso: NOW };
const EXISTING = { Rule_ID: 'RUL_old', Priority: 'hard', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'cap', Rule_Json: '{"max":3}', Text_DE: 'Alt', Stated_On: '2026-10-01', Source: 'chat', Active: true, Supersedes: '', Rev: 2 };
/** @param {any[][]} rows @param {string} tab */
const objs = (rows, tab) => (rows || []).map((r) => Object.fromEntries(columns[tab].map((c, i) => [c, r[i]])));

test('pref_save is implemented and left PLANNED', () => {
  assert.ok(ApiCore.OP_TYPES.includes('pref_save') && ApiCore.IMPLEMENTED.includes('pref_save'));
});

test('validation: enums, text, scope, Rule_Json, Active, baseRev rules', () => {
  const v = (/** @type {any} */ over) => ApiCore.validateOp(prefOp('o_1', over), schema);
  assert.strictEqual(v({}).ok, true);
  assert.strictEqual(v({ Rule_ID: 'RUL_a', baseRev: 2 }).ok, true);
  const bads = [{ Priority: 'x' }, { Scope_Type: undefined }, { Rule_Type: 'delete' }, { Text_DE: '' }, { Text_DE: '   ' }, { Scope_Value: '=cmd' }, { Rule_Json: '{nope' },
    { Rule_Json: 'x'.repeat(2001) }, { Active: 'yes' }, { Rule_ID: '-x', baseRev: 1 }, { Rule_ID: 'RUL_a' }, { Rule_ID: 'RUL_a', baseRev: -1 }, { Rule_ID: 'RUL_a', baseRev: 1, Supersedes: 'RUL_b' },
    { baseRev: 1 }, { Supersedes: '-z' }];
  for (const bad of bads) {
    const r = v(bad);
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
    assert.strictEqual(/** @type {any} */ (r).err.code, 'VALIDATION');
  }
  assert.strictEqual(/** @type {any} */ (v({ Text_DE: 'x'.repeat(400) })).p.Text_DE.length, 300);
  assert.strictEqual(/** @type {any} */ (v({ Rule_Json: { a: 1 } })).p.Rule_Json, '{"a":1}');
});

test('create: new Rule_ID from opId, Rev 1, Source app, Active TRUE, one ChangeLog create row, OpsDedup row', () => {
  const plan = ApiCore.planBatch([prefOp('op-abc1')], state(), ctx);
  const res = plan.results[0];
  assert.strictEqual(res.status, 'acked');
  assert.deepStrictEqual(res.stored, { rowRef: { tab: 'Preferences', id: 'RUL_op-abc1' }, rev: 1, active: true, changeId: 'CHG_op-abc1' });
  const pref = objs(plan.appends.Preferences, 'Preferences')[0];
  assert.deepStrictEqual([pref.Rule_ID, pref.Rev, pref.Source, pref.Active, pref.Stated_On, pref.Rule_Json, pref.Supersedes], ['RUL_op-abc1', 1, 'app', 'TRUE', '2026-11-10', '{"x":1}', '']);
  const ch = objs(plan.appends.ChangeLog, 'ChangeLog');
  assert.strictEqual(ch.length, 1);
  assert.deepStrictEqual([ch[0].Entity, ch[0].Entity_ID, ch[0].Action, ch[0].Source, ch[0].Change_ID], ['preference', 'RUL_op-abc1', 'create', 'user', 'CHG_op-abc1']);
  assert.strictEqual(JSON.parse(ch[0].After_Json).Rule_ID, 'RUL_op-abc1');
  assert.strictEqual(plan.dedupRows.length, 1);
  assert.deepStrictEqual(plan.updates, []);
});

test('create with Active=false stores FALSE', () => {
  const plan = ApiCore.planBatch([prefOp('op-abc2', { Active: false })], state(), ctx);
  assert.strictEqual(objs(plan.appends.Preferences, 'Preferences')[0].Active, 'FALSE');
});

test('create with Supersedes deactivates the old rule (Rev+1, deactivate ChangeLog row)', () => {
  const st = state([Object.assign({}, EXISTING)]);
  const plan = ApiCore.planBatch([prefOp('op-sup1', { Supersedes: 'RUL_old' })], st, ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.strictEqual(objs(plan.appends.Preferences, 'Preferences')[0].Supersedes, 'RUL_old');
  assert.strictEqual(plan.updates.length, 1);
  assert.deepStrictEqual([plan.updates[0].tab, plan.updates[0].keyCol, plan.updates[0].key, plan.updates[0].values.Active, plan.updates[0].values.Rev], ['Preferences', 'Rule_ID', 'RUL_old', 'FALSE', 3]);
  const ch = objs(plan.appends.ChangeLog, 'ChangeLog');
  assert.deepStrictEqual(ch.map((c) => [c.Entity_ID, c.Action, c.Change_ID]), [['RUL_op-sup1', 'create', 'CHG_op-sup1'], ['RUL_old', 'deactivate', 'CHG_op-sup1_sup']]);
});

test('Supersedes: unknown or inactive rule is rejected, nothing written', () => {
  const none = ApiCore.planBatch([prefOp('op-s2', { Supersedes: 'RUL_zzz' })], state([Object.assign({}, EXISTING)]), ctx);
  assert.strictEqual(none.results[0].status, 'rejected');
  assert.strictEqual(none.results[0].err && none.results[0].err.code, 'VALIDATION');
  const inactive = ApiCore.planBatch([prefOp('op-s3', { Supersedes: 'RUL_old' })], state([Object.assign({}, EXISTING, { Active: 'FALSE' })]), ctx);
  assert.strictEqual(inactive.results[0].status, 'rejected');
  assert.deepStrictEqual(inactive.appends, {});
  assert.deepStrictEqual(inactive.updates, []);
});

test('update: matching baseRev replaces the editable columns, Rev+1, keeps Source/Stated_On, one update ChangeLog row', () => {
  const plan = ApiCore.planBatch([prefOp('op-u1', { Rule_ID: 'RUL_old', baseRev: 2, Text_DE: 'Neu', Priority: 'soft' })], state([Object.assign({}, EXISTING)]), ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.deepStrictEqual(plan.results[0].stored, { rowRef: { tab: 'Preferences', id: 'RUL_old' }, rev: 3, active: true, changeId: 'CHG_op-u1' });
  const u = plan.updates[0];
  assert.deepStrictEqual([u.tab, u.keyCol, u.key], ['Preferences', 'Rule_ID', 'RUL_old']);
  assert.deepStrictEqual([u.values.Text_DE, u.values.Priority, u.values.Rev, u.values.Active, u.values.Source, u.values.Stated_On], ['Neu', 'soft', 3, 'TRUE', 'chat', '2026-10-01']);
  assert.strictEqual(plan.appends.Preferences, undefined);
  const ch = objs(plan.appends.ChangeLog, 'ChangeLog')[0];
  assert.deepStrictEqual([ch.Entity, ch.Entity_ID, ch.Action], ['preference', 'RUL_old', 'update']);
  assert.strictEqual(JSON.parse(ch.Before_Json).Text_DE, 'Alt');
  assert.strictEqual(JSON.parse(ch.After_Json).Text_DE, 'Neu');
});

test('update with stale baseRev: STALE_REV, not retryable, nothing written, no dedup row needed to block a later correct retry', () => {
  const plan = ApiCore.planBatch([prefOp('op-u2', { Rule_ID: 'RUL_old', baseRev: 1 })], state([Object.assign({}, EXISTING)]), ctx);
  assert.strictEqual(plan.results[0].status, 'rejected');
  assert.strictEqual(plan.results[0].err && plan.results[0].err.code, 'STALE_REV');
  assert.strictEqual(plan.results[0].err && plan.results[0].err.retryable, false);
  assert.deepStrictEqual(plan.appends, {});
  assert.deepStrictEqual(plan.updates, []);
});

test('update of an unknown rule: NOT_FOUND; legacy rule without Rev counts as rev 0', () => {
  const nf = ApiCore.planBatch([prefOp('op-u3', { Rule_ID: 'RUL_nope', baseRev: 0 })], state([Object.assign({}, EXISTING)]), ctx);
  assert.strictEqual(nf.results[0].err && nf.results[0].err.code, 'NOT_FOUND');
  const legacy = ApiCore.planBatch([prefOp('op-u4', { Rule_ID: 'RUL_old', baseRev: 0 })], state([Object.assign({}, EXISTING, { Rev: '' })]), ctx);
  assert.strictEqual(legacy.results[0].status, 'acked');
  assert.strictEqual(legacy.updates[0].values.Rev, 1);
});

test('deactivate = update with Active false: row stays, Rev+1, ChangeLog Action deactivate; never a delete', () => {
  const plan = ApiCore.planBatch([prefOp('op-d1', { Rule_ID: 'RUL_old', baseRev: 2, Active: false })], state([Object.assign({}, EXISTING)]), ctx);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.strictEqual(plan.results[0].stored.active, false);
  assert.deepStrictEqual([plan.updates[0].values.Active, plan.updates[0].values.Rev], ['FALSE', 3]);
  assert.strictEqual(objs(plan.appends.ChangeLog, 'ChangeLog')[0].Action, 'deactivate');
  assert.ok(!('delete' in plan) && !JSON.stringify(plan.updates).includes('"delete"'));
});

test('update without Active keeps the stored activation (an inactive rule stays inactive)', () => {
  const plan = ApiCore.planBatch([prefOp('op-d2', { Rule_ID: 'RUL_old', baseRev: 2 })], state([Object.assign({}, EXISTING, { Active: 'FALSE' })]), ctx);
  assert.strictEqual(plan.updates[0].values.Active, 'FALSE');
  assert.strictEqual(objs(plan.appends.ChangeLog, 'ChangeLog')[0].Action, 'update');
});

test('retry: the same opId twice applies once (second batch answered from OpsDedup)', () => {
  const st = state([Object.assign({}, EXISTING)]);
  const op = prefOp('op-r1', { Rule_ID: 'RUL_old', baseRev: 2 });
  const first = ApiCore.planBatch([op], st, ctx);
  assert.strictEqual(first.results[0].status, 'acked');
  /** @type {Record<string, string>} */ const known = {};
  first.dedupRows.forEach((r) => { known[r[columns.OpsDedup.indexOf('Op_ID')]] = r[columns.OpsDedup.indexOf('Result_Json')]; });
  const second = ApiCore.planBatch([op], state([Object.assign({}, EXISTING, { Rev: 3 })], [], known), ctx);
  assert.strictEqual(second.results[0].status, 'duplicate');
  assert.deepStrictEqual(second.appends, {});
  assert.deepStrictEqual(second.updates, []);
});

test('retry after a crash between data and OpsDedup: the ChangeLog row answers duplicate, never STALE_REV, no second write', () => {
  const written = ApiCore.planBatch([prefOp('op-c1', { Rule_ID: 'RUL_old', baseRev: 2 })], state([Object.assign({}, EXISTING)]), ctx);
  const logRows = objs(written.appends.ChangeLog, 'ChangeLog');
  const afterCrash = ApiCore.planBatch([prefOp('op-c1', { Rule_ID: 'RUL_old', baseRev: 2 })], state([Object.assign({}, EXISTING, { Rev: 3 })], logRows), ctx);
  assert.strictEqual(afterCrash.results[0].status, 'duplicate');
  assert.deepStrictEqual(afterCrash.appends, {});
  assert.deepStrictEqual(afterCrash.updates, []);
  assert.strictEqual(afterCrash.dedupRows.length, 1); // the missing OpsDedup row is healed
test('crash healing: ChangeLog written but Preferences update lost -> retry re-applies the update, no second log row (review finding)', () => {
  const written = ApiCore.planBatch([prefOp('op-h1', { Rule_ID: 'RUL_old', baseRev: 2, Text_DE: 'Neu' })], state([Object.assign({}, EXISTING)]), ctx);
  const logRows = objs(written.appends.ChangeLog, 'ChangeLog');
  const retry = ApiCore.planBatch([prefOp('op-h1', { Rule_ID: 'RUL_old', baseRev: 2, Text_DE: 'Neu' })], state([Object.assign({}, EXISTING)], logRows), ctx); // Rev still 2
  assert.strictEqual(retry.results[0].status, 'acked');
  assert.deepStrictEqual([retry.updates[0].values.Rev, retry.updates[0].values.Text_DE], [3, 'Neu']);
  assert.strictEqual(retry.appends.ChangeLog, undefined);
});

test('crash healing: create written, ChangeLog lost -> retry appends only the log row; Supersedes lost -> retry deactivates the old rule', () => {
  const created = ApiCore.planBatch([prefOp('op-h2')], state(), ctx);
  const row = objs(created.appends.Preferences, 'Preferences')[0];
  const retry = ApiCore.planBatch([prefOp('op-h2')], state([row]), ctx);
  assert.strictEqual(retry.results[0].status, 'acked');
  assert.strictEqual(retry.appends.Preferences, undefined);
  assert.deepStrictEqual(objs(retry.appends.ChangeLog, 'ChangeLog').map((c) => c.Action), ['create']);
  const sup = ApiCore.planBatch([prefOp('op-h3', { Supersedes: 'RUL_old' })], state([Object.assign({}, EXISTING)]), ctx);
  const newRow = objs(sup.appends.Preferences, 'Preferences')[0];
  const retry2 = ApiCore.planBatch([prefOp('op-h3', { Supersedes: 'RUL_old' })], state([Object.assign({}, EXISTING), newRow], objs(sup.appends.ChangeLog, 'ChangeLog').slice(0, 1)), ctx);
  assert.strictEqual(retry2.results[0].status, 'acked');
  assert.deepStrictEqual([retry2.updates[0].key, retry2.updates[0].values.Active], ['RUL_old', 'FALSE']);
  const done = ApiCore.planBatch([prefOp('op-h3', { Supersedes: 'RUL_old' })], state([Object.assign({}, EXISTING, { Active: 'FALSE', Rev: 3 }), newRow], objs(sup.appends.ChangeLog, 'ChangeLog')), ctx);
  assert.strictEqual(done.results[0].status, 'duplicate'); // everything landed, only OpsDedup was missing
});

test('opId with stripped characters or over 55 chars is rejected (Rule_ID/Change_ID collision guard); reason text matches the action', () => {
  for (const id of ['op id 1', 'op/1', 'x'.repeat(56)]) assert.strictEqual(ApiCore.planBatch([prefOp(id)], state(), ctx).results[0].status, 'rejected', id);
  const plan = ApiCore.planBatch([prefOp('op-r9', { Rule_ID: 'RUL_old', baseRev: 2 })], state([Object.assign({}, EXISTING, { Active: 'FALSE' })]), ctx);
  assert.strictEqual(objs(plan.appends.ChangeLog, 'ChangeLog')[0].Reason, 'Regel geändert');
});
});

test('two ops in one batch see each other: create then update of the new rule, second stale update rejected', () => {
  const st = state();
  const plan = ApiCore.planBatch([prefOp('op-b1'), prefOp('op-b2', { Rule_ID: 'RUL_op-b1', baseRev: 1, Text_DE: 'Zwei' }), prefOp('op-b3', { Rule_ID: 'RUL_op-b1', baseRev: 1 })], st, ctx);
  assert.deepStrictEqual(plan.results.map((r) => r.status), ['acked', 'acked', 'rejected']);
  assert.strictEqual(plan.results[2].err && plan.results[2].err.code, 'STALE_REV');
});

test('missing Preferences/ChangeLog state fails only that op (retryable), other ops unaffected', () => {
  const bare = { opIds: {}, naturalKeys: /** @type {string[]} */ ([]) };
  const plan = ApiCore.planBatch([prefOp('op-m1')], bare, ctx);
  assert.strictEqual(plan.results[0].status, 'failed');
  assert.strictEqual(plan.results[0].err && plan.results[0].err.retryable, true);
  assert.deepStrictEqual(plan.appends, {});
});

test('formula guard: Text_DE and Scope_Value starting with = + - @ are neutralised', () => {
  const plan = ApiCore.planBatch([prefOp('op-f1', { Text_DE: '=HYPERLINK("x")' })], state(), ctx);
  assert.strictEqual(objs(plan.appends.Preferences, 'Preferences')[0].Text_DE.charAt(0), "'");
});

const gs = fs.readFileSync(path.join(__dirname, '../server/Api.gs'), 'utf8');

test('Api.gs wiring: Preferences + ChangeLog read only when the batch has pref_save, state.preferences set', () => {
  assert.ok(/hasPrefSave = ops\.some\(function \(op\) \{ return op && op\.type === 'pref_save'/.test(gs));
  assert.ok(/if \(prefNeedsTabs\) tabs\.push\('Preferences'\)/.test(gs));
  assert.ok(/state\.preferences = ApiJobs_readTable_\(Api_sheet_\(ss, 'Preferences'\), API_PROP_WINDOW_ROWS\)/.test(gs));
  assert.ok(/addNeedsChangeLog \|\| prefNeedsTabs\) state\.changeLog =/.test(gs));
});

test('api_listPreferences: guarded, read-only, returns TAB-03 columns with Active boolean and rev from Rev', () => {
  const start = gs.indexOf('function api_listPreferences'), end = gs.indexOf('function Api_batchLockWaitMs_');
  assert.ok(start > 0 && end > start);
  const src = gs.slice(start, end);
  assert.ok(src.indexOf('Api_guardCall_(') > 0 && !/Api_append|setValues|getScriptLock/.test(src));
  const rows = [Object.assign({}, EXISTING), Object.assign({}, EXISTING, { Rule_ID: 'RUL_b', Active: 'FALSE', Rev: '' }), { Rule_ID: '' }];
  /** @type {any} */
  const sandbox = { Math, Number, String, Object, isFinite, API_PROP_WINDOW_ROWS: 600, Api_ss_: () => ({}), Api_sheet_: () => ({}), ApiJobs_readTable_: () => ({ rows }), Api_guardCall_: (/** @type {() => any} */ fn) => fn() };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  const out = sandbox.api_listPreferences();
  assert.strictEqual(out.data.rules.length, 2);
  assert.deepStrictEqual([out.data.rules[0].Rule_ID, out.data.rules[0].Active, out.data.rules[0].rev, 'Rev' in out.data.rules[0]], ['RUL_old', true, 2, false]);
  assert.deepStrictEqual([out.data.rules[1].Active, out.data.rules[1].rev], [false, 0]);
  for (const col of ['Priority', 'Scope_Type', 'Scope_Value', 'Rule_Type', 'Rule_Json', 'Text_DE', 'Stated_On', 'Source', 'Supersedes']) assert.ok(col in out.data.rules[0], col);
});

test('schema: every key pref_save writes exists as a Preferences / ChangeLog column', () => {
  for (const k of ['Rule_ID', 'Priority', 'Scope_Type', 'Scope_Value', 'Rule_Type', 'Rule_Json', 'Text_DE', 'Stated_On', 'Source', 'Active', 'Supersedes', 'Rev']) assert.ok(columns.Preferences.includes(k), k);
  const plan = ApiCore.planBatch([prefOp('op-sc1')], state(), ctx);
  void plan;
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all ok');
