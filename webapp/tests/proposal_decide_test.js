// @ts-check
'use strict';
/**
 * P7-4: proposal_decide = queue op wrapper over the existing decide logic, injected via ctx.decideProposal (planBatch stays pure), OpsDedup by opId.
 * Usage: node tests/proposal_decide_test.js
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
/** @param {Record<string, any>} [opIds] */
const state = (opIds) => ({ opIds: Object.assign({}, opIds || {}), naturalKeys: /** @type {string[]} */ ([]) });
/** @param {string} opId @param {Record<string, any>} [over] */
const decideOp = (opId, over) => ({ opId, type: 'proposal_decide', createdAt: NOW, payload: Object.assign({ proposalId: 'PR_X1', decision: 'accept', baseRev: 1 }, over || {}) });
/** Fake decide function with a call log; `answer` decides the reply. @param {(id:string,d:string,r:number)=>any} answer */
function fake(answer) {
  /** @type {any[][]} */ const calls = [];
  return { calls, fn: (/** @type {string} */ id, /** @type {string} */ d, /** @type {number} */ r) => { calls.push([id, d, r]); return answer(id, d, r); } };
}
const OK = () => ({ data: { status: 'accepted', rev: 2, changes: 1 }, bump: true });

test('proposal_decide is an implemented op type with a handler', () => {
  assert.ok(ApiCore.OP_TYPES.includes('proposal_decide') && ApiCore.IMPLEMENTED.includes('proposal_decide'));
});

test('validation: proposalId, decision enum and baseRev are required', () => {
  const v = (/** @type {any} */ over) => ApiCore.validateOp(decideOp('o_1', over), schema);
  assert.strictEqual(v({}).ok, true);
  assert.deepStrictEqual(/** @type {any} */ (v({ baseRev: '3' })).p, { proposalId: 'PR_X1', decision: 'accept', baseRev: 3 });
  for (const bad of [{ proposalId: '' }, { proposalId: '-x' }, { decision: 'delete' }, { decision: undefined }, { baseRev: undefined }, { baseRev: -1 }, { baseRev: 1.5 }]) {
    const r = v(bad);
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
    assert.strictEqual(/** @type {any} */ (r).err.code, 'VALIDATION');
  }
});

test('ack: calls the injected decide once, stores status/rev, writes one OpsDedup row, no direct appends', () => {
  const f = fake(OK);
  const plan = ApiCore.planBatch([decideOp('o_1')], state(), { columns, schema, nowIso: NOW, decideProposal: f.fn });
  assert.deepStrictEqual(f.calls, [['PR_X1', 'accept', 1]]);
  assert.strictEqual(plan.results[0].status, 'acked');
  assert.deepStrictEqual(plan.results[0].stored, { rowRef: { tab: 'Proposals', id: 'PR_X1' }, status: 'accepted', rev: 2, changes: 1 });
  assert.strictEqual(plan.dedupRows.length, 1);
  assert.deepStrictEqual(plan.appends, {});
});

test('retry: the same opId twice applies once (second batch is answered from OpsDedup, decide not called)', () => {
  const f = fake(OK);
  const first = ApiCore.planBatch([decideOp('o_1')], state(), { columns, schema, nowIso: NOW, decideProposal: f.fn });
  const iId = columns.OpsDedup.indexOf('Op_ID'), iRes = columns.OpsDedup.indexOf('Result_Json');
  const seen = { [first.dedupRows[0][iId]]: first.dedupRows[0][iRes] };
  const second = ApiCore.planBatch([decideOp('o_1')], state(seen), { columns, schema, nowIso: NOW, decideProposal: f.fn });
  assert.strictEqual(f.calls.length, 1, 'decide ran once');
  assert.strictEqual(second.results[0].status, 'duplicate');
  assert.strictEqual(second.results[0].stored.status, 'accepted');
  assert.strictEqual(second.dedupRows.length, 0);
});

test('retry inside one batch: the same opId twice applies once', () => {
  const f = fake(OK);
  const plan = ApiCore.planBatch([decideOp('o_1'), decideOp('o_1')], state(), { columns, schema, nowIso: NOW, decideProposal: f.fn });
  assert.strictEqual(f.calls.length, 1);
  assert.deepStrictEqual(plan.results.map((r) => r.status), ['acked', 'duplicate']);
});

test('crash between decide and OpsDedup: the repeat with the same opId gets the decide duplicate answer, recorded as duplicate', () => {
  const f = fake(() => ({ data: { status: 'accepted', duplicate: true } }));
  const plan = ApiCore.planBatch([decideOp('o_2')], state(), { columns, schema, nowIso: NOW, decideProposal: f.fn });
  assert.strictEqual(plan.results[0].status, 'duplicate');
  assert.strictEqual(plan.results[0].stored.duplicateOf, 'proposal_status');
  assert.strictEqual(plan.dedupRows.length, 1);
});

test('decide errors: STALE_REV / CONFLICT / NOT_FOUND / VALIDATION / APPLY_UNAVAILABLE are rejected (not retryable), message passed through, no dedup row', () => {
  for (const code of ['STALE_REV', 'CONFLICT', 'NOT_FOUND', 'VALIDATION', 'APPLY_UNAVAILABLE']) {
    const f = fake(() => ({ err: { code, msg: 'msg ' + code } }));
    const plan = ApiCore.planBatch([decideOp('o_' + code)], state(), { columns, schema, nowIso: NOW, decideProposal: f.fn });
    const r = plan.results[0];
    assert.strictEqual(r.status, 'rejected', code);
    assert.deepStrictEqual([r.err && r.err.code, r.err && r.err.msg, r.err && r.err.retryable], [code, 'msg ' + code, false]);
    assert.strictEqual(plan.dedupRows.length, 0);
  }
});

test('LOCK_BUSY and a throwing decide are failed/INTERNAL (retryable); the next op still runs', () => {
  const busy = ApiCore.planBatch([decideOp('o_1')], state(), { columns, schema, nowIso: NOW, decideProposal: () => ({ err: { code: 'LOCK_BUSY' } }) }).results[0];
  assert.deepStrictEqual([busy.status, busy.err && busy.err.code, busy.err && busy.err.retryable], ['failed', 'INTERNAL', true]);
  const plan = ApiCore.planBatch([decideOp('o_1'), decideOp('o_2', { proposalId: 'PR_X2' })], state(), {
    columns, schema, nowIso: NOW, decideProposal: (id) => { if (id === 'PR_X1') throw new Error('sheet down'); return OK(); }
  });
  assert.deepStrictEqual(plan.results.map((r) => r.status), ['failed', 'acked']);
});

test('without ctx.decideProposal the op is NOT_IMPLEMENTED, not a crash', () => {
  const r = ApiCore.planBatch([decideOp('o_1')], state(), { columns, schema, nowIso: NOW }).results[0];
  assert.deepStrictEqual([r.status, r.err && r.err.code], ['rejected', 'NOT_IMPLEMENTED']);
});

test('Api.gs wires ctx.decideProposal to the lock-free decide body and runs bump/follow-up after the lock release (UNVERIFIED in a live deployment)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'Api.gs'), 'utf8');
  assert.ok(/decideProposal: function[\s\S]{0,300}ApiProp_decideLocked_\(ss,/.test(src), 'injected');
  const rel = src.indexOf('lock.releaseLock()'), after = src.indexOf('ApiProp_afterDecide_(d)');
  assert.ok(rel > 0 && after > rel, 'after-decide runs after releaseLock');
  const prop = fs.readFileSync(path.join(__dirname, '..', 'server', 'Api_proposals.gs'), 'utf8');
  const locked = prop.slice(prop.indexOf('function ApiProp_decideLocked_'), prop.indexOf('function ApiProp_afterDecide_'));
  assert.ok(!/withLock_|tryLock/.test(locked), 'no second lock in the lock-free body');
});

if (failed) { console.log('\n' + failed + ' test(s) failed'); process.exit(1); }
console.log('\nall proposal_decide tests passed');
