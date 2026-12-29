// @ts-check
'use strict';
/**
 * Red-phase acceptance contract for catalogue-based weekly planning.
 * Run explicitly: node acceptance/catalog_week_contract.js
 * This file is intentionally outside tests/*_test.js until the big-bang implementation lands.
 */
const assert = require('node:assert/strict');
const PlanCore = require('../server/plan_core.js');
const OutlookCore = require('../server/outlook_core.js');
const { validatePlan } = require('../rules/validatePlan.js');
const { estimateMinutes } = require('../rules/estimateMinutes.js');

let failures = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures++; console.error('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); }
}

const weekStart = '2026-12-25';
const params = {
  'corridor.target.min': 4, 'corridor.target.max': 8, 'corridor.ok.min': 4, 'corridor.ok.max': 8,
  'indirect.weight': 0.5, 'hard_set.max_rir': 4, 'session.group_cap': 8,
  'time.cap.weekday': 60, 'time.cap.weekend': 60,
  'est.multi.min': 3.75, 'est.iso.min': 2, 'est.superset_round.min': 3.75, 'est.overhead.min': 8
};
const exercises = [
  { Exercise_ID: 'EX_chest_a', Name_Canonical: 'Chest A', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_chest_b', Name_Canonical: 'Chest B', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_back_a', Name_Canonical: 'Back A', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
  { Exercise_ID: 'EX_back_b', Name_Canonical: 'Back B', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' }
];
const exerciseMuscle = exercises.map((e) => ({
  Exercise_ID: e.Exercise_ID, Muscle: e.Exercise_ID.includes('chest') ? 'Chest' : 'Back', Role: 'direct'
}));
const gyms = [
  { Gym_ID: 'GYM_A', Equipment_Class: 'full', Has_Rack: true },
  { Gym_ID: 'GYM_B', Equipment_Class: 'full', Has_Rack: true }
];
const days = [
  { date: '2026-12-25', gymId: 'GYM_A', minutes: 45 },
  { date: '2026-12-28', gymId: 'GYM_B', minutes: 45 }
];
/** @param {Record<string, any>} [over] */
function input(over) {
  return {
    date: weekStart, weekPlan: days, gymId: 'GYM_A', timeBudgetMin: 45, exercises, exerciseMuscle, gyms,
    gymEquipment: [], templates: [], prefs: [], weekRows: [], recentRows: [], coreGroups: ['Chest', 'Back'],
    lowerMuscles: ['Quads'], ...over
  };
}
/** @param {any} result */
function plannedDays(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(Array.isArray(result.days), 'week plan must contain days');
  for (const day of result.days) {
    assert.ok(Array.isArray(day.exercises), 'every planned day must contain concrete exercises');
  }
  return result.days;
}
/** @param {any} result */
function planRows(result) {
  return plannedDays(result).flatMap((/** @type {any} */ d) =>
    d.exercises.map((/** @type {any} */ e) => ({ ...e, date: d.date })));
}

test('A01 outlook creates yes days independently of the old split and ignores no/auto', () => {
  const rows = [
    { Date: '2026-12-28', Training: 'yes', Gym_ID: 'GYM_B', Time_Budget_Min: 45 },
    { Date: '2026-12-29', Training: 'no' },
    { Date: '2026-12-30', Training: 'auto' }
  ];
  assert.deepEqual(OutlookCore.applyToDays([], rows).days, [{ date: '2026-12-28', type: '', gymId: 'GYM_B', minutes: 45 }]);
});

test('A02 outlook applies the last entry for a date, including cancellation', () => {
  const rows = [
    { Date: '2026-12-28', Training: 'yes', Gym_ID: 'GYM_A', Time_Budget_Min: 45 },
    { Date: '2026-12-28', Training: 'no' }
  ];
  assert.deepEqual(OutlookCore.applyToDays([], rows).days, []);
  const restored = rows.concat([{ Date: '2026-12-28', Training: 'yes', Gym_ID: 'GYM_B', Time_Budget_Min: 45 }]);
  assert.deepEqual(OutlookCore.applyToDays([], restored).days, [{ date: '2026-12-28', type: '', gymId: 'GYM_B', minutes: 45 }]);
});

test('A03 week builds actual exercises on the requested days without types or templates', () => {
  const result = PlanCore.planWeek(input(), params);
  const built = plannedDays(result);
  assert.deepEqual(built.map((/** @type {any} */ d) => d.date), days.map((d) => d.date));
  assert.ok(built.every((/** @type {any} */ d) => d.exercises.length > 0));
  const ids = planRows(result).map((/** @type {any} */ e) => e.exerciseId);
  assert.ok(ids.every((/** @type {string} */ id) => exercises.some((e) => e.Exercise_ID === id)));
  assert.equal(new Set(ids).size, ids.length, 'an exercise may appear on at most one day');
});

test('A04 feasible targets are actually covered, not merely reported as targets', () => {
  const rows = planRows(PlanCore.planWeek(input(), params));
  for (const group of ['Chest', 'Back']) {
    const ids = exerciseMuscle.filter((m) => m.Muscle === group).map((m) => m.Exercise_ID);
    const sets = rows.filter((/** @type {any} */ r) => ids.includes(r.exerciseId))
      .reduce((/** @type {number} */ sum, /** @type {any} */ r) => sum + Number(r.sets), 0);
    assert.ok(sets >= 4 && sets <= 8, group + ': expected 4..8 sets, got ' + sets);
  }
});

test('A05 completed exercise is excluded from all later days in the same week', () => {
  const logged = { Set_ID: 'S1', Date: weekStart, Exercise_ID: 'EX_chest_a', Granularity: 'per_set', Status: 'done', Role: 'work', RIR: 2 };
  const result = PlanCore.planWeek(input({ date: '2026-12-28', weekRows: [logged] }), params);
  assert.ok(!planRows(result).some((/** @type {any} */ r) => r.exerciseId === 'EX_chest_a'));
});

test('A06 gym inventory and per-day time budgets are respected', () => {
  const restricted = [{ Gym_ID: 'GYM_B', Generic_Name: 'EX_back_a', Present: 'no' }];
  const built = plannedDays(PlanCore.planWeek(input({ gymEquipment: restricted }), params));
  for (const day of built) {
    assert.ok(Number.isFinite(day.estMin) && day.estMin <= 45, day.date + ': time budget');
    const weekday = day.date === '2026-12-25' ? 'Fri' : 'Mon';
    const estimated = estimateMinutes({ plan: { exercises: day.exercises.map((/** @type {any} */ e) => ({
      exerciseId: e.exerciseId, kind: e.kind || 'iso', sets: e.sets, supersetGroup: e.supersetGroup
    })) }, weekday }, params).minutes;
    assert.ok(estimated <= 45, day.date + ': independent estimate ' + estimated);
    assert.equal(day.estMin, estimated);
    if (day.gymId === 'GYM_B') assert.ok(!day.exercises.some((/** @type {any} */ e) => e.exerciseId === 'EX_back_a'));
  }
});

test('A07 impossible catalogue yields an explicit shortfall without duplicate exercises', () => {
  const result = PlanCore.planWeek(input({ exercises: [exercises[0]], exerciseMuscle: [exerciseMuscle[0]] }), params);
  if (!result.ok) {
    assert.match(JSON.stringify({ err: result.err, warnings: result.warnings }), /Back|Rücken/i,
      'failed planning must report the missing Back target');
    return;
  }
  const rows = planRows(result);
  assert.equal(new Set(rows.map((/** @type {any} */ r) => r.exerciseId)).size, rows.length);
  assert.ok((result.warnings || []).some((/** @type {any} */ w) =>
    /back|rücken/i.test(String(w.group || '') + ' ' + String(w.msg || ''))), 'missing Back target must be reported');
});

test('A08 identical inputs produce the same concrete week', () => {
  const first = PlanCore.planWeek(input(), params);
  plannedDays(first);
  assert.deepEqual(PlanCore.planWeek(input(), params), first);
});

const exerciseMap = Object.fromEntries(exerciseMuscle.map((m) => [m.Exercise_ID, {
  direct: [m.Muscle], indirect: [], Mapping_Status: 'mapped', Category: 'strength', Equipment_Type: 'dumbbell'
}]));
/** @param {any[]} sessions @param {Record<string, any>} [extra] */
function validate(sessions, extra) {
  return validatePlan({ plan: { kind: 'week', sessions }, ctx: {
    exerciseMap, coreGroups: [], weekVolume: {}, preferences: [], dayBudgetMin: {}, ...extra
  } }, params);
}
const session = (/** @type {string} */ date, /** @type {string} */ weekday, /** @type {string} */ id) =>
  ({ date, weekday, exercises: [{ exerciseId: id, sets: 2 }] });

test('A09 validator rejects an exercise repeated on different days', () => {
  const r = validate([session('2026-12-25', 'Fri', 'EX_chest_a'), session('2026-12-28', 'Mon', 'EX_chest_a')]);
  assert.ok(!r.ok && r.issues.some((i) => i.exercise === 'EX_chest_a'), JSON.stringify(r));
});

test('A10 validator rejects an exercise already performed earlier in the week', () => {
  const r = validate([session('2026-12-28', 'Mon', 'EX_chest_a')], {
    weekExerciseDates: { EX_chest_a: ['2026-12-25'] }
  });
  assert.ok(!r.ok && r.issues.some((i) => i.exercise === 'EX_chest_a'), JSON.stringify(r));
});

test('A11 validator allows multiple sets of one exercise within one session', () => {
  const r = validate([session('2026-12-28', 'Mon', 'EX_chest_a')]);
  assert.ok(r.ok, JSON.stringify(r.issues));
});

test('B05 validator permits the same exercise across the Thursday-Friday week boundary', () => {
  const r = validate([session('2026-12-31', 'Thu', 'EX_chest_a'), session('2027-01-01', 'Fri', 'EX_chest_a')]);
  assert.ok(r.ok, JSON.stringify(r.issues));
});

test('A12 old target-only frozen week is invalid and must be rebuilt', () => {
  const hash = PlanCore.weekInputHash(weekStart, [], null, null);
  const legacy = { weekPlan: [{ date: '2026-12-28', type: 'Pull' }], planWeek: {
    ok: true, days: [{ date: '2026-12-28', targets: { Chest: 4 } }], warnings: []
  } };
  const decision = PlanCore.freezeDecision({ weekStart, hash, stored: {
    Week_Start: weekStart, Outlook_Hash: hash, Plan_Json: JSON.stringify(legacy), Rev: 1
  } });
  assert.equal(decision.action, 'recompute');
});

test('A13 old templates cannot change a catalogue-based week', () => {
  const base = PlanCore.planWeek(input(), params);
  plannedDays(base);
  const old = [{ Date: '2026-12-28', Horizon_ID: 'old', Session_Type: 'Pull', Pos: 1, Exercise_ID: 'EX_chest_a', Sets: 8 }];
  assert.deepEqual(PlanCore.planWeek(input({ templates: old }), params), base);
});

test('A14 a prior-week exercise remains eligible in the new week', () => {
  const previous = { Set_ID: 'S1', Date: '2026-12-24', Exercise_ID: 'EX_chest_a', Granularity: 'per_set', Status: 'done', Role: 'work', RIR: 2 };
  const onlyChest = input({ weekPlan: [days[0]], exercises: [exercises[0]], exerciseMuscle: [exerciseMuscle[0]],
    coreGroups: ['Chest'], weekRows: [], recentRows: [previous] });
  const rows = planRows(PlanCore.planWeek(onlyChest, params));
  assert.ok(rows.some((/** @type {any} */ r) => r.exerciseId === 'EX_chest_a'));
});

test('A15 history favours a fresh alternative when equivalent choices exist', () => {
  const prior = { Set_ID: 'S1', Date: '2026-12-18', Exercise_ID: 'EX_chest_a', Granularity: 'per_set', Status: 'done', Role: 'work', RIR: 2 };
  const oneDay = input({ weekPlan: [days[0]], exercises: exercises.slice(0, 2), exerciseMuscle: exerciseMuscle.slice(0, 2),
    coreGroups: ['Chest'], recentRows: [prior] });
  const rows = planRows(PlanCore.planWeek(oneDay, params));
  assert.ok(rows.some((/** @type {any} */ r) => r.exerciseId === 'EX_chest_b'), 'fresh alternative must be selected');
  assert.ok(!rows.some((/** @type {any} */ r) => r.exerciseId === 'EX_chest_a'), 'recent exercise is unnecessary when an equivalent fresh one covers the target');
});

test('A16 old split-only days cannot create sessions in an empty outlook', () => {
  const legacyDays = [{ date: '2026-12-29', type: 'Pull' }];
  assert.deepEqual(OutlookCore.applyToDays(legacyDays, []).days, []);
});

test('A17 a newly stored concrete week is reusable without a second plan source', () => {
  const hash = PlanCore.weekInputHash(weekStart, [], null, null);
  const concrete = { version: 2, weekPlan: [{ date: '2026-12-28', gymId: 'GYM_A', minutes: 45 }],
    planWeek: { ok: true, days: [{ date: '2026-12-28', gymId: 'GYM_A', minutes: 45, estMin: 12,
      exercises: [{ exerciseId: 'EX_chest_a', sets: 2 }] }], warnings: [] } };
  const decision = PlanCore.freezeDecision({ weekStart, hash, stored: {
    Week_Start: weekStart, Outlook_Hash: hash, Plan_Json: JSON.stringify(concrete), Rev: 2
  } });
  assert.equal(decision.action, 'reuse');
  assert.deepEqual(decision.frozen && decision.frozen.planWeek.days[0].exercises, concrete.planWeek.days[0].exercises);
});

test('B12 an incomplete version-2 plan cannot be treated as a saved concrete week', () => {
  const hash = PlanCore.weekInputHash(weekStart, [], null, null);
  const invalid = { version: 2, weekPlan: [{ date: '2026-12-28', gymId: 'GYM_A', minutes: 45 }],
    planWeek: { ok: true, days: [{ date: '2026-12-28', gymId: 'GYM_A', minutes: 45 }], warnings: [] } };
  const decision = PlanCore.freezeDecision({ weekStart, hash, stored: {
    Week_Start: weekStart, Outlook_Hash: hash, Plan_Json: JSON.stringify(invalid), Rev: 2
  } });
  assert.equal(decision.action, 'recompute');
});

test('B06 a skipped exercise does not consume its one weekly training slot', () => {
  const skipped = { Set_ID: 'S1', Date: weekStart, Exercise_ID: 'EX_chest_a',
    Granularity: 'per_set', Status: 'skipped', Role: 'work', RIR: 2 };
  const onlyChest = input({ date: '2026-12-28', weekPlan: [days[1]], exercises: [exercises[0]],
    exerciseMuscle: [exerciseMuscle[0]], coreGroups: ['Chest'], weekRows: [skipped] });
  assert.ok(planRows(PlanCore.planWeek(onlyChest, params)).some((/** @type {any} */ r) => r.exerciseId === 'EX_chest_a'));
});

test('B10 hard exercise exclusion holds even if no alternative exists', () => {
  const excluded = input({ weekPlan: [days[0]], exercises: [exercises[0]], exerciseMuscle: [exerciseMuscle[0]],
    coreGroups: ['Chest'], prefs: [{ Rule_ID: 'PR_exclude', Priority: 'hard', Scope_Type: 'exercise',
      Scope_Value: 'EX_chest_a', Rule_Type: 'exclude', Rule_Json: '{}', Active: true }] });
  const result = PlanCore.planWeek(excluded, params);
  const detail = JSON.stringify(result);
  if (!result.ok) {
    assert.match(detail, /Chest|Brust|PR_exclude|EX_chest_a/i, detail);
    return;
  }
  assert.ok(!planRows(result).some((/** @type {any} */ r) => r.exerciseId === 'EX_chest_a'), detail);
  assert.match(JSON.stringify(result.warnings), /Chest|Brust|PR_exclude|EX_chest_a/i);
});

test('B17 unresolved historical exercise is explicitly reported', () => {
  const unknown = { Set_ID: 'S1', Date: weekStart, Exercise_ID: '', Exercise_Typed: 'Mystery exercise',
    Granularity: 'per_set', Status: 'done', Role: 'work', RIR: 2 };
  const result = PlanCore.planWeek(input({ weekRows: [unknown] }), params);
  assert.match(JSON.stringify({ err: result.err, warnings: result.warnings }), /Mystery exercise/i,
    'unmapped history must not be ignored or silently counted as zero');
});

if (failures) { console.error('\n' + failures + ' acceptance test(s) failed'); process.exitCode = 1; }
else console.log('\ncatalog_week_contract: all acceptance tests passed');
