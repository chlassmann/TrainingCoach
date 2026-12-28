// @ts-check
'use strict';
/** D209 frozen week plan: pure decision + hash (PlanCore.freezeDecision / weekInputHash). Usage: node tests/week_freeze_test.js */
const assert = require('assert');
const PlanCore = require('../server/plan_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const WEEK = '2026-12-25'; // Friday
const NEXT_WEEK = '2027-01-01';
/** @param {string} date @param {Record<string, any>} [over] */
const out = (date, over) => ({ Date: date, Training: 'yes', Gym_ID: 'GYM_elz', Time_Budget_Min: '60', Session_Type_Override: '', Note: '', Rev: 1, ...over });
const rows = [out('2026-12-26'), out('2026-12-28', { Training: 'auto' })];
const split = { '3': ['Upper', 'Lower', 'Gaps'] };
const groups = { Upper: ['Chest', 'Back'] };
const frozenPlan = { weekPlan: [{ date: '2026-12-26', type: 'Upper', gymId: 'GYM_elz', minutes: 60 }], planWeek: { ok: true, weekStart: WEEK, days: [{ date: '2026-12-26', targets: { Chest: 6 } }], warnings: [] } };
/** @param {string} hash @param {Record<string, any>} [over] */
const row = (hash, over) => ({ Week_Start: WEEK, Outlook_Hash: hash, Plan_Json: JSON.stringify(frozenPlan), Rev: 2, ...over });
const h0 = PlanCore.weekInputHash(WEEK, rows, split, groups);

test('hash ignores Note/Rev, row order and rows outside the week; reacts to every plan-relevant outlook field', () => {
  assert.strictEqual(PlanCore.weekInputHash(WEEK, [...rows].reverse(), split, groups), h0);
  assert.strictEqual(PlanCore.weekInputHash(WEEK, rows.map((r) => ({ ...r, Note: 'x', Rev: 9 })), split, groups), h0);
  assert.strictEqual(PlanCore.weekInputHash(WEEK, [...rows, out('2027-01-02')], split, groups), h0);
  for (const patch of [{ Training: 'no' }, { Gym_ID: 'GYM_100' }, { Time_Budget_Min: '45' }, { Session_Type_Override: 'Pull' }]) {
    assert.notStrictEqual(PlanCore.weekInputHash(WEEK, [{ ...rows[0], ...patch }, rows[1]], split, groups), h0, JSON.stringify(patch));
  }
});

test('reuse: same week, same hash, usable Plan_Json -> stored plan, no recompute, Rev unchanged', () => {
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: h0, stored: row(h0) });
  assert.strictEqual(d.action, 'reuse');
  assert.strictEqual(d.rev, 2);
  assert.deepStrictEqual(d.frozen && d.frozen.weekPlan, frozenPlan.weekPlan);
  assert.strictEqual(d.frozen && d.frozen.planWeek.days[0].targets.Chest, 6);
});

test('week rollover: no row for the new week -> recompute new_week with Rev 1 (the old week row is not reused)', () => {
  const next = PlanCore.weekInputHash(NEXT_WEEK, rows, split, groups);
  assert.deepStrictEqual(PlanCore.freezeDecision({ weekStart: NEXT_WEEK, hash: next, stored: null }), { action: 'recompute', reason: 'new_week', rev: 1 });
  const stale = PlanCore.freezeDecision({ weekStart: NEXT_WEEK, hash: next, stored: row(h0) }); // a row of the previous week handed in by mistake
  assert.strictEqual(stale.action, 'recompute'); assert.strictEqual(stale.reason, 'new_week');
});

test('outlook hash change -> recompute outlook_changed with Rev+1', () => {
  const changed = PlanCore.weekInputHash(WEEK, [{ ...rows[0], Training: 'no' }, rows[1]], split, groups);
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: changed, stored: row(h0) });
  assert.strictEqual(d.action, 'recompute'); assert.strictEqual(d.reason, 'outlook_changed'); assert.strictEqual(d.rev, 3);
});

test('split config change -> recompute config_changed (outlook part equal)', () => {
  const changed = PlanCore.weekInputHash(WEEK, rows, { '3': ['Upper', 'Lower', 'Pull'] }, groups);
  assert.strictEqual(changed.split('.')[0], h0.split('.')[0]);
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: changed, stored: row(h0) });
  assert.strictEqual(d.action, 'recompute'); assert.strictEqual(d.reason, 'config_changed'); assert.strictEqual(d.rev, 3);
});

test('unusable Plan_Json (garbage, empty plan, planWeek not ok) -> recompute invalid_stored, never throws', () => {
  for (const bad of ['', 'not json', '{}', JSON.stringify({ weekPlan: [], planWeek: frozenPlan.planWeek }), JSON.stringify({ weekPlan: frozenPlan.weekPlan, planWeek: { ok: false } })]) {
    const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: h0, stored: row(h0, { Plan_Json: bad }) });
    assert.strictEqual(d.action, 'recompute', bad); assert.strictEqual(d.reason, 'invalid_stored', bad); assert.strictEqual(d.rev, 3);
  }
});

test('Week_Start of a Date cell / ISO instant does not match a different week', () => {
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: h0, stored: row(h0, { Week_Start: '2026-12-18' }) });
  assert.strictEqual(d.reason, 'new_week');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
