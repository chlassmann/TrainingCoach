// @ts-check
'use strict';
/** MIG-35 plan generator core (server/plan_core.js planDay): property tests on small inline fixtures. Usage: node tests/server_plan_test.js */
const assert = require('assert');
const PlanCore = require('../server/plan_core.js');
const { parseCsv } = require('./crosscheck_csv.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const params = {
  'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 20, 'indirect.weight': 0.5, 'hard_set.max_rir': 4,
  'cap.week.calves': 8, 'session.group_cap': 11, 'time.cap.weekday': 60, 'time.cap.weekend': 75,
  'est.multi.min': 3.75, 'est.iso.min': 2, 'est.superset_round.min': 3.75, 'est.overhead.min': 8,
};
const CORE = ['Chest', 'Back', 'Side Delts', 'Rear Delts', 'Biceps', 'Triceps', 'Quads', 'Hamstrings', 'Glutes', 'Calves'];
const LOWER_SHEET = ['Quads', 'Hamstrings', 'Glutes', 'Calves', 'Adductors', 'Abductors']; // = Config plan.lower_muscles value from the sheet (test fixture, not code)

/** @type {Array<[string,string,string,string[],string[],string?]>} id, name, equipment, direct, indirect, extra (Superset_Eligible=FALSE) */
const CATALOGUE = [
  ['EX_back_squat', 'Back Squat', 'barbell', ['Quads'], ['Glutes']],
  ['EX_bulgarian_split_squat', 'Bulgarian Split Squat', 'dumbbell', ['Quads'], ['Glutes']],
  ['EX_goblet_squat', 'Goblet Squat', 'dumbbell', ['Quads'], ['Glutes']],
  ['EX_leg_press', 'Leg Press', 'machine', ['Quads'], ['Glutes']],
  ['EX_barbell_rdl', 'Romanian Deadlift', 'barbell', ['Hamstrings'], ['Glutes']],
  ['EX_single_leg_rdl', 'Single Leg RDL', 'dumbbell', ['Hamstrings'], ['Glutes']],
  ['EX_lying_leg_curl', 'Lying Leg Curl', 'machine', ['Hamstrings'], []],
  ['EX_cable_leg_curl', 'Cable Leg Curl', 'cable', ['Hamstrings'], []],
  ['EX_leg_curls', 'Leg curls', 'machine', ['Hamstrings'], []],
  ['EX_nordic_curl', 'Nordic Curl', 'bodyweight', ['Hamstrings'], []],
  ['EX_hip_thrust', 'Hip Thrust', 'barbell', ['Glutes'], []],
  ['EX_single_leg_glute_bridge', 'Single Leg Glute Bridge', 'bodyweight', ['Glutes'], []],
  ['EX_calf_raise', 'Calf Raise', 'machine', ['Calves'], []],
  ['EX_lateral_raise_db', 'Lateral Raise DB', 'dumbbell', ['Side Delts'], []],
  ['EX_lateral_raise_cable', 'Lateral Raise Cable', 'cable', ['Side Delts'], []],
  ['EX_lat_pulldown', 'Lat Pulldown', 'cable', ['Back'], ['Biceps']],
  ['EX_seated_row', 'Seated Row', 'machine', ['Back'], ['Biceps']],
  ['EX_biceps_curl', 'Biceps Curl', 'dumbbell', ['Biceps'], []],
  ['EX_face_pull', 'Face Pull', 'cable', ['Rear Delts'], []],
  ['EX_triceps_pushdown', 'Triceps Pushdown', 'cable', ['Triceps'], []],
  ['EX_cable_fly', 'Cable Fly', 'cable', ['Chest'], []],
  ['EX_bench_press', 'Bench Press', 'barbell', ['Chest'], ['Triceps']],
  ['EX_leg_extension', 'Leg Extension', 'machine', ['Quads'], []],
];
const exercises = CATALOGUE.map(([id, name, eq]) => ({ Exercise_ID: id, Name_Canonical: name, Name_DE: '', Equipment_Type: eq, Gym_Bound: eq === 'machine' || eq === 'cable', Mapping_Status: 'mapped' }));
const exerciseMuscle = CATALOGUE.flatMap(([id, , , d, i]) => [...d.map((m) => ({ Exercise_ID: id, Muscle: m, Role: 'direct' })), ...i.map((m) => ({ Exercise_ID: id, Muscle: m, Role: 'indirect' }))]);
const gyms = [
  { Gym_ID: 'GYM_sheraton', Name: 'Sheraton Frankfurt', Equipment_Class: 'basic', Has_Rack: false, Quirks: '' },
  { Gym_ID: 'GYM_elz', Name: 'Sportpark Elz', Equipment_Class: 'full', Has_Rack: true, Quirks: '' },
  { Gym_ID: 'GYM_100', Name: 'gym100 Limburg', Equipment_Class: 'full', Has_Rack: true, Quirks: 'Leg Extension/Curl not in superset' },
  { Gym_ID: 'GYM_gym100', Name: 'gym100 Limburg', Equipment_Class: 'full', Has_Rack: true, Quirks: 'Leg Extension und Leg Curl nicht im Supersatz' }, // real seed string (migration/out/Gyms.csv)
];
const gymEquipment = ['Barbell', 'Hip Thrust', 'Leg Curl'].map((g) => ({ Gym_ID: 'GYM_sheraton', Generic_Name: g, Present: 'no' }));
const prefs = [{ Rule_ID: 'PR_001', Priority: 'hard', Scope_Type: 'family', Scope_Value: 'lateral_raise', Rule_Type: 'pairing', Rule_Json: '{"in_superset":"dumbbell_only"}', Text_DE: 'Seitheben im Supersatz nur mit Kurzhanteln', Active: 'TRUE' }];

/** @param {string} type @param {string} gym @param {Array<[string,number,string?,string?]>} lines exerciseId, sets, group, structure @param {string} [date] */
function tpl(type, gym, lines, date) {
  return lines.map(([id, sets, group, structure], i) => ({ Plan_Item_ID: type + gym + i, Horizon_ID: 'H1', Plan_Kind: 'horizon', Date: date || '2026-11-06', Session_Type: type, Pos: i + 1,
    Exercise_ID: id, Superset_Group: group || '', Sets: sets, Rep_Min: 8, Rep_Max: 12, Structure: structure || 'straight', Target_RIR: '1-2', Rest_s: 120, Notes: '' }));
}

const lowerA = tpl('Lower A', 'GYM_sheraton', [
  ['EX_back_squat', 4, '', 'topset_backoff'], ['EX_barbell_rdl', 3], ['EX_lying_leg_curl', 3], ['EX_hip_thrust', 2], ['EX_leg_press', 2], ['EX_calf_raise', 3, 'A'], ['EX_lateral_raise_db', 3, 'A'],
]);
const elzPull = tpl('Pull', 'GYM_elz', [
  ['EX_lat_pulldown', 3, '', 'topset_backoff'], ['EX_seated_row', 3], ['EX_biceps_curl', 4, 'A'], ['EX_face_pull', 2, 'A'],
]);
const templates = [...lowerA, ...elzPull];

/** @param {Record<string, any>} over */
function input(over) {
  return { date: '2026-11-10', gymId: 'GYM_sheraton', sessionType: 'Lower A', timeBudgetMin: 60, templates, exercises, exerciseMuscle, gymEquipment, gyms, prefs, weekRows: [], accepted: [], coreGroups: CORE, lowerMuscles: LOWER_SHEET, ...over };
}
/** @param {any} plan @returns {Array<{exerciseId:string, sets:number, superset:boolean}>} flat view */
function flat(plan) {
  /** @type {any[]} */ const out = [];
  for (const e of plan.exercises) {
    if (e.kind === 'superset') e.parts.forEach((/** @type {any} */ p, /** @type {number} */ i) => out.push({ exerciseId: p.exerciseId, sets: e.rounds.filter((/** @type {any} */ r) => r.parts[i]).length, superset: true }));
    else out.push({ exerciseId: e.exerciseId, sets: e.sets.length, superset: false });
  }
  return out;
}
const byId = Object.fromEntries(exercises.map((e) => [e.Exercise_ID, e]));
const direct = (/** @type {string} */ id) => exerciseMuscle.filter((m) => m.Exercise_ID === id && m.Role === 'direct').map((m) => m.Muscle).sort().join('|');
const gymOf = (/** @type {string} */ id) => gyms.filter((g) => g.Gym_ID === id)[0];
const availableAt = (/** @type {string} */ ex, /** @type {string} */ gym) => PlanCore.availability({ id: ex, canon: byId[ex].Name_Canonical, name: byId[ex].Name_Canonical, eqType: byId[ex].Equipment_Type }, gymOf(gym), gymEquipment).ok;

// ---- availability + swaps ----
test('D 2.1 template Cue reaches the plan as `cue`; Notes stay the internal `note`', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 3, 'A'], ['EX_biceps_curl', 3, 'A']]).map((r, i) => Object.assign(r, { Notes: 'intern ' + i, Cue: i === 0 ? 'volle Dehnung' : (i === 1 ? 'Rücken gerade' : '') }));
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t }), params);
  const single = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'single'); const ss = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'superset');
  assert.strictEqual(single.cue, 'volle Dehnung'); assert.strictEqual(single.note, 'intern 0');
  assert.ok(ss.cue.endsWith('Rücken gerade') && ss.cue.length > 'Rücken gerade'.length, 'a superset cue names its part'); assert.ok(ss.note.includes('intern 1'));
});
test('D 2.1 review: a superset cue says which part it belongs to (two cued parts are not ambiguous)', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_seated_row', 3, 'A'], ['EX_biceps_curl', 3, 'A']]).map((r, i) => Object.assign(r, { Cue: i === 0 ? 'Dehnung vorn' : 'Pause oben' }));
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t }), params);
  const ss = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'superset');
  const [p0, p1] = ss.parts.map((/** @type {any} */ p) => p.name);
  const segs = ss.cue.split(' | ');
  assert.strictEqual(segs.length, 2); assert.ok(segs.some((/** @type {string} */ x) => x === p0 + ': Dehnung vorn')); assert.ok(segs.some((/** @type {string} */ x) => x === p1 + ': Pause oben'));
});
test('Sheraton Lower A: unavailable exercises are flagged, never dropped; swaps are derived proposals', () => {
  const r = PlanCore.planDay(input({}), params);
  assert.ok(r.plan, String(r.err));
  const ids = flat(r.plan).map((f) => f.exerciseId);
  for (const id of ['EX_back_squat', 'EX_barbell_rdl', 'EX_lying_leg_curl', 'EX_hip_thrust']) assert.ok(ids.includes(id), id + ' must stay in the base plan');
  const flagged = r.plan.exercises.filter((/** @type {any} */ e) => e.unavailable).map((/** @type {any} */ e) => e.exerciseId).sort();
  assert.deepStrictEqual(flagged, ['EX_back_squat', 'EX_barbell_rdl', 'EX_hip_thrust', 'EX_lying_leg_curl']);
  assert.ok(!flagged.includes('EX_leg_press'));
  const swaps = r.proposals.filter((/** @type {any} */ p) => p.kind === 'swap');
  for (const id of flagged) assert.ok(swaps.some((/** @type {any} */ p) => p.exerciseId === id), 'swap proposal for ' + id);
  for (const p of swaps) {
    assert.strictEqual(direct(p.to), direct(p.exerciseId), 'same direct muscles');
    assert.ok(availableAt(p.to, 'GYM_sheraton'), p.to + ' available at Sheraton');
    assert.ok(!ids.includes(p.to), 'alternative not already in the plan');
    assert.ok(typeof p.label === 'string' && p.label.length && p.reason);
    assert.strictEqual(p.applied, false);
  }
  assert.ok(r.warnings.some((w) => w.code === 'unavailable'));
});

test('swaps respect preferences: a cable side raise is not offered for a superset member', () => {
  const t = tpl('Lower A', 'GYM_sheraton', [['EX_calf_raise', 3, 'A'], ['EX_lateral_raise_db', 3, 'A']]);
  const ex2 = exercises.filter((e) => e.Exercise_ID !== 'EX_lateral_raise_db' || true);
  const eqRows = [...gymEquipment, { Gym_ID: 'GYM_sheraton', Generic_Name: 'Lateral Raise DB', Present: 'no' }];
  const r = PlanCore.planDay(input({ templates: t, exercises: ex2, gymEquipment: eqRows }), params);
  const swaps = r.proposals.filter((/** @type {any} */ p) => p.exerciseId === 'EX_lateral_raise_db');
  assert.ok(!swaps.some((/** @type {any} */ p) => p.to === 'EX_lateral_raise_cable'), 'cable raise must not replace a superset dumbbell raise');
});

test('accepted swaps are applied; resulting plan is fully available and valid', () => {
  const base = PlanCore.planDay(input({}), params);
  const first = new Map();
  for (const p of base.proposals.filter((/** @type {any} */ x) => x.kind === 'swap')) if (!first.has(p.exerciseId)) first.set(p.exerciseId, p.id);
  const r = PlanCore.planDay(input({ accepted: [...first.values()] }), params);
  assert.ok(!r.plan.exercises.some((/** @type {any} */ e) => e.unavailable));
  for (const f of flat(r.plan)) assert.ok(availableAt(f.exerciseId, 'GYM_sheraton'), f.exerciseId + ' available');
  assert.ok(!flat(r.plan).some((f) => f.exerciseId === 'EX_back_squat'));
  assert.strictEqual(r.proposals.filter((/** @type {any} */ p) => p.applied).length, first.size);
  assert.ok(r.ok, JSON.stringify(r.validation.issues));
  assert.ok(r.estMin <= 60, 'estMin ' + r.estMin);
});

test('unknown accepted ids produce a warning, not a silent change', () => {
  const r = PlanCore.planDay(input({ accepted: ['cut:EX_nope:1'] }), params);
  assert.ok(r.warnings.some((w) => w.code === 'unknown_proposal'));
});

// ---- time fit ----
const bigIso = tpl('Pull', 'GYM_elz', [
  ['EX_lat_pulldown', 4], ['EX_seated_row', 4], ['EX_biceps_curl', 4], ['EX_face_pull', 4], ['EX_lateral_raise_db', 4], ['EX_triceps_pushdown', 4], ['EX_cable_fly', 4],
]);

test('time fit: proposals only, in CLAUDE.md order (superset first, then cuts), with minSaved and weekImpact; nothing applied unaccepted', () => {
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: bigIso, timeBudgetMin: 50 }), params);
  const tp = r.proposals.filter((/** @type {any} */ p) => p.kind === 'superset' || p.kind === 'time_cut');
  assert.ok(tp.length > 0);
  const firstCut = tp.findIndex((/** @type {any} */ p) => p.kind === 'time_cut');
  const lastSuper = tp.map((/** @type {any} */ p) => p.kind).lastIndexOf('superset');
  assert.ok(lastSuper >= 0 && (firstCut === -1 || lastSuper < firstCut), 'supersets before cuts');
  for (const p of tp) { assert.ok(p.minSaved > 0, p.id); assert.ok(p.weekImpact && typeof p.weekImpact === 'object'); assert.strictEqual(p.applied, false); }
  for (const p of tp.filter((/** @type {any} */ x) => x.kind === 'time_cut')) assert.ok(Object.values(p.weekImpact).every((v) => /** @type {number} */ (v) < 0));
  assert.ok(flat(r.plan).every((f) => f.sets === 4 && !f.superset), 'plan untouched without accepted');
  assert.ok(r.warnings.some((w) => w.code === 'over_time'));
  assert.ok(r.estMin > 50);
});

test('time fit: accepting all proposals fits the budget; each applied cut removes one set', () => {
  const r0 = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: bigIso, timeBudgetMin: 50 }), params);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: bigIso, timeBudgetMin: 50, accepted: r0.proposals.map((/** @type {any} */ p) => p.id) }), params);
  assert.ok(r.estMin <= 50, 'estMin ' + r.estMin);
  assert.ok(!r.warnings.some((w) => w.code === 'over_time'));
  const cuts = r.proposals.filter((/** @type {any} */ p) => p.kind === 'time_cut' && p.applied).length;
  const total = flat(r.plan).reduce((s, f) => s + f.sets, 0);
  assert.strictEqual(total, 28 - cuts);
  assert.ok(r.proposals.every((/** @type {any} */ p) => p.applied));
});

test('time fit: cuts hit the group with the largest week buffer', () => {
  // Back already at 14 this week (small buffer), Chest and Triceps untouched: the first cut must not be a Back exercise.
  const weekRows = Array.from({ length: 14 }, (_, i) => ({ Date: '2026-11-06', Exercise_ID: 'EX_seated_row', Session_Type: 'Pull', Role: 'work', Set_No: i }));
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 5], ['EX_cable_fly', 5], ['EX_triceps_pushdown', 5], ['EX_seated_row', 5]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 40, weekRows }), params);
  const cut = r.proposals.find((/** @type {any} */ p) => p.kind === 'time_cut');
  assert.ok(cut, 'a cut is proposed');
  assert.ok(!['EX_lat_pulldown', 'EX_seated_row'].includes(cut.exerciseId), 'first cut: ' + cut.exerciseId);
});

test('time fit: no proposals when the plan fits', () => {
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', timeBudgetMin: 60 }), params);
  assert.deepStrictEqual(r.proposals.filter((/** @type {any} */ p) => p.kind !== 'swap'), []);
});

// ---- shifted day ----
test('shifted day: sessionType absent -> next not yet logged session of Pull, Push, Legs A, Upper, Full Body', () => {
  const allTemplates = [...templates, ...tpl('Push', 'GYM_elz', [['EX_bench_press', 3], ['EX_cable_fly', 3]]), ...tpl('Legs A', 'GYM_elz', [['EX_leg_press', 3], ['EX_calf_raise', 3]])];
  /** @param {string[]} types */
  const rows = (types) => types.map((t) => ({ Date: '2026-11-06', Exercise_ID: 'EX_bench_press', Session_Type: t }));
  const pick = (/** @type {string[]} */ types) => PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: undefined, templates: allTemplates, weekRows: rows(types) }), params);
  assert.strictEqual(pick([]).plan.sessionType, 'Pull');
  assert.strictEqual(pick(['Pull']).plan.sessionType, 'Push');
  assert.strictEqual(pick(['Pull', 'Push']).plan.sessionType, 'Legs A');
  assert.strictEqual(pick(['Push']).plan.sessionType, 'Pull', 'Pull missing -> Pull first');
  const none = pick(['Pull', 'Push', 'Legs A']);
  assert.strictEqual(none.ok, true, 'P6-1: no Upper template -> built from the exercise pool, no hard fail');
  assert.strictEqual(none.source, 'pool');
});

// ---- superset rules ----
test('Elz Pull: superset round rule (more sets starts, the other drops out of the later rounds)', () => {
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull' }), params);
  assert.ok(r.plan, String(r.err));
  const ss = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'superset');
  assert.ok(ss);
  assert.strictEqual(ss.parts[0].exerciseId, 'EX_biceps_curl', 'member with more sets starts');
  assert.strictEqual(ss.parts[1].exerciseId, 'EX_face_pull');
  assert.strictEqual(ss.rounds.length, 4);
  ss.rounds.forEach((/** @type {any} */ rd, /** @type {number} */ i) => {
    if (i < 2) { assert.strictEqual(rd.parts.length, 2); assert.ok(!rd.solo); } else { assert.strictEqual(rd.parts.length, 1); assert.strictEqual(rd.solo, true); }
  });
  const lat = r.plan.exercises[0];
  assert.deepStrictEqual(lat.sets.map((/** @type {any} */ s) => s.role), ['top', 'backoff', 'backoff', 'backoff']);
  assert.ok(r.ok, JSON.stringify(r.validation.issues));
  for (const f of flat(r.plan)) assert.ok(availableAt(f.exerciseId, 'GYM_elz'));
});

test('Calf Raise pairs with Leg Press when Leg Press is in the session (Hip Thrust solo)', () => {
  const t = tpl('Legs A', 'GYM_elz', [['EX_leg_press', 3], ['EX_hip_thrust', 3, 'A'], ['EX_calf_raise', 4, 'A'], ['EX_lateral_raise_db', 3]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Legs A', templates: t }), params);
  const ss = r.plan.exercises.filter((/** @type {any} */ e) => e.kind === 'superset');
  assert.strictEqual(ss.length, 1);
  assert.deepStrictEqual(ss[0].parts.map((/** @type {any} */ p) => p.exerciseId), ['EX_calf_raise', 'EX_leg_press'], 'calf starts (4 > 3)');
  assert.ok(r.plan.exercises.some((/** @type {any} */ e) => e.kind === 'single' && e.exerciseId === 'EX_hip_thrust'), 'hip thrust solo');
});

test('Calf Raise without Leg Press keeps its own pairing', () => {
  const t = tpl('Legs A', 'GYM_elz', [['EX_hip_thrust', 3], ['EX_calf_raise', 3, 'A'], ['EX_lateral_raise_db', 3, 'A']]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Legs A', templates: t }), params);
  const ss = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'superset');
  assert.deepStrictEqual(ss.parts.map((/** @type {any} */ p) => p.exerciseId).sort(), ['EX_calf_raise', 'EX_lateral_raise_db']);
});

test('side raise in a superset only with dumbbells: cable raise in a template superset is dissolved with a warning', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lateral_raise_cable', 3, 'A'], ['EX_face_pull', 3, 'A'], ['EX_lat_pulldown', 3]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t }), params);
  assert.ok(!r.plan.exercises.some((/** @type {any} */ e) => e.kind === 'superset'));
  assert.ok(r.warnings.some((w) => w.code === 'superset_dissolved'));
  assert.ok(r.ok, JSON.stringify(r.validation.issues));
});

test('side raise in a superset only with dumbbells: pairing proposals never contain a cable side raise', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lateral_raise_cable', 4], ['EX_face_pull', 4], ['EX_biceps_curl', 4], ['EX_triceps_pushdown', 4], ['EX_cable_fly', 4]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 30 }), params);
  const sup = r.proposals.filter((/** @type {any} */ p) => p.kind === 'superset');
  assert.ok(sup.length > 0);
  for (const p of sup) assert.ok(p.exerciseId !== 'EX_lateral_raise_cable' && p.with !== 'EX_lateral_raise_cable', p.id);
  const all = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 30, accepted: r.proposals.map((/** @type {any} */ p) => p.id) }), params);
  assert.ok(!all.validation.issues.some((/** @type {any} */ i) => i.code === 'preference_violation'));
});

test('dumbbell side raise may be proposed as superset member', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lateral_raise_db', 4], ['EX_face_pull', 4]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 20 }), params);
  assert.ok(r.proposals.some((/** @type {any} */ p) => p.kind === 'superset' && [p.exerciseId, p.with].includes('EX_lateral_raise_db')));
});

test('gym100: Leg Extension / Leg Curl never in a superset (Gyms.Quirks), neither base nor proposed', () => {
  const t = tpl('Legs A', 'GYM_100', [['EX_leg_extension', 3, 'A'], ['EX_lying_leg_curl', 3, 'A'], ['EX_calf_raise', 3], ['EX_face_pull', 3]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_100', sessionType: 'Legs A', templates: t, timeBudgetMin: 20 }), params);
  for (const e of r.plan.exercises.filter((/** @type {any} */ x) => x.kind === 'superset')) {
    for (const p of e.parts) assert.ok(!['EX_leg_extension', 'EX_lying_leg_curl'].includes(p.exerciseId));
  }
  for (const p of r.proposals.filter((/** @type {any} */ x) => x.kind === 'superset')) assert.ok(!['EX_leg_extension', 'EX_lying_leg_curl'].includes(p.exerciseId) && !['EX_leg_extension', 'EX_lying_leg_curl'].includes(p.with));
});

test('gym100 with the REAL German quirk string: Leg Extension / Leg Curl never in a superset (base dissolved, none proposed)', () => {
  const t = tpl('Legs A', 'GYM_gym100', [['EX_leg_extension', 3, 'A'], ['EX_lying_leg_curl', 3, 'A'], ['EX_calf_raise', 3], ['EX_face_pull', 3]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_gym100', sessionType: 'Legs A', templates: t, timeBudgetMin: 20 }), params);
  assert.ok(r.warnings.some((w) => w.code === 'superset_dissolved'), 'base superset dissolved');
  const bad = ['EX_leg_extension', 'EX_lying_leg_curl'];
  for (const e of r.plan.exercises.filter((/** @type {any} */ x) => x.kind === 'superset')) for (const p of e.parts) assert.ok(!bad.includes(p.exerciseId));
  for (const p of r.proposals.filter((/** @type {any} */ x) => x.kind === 'superset')) assert.ok(!bad.includes(p.exerciseId) && !bad.includes(p.with), p.id);
});

test('shifted day: sets logged TODAY do not advance the rotation nor double-count in weekAfter', () => {
  const allTemplates = [...templates, ...tpl('Push', 'GYM_elz', [['EX_bench_press', 3], ['EX_cable_fly', 3]])];
  const today = [{ Date: '2026-11-10', Exercise_ID: 'EX_lat_pulldown', Session_Type: 'Pull', Role: 'work' }];
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: undefined, templates: allTemplates, weekRows: today }), params);
  assert.strictEqual(r.plan.sessionType, 'Pull', 'one Pull set logged today still plans Pull');
  assert.strictEqual(r.weekAfter.Back, 3 + 3, 'today set is part of the plan, not counted twice');
  const earlier = [{ Date: '2026-11-07', Exercise_ID: 'EX_lat_pulldown', Session_Type: 'Pull', Role: 'work' }];
  const r2 = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: undefined, templates: allTemplates, weekRows: earlier }), params);
  assert.strictEqual(r2.plan.sessionType, 'Push', 'an earlier day still counts');
});

test('D179 rotation complete without outlook: rotation restarts with Pull, open gaps are NOT filled into the session', () => {
  const allTypes = ['Pull', 'Push', 'Legs A', 'Upper', 'Full Body'];
  // whole rotation logged this week, but only Back is covered (12 sets) -> legs etc. are open gaps
  const weekRows = Array.from({ length: 12 }, (_, i) => ({ Date: '2026-11-0' + (6 + (i % 4)), Exercise_ID: 'EX_lat_pulldown', Session_Type: allTypes[i % 5], Role: 'work' }));
  const allTemplates = [...templates, ...tpl('Push', 'GYM_elz', [['EX_bench_press', 3], ['EX_cable_fly', 3]])];
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: undefined, templates: allTemplates, weekRows }), params);
  assert.strictEqual(r.plan.sessionType, 'Pull', 'no outlook -> blind rotation restart (the week plan needs the outlook); warnings: ' + JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((w) => w.code === 'rotation_complete'), 'rotation_complete warning: ' + JSON.stringify(r.warnings));
  assert.ok(!r.warnings.some((w) => w.code === 'week_gap_fill' || w.code === 'week_gap_close'), 'no per-session gap fill anymore');
});

test('rotation complete without gaps: falls back to the first rotation unit as before', () => {
  const allTypes = ['Pull', 'Push', 'Legs A', 'Upper', 'Full Body'];
  // every core group at/above the corridor target -> no gaps
  const weekRows = CORE.flatMap((g, gi) => Array.from({ length: 12 }, (_, i) => ({ Date: '2026-11-0' + (6 + (i % 4)), Exercise_ID: /** @type {any} */ (CATALOGUE.find((c) => c[3][0] === g))[0], Session_Type: allTypes[(gi + i) % 5], Role: 'work' })));
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: undefined, weekRows }), params);
  assert.strictEqual(r.plan.sessionType, 'Pull', 'no gaps -> rotation restarts with Pull');
  assert.ok(r.warnings.some((w) => w.code === 'rotation_complete' && !/Lücken/.test(w.msg)), 'plain rotation_complete warning');
});

test('time fit: never proposes a cut or superset that saves 0 minutes (multi-joint + isolation superset with equal sets: the surplus solo set costs as much as the dropped round)', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3, 'A'], ['EX_face_pull', 3, 'A'], ['EX_seated_row', 3], ['EX_biceps_curl', 3]]);
  for (const budget of [20, 25, 30, 35, 40]) {
    const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: budget }), params);
    for (const p of r.proposals.filter((/** @type {any} */ x) => x.kind !== 'swap')) assert.ok(p.minSaved > 0, budget + ' ' + p.id + ' saves ' + p.minSaved);
  }
});

test('Calves over the week cap 8 through planDay: validation issue when coreGroups is given', () => {
  const weekRows = Array.from({ length: 7 }, (_, i) => ({ Date: '2026-11-07', Exercise_ID: 'EX_calf_raise', Session_Type: 'Push', Role: 'work', Set_No: i }));
  const t = tpl('Push', 'GYM_elz', [['EX_bench_press', 3], ['EX_calf_raise', 3]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Push', templates: t, weekRows }), params);
  assert.strictEqual(r.ok, false);
  assert.ok(r.validation.issues.some((/** @type {any} */ i) => i.code === 'group_over_week_cap'), JSON.stringify(r.validation.issues));
});

test('Api_plan.gs hands the core groups (MuscleGroups.Core, same source as Api_screens.gs) to PlanCore', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/Api_plan.gs'), 'utf8');
  assert.ok(/coreGroups\s*:/.test(src) && /ApiScreens_muscleGroups_\(/.test(src) && /\.Core/.test(src), 'coreGroups built from ApiScreens_muscleGroups_ .Core');
});

test('superset tie-break: equal sets -> the member earlier in the template starts the round', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_face_pull', 3, 'A'], ['EX_biceps_curl', 3, 'A']]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t }), params);
  const ss = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'superset');
  assert.deepStrictEqual(ss.parts.map((/** @type {any} */ p) => p.exerciseId), ['EX_face_pull', 'EX_biceps_curl']);
  assert.strictEqual(ss.slotId, 'slot_2');
});

// ---- output contract ----
test('no applyReadiness, load-free plan', () => {
  const a = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull' }), params);
  const b = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', readiness: 'C3', readinessCode: 'C3' }), params);
  assert.deepStrictEqual(flat(b.plan), flat(a.plan), 'readiness does not change sets');
  assert.ok(!/weight|kg/i.test(JSON.stringify(a.plan)), 'no load fields in the plan');
  for (const e of a.plan.exercises) for (const s of e.sets || []) assert.ok(!('weightKg' in s));
});

test('validatePlan result is returned; violations surface as ok=false', () => {
  const ok = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull' }), params);
  assert.ok(ok.validation && Array.isArray(ok.validation.issues) && Array.isArray(ok.validation.warnings));
  assert.strictEqual(ok.ok, ok.validation.ok);
  const heavy = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 8], ['EX_seated_row', 8]]);
  const bad = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: heavy }), params);
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.validation.issues.some((/** @type {any} */ i) => i.code === 'group_over_session_cap'));
});

test('weekAfter = logged week + plan; plan shape matches the runner typedef', () => {
  const weekRows = [{ Date: '2026-11-06', Exercise_ID: 'EX_seated_row', Session_Type: 'Pull', Role: 'work' }];
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', weekRows }), params);
  assert.strictEqual(r.weekAfter.Back, 1 + 3 + 3 + 0); // logged 1 + lat 4 + row 3
  assert.strictEqual(r.plan.gymId, 'GYM_elz');
  assert.strictEqual(r.plan.date, '2026-11-10');
  for (const e of r.plan.exercises) { assert.ok(['single', 'superset'].includes(e.kind)); assert.ok(e.slotId); assert.ok(e.region === 'upper' || e.region === 'lower'); }
});
test('guard: lower-body muscle list is sheet-only (Config plan.lower_muscles) - no hard-coded LOWER in plan_core.js; region comes from input.lowerMuscles', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/plan_core.js'), 'utf8');
  assert.ok(!/var LOWER\s*=/.test(src), 'plan_core.js must not hard-code the lower-body muscle list');
  const t = [{ Pos: 1, Exercise_ID: 'EX_squat_like', Session_Type: 'LegsA', Sets: 3, Rep_Min: 8, Rep_Max: 10 }];
  const exs = [{ Exercise_ID: 'EX_squat_like', Name_Canonical: 'Squat', Equipment_Type: 'barbell', Movement_Pattern: 'squat' }];
  const mus = [{ Exercise_ID: 'EX_squat_like', Muscle: 'Quads', Role: 'direct' }];
  const a = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'LegsA', templates: t, exercises: exs, exerciseMuscle: mus, lowerMuscles: LOWER_SHEET }), params);
  assert.strictEqual(a.plan.exercises[0].region, 'lower', 'Quads is in input.lowerMuscles');
  const b = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'LegsA', templates: t, exercises: exs, exerciseMuscle: mus, lowerMuscles: ['Chest'] }), params);
  assert.strictEqual(b.plan.exercises[0].region, 'upper', 'Quads not in input.lowerMuscles -> upper');
});

test('empty pool (no template, no catalogue) fails loudly', () => {
  const r = PlanCore.planDay(input({ sessionType: 'Upper', exercises: [], exerciseMuscle: [] }), params);
  assert.strictEqual(r.ok, false);
  assert.ok(r.err);
});

test('Sheraton: Leg Curl = no blocks the machine (also plural) but not the user-approved cable leg curl fallback (10.11.2026)', () => {
  const t = tpl('Lower A', 'GYM_sheraton', [['EX_cable_leg_curl', 3], ['EX_leg_curls', 3], ['EX_lying_leg_curl', 3]]);
  const r = PlanCore.planDay(input({ templates: t }), params);
  const flagged = r.plan.exercises.filter((/** @type {any} */ e) => e.unavailable).map((/** @type {any} */ e) => e.exerciseId).sort();
  assert.deepStrictEqual(flagged, ['EX_leg_curls', 'EX_lying_leg_curl']);
  for (const p of r.proposals.filter((/** @type {any} */ x) => x.kind === 'swap')) assert.ok(!['EX_leg_curls', 'EX_lying_leg_curl'].includes(p.to || ''), 'swap target must be available: ' + p.id);
});

/** Real Sheraton seed (migration/gym_equipment_seed.csv). Only the first four columns are read: Gym_ID, Generic_Name, Equipment_ID, Present (parseCsv: quoted commas are safe). @returns {Array<{Gym_ID:string, Generic_Name:string, Present:string}>} */
function sheratonSeed() {
  const file = require('path').join(__dirname, '..', '..', 'migration', 'gym_equipment_seed.csv');
  return parseCsv(require('fs').readFileSync(file, 'utf8')).slice(1).filter((c) => c.length > 3)
    .map((c) => ({ Gym_ID: c[0], Generic_Name: c[1], Present: c[3] }))
    .filter((r) => r.Gym_ID === 'GYM_sheraton');
}
/** @param {any[]} rows @returns {string[]} ids flagged unavailable for a Sheraton plan over the whole catalogue */
function sheratonFlagged(rows) {
  const ids = ['EX_back_squat', 'EX_barbell_rdl', 'EX_hip_thrust', 'EX_lying_leg_curl', 'EX_leg_curls', 'EX_cable_leg_curl', 'EX_leg_press', 'EX_leg_extension',
    'EX_seated_row', 'EX_lat_pulldown', 'EX_single_leg_glute_bridge', 'EX_lateral_raise_db', 'EX_calf_raise'];
  const t = tpl('Lower A', 'GYM_sheraton', ids.map((id) => /** @type {[string, number]} */ ([id, 2])));
  const r = PlanCore.planDay(input({ templates: t, gymEquipment: rows, timeBudgetMin: 240 }), params);
  return r.plan.exercises.filter((/** @type {any} */ e) => e.unavailable).map((/** @type {any} */ e) => e.exerciseId).sort();
}

test('Sheraton seed (real CSV): barbell, leg curl machine, leg extension machine and hip thrust blocked; leg press and cable leg curl stay available', () => {
  assert.deepStrictEqual(sheratonFlagged(sheratonSeed()), ['EX_back_squat', 'EX_barbell_rdl', 'EX_hip_thrust', 'EX_leg_curls', 'EX_leg_extension', 'EX_lying_leg_curl']);
});

test('Sheraton is class basic: Present=yes rows are inventory only, availability is decided by the no rows (docs/webapp/09-plan-generator.md)', () => {
  const seed = sheratonSeed();
  assert.ok(seed.some((r) => r.Present === 'yes'), 'seed has yes rows');
  assert.deepStrictEqual(sheratonFlagged(seed), sheratonFlagged(seed.filter((r) => r.Present === 'no')));
});

/** Real importer output (migration/out, rebuild with `python -I migration/import_history.py` and `python -I migration/import_plan.py`). @param {string} name @returns {any[]} */
function outRows(name) {
  const file = require('path').join(__dirname, '..', '..', 'migration', 'out', name + '.csv');
  if (!require('fs').existsSync(file)) throw new Error('migration/out/' + name + '.csv fehlt: python -I migration/import_history.py und import_plan.py ausfuehren');
  const [head, ...body] = parseCsv(require('fs').readFileSync(file, 'utf8'));
  return body.filter((c) => c.length === head.length).map((c) => Object.fromEntries(head.map((h, i) => [h, c[i]])));
}

/* D196/H1: outRows liest migration/out (lokale Daten, nicht im oeffentlichen Repo) —
   die abhängigen Tests werden ohne generierte CSVs sichtbar uebersprungen statt rot zu werden. */
const HAS_OUT = require('fs').existsSync(require('path').join(__dirname, '..', '..', 'migration', 'out'));
/** @param {string} name @param {() => void} fn */
function testOut(name, fn) {
  if (!HAS_OUT) { console.log('skip   ' + name + ' (migration/out fehlt — lokale Daten, nicht im Checkout)'); return; }
  return test(name, fn);
}

testOut('Sheraton on REAL importer output: template plan proposes no Nordic/Slider swap (catalogue typing, GymEquipment rows)', () => {
  /** @type {Record<string, number>} */ const p = {};
  outRows('RuleParams').forEach((r) => { p[r.Param_ID] = Number(r.Value); });
  const base = { gymId: 'GYM_sheraton', timeBudgetMin: 240, templates: outRows('PlanSessions'), exercises: outRows('Exercises'), exerciseMuscle: outRows('ExerciseMuscle'),
    gymEquipment: outRows('GymEquipment'), gyms: outRows('Gyms'), prefs: outRows('Preferences'), weekRows: [], accepted: [], coreGroups: CORE, lowerMuscles: LOWER_SHEET };
  for (const [sessionType, date] of [['Pull', '2026-11-13'], ['Push', '2026-11-14'], ['Upper', '2026-11-16']]) {
    const r = PlanCore.planDay({ ...base, date, sessionType }, p);
    assert.ok(r.ok, sessionType + ': ' + (r.err || '') + JSON.stringify(r.validation && r.validation.issues) + JSON.stringify(r.warnings));
    assert.ok(!/nordic|hamstring_slider/i.test(JSON.stringify(r.proposals)), sessionType + ' proposes Nordic/Slider, which do not work at the Sheraton (user 10.11.2026)');
  }
});

testOut('Sheraton FullBody day uses the latest FullBody template (availability-checked, no Nordic/Slider)', () => {
  /** @type {Record<string, number>} */ const p = {};
  outRows('RuleParams').forEach((r) => { p[r.Param_ID] = Number(r.Value); });
  const base = { timeBudgetMin: 240, templates: outRows('PlanSessions'), exercises: outRows('Exercises'), exerciseMuscle: outRows('ExerciseMuscle'),
    gymEquipment: outRows('GymEquipment'), gyms: outRows('Gyms'), prefs: outRows('Preferences'), weekRows: [], accepted: [], coreGroups: CORE, lowerMuscles: LOWER_SHEET };
  const r = PlanCore.planDay({ ...base, gymId: 'GYM_sheraton', date: '2026-11-18', sessionType: 'FullBody' }, p);
  assert.ok(r.ok, r.err || '');
  assert.ok(!/nordic|hamstring_slider/i.test(JSON.stringify(r.proposals)), 'proposes Nordic/Slider');
  for (const e of r.plan.exercises) if (!e.unavailable) assert.ok(!/barbell|hip_thrust/i.test(e.exerciseId), 'unflagged barbell/hip thrust line ' + e.exerciseId);
});

// ---- D86 form catalogue (server/form_core.js) ----
const FormCore = require('../server/form_core.js');
/** @param {any} over */
const formIn = (over) => ({ exercises, exerciseMuscle, gymEquipment, gyms, templates, weekdaySplit: { 5: 'Pull', 6: 'Push', 0: 'LegsA', 2: 'Upper', 3: 'FullBody' }, ...over }); // weekdaySplit = Cycle.split_json from the sheet

test('formCatalog: gyms, session types with templates (rotation order), exercises sorted by name', () => {
  const c = FormCore.formCatalog(formIn({}));
  assert.deepStrictEqual(c.gyms.map((g) => g.gymId), gyms.map((g) => g.Gym_ID));
  assert.deepStrictEqual(c.sessionTypes, [{ key: 'pull', label: 'Pull' }, { key: 'legsa', label: 'Legs A' }].sort((a, b) => ['pull', 'push', 'legsa'].indexOf(a.key) - ['pull', 'push', 'legsa'].indexOf(b.key)), '"Lower A" template folds into legsa');
  const names = c.exercises.map((e) => e.name.toLowerCase());
  assert.deepStrictEqual(names, [...names].sort());
});

test('formCatalog: exercise belongs to a type when in a template or sharing a direct muscle; others only under "alle"', () => {
  const c = FormCore.formCatalog(formIn({}));
  /** @param {string} id */ const ty = (id) => (c.exercises.find((e) => e.exerciseId === id) || { sessionTypes: ['?'] }).sessionTypes;
  assert.deepStrictEqual(ty('EX_lat_pulldown'), ['pull'], 'in Pull template');
  assert.ok(ty('EX_leg_extension').includes('legsa'), 'not in a template but Quads is a direct muscle of Lower A');
  assert.deepStrictEqual(ty('EX_cable_fly'), [], 'Chest is in no template -> only under "alle Übungen"');
  assert.ok(ty('EX_lateral_raise_cable').includes('legsa'), 'Side Delts via Lower A superset line');
});

test('formCatalog: Present=no hides an exercise at that gym only; equipment never mentioned stays available (unknown = visible)', () => {
  const c = FormCore.formCatalog(formIn({}));
  /** @param {string} id */ const at = (id) => /** @type {any} */ (c.exercises.find((e) => e.exerciseId === id)).availableAt;
  assert.strictEqual(at('EX_hip_thrust').GYM_sheraton, false, 'Hip Thrust = no at the Sheraton');
  assert.strictEqual(at('EX_hip_thrust').GYM_elz, true, 'same exercise at another gym');
  assert.strictEqual(at('EX_cable_fly').GYM_sheraton, true, 'not on any list -> unknown -> available');
  assert.strictEqual(at('EX_back_squat').GYM_sheraton, false, 'barbell = no (and no rack)');
});

test('formCatalog D170: devices = linked Present=yes Equipment_ID rows of ACTIVE catalogue rows; deviceAt labels only fitting exercises (unique cable station fits all cable)', () => {
  const equipmentCatalog = [
    { Equipment_ID: 'EQ_lf_lat', Manufacturer: 'Life Fitness', Product_Line: '', Model: 'Lat Pulldown (Latzug)', Equipment_Type: 'machine', Movement: 'lat pulldown', Loading: 'selectorised', Unilateral: 'unknown', Primary_Muscles: 'lats', Muscles_Verified: 'FALSE', Active: 'TRUE' },
    { Equipment_ID: 'EQ_lf_cable', Manufacturer: 'Life Fitness', Product_Line: '', Model: 'Dual Cable', Equipment_Type: 'cable', Movement: 'cable station', Loading: 'selectorised', Unilateral: 'yes', Primary_Muscles: 'general', Muscles_Verified: 'FALSE', Active: 'TRUE' },
    { Equipment_ID: 'EQ_lf_off', Manufacturer: 'Life Fitness', Product_Line: '', Model: 'Old Lat', Equipment_Type: 'machine', Movement: 'lat pulldown', Loading: 'selectorised', Unilateral: 'unknown', Primary_Muscles: 'lats', Muscles_Verified: 'FALSE', Active: 'FALSE' },
  ];
  const links = [...gymEquipment,
    { Gym_ID: 'GYM_sheraton', Generic_Name: 'Latzug', Equipment_ID: 'EQ_lf_lat', Present: 'yes' },
    { Gym_ID: 'GYM_sheraton', Generic_Name: 'Kabelzug', Equipment_ID: 'EQ_lf_cable', Present: 'yes' },
    { Gym_ID: 'GYM_sheraton', Generic_Name: 'Alt', Equipment_ID: 'EQ_lf_off', Present: 'yes' },       // inactive catalogue row: no device
    { Gym_ID: 'GYM_sheraton', Generic_Name: 'Unbekannt', Equipment_ID: 'EQ_nope', Present: 'yes' },    // unknown catalogue row: no device
    { Gym_ID: 'GYM_sheraton', Generic_Name: 'Weg', Equipment_ID: 'EQ_lf_lat', Present: 'no' },         // Present=no: no device
  ];
  const c = FormCore.formCatalog(formIn({ gymEquipment: links, equipmentCatalog }));
  assert.deepStrictEqual((c.devices['GYM_sheraton'] || []).map((/** @type {any} */ d) => d.equipmentId).sort(), ['EQ_lf_cable', 'EQ_lf_lat']);
  assert.strictEqual(c.devices['GYM_elz'], undefined, 'gym without links has no devices');
  const at = (/** @type {string} */ id) => (c.exercises.find((e) => e.exerciseId === id) || { deviceAt: {} }).deviceAt;
  assert.ok(String(at('EX_lat_pulldown')['GYM_sheraton'] || '').includes('Life Fitness Dual Cable'), 'the unique cable station fits the cable lat pulldown');
  assert.strictEqual(at('EX_seated_row')['GYM_sheraton'], undefined, 'machine device must not label every machine (only phrase/word hits)');
  assert.strictEqual(at('EX_leg_press')['GYM_sheraton'], undefined, 'lat pulldown device does not fit leg press');
  // no equipmentCatalog in the input -> no device data (old callers unchanged)
  const c0 = FormCore.formCatalog(formIn({}));
  assert.deepStrictEqual(c0.devices, {});
  assert.ok(c0.exercises.every((e) => JSON.stringify(e.deviceAt) === '{}'));
});

test('rest_min_hours (hard): a muscle group inside its rest window is flagged unavailable with the rule reason; soft only warns', () => {
  const restPref = { Rule_ID: 'PR_REST', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Back', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h": 38}', Text_DE: 'Ruecken mindestes 38h Pause', Active: 'TRUE' };
  const rows = Array.from({ length: 6 }, (_, i) => ({ Date: '2026-11-09', Exercise_ID: 'EX_seated_row', Session_Type: 'Pull', Role: 'work', Set_No: i + 1 })); // yesterday: Back was trained
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 3], ['EX_biceps_curl', 3], ['EX_face_pull', 3]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [restPref], weekRows: rows, recentRows: rows }), params);
  assert.strictEqual(r.ok, true, 'the plan stays valid: blocked exercises carry the reason, they do not fail validation');
  const back = r.plan.exercises.filter((/** @type {any} */ e) => ['EX_lat_pulldown', 'EX_seated_row'].includes(e.exerciseId));
  assert.strictEqual(back.length, 2, 'both Back exercises stay in the plan');
  back.forEach((/** @type {any} */ e) => assert.ok(e.unavailable, 'Back exercise flagged unavailable: ' + JSON.stringify(e)));
  assert.ok(String(back[0].note).includes('Ruhezeit Back'), 'the note names the rest rule: ' + back[0].note);
  const biceps = r.plan.exercises.filter((/** @type {any} */ e) => e.exerciseId === 'EX_biceps_curl');
  biceps.forEach((/** @type {any} */ e) => assert.ok(!e.unavailable, 'Biceps is not blocked by a Back rest rule'));
  assert.ok(r.warnings.some((w) => w.code === 'rest_block'), 'rest_block warning missing: ' + JSON.stringify(r.warnings));
  assert.ok(r.warnings.every((w) => w.code !== 'rest_violation'), 'no validation issue for the flagged exercises');
  const restSwaps = r.proposals.filter((pr) => pr.kind === 'swap' && ['EX_lat_pulldown', 'EX_seated_row'].includes(pr.exerciseId));
  assert.ok(restSwaps.length > 0, 'the plan creation offers swap proposals for the rest-blocked exercises');
  restSwaps.forEach((pr) => assert.ok(!['EX_lat_pulldown', 'EX_seated_row'].includes(pr.to), 'a rest swap replaces the resting muscle, never another Back exercise: ' + JSON.stringify(pr)));
  assert.ok(restSwaps.every((pr) => String(pr.label).includes('Ruhezeit')), 'the rest swap label carries the rule reason');
  const swapId = restSwaps[0].id;
  const swapped = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [restPref], weekRows: rows, recentRows: rows, accepted: [swapId] }), params);
  assert.strictEqual(swapped.ok, true);
  const replaced = swapped.plan.exercises.find((/** @type {any} */ e) => e.exerciseId === restSwaps[0].to);
  assert.ok(replaced && !replaced.unavailable, 'accepting the rest swap puts the alternative in the plan, unblocked');
  assert.ok(!swapped.plan.exercises.some((/** @type {any} */ e) => e.exerciseId === restSwaps[0].exerciseId && !e.unavailable), 'the rest-blocked exercise is gone after the accepted swap');

  const softPref = Object.assign({}, restPref, { Priority: 'soft' });
  const r2 = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [softPref], weekRows: rows, recentRows: rows }), params);
  assert.strictEqual(r2.ok, true);
  assert.ok(r2.warnings.some((w) => w.code === 'rest_soft'), 'soft rest rule warns only: ' + JSON.stringify(r2.warnings));
  r2.plan.exercises.forEach((/** @type {any} */ e) => assert.ok(!e.unavailable, 'a soft rest rule blocks nothing'));

  const rested = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [restPref], weekRows: [], recentRows: [{ Date: '2026-11-06', Exercise_ID: 'EX_seated_row' }] }), params);
  assert.strictEqual(rested.ok, true);
  rested.plan.exercises.forEach((/** @type {any} */ e) => assert.ok(!e.unavailable, '96h rest is enough (38h rule): nothing blocked'));
});

test('rest_min_hours (global): Scope_Type global blocks EVERY muscle group inside its rest window, not only one', () => {
  const globalPref = { Rule_ID: 'PR_REST_ALL', Priority: 'hard', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h": 48}', Text_DE: 'Alle Muskelgruppen mindestens 48h Pause', Active: 'TRUE' };
  const rows = [
    ...Array.from({ length: 6 }, (_, i) => ({ Date: '2026-11-09', Exercise_ID: 'EX_seated_row', Session_Type: 'Pull', Role: 'work', Set_No: i + 1 })), // yesterday: Back
    ...Array.from({ length: 6 }, (_, i) => ({ Date: '2026-11-09', Exercise_ID: 'EX_bench_press', Session_Type: 'Push', Role: 'work', Set_No: i + 1 })), // yesterday: Chest too
  ];
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 3], ['EX_biceps_curl', 3]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [globalPref], weekRows: rows, recentRows: rows }), params);
  assert.strictEqual(r.ok, true);
  r.plan.exercises.filter((/** @type {any} */ e) => ['EX_lat_pulldown', 'EX_seated_row'].includes(e.exerciseId)).forEach((/** @type {any} */ e) => assert.ok(e.unavailable, 'the global rule blocks Back (trained yesterday): ' + JSON.stringify(e)));
  r.plan.exercises.filter((/** @type {any} */ e) => e.exerciseId === 'EX_biceps_curl').forEach((/** @type {any} */ e) => assert.ok(!e.unavailable, 'Biceps was not trained yesterday: no rest window, nothing blocked'));
  assert.ok(r.warnings.filter((w) => w.code === 'rest_block').length >= 2, 'rest_block warnings for both trained groups: ' + JSON.stringify(r.warnings));
  const soft = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [Object.assign({}, globalPref, { Priority: 'soft' })], weekRows: rows, recentRows: rows }), params);
  soft.plan.exercises.forEach((/** @type {any} */ e) => assert.ok(!e.unavailable, 'a soft global rule warns only'));
  assert.ok(soft.warnings.some((w) => w.code === 'rest_soft'), 'rest_soft warning: ' + JSON.stringify(soft.warnings));
});

test('rest_min_hours: a German Scope_Value (AG-10 writes "Rücken") resolves via the MuscleGroups Name_DE alias and blocks Back', () => {
  const muscleGroups = [
    { Muscle: 'Back', Name_DE: 'Rücken' }, { Muscle: 'Chest', Name_DE: 'Brust' }, { Muscle: 'Biceps', Name_DE: 'Bizeps' },
    { Muscle: 'Side Delts', Name_DE: 'Seitliche Schulter' }, { Muscle: 'Rear Delts', Name_DE: 'Hintere Schulter' },
  ];
  const restPref = { Rule_ID: 'PR_REST_DE', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Rücken', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h": 38}', Text_DE: 'Rücken mindestens 38h Pause', Active: 'TRUE' };
  const rows = Array.from({ length: 6 }, (_, i) => ({ Date: '2026-11-09', Exercise_ID: 'EX_seated_row', Session_Type: 'Pull', Role: 'work', Set_No: i + 1 }));
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 3], ['EX_biceps_curl', 3]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [restPref], muscleGroups, weekRows: rows, recentRows: rows }), params);
  assert.strictEqual(r.ok, true);
  const back = r.plan.exercises.filter((/** @type {any} */ e) => ['EX_lat_pulldown', 'EX_seated_row'].includes(e.exerciseId));
  back.forEach((/** @type {any} */ e) => assert.ok(e.unavailable, 'German "Rücken" rule flags the Back exercise: ' + JSON.stringify(e)));
  assert.ok(r.warnings.some((w) => w.code === 'rest_block'), 'rest_block warning via the alias: ' + JSON.stringify(r.warnings));
  r.plan.exercises.filter((/** @type {any} */ e) => e.exerciseId === 'EX_biceps_curl').forEach((/** @type {any} */ e) => assert.ok(!e.unavailable, 'Biceps stays available'));

  const unknown = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [Object.assign({}, restPref, { Scope_Value: 'NichtVorhanden' })], muscleGroups, weekRows: rows, recentRows: rows }), params);
  unknown.plan.exercises.forEach((/** @type {any} */ e) => assert.ok(!e.unavailable, 'an unknown Scope_Value matches nothing (no false block)'));
});

test('rest_min_hours: umlaut-free spelling "Ruecken" matches too; an unknown Scope_Value warns (rest_unknown_group) instead of a silent no-op', () => {
  const muscleGroups = [{ Muscle: 'Back', Name_DE: 'Rücken' }, { Muscle: 'Chest', Name_DE: 'Brust' }];
  const rows = Array.from({ length: 6 }, (_, i) => ({ Date: '2026-11-09', Exercise_ID: 'EX_seated_row', Session_Type: 'Pull', Role: 'work', Set_No: i + 1 }));
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 3]]);
  const noUmlaut = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [{ Rule_ID: 'PR_RU', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Ruecken', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h": 38}', Text_DE: '', Active: 'TRUE' }], muscleGroups, weekRows: rows, recentRows: rows }), params);
  noUmlaut.plan.exercises.forEach((/** @type {any} */ e) => assert.ok(e.unavailable, '"Ruecken" resolves to Back via the fold: ' + JSON.stringify(e)));
  const unknown = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, timeBudgetMin: 75, prefs: [{ Rule_ID: 'PR_UNK', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'NichtVorhanden', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h": 38}', Text_DE: '', Active: 'TRUE' }], muscleGroups, weekRows: rows, recentRows: rows }), params);
  unknown.plan.exercises.forEach((/** @type {any} */ e) => assert.ok(!e.unavailable, 'an unknown Scope_Value blocks nothing'));
  assert.ok(unknown.warnings.some((w) => w.code === 'rest_unknown_group' && /unbekannte Muskelgruppe/.test(w.msg)), 'the unknown group is reported, never silent: ' + JSON.stringify(unknown.warnings));
});

test('formCatalog: availableAt equals PlanCore.availability (no second copy of the rule)', () => {
  const c = FormCore.formCatalog(formIn({}));
  const cat = PlanCore.catalogue({ exercises, exerciseMuscle }, []);
  for (const e of c.exercises) for (const g of gyms) assert.strictEqual(e.availableAt[g.Gym_ID], PlanCore.availability(cat[e.exerciseId], g, gymEquipment).ok, e.exerciseId + '@' + g.Gym_ID);
});

test('formCatalog templates: latest table per type, unavailable lines dropped, reps = Rep_Min', () => {
  const t = [...tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 2]]), ...tpl('Pull', '', [['EX_biceps_curl', 4]]), ...tpl('Pull', 'GYM_sheraton', [['EX_lat_pulldown', 3], ['EX_hip_thrust', 3]], '2026-11-20')];
  const c = FormCore.formCatalog(formIn({ templates: t }));
  assert.deepStrictEqual(c.templates['pull|'].map((l) => [l.exerciseId, l.sets, l.reps]), [['EX_lat_pulldown', 3, 8], ['EX_hip_thrust', 3, 8]], 'latest template wins (2026-11-20)');
  const onlyElz = FormCore.formCatalog(formIn({ templates: elzPull }));
  assert.ok(onlyElz.templates['pull|'].length > 0, 'template key exists');
});

test('formCatalog: repeated exercise in one template is merged (sets summed)', () => {
  const c = FormCore.formCatalog(formIn({ templates: tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_lat_pulldown', 2]]) }));
  assert.deepStrictEqual(c.templates['pull|'].map((l) => [l.exerciseId, l.sets]), [['EX_lat_pulldown', 5]]);
});

testOut('formCatalog on the real seeds: Present=no hides, unknown stays, every template line is a catalogue exercise, types come from PlanSessions', () => {
  const real = { exercises: outRows('Exercises'), exerciseMuscle: outRows('ExerciseMuscle'), gymEquipment: outRows('GymEquipment'), gyms: outRows('Gyms'), templates: outRows('PlanSessions') };
  const c = FormCore.formCatalog(real);
  assert.ok(c.gyms.length >= 2 && c.exercises.length > 20 && c.sessionTypes.length >= 4, JSON.stringify([c.gyms.length, c.exercises.length, c.sessionTypes.length]));
  const cat = PlanCore.catalogue({ exercises: real.exercises, exerciseMuscle: real.exerciseMuscle }, []);
  const hidden = real.gymEquipment.filter((r) => /^(no|false|nein|0)$/i.test(String(r.Present)));
  assert.ok(hidden.length > 0, 'seed has Present=no rows');
  let sawHidden = 0, sawUnknown = 0;
  for (const e of c.exercises) for (const g of real.gyms) {
    const ok = PlanCore.availability(cat[e.exerciseId], g, real.gymEquipment).ok;
    assert.strictEqual(e.availableAt[g.Gym_ID], ok);
    if (!ok) sawHidden++; else sawUnknown++;
  }
  assert.ok(sawHidden > 0 && sawUnknown > sawHidden, 'some hidden, most still visible: ' + sawHidden + '/' + sawUnknown);
  const sher = real.gyms.find((g) => g.Gym_ID === 'GYM_sheraton');
  if (sher) for (const k of Object.keys(c.templates).filter((x) => x.endsWith('|GYM_sheraton'))) for (const l of c.templates[k]) {
    assert.notStrictEqual(/** @type {any} */ (c.exercises.find((e) => e.exerciseId === l.exerciseId)).availableAt.GYM_sheraton, false, 'prefill line ' + l.exerciseId + ' unavailable at the Sheraton');
  }
  for (const k of Object.keys(c.templates)) for (const l of c.templates[k]) assert.ok(l.exerciseId in cat, l.exerciseId);
});

test('Api_forms.gs: api_formCatalog only reads and delegates to FormCore (no rule copy), cached, version-gated', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/Api_forms.gs'), 'utf8');
  assert.ok(/function api_formCatalog\(/.test(src) && /FormCore\.formCatalog\(/.test(src) && /MIN_CLIENT_SCHEMA_V/.test(src) && /CacheService/.test(src));
  assert.ok(!/availability\s*\(/.test(src), 'availability stays in PlanCore');
});

/** @param {any} pc @param {any} extra loads Api_forms.gs into a vm with stubs; returns the context */
function formsCtx(pc, extra) {
  const vm = require('vm');
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/Api_forms.gs'), 'utf8');
  const cache = /** @type {Record<string,string>} */ ({});
  const c = vm.createContext(Object.assign({ Api_guardCall_: (/** @type {any} */ fn) => { const r = fn(); return r.err ? { ok: false, err: r.err } : { ok: true, data: r.data }; }, MIN_CLIENT_SCHEMA_V: 1, PlanCore: pc,
    CacheService: { getScriptCache: () => ({ get: (/** @type {string} */ k) => cache[k] || null, put: (/** @type {string} */ k, /** @type {string} */ v) => { cache[k] = v; } }) } }, extra));
  vm.runInContext(src, c);
  return c;
}
test('Api_forms.gs: BUNDLE_STALE when PlanCore lacks catalogue/pickTemplate/stKey (old PlanCore.gs next to new FormCore.gs)', () => {
  const c = formsCtx({ planDay() { /* old bundle */ } }, { Api_ss_() { throw new Error('must not read the sheet'); }, FormCore: {} });
  const r = c.api_formCatalog({ buildId: 'x', schemaV: 99 });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.err.code, 'BUNDLE_STALE');
});
test('Api_forms.gs: BUNDLE_STALE when PlanCore lacks ALIAS/weekdaySplitFromCycle (PlanCore.gs older than the sheet-sourced-split FormCore)', () => {
  const old = { catalogue() { /* */ }, pickTemplate() { /* */ }, stKey() { /* */ } };
  const c = formsCtx(old, { Api_ss_() { throw new Error('must not read the sheet'); }, FormCore: {} });
  const r = c.api_formCatalog({ buildId: 'x', schemaV: 99 });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.err.code, 'BUNDLE_STALE');
});
test('Api_forms.gs: current bundle reads ApiPlan_readPlanInputs_ and Cycle.split_json, returns the catalogue, second call served from cache', () => {
  let reads = 0;
  const SPLIT = { 5: 'Pull', 6: 'Push', 0: 'LegsA', 2: 'Upper', 3: 'FullBody' };
  const c = formsCtx(PlanCore, { FormCore, Utilities: { formatDate: () => '2026-11-12' },
    Api_ss_: () => ({ getSpreadsheetTimeZone: () => 'UTC' }),
    Api_cycleSplit_: () => SPLIT,
    ApiPlan_readPlanInputs_: () => { reads++; return { templates: [], exercises: [], exerciseMuscle: [], gymEquipment: [], gyms: [{ Gym_ID: 'GYM_a', Name: 'Alpha' }] }; } });
  const r1 = c.api_formCatalog({ buildId: 'x', schemaV: 99 }), r2 = c.api_formCatalog({ buildId: 'x', schemaV: 99 });
  assert.strictEqual(r1.ok, true); assert.strictEqual(r1.data.gyms[0].gymId, 'GYM_a'); assert.deepStrictEqual(r1.data.weekdaySplit, { 5: 'pull', 6: 'push', 0: 'legsa', 2: 'upper', 3: 'fullbody' }); assert.strictEqual(JSON.stringify(r2.data), JSON.stringify(r1.data)); assert.strictEqual(reads, 1);
});
test('Api_forms.gs: CONFIG_MISSING when Cycle.split_json is absent - the split is never hard-coded', () => {
  const c = formsCtx(PlanCore, { FormCore, Utilities: { formatDate: () => '2026-11-12' },
    Api_ss_: () => ({ getSpreadsheetTimeZone: () => 'UTC' }),
    Api_cycleSplit_: () => null,
    ApiPlan_readPlanInputs_: () => { throw new Error('must not even read the plan tabs'); } });
  const r = c.api_formCatalog({ buildId: 'x', schemaV: 99 });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.err.code, 'CONFIG_MISSING');
});
test('ApiPlan_readPlanInputs_ is the only reader of the plan tabs (Api_plan, Api_forms, Api_jobs use it)', () => {
  const fs = require('fs'), path = require('path');
  for (const f of ['Api_forms.gs', 'Api_jobs.gs']) assert.ok(!/opt\('(PlanSessions|Exercises|GymEquipment)'/.test(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8')), f);
  for (const f of ['Api_forms.gs', 'Api_jobs.gs', 'Api_plan.gs']) assert.ok(/ApiPlan_readPlanInputs_\(/.test(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8')), f);
});

test('formCatalog: template lines carry the target RIR (lower end of a range) for the prefill, null when absent', () => {
  const c = FormCore.formCatalog(formIn({}));
  const lines = Object.keys(c.templates).flatMap((k) => c.templates[k]);
  assert.ok(lines.length && lines.every((l) => l.rir === 1), 'fixtures use Target_RIR 1-2');
  const none = FormCore.formCatalog(formIn({ templates: templates.map((t) => ({ ...t, Target_RIR: '' })) }));
  assert.ok(Object.keys(none.templates).flatMap((k) => none.templates[k]).every((l) => l.rir === null));
});

// ---- Week plan: day targets come from planWeek (outlook), templates are only the exercise pool (D179; HorizonTargets removed, D206) ----
const elzLegs = tpl('LegsA', 'GYM_elz', [['EX_back_squat', 3, '', 'topset_backoff'], ['EX_barbell_rdl', 3], ['EX_lying_leg_curl', 3], ['EX_hip_thrust', 3], ['EX_calf_raise', 3], ['EX_lateral_raise_db', 3]], '2026-11-06');
const oldLegs = tpl('LegsA', 'GYM_elz', [['EX_back_squat', 3, '', 'topset_backoff'], ['EX_barbell_rdl', 3], ['EX_cable_leg_curl', 3], ['EX_hip_thrust', 3], ['EX_calf_raise', 3], ['EX_lateral_raise_cable', 3]], '2026-10-30');
const hzTemplates = [...elzLegs, ...oldLegs];
const anchorEx = exercises.map((e) => ({ ...e, Is_Anchor: e.Exercise_ID === 'EX_back_squat' || e.Exercise_ID === 'EX_barbell_rdl' }));
/** logged week rows (direct sets per group, Fri 2026-11-06 week) that leave a chosen gap to the corridor target 12 @param {Record<string, number>} sets @param {string} [date] */
const hzLogged = (sets, date = '2026-11-07') => {
  /** @type {Record<string,string>} */ const exOf = { Quads: 'EX_leg_press', Hamstrings: 'EX_lying_leg_curl', Calves: 'EX_calf_raise', 'Side Delts': 'EX_lateral_raise_db', Glutes: 'EX_single_leg_glute_bridge', Back: 'EX_lat_pulldown', 'Rear Delts': 'EX_face_pull', Biceps: 'EX_biceps_curl' };
  return Object.keys(sets).flatMap((m) => Array.from({ length: sets[m] }, (_, i) => ({ Date: date, Exercise_ID: exOf[m], Session_Type: 'Upper', Role: 'work', Set_No: i + 1 })));
};
// logged 7 Quads / 8 Hamstrings / 6 Calves / 10 Side Delts -> week gaps (target 12, Calves cap 8) of 5 / 4 / 2 / 2, all owned by the one LegsA day of the outlook
const HZ_LOGGED = { Quads: 7, Hamstrings: 8, Calves: 6, 'Side Delts': 10 };
/** @param {string} [date] */
const hzOutlook = (date = '2026-11-08') => [{ date, type: 'LegsA', gymId: 'GYM_elz', minutes: 60 }];
const hzIn = (/** @type {Record<string, any>} */ over) => input({ date: '2026-11-08', gymId: 'GYM_elz', sessionType: 'LegsA', templates: hzTemplates, exercises: anchorEx,
  weekRows: hzLogged(HZ_LOGGED), weekPlan: hzOutlook(), ...over });
const vol = (/** @type {any} */ r) => r.weekAfter;
/** this plan's own direct sets of a group (weekAfter minus the logged week) @param {any} r @param {string} g @param {Record<string, number>} [logged] */
const own = (r, g, logged = HZ_LOGGED) => r.weekAfter[g] - (logged[g] || 0);

test('weekplan: sets follow the week gaps (raised and lowered), source is weekplan', () => {
  const r = PlanCore.planDay(hzIn({}), params);
  assert.strictEqual(r.source, 'weekplan'); assert.ok(r.plan, String(r.err));
  // weekAfter includes the logged week, so the plan's own share is weekAfter - logged
  assert.ok(own(r, 'Quads') >= 4 && own(r, 'Quads') <= 6, 'Quads ' + own(r, 'Quads')); // template 3 -> raised to the gap 5
  assert.ok(own(r, 'Hamstrings') >= 3 && own(r, 'Hamstrings') <= 5, 'Hamstrings ' + own(r, 'Hamstrings')); // template 6 -> lowered to the gap 4
  assert.ok(own(r, 'Calves') >= 1 && own(r, 'Calves') <= 3, 'Calves ' + own(r, 'Calves'));
  assert.ok(own(r, 'Side Delts') >= 1 && own(r, 'Side Delts') <= 3, 'Side Delts ' + own(r, 'Side Delts'));
});

test('weekplan: never exceeds the week corridor (logged week + planned)', () => {
  const weekRows = hzLogged({ Quads: 11 }, '2026-11-06'); // gap to the target 12 is 1: the day target is 1 set, far below the template's 3-4
  const r = PlanCore.planDay(hzIn({ weekRows }), params);
  assert.strictEqual(r.source, 'weekplan');
  assert.ok(vol(r).Quads <= 16 + 1e-9, 'Quads ' + vol(r).Quads); // 11 logged + the top-set floor (top set + back-offs) may reach, never pass, the corridor max 16
});

test('weekplan: calves stay under the weekly cap 8 (gap is corridor min capped at the group cap)', () => {
  const r = PlanCore.planDay(hzIn({ weekRows: [] }), params); // nothing logged: Calves goal = min(12, cap 8) = 8, never 12
  assert.strictEqual(r.source, 'weekplan');
  assert.ok(vol(r).Calves <= 8, 'Calves ' + vol(r).Calves);
});

test('weekplan: a group target is never above the session cap 11', () => {
  const r = PlanCore.planDay(hzIn({ weekRows: [] }), params); // Hamstrings gap 12 on a single covering day -> capped at 11
  assert.strictEqual(r.source, 'weekplan');
  assert.ok(vol(r).Hamstrings <= 11 + 1e-9, 'Hamstrings ' + vol(r).Hamstrings);
});

test('weekplan: same input, same plan (bootstrap, preload and re-plan must agree)', () => {
  assert.strictEqual(JSON.stringify(PlanCore.planDay(hzIn({}), params)), JSON.stringify(PlanCore.planDay(hzIn({}), params)));
});

test('weekplan: variety changes at most one accessory per session and week to week, never the anchors', () => {
  let changed = 0;
  for (let w = 0; w < 10; w++) {
    const date = new Date(Date.UTC(2026, 10, 8) + w * 7 * 864e5).toISOString().slice(0, 10);
    const logDate = new Date(Date.UTC(2026, 10, 7) + w * 7 * 864e5).toISOString().slice(0, 10);
    const r = PlanCore.planDay(hzIn({ date, weekRows: hzLogged({ Quads: 9, Hamstrings: 6, Glutes: 6, Calves: 5, 'Side Delts': 9 }, logDate), weekPlan: hzOutlook(date) }), params);
    assert.strictEqual(r.source, 'weekplan');
    const ids = flat(r.plan).map((x) => x.exerciseId);
    assert.ok(ids.includes('EX_back_squat') && ids.includes('EX_barbell_rdl'), 'anchors stay: ' + ids);
    const base = ['EX_back_squat', 'EX_barbell_rdl', 'EX_lying_leg_curl', 'EX_hip_thrust', 'EX_calf_raise', 'EX_lateral_raise_db'];
    const diff = ids.filter((i) => !base.includes(i));
    assert.ok(diff.length <= 1, 'at most one varied accessory: ' + diff);
    if (diff.length) changed++;
  }
  assert.ok(changed >= 1 && changed < 10, 'varies sometimes, not always: ' + changed);
});

test('weekplan: only available exercises are added', () => {
  const r = PlanCore.planDay(input({ date: '2026-11-08', gymId: 'GYM_sheraton', sessionType: 'Lower A', templates: [...lowerA, ...oldLegs], weekRows: hzLogged({ Hamstrings: 3 }), weekPlan: hzOutlook() .map((d) => ({ ...d, type: 'Lower A', gymId: 'GYM_sheraton' })) }), params);
  assert.strictEqual(r.source, 'weekplan', JSON.stringify(r.warnings));
  const base = new Set(lowerA.map((l) => l.Exercise_ID));
  flat(r.plan).filter((x) => !base.has(x.exerciseId)).forEach((x) => assert.ok(availableAt(x.exerciseId, 'GYM_sheraton'), x.exerciseId + ' is not available'));
});

test('weekplan: no outlook falls back to the template with a warning', () => {
  const none = PlanCore.planDay(hzIn({ weekPlan: undefined }), params);
  assert.strictEqual(none.source, 'template'); assert.ok(none.plan);
  assert.ok(none.warnings.some((/** @type {any} */ w) => w.code === 'no_horizon'));
});

test('weekplan: the horizon input key is ignored (no source horizon any more)', () => {
  const r = PlanCore.planDay(hzIn({ weekPlan: undefined, horizon: [{ Week_Start: '2026-11-06', Session_Type: 'LegsA', Muscle: 'Quads', Target_Sets: 9 }] }), params);
  assert.strictEqual(r.source, 'template');
  assert.strictEqual(JSON.stringify(r), JSON.stringify(PlanCore.planDay(hzIn({ weekPlan: undefined }), params)));
});

test('weekplan: fractional counting equals the real volume rule (volumeWeek) on the generated plan', () => {
  const rules = { volumeWeek: require('../rules/volumeWeek').volumeWeek };
  const r = PlanCore.planDay(hzIn({ weekRows: hzLogged({ Quads: 7, Hamstrings: 8, Glutes: 6, Calves: 3 }) }), params);
  assert.strictEqual(r.source, 'weekplan');
  const rows = flat(r.plan).flatMap((x) => Array.from({ length: x.sets }, (_, i) => ({ Date: '2026-11-08', Exercise_ID: x.exerciseId, Role: 'work', Set_No: i + 1, Status: 'done', RIR: 1, Hard_Set: true })));
  const em = Object.fromEntries(exercises.map((e) => [e.Exercise_ID, { direct: exerciseMuscle.filter((m) => m.Exercise_ID === e.Exercise_ID && m.Role === 'direct').map((m) => m.Muscle), indirect: exerciseMuscle.filter((m) => m.Exercise_ID === e.Exercise_ID && m.Role === 'indirect').map((m) => m.Muscle), Mapping_Status: 'mapped', Equipment_Type: e.Equipment_Type, Category: 'strength' }]));
  const real = rules.volumeWeek({ rows, aliasMap: {}, exerciseMap: em, weekStart: '2026-11-06' }, { ...params, core_groups: CORE }).byGroup;
  // weekAfter = logged week + this plan: compare the plan's own part against the real rule
  const logged = rules.volumeWeek({ rows: hzLogged({ Quads: 7, Hamstrings: 8, Glutes: 6, Calves: 3 }).map((x) => ({ ...x, Status: 'done', RIR: 1, Hard_Set: true })), aliasMap: {}, exerciseMap: em, weekStart: '2026-11-06' }, { ...params, core_groups: CORE }).byGroup;
  for (const g of ['Quads', 'Hamstrings', 'Glutes', 'Calves']) assert.ok(Math.abs((real[g] || 0) + (logged[g] || 0) - (r.weekAfter[g] || 0)) < 1e-9, g + ' ' + real[g] + '+' + logged[g] + ' vs ' + r.weekAfter[g]);
});

test('overview: a real planDay result with a superset is listed by planListHtml with every part name (user report: supersets looked empty)', () => {
  const r = PlanCore.planDay(hzIn({ sessionType: 'Upper' }), params);
  const plan = r.plan || PlanCore.planDay(hzIn({}), params).plan;
  const ss = plan.exercises.filter((/** @type {any} */ e) => e.kind === 'superset');
  const src = ss.length ? plan : PlanCore.planDay(input({ date: '2026-11-08', gymId: 'GYM_sheraton', sessionType: 'Lower A', templates: lowerA }), params).plan;
  const group = src.exercises.filter((/** @type {any} */ e) => e.kind === 'superset');
  assert.ok(group.length, 'fixture must contain a superset');
  const html = require('../client/runner.js').logic.planListHtml(src.exercises);
  group.forEach((/** @type {any} */ e) => e.parts.forEach((/** @type {any} */ p) => assert.ok(html.includes(p.name), 'part missing in overview: ' + p.name)));
});
testOut('REAL seed: every seeded session type plans through the week plan (outlook day), no crash, week totals inside the corridor cap', () => {
  /** @type {Record<string, number>} */ const p = {};
  outRows('RuleParams').forEach((r) => { p[r.Param_ID] = Number(r.Value); });
  const gyms = outRows('Gyms').map((g) => g.Gym_ID);
  const gymId = gyms.includes('GYM_elz') ? 'GYM_elz' : gyms[0];
  const sessions = outRows('PlanSessions'); assert.ok(sessions.length > 0, 'seed has rows');
  const base = { timeBudgetMin: 240, templates: sessions, exercises: outRows('Exercises'), exerciseMuscle: outRows('ExerciseMuscle'), gymEquipment: outRows('GymEquipment'),
    gyms: outRows('Gyms'), prefs: outRows('Preferences'), weekRows: [], accepted: [], coreGroups: CORE, lowerMuscles: LOWER_SHEET };
  for (const type of [...new Set(sessions.map((r) => r.Session_Type))]) {
    const date = '2026-11-07';
    const r = PlanCore.planDay({ ...base, gymId, date, sessionType: type, weekPlan: [{ date, type, gymId, minutes: 240 }] }, p);
    assert.ok(r.plan, type + ': ' + String(r.err));
    assert.ok(r.source === 'weekplan' || r.source === 'template', type + ' source ' + r.source);
    Object.keys(r.weekAfter).forEach((m) => assert.ok(r.weekAfter[m] <= (m === 'Calves' ? 8 : 16) + 1e-9, type + ' ' + m + ' ' + r.weekAfter[m] + ' above the corridor/cap'));
  }
});
test('weekplan: the varied accessory does not change when another session was logged in between (re-plan agrees)', () => {
  const a = PlanCore.planDay(hzIn({}), params);
  const weekRows = [...hzLogged(HZ_LOGGED), { Date: '2026-11-07', Exercise_ID: 'EX_bench_press', Session_Type: 'Upper', Role: 'work', Set_No: 1 }]; // another session logged in between, no leg volume
  const b = PlanCore.planDay(hzIn({ weekRows }), params);
  const ids = (/** @type {any} */ r) => flat(r.plan).map((x) => x.exerciseId).sort().join();
  assert.strictEqual(ids(a), ids(b));
});


// ---- D111: per-part progression targets and back-off range ----
test('D111 superset parts carry their own repRange and targetRir (the runner needs both to progress a part)', () => {
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull' }), params);
  const ss = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'superset');
  assert.ok(ss);
  for (const p of ss.parts) {
    assert.deepStrictEqual(p.repRange, { min: 8, max: 12 }, p.exerciseId + ' repRange');
    assert.ok(p.targetRir && typeof p.targetRir.min === 'number' && typeof p.targetRir.max === 'number', p.exerciseId + ' targetRir');
  }
});
test('D111 top-set exercise: back-off sets use the back-off range (params backoff.reps), not the top-set range', () => {
  const p2 = Object.assign({}, params, { 'backoff.reps.min': 8, 'backoff.reps.max': 10 });
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3, '', 'topset_backoff'], ['EX_seated_row', 3]]).map((x) => Object.assign(x, x.Exercise_ID === 'EX_lat_pulldown' ? { Rep_Min: 4, Rep_Max: 6 } : {}));
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t }), p2);
  const lat = r.plan.exercises[0];
  assert.deepStrictEqual(lat.repRange, { min: 4, max: 5 }); // P8: top reps clamped to top.reps 3-5
  assert.deepStrictEqual(lat.backoffRepRange, { min: 8, max: 10 });
  assert.deepStrictEqual(lat.sets.map((/** @type {any} */ s) => s.reps), [4, 8, 8, 8], 'top at the bottom of 4-6, back-offs at the bottom of 8-10');
});
// ---- P8 (Wave B): top set 3-5 reps + >= 3 back-offs; one top-set exercise per movement pattern per week (not in a deload) ----
const taggedEx = exercises.map((e) => ({ ...e, Movement_Pattern: (/** @type {Record<string,string>} */ ({ EX_lat_pulldown: 'vertical_pull', EX_seated_row: 'horizontal_pull' }))[e.Exercise_ID] || '' }));
const pullNoTop = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 4], ['EX_seated_row', 3], ['EX_biceps_curl', 3, 'A'], ['EX_face_pull', 3, 'A']]);
/** @param {Record<string, any>} over */
const pullPlan = (over) => PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: pullNoTop, exercises: taggedEx, ...over }), params);
test('P8 weekly minimum: a session that trains a pattern without a top set promotes one exercise (shape: top + >= 3 back-offs, reps 3-5)', () => {
  const r = pullPlan({});
  const tops = r.plan.exercises.filter((/** @type {any} */ e) => e.kind === 'single' && e.sets.some((/** @type {any} */ s) => s.role === 'top'));
  assert.strictEqual(tops.length, 1, JSON.stringify(r.warnings));
  assert.deepStrictEqual(tops[0].sets.map((/** @type {any} */ s) => s.role), ['top', 'backoff', 'backoff', 'backoff']);
  assert.ok(tops[0].repRange.min >= 3 && tops[0].repRange.max <= 5, JSON.stringify(tops[0].repRange));
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'topset_promoted'));
});
test('P8 weekly minimum: a top-set row already logged this week for the pattern means no second promotion', () => {
  const weekRows = [{ Date: '2026-11-06', Exercise_ID: 'EX_seated_row', Session_Type: 'Pull', Role: 'top', Set_No: 1 }];
  const r = pullPlan({ weekRows });
  assert.ok(!r.warnings.some((/** @type {any} */ w) => w.code === 'topset_promoted'), JSON.stringify(r.warnings));
  assert.ok(r.plan.exercises.every((/** @type {any} */ e) => e.kind !== 'single' || e.sets.every((/** @type {any} */ s) => s.role !== 'top')));
});
test('P8 weekly minimum: a top-set exercise planned earlier in the same week (plannedTopIds) counts, and the result lists the top-set ids', () => {
  const first = pullPlan({});
  assert.ok(first.topIds && first.topIds.length === 1, JSON.stringify(first.topIds));
  const second = pullPlan({ plannedTopIds: first.topIds });
  assert.ok(!second.warnings.some((/** @type {any} */ w) => w.code === 'topset_promoted'), JSON.stringify(second.warnings));
  assert.deepStrictEqual(second.topIds, []);
});
test('P8 rep clamp: a template range above the top-set window (8-12) becomes 3-5, not 5-5', () => {
  const r = pullPlan({});
  const top = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'single' && e.sets.some((/** @type {any} */ s) => s.role === 'top'));
  assert.deepStrictEqual(top.repRange, { min: 3, max: 5 });
});
test('P8 weekly minimum: skipped in a deload', () => {
  const r = pullPlan({ deload: true });
  assert.ok(!r.warnings.some((/** @type {any} */ w) => w.code === 'topset_promoted'));
});
test('P8 shape: a template top-set exercise with 2 sets is raised to top + 3 back-offs, the sets come from an exercise of the same muscle', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 2, '', 'topset_backoff'], ['EX_seated_row', 4], ['EX_biceps_curl', 3, 'A'], ['EX_face_pull', 3, 'A']]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: taggedEx }), params);
  const f = flat(r.plan);
  const lat = f.find((x) => x.exerciseId === 'EX_lat_pulldown');
  assert.ok(lat && lat.sets >= 4, JSON.stringify(f));
});
// Issue #124: a realistic Push (3-set bench/OHP, 2-set incline, 2-round superset, 3 calves) never had a donor with > 2 sets, so every top set was dropped
const pushExtra = [['EX_ohp', 'Overhead Press', 'barbell', 'Side Delts', 'Triceps', 'vertical_push'], ['EX_incline_db', 'Incline DB Press', 'dumbbell', 'Chest', 'Triceps', '']];
const pushExs = exercises.concat(pushExtra.map(([id, name, eq]) => ({ Exercise_ID: id, Name_Canonical: name, Name_DE: '', Equipment_Type: eq, Gym_Bound: false, Mapping_Status: 'mapped' })))
  .map((r) => Object.assign({}, r, { Movement_Pattern: (/** @type {Record<string,string>} */ ({ EX_bench_press: 'horizontal_push', EX_ohp: 'vertical_push' }))[r.Exercise_ID] || '' }));
const pushExm = exerciseMuscle.concat(pushExtra.flatMap(([id, , , d, i]) => [{ Exercise_ID: id, Muscle: d, Role: 'direct' }, { Exercise_ID: id, Muscle: i, Role: 'indirect' }]));
const pushTpl = tpl('Push', 'GYM_elz', [['EX_bench_press', 3, '', 'topset_backoff'], ['EX_ohp', 3, '', 'topset_backoff'], ['EX_incline_db', 2], ['EX_triceps_pushdown', 2, 'A'], ['EX_lateral_raise_db', 2, 'A'], ['EX_calf_raise', 3]]);
/** @param {Record<string, any>} over */
const pushPlan = (over) => PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Push', templates: pushTpl, exercises: pushExs, exerciseMuscle: pushExm, ...over }), params);
test('Issue #124 realistic Push: the weekly-minimum top sets are created (top + 3 back-offs), not dropped for lack of donors', () => {
  const r = pushPlan({});
  assert.ok(r.plan, String(r.err));
  assert.ok(!r.warnings.some((/** @type {any} */ w) => w.code === 'topset_dropped'), JSON.stringify(r.warnings));
  const tops = r.plan.exercises.filter((/** @type {any} */ e) => e.kind === 'single' && e.sets.some((/** @type {any} */ s) => s.role === 'top'));
  assert.deepStrictEqual(tops.map((/** @type {any} */ e) => e.exerciseId).sort(), ['EX_bench_press', 'EX_ohp']);
  tops.forEach((/** @type {any} */ e) => assert.deepStrictEqual(e.sets.map((/** @type {any} */ s) => s.role), ['top', 'backoff', 'backoff', 'backoff']));
  const f = flat(r.plan);
  assert.ok((f.find((x) => x.exerciseId === 'EX_incline_db') || { sets: 0 }).sets >= 2, 'donor/other exercises never below 2 sets');
});
test('Issue #124: growing a top-set exercise is refused when the session time limit would be exceeded (stays a straight exercise with a warning)', () => {
  const r = pushPlan({ timeBudgetMin: 45 });
  assert.ok(r.plan, String(r.err));
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'topset_dropped' || w.code === 'topset_skipped_time'), JSON.stringify(r.warnings));
});

// ---- C3a: the time-fit chain never cuts a top-set exercise below its form (top + back-offs) ----
test('C3a time pressure: accepting every proposal never leaves a top-set exercise below top + back-offs, and the gap is warned', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 4, '', 'topset_backoff'], ['EX_seated_row', 3], ['EX_biceps_curl', 3], ['EX_face_pull', 3]]);
  const base = { gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: taggedEx, timeBudgetMin: 12 };
  const r0 = PlanCore.planDay(input(base), params);
  const r = PlanCore.planDay(input({ ...base, accepted: r0.proposals.map((/** @type {any} */ p) => p.id) }), params);
  const lat = r.plan.exercises.find((/** @type {any} */ e) => e.kind === 'single' && e.exerciseId === 'EX_lat_pulldown');
  assert.ok(lat, 'the top-set exercise is kept: ' + JSON.stringify(flat(r.plan)));
  assert.ok(lat.sets.length >= 4, 'top + 3 back-offs kept, got ' + lat.sets.length);
  assert.deepStrictEqual(lat.sets.map((/** @type {any} */ s) => s.role), ['top', 'backoff', 'backoff', 'backoff']);
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'topset_time_unfit' || w.code === 'over_time'), JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'topset_time_unfit'), 'explicit top-set warning: ' + JSON.stringify(r.warnings));
});
test('C3a time pressure: with only a top-set exercise left the chain proposes nothing that breaks its form', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 4, '', 'topset_backoff']]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: taggedEx, timeBudgetMin: 5 }), params);
  assert.ok(!r.proposals.some((/** @type {any} */ p) => p.exerciseId === 'EX_lat_pulldown' && (p.kind === 'time_cut' || p.kind === 'drop_exercise')), JSON.stringify(r.proposals));
});
// ---- C3b: the weekly top-set minimum survives a funding failure (fallback candidate or explicit warning) ----
test('C3b weekly minimum: when the first candidate cannot be funded, the next candidate of the pattern gets the top set', () => {
  // lat pulldown (ungrouped, 3 sets) is tried first but has no Back donor; the face pull (grouped, 4 sets, other muscle, same coarse pull pattern) needs no funding
  const ex = taggedEx.map((e) => (e.Exercise_ID === 'EX_face_pull' ? { ...e, Movement_Pattern: 'horizontal_pull' } : e));
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_face_pull', 4, 'A'], ['EX_biceps_curl', 3, 'A']]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: ex, timeBudgetMin: 90 }), params);
  const tops = r.plan.exercises.filter((/** @type {any} */ e) => e.kind === 'single' && e.sets.some((/** @type {any} */ s) => s.role === 'top'));
  assert.deepStrictEqual(tops.map((/** @type {any} */ e) => e.exerciseId), ['EX_face_pull'], JSON.stringify(r.warnings));
  assert.ok(!r.warnings.some((/** @type {any} */ w) => w.code === 'topset_week_min_missed'));
});
test('C3b weekly minimum: the fallback also works on the week-plan target path (items are copied by fromTargets)', () => {
  const ex = taggedEx.map((e) => (e.Exercise_ID === 'EX_face_pull' ? { ...e, Movement_Pattern: 'horizontal_pull' } : e));
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_face_pull', 4, 'A'], ['EX_biceps_curl', 3, 'A']]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: ex, timeBudgetMin: 90, weekRows: hzLogged({ Back: 9, 'Rear Delts': 8, Biceps: 4 }), weekPlan: [{ date: '2026-11-08', type: 'Pull', gymId: 'GYM_elz', minutes: 90 }], date: '2026-11-08' }), params);
  assert.strictEqual(r.source, 'weekplan', JSON.stringify(r.warnings));
  assert.ok(!r.warnings.some((/** @type {any} */ w) => w.code === 'topset_week_min_missed'), JSON.stringify(r.warnings));
  const tops = r.plan.exercises.filter((/** @type {any} */ e) => e.kind === 'single' && e.sets.some((/** @type {any} */ s) => s.role === 'top'));
  assert.ok(tops.length >= 1, JSON.stringify(r.warnings));
});
test('C3b weekly minimum: when no candidate of a pattern can be funded, an explicit warning says so (never silent)', () => {
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 1], ['EX_seated_row', 1]]);
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: taggedEx, timeBudgetMin: 90 }), params);
  const tops = r.plan.exercises.filter((/** @type {any} */ e) => e.kind === 'single' && e.sets.some((/** @type {any} */ s) => s.role === 'top'));
  assert.strictEqual(tops.length, 0, JSON.stringify(flat(r.plan)));
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'topset_week_min_missed' && /vertical_pull|horizontal_pull|pull/i.test(w.msg)), JSON.stringify(r.warnings));
});

// ---- A6: pattern attributes for validatePlan's soft warnings (real seed) ----
testOut('A6/D115 real seed: Exercises carry Movement_Pattern, both exercise maps pass it on, validatePlan stops warning', () => {
  const AgentsCore = require('../server/agents_core.js');
  const exRows = outRows('Exercises');
  const byId = Object.fromEntries(exRows.map((r) => [r.Exercise_ID, r]));
  assert.strictEqual(byId.EX_lat_pulldown.Movement_Pattern, 'vertical_pull');
  assert.strictEqual(byId.EX_seated_cable_row.Movement_Pattern, 'horizontal_pull');
  assert.strictEqual(byId.EX_barbell_bench_press.Movement_Pattern, 'horizontal_push');
  assert.strictEqual(byId.EX_barbell_overhead_press.Movement_Pattern, 'vertical_push');
  assert.strictEqual(byId.EX_overhead_cable_triceps_extension.Movement_Pattern, 'triceps_overhead');
  assert.strictEqual(byId.EX_cable_triceps_pushdowns.Movement_Pattern, 'triceps_pushdown', 'pushdown is not overhead');
  assert.strictEqual(byId.EX_incline_db_curl.Movement_Pattern, 'biceps_lengthened');
  assert.strictEqual(byId.EX_hammer_curls_dumbbell.Movement_Pattern, 'brachialis');
  assert.strictEqual(byId.EX_face_pulls.Movement_Pattern, '', 'ambiguous exercises stay untagged');
  const allowed = ['vertical_pull', 'horizontal_pull', 'vertical_push', 'horizontal_push', 'triceps_overhead', 'triceps_pushdown', 'biceps_lengthened', 'biceps_shortened', 'brachialis'];
  assert.ok(exRows.every((r) => !r.Movement_Pattern || allowed.includes(r.Movement_Pattern)));
  const map = AgentsCore.buildExerciseMap(exRows, outRows('ExerciseMuscle'));
  assert.strictEqual(map.EX_lat_pulldown.Movement_Pattern, 'vertical_pull');
  assert.strictEqual(map.EX_overhead_cable_triceps_extension.Movement_Pattern, 'triceps_overhead');
  const wk = { kind: 'week', sessions: [{ weekday: 'Fri', exercises: ['EX_lat_pulldown', 'EX_seated_cable_row', 'EX_overhead_cable_triceps_extension'].map((id) => ({ exerciseId: id, sets: 3 })) }] };
  const v = require('../rules/validatePlan.js').validatePlan({ plan: wk, ctx: { exerciseMap: map, coreGroups: CORE, weekVolume: {}, preferences: [], dayBudgetMin: {} } }, {});
  assert.deepStrictEqual(v.warnings.map((/** @type {any} */ w) => w.code).filter((/** @type {string} */ c) => /pull|triceps/.test(c)), []);
});
test('A6 accessory swap never drops the pull direction a session covers (a covering variant is preferred, a non-covering one never replaces the sole cover)', () => {
  const extra = [['EX_a_pullover', 'Pullover', ''], ['EX_b_cable_row', 'Cable Row Alt', 'horizontal_pull'], ['EX_c_vert_alt', 'Vertical Alt', 'vertical_pull']];
  const pat = /** @type {Record<string,string>} */ ({ EX_seated_row: 'horizontal_pull', EX_lat_pulldown: 'vertical_pull' });
  extra.forEach(([id, , p]) => { pat[id] = p; });
  const exs = exercises.concat(extra.map(([id, name]) => ({ Exercise_ID: id, Name_Canonical: name, Name_DE: '', Equipment_Type: 'cable', Gym_Bound: true, Mapping_Status: 'mapped' })))
    .map((r) => Object.assign({}, r, { Movement_Pattern: pat[r.Exercise_ID] || '' }));
  const exm = exerciseMuscle.concat(extra.flatMap(([id]) => [{ Exercise_ID: id, Muscle: 'Back', Role: 'direct' }, { Exercise_ID: id, Muscle: 'Biceps', Role: 'indirect' }]));
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 3], ['EX_biceps_curl', 3]])
    .concat(tpl('Pull', 'GYM_elz', extra.map(([id]) => [id, 3]), '2026-10-30').map((x) => Object.assign(x, { Plan_Item_ID: 'old' + x.Plan_Item_ID })));
  let swapped = 0;
  for (let d = 0; d < 40; d++) {
    const date = new Date(Date.UTC(2026, 10, 6 + 7 * d)).toISOString().slice(0, 10);
    const r = PlanCore.planDay(input({ date, gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: exs, exerciseMuscle: exm, timeBudgetMin: 90, weekPlan: [{ date, type: 'Pull', gymId: 'GYM_elz', minutes: 90 }] }), params);
    assert.strictEqual(r.source, 'weekplan', date + ' ' + JSON.stringify(r.warnings));
    const ids = flat(r.plan).map((x) => x.exerciseId);
    if (ids.includes('EX_a_pullover') || ids.includes('EX_b_cable_row') || ids.includes('EX_c_vert_alt')) swapped++;
    const pats = new Set(ids.map((id) => pat[id]).filter(Boolean));
    assert.ok(pats.has('vertical_pull') && pats.has('horizontal_pull'), date + ': pull direction lost: ' + ids.join());
  }
  assert.ok(swapped > 0, 'a covering variant is still used sometimes (variety stays)');
});
test('D115 tag values (e.g. brachialis) are not swap-protected: an untagged variant may still replace the tagged line', () => {
  const alt = 'EX_f_curl_alt';
  const exs = exercises.concat([{ Exercise_ID: alt, Name_Canonical: 'Curl Alt', Name_DE: '', Equipment_Type: 'dumbbell', Gym_Bound: false, Mapping_Status: 'mapped' }])
    .map((r) => Object.assign({}, r, { Movement_Pattern: r.Exercise_ID === 'EX_biceps_curl' ? 'brachialis' : (r.Exercise_ID === 'EX_lat_pulldown' ? 'vertical_pull' : (r.Exercise_ID === 'EX_seated_row' ? 'horizontal_pull' : '')) }));
  const exm = exerciseMuscle.concat([{ Exercise_ID: alt, Muscle: 'Biceps', Role: 'direct' }]);
  const t = tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 3], ['EX_biceps_curl', 3]])
    .concat(tpl('Pull', 'GYM_elz', [[alt, 3]], '2026-10-30').map((x) => Object.assign(x, { Plan_Item_ID: 'old' + x.Plan_Item_ID })));
  let swapped = 0;
  for (let d = 0; d < 40; d++) {
    const date = new Date(Date.UTC(2026, 10, 6 + 7 * d)).toISOString().slice(0, 10);
    const r = PlanCore.planDay(input({ date, gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: exs, exerciseMuscle: exm, timeBudgetMin: 90, weekPlan: [{ date, type: 'Pull', gymId: 'GYM_elz', minutes: 90 }] }), params);
    assert.strictEqual(r.source, 'weekplan', date + ' ' + JSON.stringify(r.warnings));
    if (flat(r.plan).some((x) => x.exerciseId === alt)) swapped++;
  }
  assert.ok(swapped > 0, 'a tag-only pattern must not restrict the variant pool');
});
console.log('all server_plan tests passed');

// ---- D179: the WHOLE week is planned from the outlook at once (supersedes the per-session gap fill of D175/D176) ----
const D179_TEMPLATES = [...templates, ...tpl('Push', 'GYM_elz', [['EX_bench_press', 3], ['EX_cable_fly', 3]]), ...tpl('LegsA', 'GYM_elz', [['EX_leg_press', 3], ['EX_calf_raise', 3]])];

const d179WeekRows = Array.from({ length: 12 }, (_, i) => ({ Date: '2026-11-07', Exercise_ID: 'EX_lat_pulldown', Session_Type: 'Pull', Role: 'work', Set_No: i })); // Back covered, everything else open

test('D179 planWeek: residual gaps are distributed over the covering sessions only, never into a non-covering unit', () => {
  const weekPlan = [{ date: '2026-11-10', type: 'Push' }, { date: '2026-11-11', type: 'LegsA' }, { date: '2026-11-12', type: 'LegsA' }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES, weekRows: d179WeekRows }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const days = /** @type {any[]} */ (wp.days);
  const weekAfter = /** @type {Record<string, number>} */ (wp.weekAfter);
  assert.strictEqual(days.length, 3);
  const byDate = Object.fromEntries(days.map((d) => [d.date, d]));
  assert.ok(!(byDate['2026-11-10'].targets.Quads > 0), 'Push day gets no Quads target (Push does not cover Quads): ' + JSON.stringify(byDate['2026-11-10'].targets));
  const legsQuads = (byDate['2026-11-11'].targets.Quads || 0) + (byDate['2026-11-12'].targets.Quads || 0);
  assert.ok(Math.abs(legsQuads - 12) < 1e-9, 'the two LegsA days share the whole Quads gap 12: ' + legsQuads);
  assert.ok((byDate['2026-11-11'].targets.Quads || 0) <= 11 && (byDate['2026-11-12'].targets.Quads || 0) <= 11, 'session cap respected');
  assert.ok(wp.warnings.some((w) => w.code === 'week_gap_open' && /Triceps/.test(w.msg)), 'Triceps has no covering session in the outlook -> reported, not stuffed: ' + JSON.stringify(wp.warnings));
  assert.ok(!days.some((d) => (d.targets.Triceps || 0) > 0), 'no Triceps target on any day');
  assert.ok(Math.abs((weekAfter.Quads || 0) - 12) < 1e-9, 'week ends at the Quads corridor target: ' + JSON.stringify(weekAfter));
});

test('D179 planWeek: without an outlook there is no week plan (fail-soft, the caller falls back)', () => {
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES, weekRows: [] }), weekPlan: undefined }, params);
  assert.strictEqual(wp.ok, false);
});

test('D179 planWeek: residual gap is distributed proportionally to the time budget (progressive), not equal', () => {
  // two LegsA days: 90 min vs 30 min -> the 90-min day gets 3x the Quads sets of the 30-min day
  const weekPlan = [
    { date: '2026-11-10', type: 'LegsA', minutes: 90 },
    { date: '2026-11-11', type: 'LegsA', minutes: 30 }
  ];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES, weekRows: d179WeekRows }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const days = /** @type {any[]} */ (wp.days);
  const byDate = Object.fromEntries(days.map((d) => [d.date, d]));
  const q90 = byDate['2026-11-10'].targets.Quads || 0;
  const q30 = byDate['2026-11-11'].targets.Quads || 0;
  assert.ok(q90 + q30 > 0, 'Quads gap distributed');
  assert.ok(Math.abs(q90 / q30 - 3) < 0.01, '90-min day gets 3x the 30-min day: q90=' + q90 + ' q30=' + q30);
});

test('D179 planWeek: without minutes the split falls back to equal (backward compatible)', () => {
  const weekPlan = [{ date: '2026-11-10', type: 'LegsA' }, { date: '2026-11-11', type: 'LegsA' }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES, weekRows: d179WeekRows }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const days = /** @type {any[]} */ (wp.days);
  const byDate = Object.fromEntries(days.map((d) => [d.date, d]));
  const q1 = byDate['2026-11-10'].targets.Quads || 0;
  const q2 = byDate['2026-11-11'].targets.Quads || 0;
  assert.ok(Math.abs(q1 - q2) < 1e-9, 'equal split without minutes: q1=' + q1 + ' q2=' + q2);
});

test('D179 planDay with outlook: today\'s plan comes from the week plan and keeps its own unit (no Lower/Upper mixing, no stuffed sets)', () => {
  // today is a Push day, a LegsA day follows: the Quads gap belongs to the LegsA day, NOT into today's Push session
  const weekPlan = [{ date: '2026-11-10', type: 'Push' }, { date: '2026-11-12', type: 'LegsA' }];
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'Push', templates: D179_TEMPLATES, weekRows: [], weekPlan }), params);
  assert.strictEqual(r.source, 'weekplan', 'source names the week plan; warnings: ' + JSON.stringify(r.warnings));
  assert.strictEqual(r.plan.sessionType, 'Push');
  const ids = flat(r.plan).map((f) => f.exerciseId);
  assert.ok(ids.includes('EX_bench_press'), 'Push content present: ' + ids);
  assert.ok(!ids.some((id) => ['EX_leg_press', 'EX_back_squat', 'EX_barbell_rdl', 'EX_hip_thrust', 'EX_lying_leg_curl'].includes(id)), 'no leg exercise stuffed into the Push session: ' + ids);
});

test('D179 planDay without a given type: the outlook decides today\'s unit', () => {
  const weekPlan = [{ date: '2026-11-10', type: 'LegsA' }, { date: '2026-11-11', type: 'Push' }];
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: undefined, templates: D179_TEMPLATES, weekRows: [], weekPlan }), params);
  assert.ok(/legs/i.test(r.plan.sessionType), 'the outlook day type wins over the blind rotation: ' + r.plan.sessionType);
});

test('D179 without outlook: open week gaps are reported by the week plan only when it exists; the session plan itself is never stuffed', () => {
  // rotation complete except LegsA, no outlook -> template plan, squat stays at 3 sets (old D175 gapfill grew it)
  const weekRows = [...d179WeekRows, ...['Push', 'Upper', 'FullBody'].flatMap((t) => Array.from({ length: 4 }, (_, i) => ({ Date: '2026-11-08', Exercise_ID: 'EX_bench_press', Session_Type: t, Role: 'work', Set_No: i })))];
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D179_TEMPLATES, weekRows }), params);
  assert.strictEqual(r.source, 'template');
  assert.ok(r.warnings.some((w) => w.code === 'no_horizon'));
  const squat = flat(r.plan).find((x) => x.exerciseId === 'EX_leg_press');
  assert.ok(squat && squat.sets === 3, 'template sets unchanged, nothing stuffed into the session (leg_press ' + (squat && squat.sets) + ' sets)');
  assert.ok(!r.warnings.some((w) => w.code === 'week_gap_fill' || w.code === 'week_gap_close'), 'no per-session gap fill warnings anymore');
});

test('D179 gap a no remaining session covers -> week_gap_open warning, plan not stuffed (fixed type day)', () => {
  // only a Push day left in the outlook; Quads gap open but no planned session covers it
  const weekPlan = [{ date: '2026-11-10', type: 'Push' }];
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'Push', templates: D179_TEMPLATES, weekRows: d179WeekRows, weekPlan }), params);
  assert.ok(r.warnings.some((w) => w.code === 'week_gap_open' && /Quads/.test(w.msg)), 'uncoverable gap is reported: ' + JSON.stringify(r.warnings));
  const ids = flat(r.plan).map((f) => f.exerciseId);
  assert.ok(!ids.some((id) => ['EX_leg_press', 'EX_back_squat'].includes(id)), 'no leg exercise stuffed into the Push session: ' + ids);
});

test('D179 week planning is deterministic (bootstrap, preload and re-plan agree)', () => {
  const weekPlan = [{ date: '2026-11-10', type: 'LegsA' }, { date: '2026-11-11', type: 'Push' }, { date: '2026-11-12', type: 'LegsA' }];
  const mk = () => input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D179_TEMPLATES, weekRows: d179WeekRows, weekPlan });
  assert.strictEqual(JSON.stringify(PlanCore.planWeek({ ...mk(), weekPlan }, params)), JSON.stringify(PlanCore.planWeek({ ...mk(), weekPlan }, params)));
  assert.strictEqual(JSON.stringify(PlanCore.planDay(mk(), params)), JSON.stringify(PlanCore.planDay(mk(), params)));
});

test('Api_plan.gs passes the week outlook plan to PlanCore (weekPlan = split days overlaid with OutlookDays)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/Api_plan.gs'), 'utf8');
  assert.ok(/weekPlan: weekPlan/.test(src) && /horizonDays\(/.test(src) && /applyToDays\(/.test(src) && /Api_cycleSplit_\(/.test(src), 'weekPlan built from Cycle.split_json + OutlookDays');
});

test('D179 Api_plan.gs exposes api_weekPlan for the Woche popup (guarded, per-day planDay, week warnings)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/Api_plan.gs'), 'utf8');
  assert.ok(/function api_weekPlan\(params, clientVersion\)/.test(src) && /Api_guardCall_\(function \(\)/.test(src), 'public guarded endpoint');
  assert.ok(/function ApiPlan_weekPlan_\(ss, date\)/.test(src) && /PlanCore\.planWeek\(b\.input, b\.params\)/.test(src), 'week-level warnings from planWeek');
  assert.ok(/PlanCore\.planDay\(dayInput/.test(src) && /PlanCore\.planDay\(Object\.assign\(\{\}, dayInput, \{ accepted: autoAccept \}\)/.test(src) && /ApiPlan_summarizeExercises_/.test(src), 'per-day plan + compact exercise list');
});

test('P8 week popup carries the weekly top-set minimum forward: each planned day gets the top-set ids of the days before it (source check, no GAS harness)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server', 'Api_plan.gs'), 'utf8');
  assert.ok(/var plannedTop = \[\]/.test(src) && /plannedTopIds: plannedTop\.slice\(\)/.test(src) && /r\.topIds/.test(src));
});

// ---- D179+ rest_min_hours across planned days: a muscle group must not be re-planned within its rest window ----
const REST_PREFS = [
  { Rule_ID: 'RUL_rest_back', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Back', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h":38}', Text_DE: 'Rücken: mindestens 38 h Pause', Active: 'TRUE' },
];
const D179_TEMPLATES_UPPER = [...D179_TEMPLATES, ...tpl('Upper', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_bench_press', 3], ['EX_lateral_raise_db', 3]]), ...tpl('FullBody', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_leg_press', 3], ['EX_bench_press', 3]])];

test('D179+ planWeek: 38h rest on Back — residual Back gap is NOT distributed to a day within 38h of a day that already has Back', () => {
  // Upper on 2026-11-10 (Mon), FullBody on 2026-11-11 (Tue) — 24h apart, below 38h. Back gap must go to Upper only (or later days), never to the Tue FullBody.
  const weekPlan = [{ date: '2026-11-10', type: 'Upper', minutes: 60 }, { date: '2026-11-11', type: 'FullBody', minutes: 60 }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES_UPPER, weekRows: [], prefs: REST_PREFS }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const byDate = Object.fromEntries(/** @type {any[]} */ (wp.days).map((d) => [d.date, d]));
  const backMon = byDate['2026-11-10'].targets.Back || 0;
  const backTue = byDate['2026-11-11'].targets.Back || 0;
  assert.ok(backMon > 0, 'Monday Upper receives Back sets: ' + JSON.stringify(byDate['2026-11-10'].targets));
  assert.strictEqual(backTue, 0, 'Tuesday FullBody must NOT receive additional Back sets within 38h of Monday: ' + JSON.stringify(byDate['2026-11-11'].targets));
});

test('D179+ planWeek: 38h rest on Back — with a 48h gap (day+2) the later day IS allowed', () => {
  // Upper on Mon, FullBody on Wed (48h apart, above 38h) — both may receive Back sets.
  const weekPlan = [{ date: '2026-11-10', type: 'Upper', minutes: 60 }, { date: '2026-11-12', type: 'FullBody', minutes: 60 }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES_UPPER, weekRows: [], prefs: REST_PREFS }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const byDate = Object.fromEntries(/** @type {any[]} */ (wp.days).map((d) => [d.date, d]));
  assert.ok((byDate['2026-11-10'].targets.Back || 0) > 0, 'Monday gets Back');
  assert.ok((byDate['2026-11-12'].targets.Back || 0) > 0, 'Wednesday (48h later) may also get Back: ' + JSON.stringify(byDate['2026-11-12'].targets));
});

test('D179+ planWeek: without rest_min_hours prefs the old behavior is unchanged (Back on consecutive days allowed)', () => {
  const weekPlan = [{ date: '2026-11-10', type: 'Upper', minutes: 60 }, { date: '2026-11-11', type: 'FullBody', minutes: 60 }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES_UPPER, weekRows: [] }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const byDate = Object.fromEntries(/** @type {any[]} */ (wp.days).map((d) => [d.date, d]));
  assert.ok((byDate['2026-11-11'].targets.Back || 0) > 0, 'without a rest rule the Tuesday FullBody may receive Back sets: ' + JSON.stringify(byDate['2026-11-11'].targets));
});

test('D179+ planWeek: rest rule still distributes the gap when only one covering day exists (all goes there, no block)', () => {
  // Only Upper covers Back in this outlook; the single day gets the whole gap, no rest conflict possible.
  const weekPlan = [{ date: '2026-11-10', type: 'Upper', minutes: 75 }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES_UPPER, weekRows: [], prefs: REST_PREFS }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const day = /** @type {any[]} */ (wp.days)[0];
  assert.ok((day.targets.Back || 0) > 0, 'the only covering day receives Back sets: ' + JSON.stringify(day.targets));
  assert.ok(!wp.warnings.some((w) => w.code === 'rest_week_conflict'), 'no conflict with a single day');
});

// German Scope_Value "Rücken" must resolve via muscleGroups Name_DE -> catalogue key "Back" (same as planDay)
const REST_PREFS_DE = [
  { Rule_ID: 'RUL_rest_ruecken', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Rücken', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h":38}', Text_DE: 'Rücken: mindestens 38 h Pause', Active: 'TRUE' },
];
const MUSCLE_GROUPS = [{ Muscle: 'Back', Name_DE: 'Rücken' }, { Muscle: 'Chest', Name_DE: 'Brust' }, { Muscle: 'Quads', Name_DE: 'Quadrizeps' }];

test('D179+ planWeek: German Scope_Value "Rücken" resolves to Back and blocks the rest day (muscleAlias like planDay)', () => {
  const weekPlan = [{ date: '2026-11-10', type: 'Upper', minutes: 60 }, { date: '2026-11-11', type: 'FullBody', minutes: 60 }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES_UPPER, weekRows: [], prefs: REST_PREFS_DE, muscleGroups: MUSCLE_GROUPS }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const byDate = Object.fromEntries(/** @type {any[]} */ (wp.days).map((d) => [d.date, d]));
  assert.ok((byDate['2026-11-10'].targets.Back || 0) > 0, 'Monday Upper receives Back sets');
  assert.strictEqual(byDate['2026-11-11'].targets.Back || 0, 0, 'Tuesday FullBody blocked by German "Rücken" rule: ' + JSON.stringify(byDate['2026-11-11'].targets));
});

test('D179+ planWeek: unknown Scope_Value in a rest rule produces rest_unknown_group warning (D29: never a silent no-op)', () => {
  const badPrefs = [{ Rule_ID: 'RUL_bad', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'NichtVorhanden', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h":38}', Text_DE: 'x', Active: 'TRUE' }];
  const weekPlan = [{ date: '2026-11-10', type: 'Upper', minutes: 60 }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES_UPPER, weekRows: [], prefs: badPrefs, muscleGroups: MUSCLE_GROUPS }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  assert.ok(wp.warnings.some((w) => w.code === 'rest_unknown_group' && /NichtVorhanden/.test(w.msg)), 'rest_unknown_group warning: ' + JSON.stringify(wp.warnings));
});

// ---- P6-1: template-free exercise pool (pickTemplate -> null no longer PLAN_FAILED) ----
const ANCHOR_IDS = ['EX_back_squat', 'EX_bench_press', 'EX_lat_pulldown'];
const anchorExercises = exercises.map((e) => ({ ...e, Is_Anchor: ANCHOR_IDS.includes(e.Exercise_ID) }));
/** @param {Record<string, any>} over */
function poolInput(over) { return input({ gymId: 'GYM_elz', sessionType: 'Pull', templates: [], exercises: anchorExercises, ...over }); }
const lowerOf = (/** @type {string} */ id) => direct(id).split('|').every((m) => LOWER_SHEET.includes(m));

test('P6-1 no template + equipment available: plan is built from the pool (source pool, warning, no err)', () => {
  const r = PlanCore.planDay(poolInput({}), params);
  assert.strictEqual(r.ok, true, String(r.err));
  assert.strictEqual(r.source, 'pool');
  assert.ok(r.warnings.some((w) => w.code === 'no_template_pool'), JSON.stringify(r.warnings));
  const items = flat(r.plan);
  assert.ok(items.length >= 2, 'several exercises');
  for (const it of items) assert.ok(availableAt(it.exerciseId, 'GYM_elz'), it.exerciseId + ' available');
  for (const it of items) assert.ok(!lowerOf(it.exerciseId), 'Pull unit has no lower-body exercise: ' + it.exerciseId);
  assert.ok(items.every((it) => it.sets >= 1));
  assert.deepStrictEqual(PlanCore.planDay(poolInput({}), params).plan, r.plan, 'deterministic');
});
test('P6-1 no template: anchors (Is_Anchor) of the unit are honored and come first', () => {
  const r = PlanCore.planDay(poolInput({}), params);
  const ids = flat(r.plan).map((f) => f.exerciseId);
  assert.ok(ids.includes('EX_lat_pulldown'), 'upper-body anchor of the Pull unit is in the plan');
  assert.deepStrictEqual(ids.slice(0, 2), ['EX_bench_press', 'EX_lat_pulldown'], 'upper-body anchors first, sorted by id');
  assert.ok(!ids.includes('EX_back_squat'), 'lower anchor stays out of an upper unit');
  const legs = PlanCore.planDay(poolInput({ sessionType: 'Legs A' }), params);
  assert.strictEqual(legs.ok, true, String(legs.err));
  const lids = flat(legs.plan).map((f) => f.exerciseId);
  assert.ok(lids.includes('EX_back_squat'), 'lower anchor in the Legs unit');
  assert.ok(lids.every(lowerOf), 'Legs unit is lower body only: ' + lids.join(','));
});
test('P6-1 no template, no anchors: one exercise per core group of the unit from the gym pool', () => {
  const r = PlanCore.planDay(poolInput({ exercises }), params);
  assert.strictEqual(r.ok, true, String(r.err));
  const muscles = new Set(flat(r.plan).flatMap((f) => direct(f.exerciseId).split('|')));
  for (const g of ['Back', 'Biceps', 'Rear Delts']) assert.ok(muscles.has(g), g + ' covered');
});
test('P6-1 no template + no usable equipment: still a clean error, never a crash', () => {
  const none = ['Lat Pulldown', 'Seated Row', 'Biceps Curl', 'Face Pull', 'Triceps Pushdown', 'Cable Fly', 'Bench Press', 'Lateral Raise DB', 'Lateral Raise Cable']
    .map((g) => ({ Gym_ID: 'GYM_elz', Generic_Name: g, Present: 'no' }));
  const r = PlanCore.planDay(poolInput({ gymEquipment: [...gymEquipment, ...none, { Gym_ID: 'GYM_elz', Generic_Name: 'cable', Present: 'no' }, { Gym_ID: 'GYM_elz', Generic_Name: 'dumbbell', Present: 'no' }, { Gym_ID: 'GYM_elz', Generic_Name: 'barbell', Present: 'no' }, { Gym_ID: 'GYM_elz', Generic_Name: 'machine', Present: 'no' }] }), params);
  assert.strictEqual(r.ok, false);
  assert.ok(r.err && /Keine verfügbaren Übungen/.test(r.err), String(r.err));
});
test('P6-1 no template + unavailable anchor is skipped (never planned as unavailable)', () => {
  const r = PlanCore.planDay(poolInput({ gymEquipment: [{ Gym_ID: 'GYM_elz', Generic_Name: 'EX_lat_pulldown', Present: 'no' }] }), params);
  assert.strictEqual(r.ok, true, String(r.err));
  assert.ok(!flat(r.plan).some((f) => f.exerciseId === 'EX_lat_pulldown'));
});
test('P6-1 no template + outlook day: the pool day gets week-plan targets from its catalogue scope (regression 26.12.2026, was a known gap after D206)', () => {
  const r = PlanCore.planDay(poolInput({ weekRows: hzLogged({ Back: 6 }), weekPlan: [{ date: '2026-11-10', type: 'Pull', gymId: 'GYM_elz', minutes: 90 }], timeBudgetMin: 90 }), params);
  assert.ok(r.plan, String(r.err));
  assert.strictEqual(r.source, 'weekplan', JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'no_template_pool'), 'still built from the pool: ' + JSON.stringify(r.warnings));
  assert.ok(!r.warnings.some((/** @type {any} */ w) => w.code === 'week_gap_open' && /^Back: keine/.test(w.msg)), JSON.stringify(r.warnings));
  assert.ok(r.weekAfter.Back >= 12 - 1e-9, 'Back grows toward the corridor min: ' + r.weekAfter.Back);
  assert.ok(flat(r.plan).some((f) => f.exerciseId === 'EX_biceps_curl'), 'pool still covers Biceps');
});
test('P6-1 review: one anchor does not suppress the per-group fill; empty lowerMuscles warns; display name for the unit', () => {
  const one = exercises.map((e) => ({ ...e, Is_Anchor: e.Exercise_ID === 'EX_lat_pulldown' }));
  const r = PlanCore.planDay(poolInput({ exercises: one, sessionType: undefined, weekRows: [] }), params);
  assert.strictEqual(r.ok, true, String(r.err));
  assert.ok(flat(r.plan).length >= 3, 'anchor + uncovered core groups');
  assert.strictEqual(r.plan.sessionType, 'Pull', 'display label, not the internal key');
  const open = PlanCore.planDay(poolInput({ lowerMuscles: [] }), params);
  assert.ok(open.ok && open.warnings.some((w) => w.code === 'pool_unit_unscoped'));
});
test('P6-1 code review: unknown unit type fails; out-of-unit target adds no lower exercise to Pull; rest-blocked anchor never comes back via grow', () => {
  const cardio = PlanCore.planDay(poolInput({ sessionType: 'Cardio' }), params);
  assert.strictEqual(cardio.ok, false); assert.ok(/Cardio|cardio/.test(String(cardio.err)));
  const pullDay = [{ date: '2026-11-10', type: 'Pull', gymId: 'GYM_elz', minutes: 90 }]; // Quads gap is open but no Pull unit covers it
  const r = PlanCore.planDay(poolInput({ weekPlan: pullDay, timeBudgetMin: 90 }), params);
  assert.ok(r.plan, String(r.err));
  assert.ok(!flat(r.plan).some((f) => lowerOf(f.exerciseId)), 'no lower-body exercise in a Pull pool plan');
  const restPrefs = [...prefs, { Rule_ID: 'PR_rest', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Back', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h":48}', Text_DE: 'x', Active: 'TRUE' }];
  const recentRows = [{ Date: '2026-11-09', Exercise_ID: 'EX_seated_row' }];
  const rb = PlanCore.planDay(poolInput({ prefs: restPrefs, recentRows, weekPlan: pullDay, timeBudgetMin: 90 }), params);
  assert.ok(rb.plan, String(rb.err));
  assert.ok(!rb.plan.exercises.some((/** @type {any} */ e) => e.unavailable), 'no rest-blocked exercise sneaks back in');
});
test('P6-1 review 2: a mixed-region anchor (hamstrings+back) fits the majority side, tie = legs; a thin pool warns', () => {
  const mixEx = [...exercises, { Exercise_ID: 'EX_deadlift', Name_Canonical: 'Deadlift', Name_DE: '', Equipment_Type: 'bodyweight', Gym_Bound: false, Mapping_Status: 'mapped', Is_Anchor: true }];
  const mixMu = [...exerciseMuscle, { Exercise_ID: 'EX_deadlift', Muscle: 'Hamstrings', Role: 'direct' }, { Exercise_ID: 'EX_deadlift', Muscle: 'Back', Role: 'direct' }];
  const legs = PlanCore.planDay(poolInput({ exercises: mixEx, exerciseMuscle: mixMu, sessionType: 'Legs A' }), params);
  assert.ok(legs.plan, String(legs.err)); assert.ok(flat(legs.plan).some((f) => f.exerciseId === 'EX_deadlift'), 'tie goes to legs');
  const pull = PlanCore.planDay(poolInput({ exercises: mixEx, exerciseMuscle: mixMu }), params);
  assert.ok(pull.plan && !flat(pull.plan).some((f) => f.exerciseId === 'EX_deadlift'), 'not in an upper unit');
  const thin = PlanCore.planDay(poolInput({ exercises: anchorExercises.map((e) => ({ ...e, Is_Anchor: e.Exercise_ID === 'EX_lat_pulldown' })), coreGroups: [] }), params);
  assert.ok(thin.plan && flat(thin.plan).length === 1 && thin.warnings.some((w) => w.code === 'pool_thin'), JSON.stringify(thin.warnings));
});
test('P6-1 with a template the pool is not used (behavior unchanged)', () => {
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: 'Pull', exercises: anchorExercises }), params);
  assert.ok(r.plan && r.source === 'template' && !r.warnings.some((w) => w.code === 'no_template_pool'));
  assert.deepStrictEqual(flat(r.plan).map((f) => f.exerciseId).sort(), ['EX_biceps_curl', 'EX_face_pull', 'EX_lat_pulldown', 'EX_seated_row']);
});

test('P6 planWeek without any template: pool days get targets within their unit scope (regression 26.12.2026, no longer a known limitation); planDay still builds from the pool', () => {
  const weekPlan = [{ date: '2026-11-10', type: 'Push' }, { date: '2026-11-11', type: 'LegsA' }];
  const wp = PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: [], weekRows: d179WeekRows }), weekPlan }, params);
  assert.ok(wp.ok, String(wp.err));
  const days = /** @type {any[]} */ (wp.days);
  assert.strictEqual(days.length, 2);
  assert.ok(Object.keys(days[0].targets).length > 0 && Object.keys(days[0].targets).every((g) => !LOWER_SHEET.includes(g)), 'Push: upper-body targets only: ' + JSON.stringify(days[0].targets));
  assert.ok(Object.keys(days[1].targets).length > 0 && Object.keys(days[1].targets).every((g) => LOWER_SHEET.includes(g)), 'LegsA: lower-body targets only: ' + JSON.stringify(days[1].targets));
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'Push', templates: [] }), params); // no outlook: plain pool skeleton
  assert.ok(r.plan && r.source === 'pool', JSON.stringify(r.warnings || r.err));
});

// ---- Regression (user report 26.12.2026, after D206): the week plan must work without templates and must cap every group ----
const WG_OUTLOOK = [
  { date: '2026-11-07', type: 'Pull', gymId: 'GYM_elz', minutes: 60 },
  { date: '2026-11-08', type: 'Legs A', gymId: 'GYM_elz', minutes: 75 },
  { date: '2026-11-10', type: 'Push', gymId: 'GYM_elz', minutes: 60 },
  { date: '2026-11-12', type: 'Full Body', gymId: 'GYM_elz', minutes: 60 },
];
test('regression gap 1: without ANY template the week plan still gives every core group a target on some day (pool units cover by catalogue)', () => {
  const r = PlanCore.planWeek({ date: '2026-11-07', weekPlan: WG_OUTLOOK, weekRows: [], templates: [], exercises, exerciseMuscle, prefs, coreGroups: CORE, lowerMuscles: LOWER_SHEET, gymId: 'GYM_elz' }, params);
  assert.ok(r.ok, String(r.err));
  const days = r.days || [];
  for (const g of CORE) assert.ok(days.some((d) => (d.targets[g] || 0) > 0), g + ' gets no target: ' + JSON.stringify(r.warnings));
  // unit scope: a Pull/Push day never gets lower-body targets, a Legs day never upper-body ones
  for (const d of days) {
    const gs = Object.keys(d.targets).filter((g) => d.targets[g] > 0);
    if (d.sessionKey === 'legsa') assert.ok(gs.every((g) => LOWER_SHEET.includes(g)), d.sessionKey + ': ' + gs);
    if (d.sessionKey === 'pull' || d.sessionKey === 'push') assert.ok(gs.every((g) => !LOWER_SHEET.includes(g)), d.sessionKey + ': ' + gs);
  }
});
test('regression gap 1: a template-free day out of the week plan grows toward its targets (source weekplan, not a flat pool skeleton)', () => {
  const r = PlanCore.planDay(input({ date: '2026-11-07', gymId: 'GYM_elz', sessionType: 'Pull', templates: [], exercises: anchorExercises, weekRows: [], weekPlan: WG_OUTLOOK }), params);
  assert.ok(r.plan, String(r.err));
  assert.strictEqual(r.source, 'weekplan', JSON.stringify(r.warnings));
  assert.ok(!r.warnings.some((/** @type {any} */ w) => w.code === 'week_gap_open' && /^Back/.test(w.msg)), JSON.stringify(r.warnings));
  const skeleton = PlanCore.planDay(input({ date: '2026-11-07', gymId: 'GYM_elz', sessionType: 'Pull', templates: [], exercises: anchorExercises, weekRows: [] }), params); // same day without outlook
  assert.ok(r.weekAfter.Back > skeleton.weekAfter.Back, 'Back grows beyond the flat skeleton: ' + r.weekAfter.Back + ' vs ' + skeleton.weekAfter.Back);
});
test('regression gap 2: a group WITHOUT an open week gap is still capped at the week maximum (no 18 Quads over the corridor max 16)', () => {
  const quadHeavy = tpl('LegsA', 'GYM_elz', [['EX_back_squat', 4, '', 'topset_backoff'], ['EX_leg_press', 3], ['EX_barbell_rdl', 3], ['EX_calf_raise', 3]], '2026-11-06');
  const r = PlanCore.planDay(hzIn({ templates: quadHeavy, weekRows: hzLogged({ Quads: 12 }) }), params); // Quads goal 12 already met: no gap
  assert.ok(r.plan, String(r.err));
  assert.ok(vol(r).Quads <= 16 + 1e-9, 'Quads ' + vol(r).Quads + ' over the corridor max 16');
});
test('regression gap 2 (property): for every group, logged + planned week volume never exceeds its week maximum, also when no group has a gap', () => {
  const full = { Quads: 15, Hamstrings: 15, Glutes: 15, Calves: 8, 'Side Delts': 15, Back: 15, 'Rear Delts': 15, Biceps: 15 };
  /** @type {Array<Record<string, number>>} */ const cases = [full, { Quads: 16 }, { Calves: 8, Hamstrings: 12 }, { Quads: 12, Glutes: 10 }];
  for (const logged of cases) {
    const inp = hzIn({ weekRows: hzLogged(logged) });
    const r = PlanCore.planDay(inp, params);
    assert.ok(r.plan, String(r.err));
    const wp = PlanCore.planWeek(inp, params);
    for (const g of Object.keys(r.weekAfter)) {
      const max = g === 'Calves' ? 8 : 16;
      const loggedVol = (wp.weekAfter || {})[g] - ((wp.days || [])[0].targets[g] || 0); // the real logged volume (volumeWeek counts indirect sets at 0.5)
      // a group already at/over its max from logging alone may not grow further; an anchor keeps its last set, so 1 set of slack for indirect anchor volume
      const limit = Math.max(max, loggedVol) + (loggedVol >= max ? 1 : 0);
      assert.ok(r.weekAfter[g] <= limit + 1e-9, g + ' ' + r.weekAfter[g] + ' > ' + limit + ' (logged ' + JSON.stringify(logged) + ')');
    }
  }
});

test('D207 review: two covering days never exceed the week room together (exact, no one-set slack per day)', () => {
  const quadHeavy = tpl('LegsA', 'GYM_elz', [['EX_back_squat', 4, '', 'topset_backoff'], ['EX_leg_press', 4], ['EX_leg_extension', 3], ['EX_barbell_rdl', 3]], '2026-11-06');
  const weekPlan = [{ date: '2026-11-08', type: 'LegsA', gymId: 'GYM_elz', minutes: 60 }, { date: '2026-11-11', type: 'LegsA', gymId: 'GYM_elz', minutes: 60 }];
  const weekRows = hzLogged({ Quads: 10 });
  const base = { templates: quadHeavy, weekRows, weekPlan, exercises: anchorEx };
  const wp = PlanCore.planWeek(hzIn(base), params);
  assert.ok(wp.ok, String(wp.err));
  const lim = (wp.days || []).reduce((s, d) => s + ((d.limits || {}).Quads || 0), 0);
  const loggedQ = (wp.weekAfter || {}).Quads - (wp.days || []).reduce((s, d) => s + (d.targets.Quads || 0), 0);
  assert.ok(loggedQ + lim <= 16 + 1e-9, 'limits sum ' + lim + ' + logged ' + loggedQ + ' > 16');
  let planned = 0;
  for (const d of wp.days || []) {
    const r = PlanCore.planDay(hzIn({ ...base, date: '2026-11-08', sessionType: 'LegsA' }), params); // each day is planned out of the same week plan
    if (d.date !== '2026-11-08') continue;
    planned += r.weekAfter.Quads - loggedQ;
    assert.ok(r.weekAfter.Quads - loggedQ <= (d.limits || {}).Quads + 1e-9, 'day ' + d.date + ' Quads ' + (r.weekAfter.Quads - loggedQ) + ' > limit ' + (d.limits || {}).Quads);
  }
  assert.ok(planned > 0, 'the day still trains Quads');
});
test('D207 review: a limit-only trim keeps the template source and its no_horizon warning; no variety swap', () => {
  const quadHeavy = tpl('LegsA', 'GYM_elz', [['EX_back_squat', 4, '', 'topset_backoff'], ['EX_leg_press', 4], ['EX_lying_leg_curl', 3]], '2026-11-06');
  const logged = { Quads: 13, Hamstrings: 12, Glutes: 12, Calves: 8, 'Side Delts': 12 }; // no open gap anywhere on the Legs day
  const r = PlanCore.planDay(hzIn({ templates: quadHeavy, weekRows: hzLogged(logged) }), params);
  assert.ok(r.plan, String(r.err));
  assert.strictEqual(r.source, 'template', JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'no_horizon'));
  assert.deepStrictEqual(flat(r.plan).map((f) => f.exerciseId).filter((id) => !['EX_back_squat', 'EX_leg_press', 'EX_lying_leg_curl'].includes(id)), [], 'no exercise swapped in');
});
test('D207 review: a day inside the rest window of an earlier target day gets no spare room (limit = its own target)', () => {
  const rest = { Rule_ID: 'PR_REST_Q', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Quads', Rule_Type: 'rest_min_hours', Rule_Json: '{"rest_h": 48}', Text_DE: 'Quads 48h', Active: 'TRUE' };
  const weekPlan = [{ date: '2026-11-08', type: 'LegsA', gymId: 'GYM_elz', minutes: 60 }, { date: '2026-11-09', type: 'LegsA', gymId: 'GYM_elz', minutes: 60 }];
  const wp = PlanCore.planWeek(hzIn({ weekPlan, weekRows: hzLogged({ Quads: 4 }), prefs: [...prefs, rest] }), params);
  assert.ok(wp.ok, String(wp.err));
  const [d1, d2x] = /** @type {any[]} */ (wp.days);
  assert.ok(d1.targets.Quads > 0, 'first day carries the Quads target');
  assert.strictEqual(d2x.limits.Quads, d2x.targets.Quads || 0, 'rest-blocked day: limit = own target, no spare share');
});

// ---- D208 automatic split: day count -> session sequence (Config plan.split_by_days), unit muscle groups (Config plan.unit_groups) ----
// fixtures = the shape of the sheet values (docs/webapp/research/2026-12-split-auswahl.md) with the muscle names of the inline test catalogue;
// the live value (Rev 4, Lats/Upper Back/Traps/... plus catalogue 'Back') is guarded by tests/config_unit_groups_test.js
const SPLIT = { 1: ['Full Body A'], 2: ['Full Body A', 'Full Body B'], 3: ['Full Body A', 'Full Body B', 'Full Body C'], 4: ['FB Push A', 'FB Pull A', 'FB Push B', 'FB Pull B'],
  5: ['Push', 'Pull', 'Legs A', 'Upper', 'Lower'], 6: ['Push A', 'Pull A', 'Legs A', 'Push B', 'Pull B', 'Legs B'], 7: ['Push A', 'Pull A', 'Legs A', 'Push B', 'Pull B', 'Legs B', 'Gaps'] };
const UPPER = ['Chest', 'Back', 'Side Delts', 'Rear Delts', 'Biceps', 'Triceps'];
const UNIT_GROUPS = { 'Full Body': '*', Gaps: '*', 'FB Push': ['Chest', 'Triceps', 'Side Delts', 'Quads', 'Calves'], 'FB Pull': ['Back', 'Biceps', 'Rear Delts', 'Hamstrings', 'Glutes'],
  Push: ['Chest', 'Triceps', 'Side Delts'], Pull: ['Back', 'Biceps', 'Rear Delts'], 'Legs A': LOWER_SHEET, Lower: LOWER_SHEET, Upper: UPPER };
const dayList = (/** @type {string[]} */ dates) => /** @type {any[]} */ (dates.map((date) => ({ date, type: 'Pull', gymId: 'GYM_elz', minutes: 60 })));

test('D208 unit keys: variant letters belong to their unit, Legs A stays the legs unit, historic Lower A/B aliases unchanged', () => {
  const k = (/** @type {string} */ s) => PlanCore.stRot(PlanCore.stKey(s));
  assert.deepStrictEqual(['Push B', 'Full Body C', 'FB Pull A', 'Legs A', 'Legs B', 'Lower', 'Lower A', 'Gaps', 'Pull'].map(k), ['push', 'fullbody', 'fbpull', 'legsa', 'legsa', 'lower', 'legsa', 'gaps', 'pull']);
  assert.deepStrictEqual(['Push B', 'Legs A', 'Full Body', 'FB Push A'].map((s) => PlanCore.variantOf(PlanCore.stKey(s))), ['b', '', '', 'a']);
});
test('D208 assignSplit: the day count picks the sequence; 4 days -> FB Push/Pull A/B alternating', () => {
  const r = PlanCore.assignSplit(dayList(['2026-11-06', '2026-11-08', '2026-11-10', '2026-11-12']), SPLIT);
  assert.deepStrictEqual(r.days.map((d) => d.type), ['FB Push A', 'FB Pull A', 'FB Push B', 'FB Pull B']);
  for (const n of [1, 2, 3, 5, 6, 7]) {
    const dates = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 10, 6 + i)).toISOString().slice(0, 10));
    assert.deepStrictEqual(PlanCore.assignSplit(dayList(dates), SPLIT).days.map((d) => d.type), SPLIT[/** @type {1} */ (n)], n + ' days');
  }
});
test('D208 assignSplit: an override or logged day keeps its type and consumes its unit; no entry for the count warns and changes nothing', () => {
  const days = dayList(['2026-11-06', '2026-11-08', '2026-11-10', '2026-11-12']);
  days[1] = { ...days[1], type: 'FB Push', fixed: true }; // user override on day 2
  const r = PlanCore.assignSplit(days, SPLIT);
  assert.deepStrictEqual(r.days.map((d) => d.type), ['FB Pull A', 'FB Push', 'FB Push B', 'FB Pull B']);
  const none = PlanCore.assignSplit(days, { 4: [] });
  assert.ok(none.warnings.some((w) => w.code === 'split_auto_missing'));
  assert.deepStrictEqual(none.days.map((d) => d.type), days.map((d) => d.type));
});
test('D208 unit groups: a template-free Pull day gets only Pull groups (no Chest), Push only Push groups', () => {
  const weekPlan = [{ date: '2026-11-07', type: 'Push', gymId: 'GYM_elz', minutes: 60 }, { date: '2026-11-08', type: 'Pull', gymId: 'GYM_elz', minutes: 60 }];
  const wp = PlanCore.planWeek(input({ date: '2026-11-07', gymId: 'GYM_elz', templates: [], exercises: anchorExercises, weekPlan, unitGroups: UNIT_GROUPS }), params);
  assert.ok(wp.ok, String(wp.err));
  const [push, pull] = /** @type {any[]} */ (wp.days);
  assert.ok(Object.keys(push.targets).length && Object.keys(push.targets).every((g) => UNIT_GROUPS.Push.includes(g)), 'Push ' + JSON.stringify(push.targets));
  assert.ok(Object.keys(pull.targets).length && Object.keys(pull.targets).every((g) => UNIT_GROUPS.Pull.includes(g)), 'Pull ' + JSON.stringify(pull.targets));
  const r = PlanCore.planDay(input({ date: '2026-11-08', gymId: 'GYM_elz', sessionType: 'Pull', templates: [], exercises: anchorExercises, weekPlan, unitGroups: UNIT_GROUPS }), params);
  assert.ok(r.plan, String(r.err));
  assert.ok(!flat(r.plan).some((f) => f.exerciseId === 'EX_bench_press' || f.exerciseId === 'EX_cable_fly'), 'no chest work on a Pull day: ' + flat(r.plan).map((f) => f.exerciseId));
});
test('D208 4 training days without any template: FB Push/Pull hits every core group on at least two days', () => {
  const dates = ['2026-11-06', '2026-11-08', '2026-11-10', '2026-11-12'];
  const weekPlan = PlanCore.assignSplit(dayList(dates), SPLIT).days;
  const wp = PlanCore.planWeek(input({ date: '2026-11-06', gymId: 'GYM_elz', templates: [], exercises: anchorExercises, weekPlan, unitGroups: UNIT_GROUPS }), params);
  assert.ok(wp.ok, String(wp.err));
  for (const g of CORE.filter((x) => x !== 'Calves')) { // calves cap 8 may sit on fewer days
    const n = (wp.days || []).filter((d) => (d.targets[g] || 0) > 0).length;
    assert.ok(n >= 2, g + ' on ' + n + ' day(s): ' + JSON.stringify((wp.days || []).map((d) => d.targets)));
  }
});
test('D208 variants: Full Body A and Full Body B of the same week are different sessions (pool)', () => {
  const weekPlan = [{ date: '2026-11-07', type: 'Full Body A', gymId: 'GYM_elz', minutes: 60 }, { date: '2026-11-10', type: 'Full Body B', gymId: 'GYM_elz', minutes: 60 }];
  const many = anchorExercises.map((e) => ({ ...e, Is_Anchor: false }));
  const a = PlanCore.planDay(input({ date: '2026-11-07', gymId: 'GYM_elz', sessionType: undefined, templates: [], exercises: many, weekPlan, unitGroups: UNIT_GROUPS }), params);
  const b = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: undefined, templates: [], exercises: many, weekPlan, unitGroups: UNIT_GROUPS }), params);
  assert.ok(a.plan && b.plan, String(a.err || b.err));
  const ia = flat(a.plan).map((f) => f.exerciseId).sort().join(','), ib = flat(b.plan).map((f) => f.exerciseId).sort().join(',');
  assert.notStrictEqual(ia, ib, 'A and B identical: ' + ia);
});
test('D208 Gaps day: trains only the groups with an open week gap', () => {
  const weekPlan = [{ date: '2026-11-12', type: 'Gaps', gymId: 'GYM_elz', minutes: 60 }];
  const logged = { Quads: 12, Hamstrings: 12, Glutes: 12, Calves: 8, 'Side Delts': 12, Back: 6, 'Rear Delts': 12, Biceps: 12 }; // open: Back, Chest, Triceps
  const r = PlanCore.planDay(input({ date: '2026-11-12', gymId: 'GYM_elz', sessionType: undefined, templates: [], exercises: anchorExercises, weekRows: hzLogged(logged, '2026-11-07'), weekPlan, unitGroups: UNIT_GROUPS }), params);
  assert.ok(r.plan, String(r.err));
  const groups = new Set(flat(r.plan).flatMap((f) => direct(f.exerciseId).split('|')));
  for (const g of groups) assert.ok(['Back', 'Chest', 'Triceps'].includes(g), 'Gaps day trains ' + g + ': ' + [...groups]);
});

test('D208 review: a Gaps day with NO open gap still builds a plan (never PLAN_FAILED), trimmed by the week limits', () => {
  const weekPlan = [{ date: '2026-11-12', type: 'Gaps', gymId: 'GYM_elz', minutes: 60 }];
  const logged = { Quads: 12, Hamstrings: 12, Glutes: 12, Calves: 8, 'Side Delts': 12, Back: 12, 'Rear Delts': 12, Biceps: 12 };
  const extra = [...hzLogged(logged, '2026-11-07'), ...Array.from({ length: 12 }, (_, i) => ({ Date: '2026-11-07', Exercise_ID: 'EX_cable_fly', Session_Type: 'Upper', Role: 'work', Set_No: i + 1 })), ...Array.from({ length: 12 }, (_, i) => ({ Date: '2026-11-07', Exercise_ID: 'EX_triceps_pushdown', Session_Type: 'Upper', Role: 'work', Set_No: i + 1 }))];
  const r = PlanCore.planDay(input({ date: '2026-11-12', gymId: 'GYM_elz', sessionType: undefined, templates: [], exercises: anchorExercises, weekRows: extra, weekPlan, unitGroups: UNIT_GROUPS }), params);
  assert.ok(r.plan, String(r.err));
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'gaps_none'), JSON.stringify(r.warnings));
});
test('D208 review: the plan carries the Session_Type enum of its unit (plan.unitType) for the runner', () => {
  const r = PlanCore.planDay(input({ date: '2026-11-07', gymId: 'GYM_elz', sessionType: 'FB Push A', templates: [], exercises: anchorExercises, unitGroups: UNIT_GROUPS }), params);
  assert.ok(r.plan, String(r.err));
  assert.strictEqual(r.plan.unitType, 'FBPush');
  assert.strictEqual(PlanCore.planDay(input({}), params).plan.unitType, 'LegsA'); // template "Lower A" -> legs unit
});
test('D208 review: the Gaps test is not vacuous (the Gaps day trains at least one open group)', () => {
  const weekPlan = [{ date: '2026-11-12', type: 'Gaps', gymId: 'GYM_elz', minutes: 60 }];
  const logged = { Quads: 12, Hamstrings: 12, Glutes: 12, Calves: 8, 'Side Delts': 12, Back: 6, 'Rear Delts': 12, Biceps: 12 };
  const r = PlanCore.planDay(input({ date: '2026-11-12', gymId: 'GYM_elz', sessionType: undefined, templates: [], exercises: anchorExercises, weekRows: hzLogged(logged, '2026-11-07'), weekPlan, unitGroups: UNIT_GROUPS }), params);
  assert.ok(flat(r.plan).some((f) => direct(f.exerciseId).split('|').includes('Back')), 'Back trained: ' + flat(r.plan).map((f) => f.exerciseId));
});

// ---- D209: frozen week plan - planDay reuses input.frozenWeek instead of recomputing the week ----
test('frozen week: planDay uses the stored week plan; a later logged session does not change the targets (a fresh plan would)', () => {
  const frozen = PlanCore.planWeek(hzIn({}), params);
  assert.ok(frozen.ok);
  const more = hzLogged({ ...HZ_LOGGED, 'Side Delts': 12 }); // gap closed: a fresh week plan gives Side Delts no sets, the live caps (corridor max 16) stay out of play
  const fresh = PlanCore.planDay(hzIn({ weekRows: more }), params);
  const reused = PlanCore.planDay(hzIn({ weekRows: more, frozenWeek: frozen }), params);
  const original = PlanCore.planDay(hzIn({}), params);
  const sets = (/** @type {any} */ r) => JSON.stringify(r.plan.exercises.map((/** @type {any} */ e) => [e.exerciseId, e.sets && e.sets.length]));
  assert.strictEqual(reused.source, 'weekplan');
  assert.notStrictEqual(sets(fresh), sets(original), 'fixture: the extra logged volume must change a fresh plan');
  assert.strictEqual(sets(reused), sets(original), 'frozen targets win over the changed week volume');
  assert.ok(reused.plan.exercises.some((/** @type {any} */ e) => e.exerciseId === 'EX_lateral_raise_db'), 'Side Delts session part kept from the frozen plan');
});

test('frozen week: an unusable frozenWeek (ok:false) is ignored, planDay recomputes as before', () => {
  const r = PlanCore.planDay(hzIn({ frozenWeek: { ok: false } }), params);
  assert.strictEqual(sets0(r), sets0(PlanCore.planDay(hzIn({}), params)));
  /** @param {any} x */ function sets0(x) { return JSON.stringify(x.plan.exercises.map((/** @type {any} */ e) => [e.exerciseId, e.sets && e.sets.length])); }
});

test('D215 CL-07: an active skip_pattern exclude preference hides that exercise from the template; an inactive or plain one does not', () => {
  const skipPref = (/** @type {any} */ over) => Object.assign({ Rule_ID: 'RUL_sk', Priority: 'soft', Scope_Type: 'exercise', Scope_Value: 'EX_hip_thrust', Rule_Type: 'exclude', Rule_Json: '{"skip_pattern":true}', Text_DE: 'x', Active: 'TRUE' }, over);
  const ids = (/** @type {any[]} */ extra) => flat(PlanCore.planDay(input({ prefs: [...prefs, ...extra] }), params).plan).map((f) => f.exerciseId);
  assert.ok(ids([]).includes('EX_hip_thrust'), 'baseline has the exercise');
  assert.ok(!ids([skipPref({})]).includes('EX_hip_thrust'), 'accepted skip_pattern removes it');
  assert.ok(ids([skipPref({ Active: 'FALSE' })]).includes('EX_hip_thrust'), 'deactivated rule restores it');
  assert.ok(ids([skipPref({ Rule_Json: '' })]).includes('EX_hip_thrust'), 'a plain exclude without skip_pattern is untouched here');
});

// ---- D217: session-RPE week-volume modifier (learning audit gap #2); off unless input.rpeSessions + all learning.rpe_mod.* params ----
/** @type {Record<string, any>} */
const rpeParams = { ...params, 'learning.rpe_mod.sets': 1, 'learning.rpe_mod.weeks': 3, 'learning.rpe_mod.threshold': 9, 'learning.rpe_mod.min_sessions': 2 };
const rpeRules = { weekOf: require('../rules/volumeWeek.js').weekOf };
const rpeSess = (/** @type {string[]} */ dates, rpe = 9.5) => dates.map((d) => ({ Date: d, Status: 'finished', Session_RPE: rpe }));
// the three Fri-Thu weeks before the week of 2026-11-10 (starts 2026-11-06): 10-16 Oct is wrong, so derive from weekOf
const rpeWeekStart = rpeRules.weekOf('2026-11-10');
const rpeBack = (/** @type {number} */ k) => new Date(Date.parse(rpeWeekStart + 'T00:00:00Z') - 7 * k * 86400000 + 86400000).toISOString().slice(0, 10);
const rpeHigh = [1, 2, 3].flatMap((k) => rpeSess([rpeBack(k), new Date(Date.parse(rpeBack(k)) + 86400000).toISOString().slice(0, 10)]));
const rpeWeekPlan = [{ date: '2026-11-10', type: 'Push' }, { date: '2026-11-11', type: 'LegsA' }, { date: '2026-11-12', type: 'LegsA' }];
/** @param {Record<string, any>} over @param {Record<string, any>} [pr] */
const rpeWeek = (over, pr = rpeParams) => PlanCore.planWeek({ ...input({ date: '2026-11-10', gymId: 'GYM_elz', templates: D179_TEMPLATES, weekRows: d179WeekRows }), weekPlan: rpeWeekPlan, ...over }, pr);

test('D217 rpeVolMod: 3 high-RPE weeks -> modifier; one low week, too few sessions, unfinished, missing/invalid params -> 0', () => {
  assert.strictEqual(PlanCore.rpeVolMod(rpeHigh, rpeWeekStart, rpeParams, rpeRules), 1);
  assert.strictEqual(PlanCore.rpeVolMod(rpeHigh.map((r, i) => (i === 2 || i === 3 ? { ...r, Session_RPE: 7 } : r)), rpeWeekStart, rpeParams, rpeRules), 0, 'week 2 mean below threshold');
  assert.strictEqual(PlanCore.rpeVolMod(rpeHigh.slice(1), rpeWeekStart, rpeParams, rpeRules), 0, 'a week with fewer than min_sessions');
  assert.strictEqual(PlanCore.rpeVolMod(rpeHigh.map((r) => ({ ...r, Status: 'open' })), rpeWeekStart, rpeParams, rpeRules), 0);
  assert.strictEqual(PlanCore.rpeVolMod(rpeHigh.map((r) => ({ ...r, Session_RPE: '' })), rpeWeekStart, rpeParams, rpeRules), 0);
  for (const k of Object.keys(rpeParams).filter((x) => x.startsWith('learning.rpe_mod.'))) {
    const pr = { ...rpeParams }; delete pr[k];
    assert.strictEqual(PlanCore.rpeVolMod(rpeHigh, rpeWeekStart, pr, rpeRules), 0, 'missing ' + k);
  }
  assert.strictEqual(PlanCore.rpeVolMod(rpeHigh, rpeWeekStart, { ...rpeParams, 'learning.rpe_mod.sets': 5 }, rpeRules), 0, 'sets out of range');
  assert.strictEqual(PlanCore.rpeVolMod('x', rpeWeekStart, rpeParams, rpeRules), 0);
  assert.strictEqual(PlanCore.rpeVolMod(rpeHigh, 'bad', rpeParams, rpeRules), 0);
});

test('D217 planWeek: no change when off (no rpeSessions / params absent / low RPE) - byte-identical to the baseline', () => {
  const base = JSON.stringify(rpeWeek({}, params));
  assert.strictEqual(JSON.stringify(rpeWeek({ rpeSessions: rpeHigh }, params)), base, 'RuleParams absent');
  assert.strictEqual(JSON.stringify(rpeWeek({}, rpeParams)), base, 'no rpeSessions (mode not active)');
  assert.strictEqual(JSON.stringify(rpeWeek({ rpeSessions: [] }, rpeParams)), base, 'empty history');
  assert.strictEqual(JSON.stringify(rpeWeek({ rpeSessions: rpeHigh.map((r) => ({ ...r, Session_RPE: 7 })) }, rpeParams)), base, 'low RPE');
});

test('D217 planWeek: high RPE lowers the weekly goal by 1 set, never below corridor.ok.min, with a warning', () => {
  const base = /** @type {any} */ (rpeWeek({}, params)), mod = /** @type {any} */ (rpeWeek({ rpeSessions: rpeHigh }));
  assert.ok(mod.ok && base.ok);
  assert.ok(Math.abs(base.weekAfter.Quads - 12) < 1e-9 && Math.abs(mod.weekAfter.Quads - 11) < 1e-9, 'Quads ' + base.weekAfter.Quads + ' -> ' + mod.weekAfter.Quads);
  assert.ok(mod.warnings.some((/** @type {any} */ w) => w.code === 'rpe_vol_mod'));
  const big = /** @type {any} */ (rpeWeek({ rpeSessions: rpeHigh }, { ...rpeParams, 'learning.rpe_mod.sets': 2, 'corridor.ok.min': 11 }));
  assert.ok(big.weekAfter.Quads >= 11 - 1e-9, 'floored at corridor.ok.min: ' + big.weekAfter.Quads);
  const noFloor = /** @type {any} */ (rpeWeek({ rpeSessions: rpeHigh }, (() => { const p = { ...rpeParams }; delete p['corridor.ok.min']; return p; })()));
  assert.ok(Math.abs(noFloor.weekAfter.Quads - 12) < 1e-9, 'no corridor.ok.min -> no modifier');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
