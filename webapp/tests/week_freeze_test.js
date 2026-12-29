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
const out = (date, over) => ({ Date: date, Training: 'yes', Gym_ID: 'GYM_elz', Time_Budget_Min: '60', Note: '', Rev: 1, ...over });
const rows = [out('2026-12-26'), out('2026-12-28', { Training: 'no' })];
const config = { lowerMuscles: ['Quads', 'Hamstrings'] };
const frozenPlan = { version: 2, weekPlan: [{ date: '2026-12-26', gymId: 'GYM_elz', minutes: 60 }], planWeek: { ok: true, weekStart: WEEK, days: [{ date: '2026-12-26', exercises: [{ exerciseId: 'EX_chest_press', sets: 4 }], targets: { Chest: 4 } }], warnings: [] } };
/** @param {string} hash @param {Record<string, any>} [over] */
const row = (hash, over) => ({ Week_Start: WEEK, Outlook_Hash: hash, Plan_Json: JSON.stringify(frozenPlan), Rev: 2, ...over });
const h0 = PlanCore.weekInputHash(WEEK, rows, config);

test('hash ignores Note/Rev, row order and rows outside the week; reacts to plan-relevant outlook and config changes', () => {
  assert.strictEqual(PlanCore.weekInputHash(WEEK, [...rows].reverse(), config), h0);
  assert.strictEqual(PlanCore.weekInputHash(WEEK, rows.map((r) => ({ ...r, Note: 'x', Rev: 9 })), config), h0);
  assert.strictEqual(PlanCore.weekInputHash(WEEK, [...rows, out('2027-01-02')], config), h0);
  for (const patch of [{ Training: 'yes' }, { Gym_ID: 'GYM_100' }, { Time_Budget_Min: '45' }]) {
    assert.notStrictEqual(PlanCore.weekInputHash(WEEK, [{ ...rows[1], ...patch }, rows[0]], config), h0, JSON.stringify(patch));
  }
  assert.notStrictEqual(PlanCore.weekInputHash(WEEK, rows, { lowerMuscles: ['Quads'] }), h0);
});

test('reuse: same week, same hash, usable Plan_Json -> stored plan, no recompute, Rev unchanged', () => {
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: h0, stored: row(h0) });
  assert.strictEqual(d.action, 'reuse');
  assert.strictEqual(d.rev, 2);
  assert.deepStrictEqual(d.frozen && d.frozen.weekPlan, frozenPlan.weekPlan);
  assert.strictEqual(d.frozen && d.frozen.planWeek.days[0].targets.Chest, 4);
});

test('week rollover: no row for the new week -> recompute new_week with Rev 1 (the old week row is not reused)', () => {
  const next = PlanCore.weekInputHash(NEXT_WEEK, rows, config);
  assert.deepStrictEqual(PlanCore.freezeDecision({ weekStart: NEXT_WEEK, hash: next, stored: null }), { action: 'recompute', reason: 'new_week', rev: 1 });
  const stale = PlanCore.freezeDecision({ weekStart: NEXT_WEEK, hash: next, stored: row(h0) }); // a row of the previous week handed in by mistake
  assert.strictEqual(stale.action, 'recompute'); assert.strictEqual(stale.reason, 'new_week');
});

test('outlook hash change -> recompute outlook_changed with Rev+1', () => {
  const changed = PlanCore.weekInputHash(WEEK, [{ ...rows[0], Training: 'no' }, rows[1]], config);
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: changed, stored: row(h0) });
  assert.strictEqual(d.action, 'recompute'); assert.strictEqual(d.reason, 'outlook_changed'); assert.strictEqual(d.rev, 3);
});

test('planner config change -> recompute config_changed (outlook part equal)', () => {
  const changed = PlanCore.weekInputHash(WEEK, rows, { lowerMuscles: ['Quads'] });
  assert.strictEqual(changed.split('.')[0], h0.split('.')[0]);
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: changed, stored: row(h0) });
  assert.strictEqual(d.action, 'recompute'); assert.strictEqual(d.reason, 'config_changed'); assert.strictEqual(d.rev, 3);
});

test('unusable Plan_Json (garbage, legacy shape, empty plan, planWeek not ok) -> recompute invalid_stored, never throws', () => {
  for (const bad of ['', 'not json', '{}', JSON.stringify({ weekPlan: frozenPlan.weekPlan, planWeek: frozenPlan.planWeek }),
    JSON.stringify({ ...frozenPlan, weekPlan: [] }), JSON.stringify({ ...frozenPlan, planWeek: { ok: false, days: [] } }),
    JSON.stringify({ ...frozenPlan, planWeek: { ok: true, days: [{ date: '2026-12-26' }] } })]) {
    const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: h0, stored: row(h0, { Plan_Json: bad }) });
    assert.strictEqual(d.action, 'recompute', bad); assert.strictEqual(d.reason, 'invalid_stored', bad); assert.strictEqual(d.rev, 3);
  }
});

test('Week_Start of a Date cell / ISO instant does not match a different week', () => {
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: h0, stored: row(h0, { Week_Start: '2026-12-18' }) });
  assert.strictEqual(d.reason, 'new_week');
});

// ---- D219 weekDeviation ----
const VW = require('../rules/volumeWeek');
const DEV_PARAMS = { 'indirect.weight': 0.5, 'week.replan.load_sets': 2, 'week.replan.time_min': 15 };
const devInput = {
  rules: { weekOf: VW.weekOf, volumeWeek: VW.volumeWeek, estimateMinutes: () => 0, validatePlan: () => ({ ok: true }) },
  exercises: [{ Exercise_ID: 'E1', Name: 'Bench', Category: 'strength', Equipment_Type: 'barbell', Family: 'press', Mapping_Status: 'mapped', Active: true }],
  exerciseMuscle: [{ Exercise_ID: 'E1', Muscle: 'Chest', Role: 'direct' }],
  weekRows: /** @type {any[]} */ ([]), coreGroups: ['Chest']
};
const devFrozen = { weekPlan: [{ date: '2026-12-26', type: 'Upper', gymId: 'G1', minutes: 60 }, { date: '2026-12-27', type: 'Lower', gymId: 'G1', minutes: 60 }], planWeek: { ok: true, days: [{ date: '2026-12-26', targets: { Chest: 4 } }, { date: '2026-12-27', targets: {} }] } };
/** @param {Record<string, any>} [over] */
const dev = (over) => PlanCore.weekDeviation({ input: devInput, params: DEV_PARAMS, frozen: devFrozen, today: '2026-12-27', ...over });

test('D219 no deviation: nothing logged beyond plan -> empty part', () => {
  const r = dev({ input: { ...devInput, weekRows: [] }, frozen: { ...devFrozen, planWeek: { ok: true, days: [{ date: '2026-12-26', targets: {} }] } } });
  assert.strictEqual(r.part, ''); assert.deepStrictEqual(r.kinds, []);
});
test('D219 gym deviation: session in another gym than planned', () => {
  const r = dev({ sessions: [{ Date: '2026-12-26', Gym_ID: 'G2', Session_Min: 60, Status: 'finished' }], frozen: { ...devFrozen, planWeek: { ok: true, days: [] } } });
  assert.deepStrictEqual(r.kinds, ['gym']); assert.notStrictEqual(r.part, '');
});
test('D219 time deviation: >= threshold only', () => {
  const frozen = { ...devFrozen, planWeek: { ok: true, days: [] } };
  assert.deepStrictEqual(dev({ frozen, sessions: [{ Date: '2026-12-26', Gym_ID: 'G1', Session_Min: 44, Status: 'finished' }] }).kinds, ['time']);
  assert.deepStrictEqual(dev({ frozen, sessions: [{ Date: '2026-12-26', Gym_ID: 'G1', Session_Min: 46, Status: 'finished' }] }).kinds, []);
  assert.deepStrictEqual(dev({ frozen, sessions: [{ Date: '2026-12-26', Gym_ID: 'G1', Session_Min: 20, Status: 'open' }] }).kinds, []);
});
test('D219 readiness deviation: pain flag or C3; today only (code passed by adapter)', () => {
  const frozen = { ...devFrozen, planWeek: { ok: true, days: [] } };
  assert.deepStrictEqual(dev({ frozen, readinessCode: 'B2!' }).kinds, ['readiness']);
  assert.deepStrictEqual(dev({ frozen, readinessCode: 'C3' }).kinds, ['readiness']);
  assert.deepStrictEqual(dev({ frozen, readinessCode: 'A1' }).kinds, []);
  assert.deepStrictEqual(dev({ frozen, readinessCode: 'A1', readinessFlag: true }).kinds, ['readiness']);
});
test('D219 load deviation: planned past targets not done -> flagged; done -> not', () => {
  const miss = dev({});
  assert.ok(miss.kinds.includes('load'), JSON.stringify(miss));
  const rows = Array.from({ length: 4 }, (_, i) => ({ Date: '2026-12-26', Exercise_ID: 'E1', Set_No: i + 1, Reps: 8, Weight: 50, Status: 'done', Set_Type: 'work', Session_Type: 'Upper' }));
  const ok = dev({ input: { ...devInput, weekRows: rows } });
  assert.ok(!ok.kinds.includes('load'), JSON.stringify(ok));
});
test('D219 missing RuleParams: kind skipped and reported, never a default', () => {
  const r = dev({ params: { 'indirect.weight': 0.5 }, sessions: [{ Date: '2026-12-26', Gym_ID: 'G1', Session_Min: 10, Status: 'finished' }] });
  assert.deepStrictEqual(r.missing.sort(), ['week.replan.load_sets', 'week.replan.time_min']);
  assert.deepStrictEqual(r.kinds, []);
});
test('D219 key is stable: same data -> same part, other data -> other part', () => {
  const a = dev({ sessions: [{ Date: '2026-12-26', Gym_ID: 'G2', Status: 'finished', Session_Min: 60 }] });
  const b = dev({ sessions: [{ Date: '2026-12-26', Gym_ID: 'G2', Status: 'finished', Session_Min: 60 }] });
  const c = dev({ sessions: [{ Date: '2026-12-26', Gym_ID: 'G3', Status: 'finished', Session_Min: 60 }] });
  assert.strictEqual(a.part, b.part); assert.notStrictEqual(a.part, c.part);
});
test('D219 non-core logged group is no load deviation (review finding)', () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ Date: '2026-12-26', Exercise_ID: 'E1', Set_No: i + 1, Reps: 8, Weight: 50, Status: 'done', Set_Type: 'work', Session_Type: 'Upper' }));
  const r = dev({ input: { ...devInput, coreGroups: ['Back'], weekRows: rows }, frozen: { ...devFrozen, planWeek: { ok: true, days: [{ date: '2026-12-26', targets: {} }] } } });
  assert.deepStrictEqual(r.kinds, []);
});
test('D219 freezeDecision ignores a 3rd hash segment (deviation part)', () => {
  const d = PlanCore.freezeDecision({ weekStart: WEEK, hash: h0, stored: row(h0 + '.abc123') });
  assert.strictEqual(d.action, 'reuse');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
