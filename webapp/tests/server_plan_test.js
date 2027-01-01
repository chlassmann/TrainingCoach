// @ts-check
'use strict';
/** Catalogue-based planning regressions. Usage: node tests/server_plan_test.js */
const assert = require('assert');
const PlanCore = require('../server/plan_core.js');
const { weekOf } = require('../rules/volumeWeek.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const DAY = '2026-12-28';
const GYM = 'GYM_A';
const CORE = ['Chest', 'Back', 'Biceps', 'Side Delts', 'Quads', 'Calves'];
const LOWER = ['Quads', 'Calves'];
const params = {
  'corridor.target.min': 4, 'corridor.target.max': 8, 'corridor.ok.min': 4, 'corridor.ok.max': 8,
  'indirect.weight': 0.5, 'hard_set.max_rir': 4, 'session.group_cap': 8, 'cap.week.calves': 8,
  'time.cap.weekday': 60, 'time.cap.weekend': 75, 'est.multi.min': 3.75, 'est.iso.min': 2,
  'est.superset_round.min': 3.75, 'est.overhead.min': 8,
  'backoff.sets': 3, 'top.reps.min': 3, 'top.reps.max': 5,
  'backoff.reps.min': 8, 'backoff.reps.max': 10
};
const exercises = [
  { Exercise_ID: 'EX_chest_press', Name_Canonical: 'Chest Press', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped', Movement_Pattern: 'horizontal_push' },
  { Exercise_ID: 'EX_chest_db', Name_Canonical: 'Chest Fly', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_machine_chest', Name_Canonical: 'Machine Chest Press', Equipment_Type: 'machine', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_back_row', Name_Canonical: 'Back Row', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped', Movement_Pattern: 'horizontal_pull' },
  { Exercise_ID: 'EX_biceps_curl', Name_Canonical: 'Biceps Curl', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_lateral_raise', Name_Canonical: 'Lateral Raise', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_leg_press', Name_Canonical: 'Leg Press', Equipment_Type: 'machine', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_calf_raise', Name_Canonical: 'Calf Raise', Equipment_Type: 'machine', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_quad_a', Name_Canonical: 'Quad Extension A', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_quad_b', Name_Canonical: 'Quad Extension B', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_quad_c', Name_Canonical: 'Quad Extension C', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' }
];
const exerciseMuscle = [
  ['EX_chest_press', 'Chest', 'direct'], ['EX_chest_press', 'Triceps', 'indirect'],
  ['EX_chest_db', 'Chest', 'direct'], ['EX_machine_chest', 'Chest', 'direct'],
  ['EX_back_row', 'Back', 'direct'], ['EX_back_row', 'Biceps', 'indirect'],
  ['EX_biceps_curl', 'Biceps', 'direct'], ['EX_lateral_raise', 'Side Delts', 'direct'],
  ['EX_leg_press', 'Quads', 'direct'], ['EX_calf_raise', 'Calves', 'direct'],
  ['EX_quad_a', 'Quads', 'direct'], ['EX_quad_b', 'Quads', 'direct'], ['EX_quad_c', 'Quads', 'direct']
].map(([Exercise_ID, Muscle, Role]) => ({ Exercise_ID, Muscle, Role }));
const gyms = [{ Gym_ID: GYM, Equipment_Class: 'full', Has_Rack: true, Quirks: '' }];
const day = (/** @type {string} */ date, /** @type {number} */ minutes = 60) => ({ date, gymId: GYM, minutes });
/** @param {string[]} ids @param {Record<string, any>} [over] */
function catalogueInput(ids, over = {}) {
  const selected = exercises.filter((e) => ids.includes(e.Exercise_ID));
  const selectedMuscles = exerciseMuscle.filter((m) => ids.includes(m.Exercise_ID));
  return {
    date: DAY, weekPlan: [day(DAY)], gymId: GYM, timeBudgetMin: 60,
    exercises: selected, exerciseMuscle: selectedMuscles, gyms, gymEquipment: [], prefs: [],
    weekRows: [], recentRows: [], accepted: [], coreGroups: CORE, lowerMuscles: LOWER,
    ...over
  };
}
/** @param {Array<Record<string, any>>} items @param {Record<string, any>} [over] */
function frozenInput(items, over = {}) {
  const input = catalogueInput(exercises.map((e) => e.Exercise_ID), over);
  return {
    ...input,
    frozenWeek: { ok: true, weekStart: '2026-12-25', warnings: [], days: [{
      ...day(input.date, input.timeBudgetMin), estMin: 0, targets: {}, exercises: items.map((e) => ({
        repMin: 8, repMax: 12, targetRir: '1-2', restSec: 90, ...e
      }))
    }] },
    ...over
  };
}
/** @param {{exercises:any[]}} plan @returns {{id:string,sets:number,superset:boolean}[]} */
function flat(plan) {
  return plan.exercises.flatMap((/** @type {any} */ e) => e.kind === 'superset'
    ? e.parts.map((/** @type {any} */ p, /** @type {number} */ i) => ({ id: p.exerciseId, sets: e.rounds.filter((/** @type {any} */ r) => r.parts[i]).length, superset: true }))
    : [{ id: e.exerciseId, sets: e.sets.length, superset: false }]);
}

/** @param {any} input @param {Record<string, any>} [ruleParams] @returns {{ok:boolean,days:any[],weekAfter:Record<string,number>,warnings:any[],err?:string}} */
function planWeek(input, ruleParams = params) {
  return /** @type {any} */ (PlanCore.planWeek(input, ruleParams));
}
/** @param {any} input @param {Record<string, any>} [ruleParams] @returns {{ok:boolean,plan:{exercises:any[]},proposals:any[],estMin:number,weekAfter:Record<string,number>,validation:any,warnings:any[],err?:string}} */
function planDay(input, ruleParams = params) {
  return /** @type {any} */ (PlanCore.planDay(input, ruleParams));
}

// The weekly input is explicit OutlookDays data, and exercises are concrete catalogue selections.
test('planWeek plans OutlookDays as concrete catalogue exercises, unique within each day (cross-day repeats allowed)', () => {
  const input = catalogueInput(['EX_chest_press', 'EX_chest_db', 'EX_back_row', 'EX_biceps_curl']);
  input.weekPlan = [day('2026-12-28'), day('2026-12-30')];
  const result = planWeek(input);
  assert.ok(result.ok, String(result.err));
  assert.deepStrictEqual(result.days.map((d) => d.date), ['2026-12-28', '2026-12-30']);
  const ids = result.days.flatMap((d) => d.exercises.map((/** @type {any} */ e) => e.exerciseId));
  assert.ok(ids.length > 0);
  assert.ok(ids.every((id) => input.exercises.some((/** @type {any} */ e) => e.Exercise_ID === id)));
  result.days.forEach((d) => {
    const dayIds = d.exercises.map((/** @type {any} */ e) => e.exerciseId);
    assert.strictEqual(new Set(dayIds).size, dayIds.length, 'no duplicate exercise within the same day');
  });
  assert.ok(result.days.every((d) => Array.isArray(d.exercises) && Number.isFinite(d.estMin)));
});

test('availability swaps remain proposals until accepted and then replace the unavailable catalogue exercise', () => {
  const items = [{ exerciseId: 'EX_machine_chest', sets: 3 }];
  const base = frozenInput(items, { gymEquipment: [{ Gym_ID: GYM, Generic_Name: 'EX_machine_chest', Present: 'no' }] });
  const before = planDay(base);
  assert.ok(before.plan);
  assert.ok(before.plan.exercises.some((e) => e.exerciseId === 'EX_machine_chest' && e.unavailable));
  const swap = before.proposals.find((p) => p.kind === 'swap' && p.exerciseId === 'EX_machine_chest' && p.to === 'EX_chest_db');
  assert.ok(swap, JSON.stringify(before.proposals));
  assert.strictEqual(swap.applied, false);
  const after = planDay({ ...base, accepted: [swap.id] });
  assert.ok(after.ok, JSON.stringify(after.validation && after.validation.issues));
  assert.ok(!after.plan.exercises.some((e) => e.exerciseId === 'EX_machine_chest'));
  assert.ok(after.plan.exercises.some((e) => e.exerciseId === 'EX_chest_db'));
  assert.strictEqual(after.proposals.find((p) => p.id === swap.id).applied, true);
});

test('learning substitutions replace the frozen exercise using input.substitutions', () => {
  const result = planDay(frozenInput([{ exerciseId: 'EX_machine_chest', sets: 3 }], {
    gymEquipment: [{ Gym_ID: GYM, Generic_Name: 'EX_machine_chest', Present: 'no' }],
    substitutions: [{ from: 'EX_machine_chest', to: 'EX_chest_db' }]
  }), params);
  assert.ok(result.plan);
  assert.ok(!result.plan.exercises.some((e) => e.exerciseId === 'EX_machine_chest'));
  assert.ok(result.plan.exercises.some((e) => e.exerciseId === 'EX_chest_db' && !e.unavailable));
});

test('time fit proposes supersets before positive-saving cuts and applies only accepted proposals', () => {
  const items = [
    { exerciseId: 'EX_chest_db', sets: 4 }, { exerciseId: 'EX_biceps_curl', sets: 4 },
    { exerciseId: 'EX_lateral_raise', sets: 4 }, { exerciseId: 'EX_calf_raise', sets: 4 }
  ];
  const base = frozenInput(items, { timeBudgetMin: 30 });
  const initial = planDay(base);
  const fitted = initial.proposals.filter((p) => p.kind === 'superset' || p.kind === 'time_cut');
  assert.ok(fitted.length > 0);
  const firstCut = fitted.findIndex((p) => p.kind === 'time_cut');
  const lastSuperset = fitted.map((p) => p.kind).lastIndexOf('superset');
  assert.ok(lastSuperset >= 0 && (firstCut < 0 || lastSuperset < firstCut), 'supersets precede cuts');
  assert.ok(fitted.every((p) => p.minSaved > 0 && p.applied === false));
  assert.strictEqual(flat(initial.plan).reduce((sum, e) => sum + e.sets, 0), 16, 'unaccepted proposals leave the week-plan exercises untouched');
  const accepted = planDay({ ...base, accepted: fitted.map((p) => p.id) });
  assert.ok(accepted.estMin <= 30, 'accepted chain fits: ' + accepted.estMin);
  assert.ok(!accepted.warnings.some((w) => w.code === 'over_time'));
  assert.ok(accepted.proposals.filter((p) => p.kind === 'superset' || p.kind === 'time_cut').every((p) => p.applied));
});

test('Calf Raise and Leg Press pair only when the pairing Preference is active', () => {
  const pairingPref = { Rule_ID: 'PREF_calf_legpress', Priority: 'soft', Scope_Type: 'superset', Scope_Value: '', Rule_Type: 'pairing', Rule_Json: { pair: ['calf raise', 'leg press'] }, Active: true };
  const paired = planDay(frozenInput([
    { exerciseId: 'EX_leg_press', sets: 3 }, { exerciseId: 'EX_calf_raise', sets: 3 }
  ], { prefs: [pairingPref] }), params);
  const superset = paired.plan.exercises.find((e) => e.kind === 'superset');
  assert.ok(superset);
  assert.deepStrictEqual(superset.parts.map((/** @type {any} */ p) => p.exerciseId).sort(), ['EX_calf_raise', 'EX_leg_press']);
  assert.strictEqual(superset.rounds.length, 3);
  const inactive = planDay(frozenInput([
    { exerciseId: 'EX_leg_press', sets: 3 }, { exerciseId: 'EX_calf_raise', sets: 3 }
  ], { prefs: [{ ...pairingPref, Active: false }] }), params);
  assert.ok(inactive.plan.exercises.every((e) => e.kind === 'single'), 'deactivated pairing preference stops pairing');
});

test('Gyms.Quirks blocks supersets dynamically by exercise name without hardcoded names', () => {
  const quirkGyms = [{ Gym_ID: GYM, Equipment_Class: 'full', Has_Rack: true, Quirks: 'Biceps Curl nicht im Supersatz' }];
  const res = planDay(frozenInput([
    { exerciseId: 'EX_biceps_curl', sets: 3, supersetGroup: 'A' }, { exerciseId: 'EX_lateral_raise', sets: 3, supersetGroup: 'A' }
  ], { gyms: quirkGyms }), params);
  assert.ok(res.plan.exercises.every((e) => e.kind === 'single'));
  assert.ok(res.warnings.some((w) => w.code === 'superset_dissolved'));
});

test('backoff.sets = 2 is honored without clamping to 3', () => {
  const p2 = { ...params, 'backoff.sets': 2 };
  const res = planDay(frozenInput([{ exerciseId: 'EX_chest_press', sets: 3, structure: 'topset_backoff', repMin: 4, repMax: 6 }]), p2);
  const top = res.plan.exercises.find((e) => e.exerciseId === 'EX_chest_press');
  assert.ok(top && top.topSet);
  assert.deepStrictEqual(top.sets.map((/** @type {any} */ s) => s.role), ['top', 'backoff', 'backoff']);
});

test('planWeek Pass 2 fills session time when time.util.min_ratio is set, and stays off when 0 or omitted', () => {
  const input = catalogueInput(['EX_quad_a', 'EX_quad_b', 'EX_quad_c'], {
    date: '2026-12-28', coreGroups: ['Quads'], weekPlan: [day('2026-12-28', 60)]
  });
  const baseParams = { ...params, 'corridor.target.min': 4, 'corridor.target.max': 12, 'corridor.ok.min': 4, 'corridor.ok.max': 12, 'session.group_cap': 12, 'plan.max_sets': 4 };
  const off = planWeek(input, baseParams);
  const zero = planWeek(input, { ...baseParams, 'time.util.min_ratio': 0 });
  const util = planWeek(input, { ...baseParams, 'time.util.min_ratio': 0.85 });
  assert.strictEqual(off.weekAfter.Quads, 4);
  assert.strictEqual(zero.weekAfter.Quads, 4);
  assert.ok(util.weekAfter.Quads > 4, 'Pass 2 adds volume toward session time budget');
  assert.ok(util.days[0].exercises.every((/** @type {any} */ e) => e.sets <= 4), 'plan.max_sets respected');
  assert.ok(util.warnings.some((w) => w.code === 'session_under_time'), 'reports session_under_time when caps prevent reaching 85%');
});

test('hard no_superset preference dissolves a frozen pairing', () => {
  const pref = { Rule_ID: 'P1', Priority: 'hard', Scope_Type: 'exercise', Scope_Value: 'EX_chest_db', Rule_Type: 'pairing', Rule_Json: { no_superset: true }, Active: true };
  const result = planDay(frozenInput([
    { exerciseId: 'EX_chest_db', sets: 3, supersetGroup: 'A' }, { exerciseId: 'EX_biceps_curl', sets: 3, supersetGroup: 'A' }
  ], { prefs: [pref] }), params);
  assert.ok(result.plan.exercises.every((e) => e.kind === 'single'));
  assert.ok(result.warnings.some((w) => w.code === 'superset_dissolved'));
});

test('top-set plan retains top and back-off roles, independent rep ranges, and RIR targets', () => {
  const result = planDay(frozenInput([{ exerciseId: 'EX_chest_press', sets: 4, structure: 'topset_backoff', repMin: 4, repMax: 6 }]));
  const top = result.plan.exercises.find((e) => e.exerciseId === 'EX_chest_press');
  assert.ok(top && top.topSet);
  assert.deepStrictEqual(top.repRange, { min: 4, max: 5 });
  assert.deepStrictEqual(top.backoffRepRange, { min: 8, max: 10 });
  assert.deepStrictEqual(top.sets.map((/** @type {any} */ s) => s.role), ['top', 'backoff', 'backoff', 'backoff']);
  assert.deepStrictEqual(top.sets.map((/** @type {any} */ s) => s.reps), [4, 8, 8, 8]);
  assert.deepStrictEqual(top.targetRir, { min: 1, max: 2 });
});

test('active skip_pattern preference excludes catalogue exercises; inactive preference does not', () => {
  const input = catalogueInput(['EX_chest_press'], { coreGroups: ['Chest'], weekPlan: [day(DAY)] });
  const pref = { Rule_ID: 'P2', Priority: 'soft', Scope_Type: 'exercise', Scope_Value: 'EX_chest_press', Rule_Type: 'exclude', Rule_Json: { skip_pattern: true }, Active: true };
  const excluded = planWeek({ ...input, prefs: [pref] });
  assert.ok(excluded.ok, String(excluded.err));
  assert.ok(!excluded.days[0].exercises.some((/** @type {any} */ e) => e.exerciseId === 'EX_chest_press'));
  const restored = planWeek({ ...input, prefs: [{ ...pref, Active: false }] });
  assert.ok(restored.days[0].exercises.some((/** @type {any} */ e) => e.exerciseId === 'EX_chest_press'));
});

test('rest_min_hours prevents a muscle group from receiving a target on the next day inside its rest window', () => {
  const rest = { Rule_ID: 'REST_BACK', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Back', Rule_Type: 'rest_min_hours', Rule_Json: { rest_h: 38 }, Active: true };
  const input = catalogueInput(['EX_back_row'], {
    date: '2026-12-25', coreGroups: ['Back'], prefs: [rest],
    weekPlan: [day('2026-12-25'), day('2026-12-26')]
  });
  const result = planWeek(input);
  assert.ok(result.ok, String(result.err));
  assert.ok(result.days[0].targets.Back > 0);
  assert.strictEqual(result.days[1].targets.Back || 0, 0);
});

const rpeParams = { ...params, 'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 16,
  'learning.rpe_mod.sets': 1, 'learning.rpe_mod.weeks': 3,
  'learning.rpe_mod.threshold': 9, 'learning.rpe_mod.min_sessions': 2 };
const weekStart = weekOf('2026-11-10');
const rpeHistory = [1, 2, 3].flatMap((n) => {
  const date = new Date(Date.parse(weekStart + 'T00:00:00Z') - (7 * n - 1) * 86400000).toISOString().slice(0, 10);
  return [{ Date: date, Status: 'finished', Session_RPE: 9.5 }, { Date: new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10), Status: 'finished', Session_RPE: 9.5 }];
});

test('RPE modifier requires three complete high-RPE weeks and lowers volume no further than the configured floor', () => {
  const rules = { weekOf };
  assert.strictEqual(PlanCore.rpeVolMod(rpeHistory, weekStart, rpeParams, rules), 1);
  assert.strictEqual(PlanCore.rpeVolMod(rpeHistory.map((s, i) => i === 0 ? { ...s, Session_RPE: 7 } : s), weekStart, rpeParams, rules), 0);
  assert.strictEqual(PlanCore.rpeVolMod(rpeHistory.slice(1), weekStart, rpeParams, rules), 0);
  const input = catalogueInput(['EX_quad_a', 'EX_quad_b', 'EX_quad_c'], {
    date: '2026-11-10', coreGroups: ['Quads'], weekPlan: [day('2026-11-10'), day('2026-11-11'), day('2026-11-12')]
  });
  const baseline = planWeek(input, rpeParams);
  const adjusted = planWeek({ ...input, rpeSessions: rpeHistory }, rpeParams);
  assert.ok(baseline.ok && adjusted.ok, JSON.stringify({ baseline: baseline.err, adjusted: adjusted.err }));
  assert.strictEqual(baseline.weekAfter.Quads, 12, JSON.stringify({ days: baseline.days, warnings: baseline.warnings }));
  assert.strictEqual(adjusted.weekAfter.Quads, 11);
  assert.ok(adjusted.warnings.some((w) => w.code === 'rpe_vol_mod'));
});

test('a frozen concrete week remains authoritative after later log rows arrive', () => {
  const initial = frozenInput([{ exerciseId: 'EX_chest_press', sets: 3 }], { coreGroups: ['Chest'] });
  const logged = { Date: '2026-12-25', Exercise_ID: 'EX_chest_press', Set_No: 1, Role: 'work', Status: 'done', RIR: 2 };
  const fresh = planDay({ ...initial, frozenWeek: undefined, weekRows: [logged] });
  const reused = planDay({ ...initial, weekRows: [logged] });
  assert.ok(fresh.plan && reused.plan);
  assert.notDeepStrictEqual(flat(fresh.plan).map((e) => e.id), ['EX_chest_press']);
  assert.deepStrictEqual(flat(reused.plan).map((e) => [e.id, e.sets]), [['EX_chest_press', 3]]);
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('server_plan_test: ok');
