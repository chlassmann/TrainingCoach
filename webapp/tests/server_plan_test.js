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
  return lines.map(([id, sets, group, structure], i) => ({ Plan_Item_ID: type + gym + i, Horizon_ID: 'H1', Plan_Kind: 'horizon', Date: date || '2026-11-06', Session_Type: type, Gym_ID: gym, Pos: i + 1,
    Exercise_ID: id, Superset_Group: group || '', Sets: sets, Rep_Min: 8, Rep_Max: 12, Structure: structure || 'straight', Target_RIR: '1-2', Rest_s: 120, Notes: '' }));
}

const lowerA = tpl('Lower A', 'GYM_sheraton', [
  ['EX_back_squat', 3, '', 'topset_backoff'], ['EX_barbell_rdl', 3], ['EX_lying_leg_curl', 3], ['EX_hip_thrust', 3], ['EX_leg_press', 3], ['EX_calf_raise', 3, 'A'], ['EX_lateral_raise_db', 3, 'A'],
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
  assert.strictEqual(none.ok, false, 'no Upper template: fails loudly');
  assert.ok(none.err && /upper/i.test(none.err));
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
  assert.deepStrictEqual(lat.sets.map((/** @type {any} */ s) => s.role), ['top', 'backoff', 'backoff']);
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

test('rotation complete with open muscle gaps: the gap-closing unit is picked, not blindly the first of the rotation', () => {
  const allTypes = ['Pull', 'Push', 'Legs A', 'Upper', 'Full Body'];
  // whole rotation logged this week, but only Back is covered (12 sets) -> legs etc. are open gaps; Lower A covers the most of them
  const weekRows = Array.from({ length: 12 }, (_, i) => ({ Date: '2026-11-0' + (6 + (i % 4)), Exercise_ID: 'EX_lat_pulldown', Session_Type: allTypes[i % 5], Role: 'work' }));
  const allTemplates = [...templates, ...tpl('Push', 'GYM_elz', [['EX_bench_press', 3], ['EX_cable_fly', 3]])];
  const r = PlanCore.planDay(input({ gymId: 'GYM_elz', sessionType: undefined, templates: allTemplates, weekRows }), params);
  assert.strictEqual(r.plan.sessionType, 'Lower A', 'Lower A closes the most open gaps; Pull (blind restart) would not; warnings: ' + JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((w) => w.code === 'rotation_complete' && /Lücken/.test(w.msg) && /Quads/.test(w.msg)), 'warning names the gaps: ' + JSON.stringify(r.warnings));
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
  assert.strictEqual(r.weekAfter.Back, 1 + 3 + 3 + 0); // logged 1 + lat 3 + row 3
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

test('missing template fails loudly', () => {
  const r = PlanCore.planDay(input({ sessionType: 'Upper' }), params);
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

test('Sheraton on REAL importer output: both templates have no unavailable line and no Nordic/Slider swap (catalogue typing, GymEquipment rows)', () => {
  /** @type {Record<string, number>} */ const p = {};
  outRows('RuleParams').forEach((r) => { p[r.Param_ID] = Number(r.Value); });
  const base = { gymId: 'GYM_sheraton', timeBudgetMin: 240, templates: outRows('PlanSessions'), exercises: outRows('Exercises'), exerciseMuscle: outRows('ExerciseMuscle'),
    gymEquipment: outRows('GymEquipment'), gyms: outRows('Gyms'), prefs: outRows('Preferences'), weekRows: [], accepted: [], coreGroups: CORE, lowerMuscles: LOWER_SHEET };
  for (const [sessionType, date] of [['LegsA', '2026-11-10'], ['Other', '2026-11-11']]) {
    const r = PlanCore.planDay({ ...base, date, sessionType }, p);
    assert.ok(r.ok, sessionType + ': ' + (r.err || ''));
    /** @type {string[]} */ const bad = [];
    for (const e of r.plan.exercises) {
      if (e.unavailable) bad.push(e.exerciseId + ' (' + (e.why || e.unavailableWhy || '') + ')');
      for (const part of e.parts || []) if (part.unavailable) bad.push(part.exerciseId);
    }
    assert.deepStrictEqual(bad, [], sessionType + ' unavailable on real data');
    assert.ok(!/nordic|hamstring_slider/i.test(JSON.stringify(r.proposals)), sessionType + ' proposes Nordic/Slider, which do not work at the Sheraton (user 10.11.2026)');
  }
});

test('Sheraton FullBody day falls back to a foreign gym template (warning, availability-checked, no Nordic/Slider); Other never borrows a foreign gym table', () => {
  /** @type {Record<string, number>} */ const p = {};
  outRows('RuleParams').forEach((r) => { p[r.Param_ID] = Number(r.Value); });
  const base = { timeBudgetMin: 240, templates: outRows('PlanSessions'), exercises: outRows('Exercises'), exerciseMuscle: outRows('ExerciseMuscle'),
    gymEquipment: outRows('GymEquipment'), gyms: outRows('Gyms'), prefs: outRows('Preferences'), weekRows: [], accepted: [], coreGroups: CORE, lowerMuscles: LOWER_SHEET };
  const r = PlanCore.planDay({ ...base, gymId: 'GYM_sheraton', date: '2026-11-18', sessionType: 'FullBody' }, p);
  assert.ok(r.ok, r.err || '');
  assert.ok(r.warnings.some((w) => w.code === 'template_other_gym'), 'fallback must be announced');
  assert.ok(!/nordic|hamstring_slider/i.test(JSON.stringify(r.proposals)), 'proposes Nordic/Slider');
  for (const e of r.plan.exercises) if (!e.unavailable) assert.ok(!/barbell|hip_thrust/i.test(e.exerciseId), 'unflagged barbell/hip thrust line ' + e.exerciseId);
  const o = PlanCore.planDay({ ...base, gymId: 'GYM_elz', date: '2026-11-18', sessionType: 'Other' }, p);
  assert.ok(!o.ok, 'Other at Elz must not inherit the Sheraton Teil 2 table');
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

test('formCatalog templates: gym table first, unavailable lines dropped, reps = Rep_Min, generic key only when a generic table exists', () => {
  const t = [...tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_seated_row', 2]]), ...tpl('Pull', '', [['EX_biceps_curl', 4]]), ...tpl('Pull', 'GYM_sheraton', [['EX_lat_pulldown', 3], ['EX_hip_thrust', 3]])];
  const c = FormCore.formCatalog(formIn({ templates: t }));
  assert.deepStrictEqual(c.templates['pull|GYM_elz'].map((l) => [l.exerciseId, l.sets, l.reps]), [['EX_lat_pulldown', 3, 8], ['EX_seated_row', 2, 8]]);
  assert.deepStrictEqual(c.templates['pull|GYM_sheraton'].map((l) => l.exerciseId), ['EX_lat_pulldown'], 'Hip Thrust is not at the Sheraton');
  assert.deepStrictEqual(c.templates['pull|'].map((l) => l.exerciseId), ['EX_biceps_curl']);
  const none = FormCore.formCatalog(formIn({ templates: elzPull }));
  assert.ok(!('pull|' in none.templates), 'no generic table -> no generic key');
  assert.ok(none.templates['pull|GYM_sheraton'].length > 0, 'a gym without its own table borrows another gym table (availability filtered), like planDay');
});

test('formCatalog: repeated exercise in one template is merged (sets summed)', () => {
  const c = FormCore.formCatalog(formIn({ templates: tpl('Pull', 'GYM_elz', [['EX_lat_pulldown', 3], ['EX_lat_pulldown', 2]]) }));
  assert.deepStrictEqual(c.templates['pull|GYM_elz'].map((l) => [l.exerciseId, l.sets]), [['EX_lat_pulldown', 5]]);
});

test('formCatalog on the real seeds: Present=no hides, unknown stays, every template line is a catalogue exercise, types come from PlanSessions', () => {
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
  const c = vm.createContext(Object.assign({ guard: (/** @type {any} */ fn) => { const r = fn(); return r.err ? { ok: false, err: r.err } : { ok: true, data: r.data }; }, MIN_CLIENT_SCHEMA_V: 1, PlanCore: pc,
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

// ---- Horizon: plans are built from weekly targets, templates are only the exercise pool (D103) ----
const elzLegs = tpl('LegsA', 'GYM_elz', [['EX_back_squat', 3, '', 'topset_backoff'], ['EX_barbell_rdl', 3], ['EX_lying_leg_curl', 3], ['EX_hip_thrust', 3], ['EX_calf_raise', 3], ['EX_lateral_raise_db', 3]], '2026-11-06');
const oldLegs = tpl('LegsA', 'GYM_elz', [['EX_back_squat', 3, '', 'topset_backoff'], ['EX_barbell_rdl', 3], ['EX_cable_leg_curl', 3], ['EX_hip_thrust', 3], ['EX_calf_raise', 3], ['EX_lateral_raise_cable', 3]], '2026-10-30');
const hzTemplates = [...elzLegs, ...oldLegs];
/** @param {Record<string, number>} t @param {string} [week] @param {string} [type] */
const hz = (t, week = '2026-11-06', type = 'LegsA') => Object.keys(t).map((m) => ({ Week_Start: week, Session_Type: type, Muscle: m, Target_Sets: t[m], Notes: '' }));
const anchorEx = exercises.map((e) => ({ ...e, Is_Anchor: e.Exercise_ID === 'EX_back_squat' || e.Exercise_ID === 'EX_barbell_rdl' }));
// D175/D176: the default horizon plans the whole week (LegsA today + Pull + FullBody), so every core group is covered by the
// week's plan and the LegsA session under test is NOT the last of the week and needs no gap fill
const hzIn = (/** @type {Record<string, any>} */ over) => input({ date: '2026-11-08', gymId: 'GYM_elz', sessionType: 'LegsA', templates: hzTemplates, exercises: anchorEx,
  horizon: [...hz({ Quads: 5, Hamstrings: 4, Calves: 2, 'Side Delts': 2 }), ...hz({ Back: 12 }, '2026-11-06', 'Pull'),
    ...hz({ Chest: 12, Biceps: 12, Triceps: 12, 'Rear Delts': 12, Glutes: 12, Quads: 7, Hamstrings: 8, Calves: 6, 'Side Delts': 10 }, '2026-11-06', 'FullBody')], ...over });
const vol = (/** @type {any} */ r) => r.weekAfter;

test('horizon: sets follow the weekly targets (raised and lowered), source is horizon', () => {
  const r = PlanCore.planDay(hzIn({}), params);
  assert.strictEqual(r.source, 'horizon'); assert.ok(r.plan, String(r.err));
  const v = vol(r);
  assert.ok(v.Quads >= 4 && v.Quads <= 6, 'Quads ' + v.Quads); // template 3 -> raised
  assert.ok(v.Hamstrings >= 3 && v.Hamstrings <= 5, 'Hamstrings ' + v.Hamstrings); // template 6 -> lowered
  assert.ok(v.Calves >= 1 && v.Calves <= 3, 'Calves ' + v.Calves);
  assert.ok(v['Side Delts'] >= 1 && v['Side Delts'] <= 3, 'Side Delts ' + v['Side Delts']);
});

test('horizon: never exceeds the week corridor (logged week + planned + the other sessions\' targets)', () => {
  const weekRows = Array.from({ length: 14 }, (_, i) => ({ Date: '2026-11-06', Exercise_ID: 'EX_leg_press', Session_Type: 'Pull', Role: 'work', Set_No: i }));
  const r = PlanCore.planDay(hzIn({ weekRows, horizon: [...hz({ Quads: 10 }), ...hz({ Quads: 3 }, '2026-11-06', 'Upper')] }), params);
  assert.ok(vol(r).Quads <= 16 + 1e-9, 'Quads ' + vol(r).Quads); // 14 logged + 3 reserved for Upper: nothing left, the top-set floor of 2 may sit at the line
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'horizon_clamped'));
});

test('horizon: calves stay under the weekly cap 8 even if the target asks for more', () => {
  const r = PlanCore.planDay(hzIn({ horizon: hz({ Calves: 20 }) }), params);
  assert.ok(vol(r).Calves <= 8, 'Calves ' + vol(r).Calves);
});

test('horizon: a group target is never above the session cap 11', () => {
  const r = PlanCore.planDay(hzIn({ horizon: hz({ Hamstrings: 15 }) }), params);
  assert.ok(vol(r).Hamstrings <= 11 + 1e-9, 'Hamstrings ' + vol(r).Hamstrings);
});

test('horizon: same input, same plan (bootstrap, preload and re-plan must agree)', () => {
  assert.strictEqual(JSON.stringify(PlanCore.planDay(hzIn({}), params)), JSON.stringify(PlanCore.planDay(hzIn({}), params)));
});

test('horizon: variety changes at most one accessory per session and week to week, never the anchors', () => {
  let changed = 0;
  for (let w = 0; w < 10; w++) {
    const week = new Date(Date.UTC(2026, 10, 6) + w * 7 * 864e5).toISOString().slice(0, 10);
    const date = new Date(Date.UTC(2026, 10, 8) + w * 7 * 864e5).toISOString().slice(0, 10);
    // D175/D176: Pull + FullBody of the same week are planned too and cover the rest, so the LegsA session under test is not last and needs no gap fill
    const r = PlanCore.planDay(hzIn({ date, horizon: [...hz({ Quads: 3, Hamstrings: 6, Glutes: 6, Calves: 3, 'Side Delts': 3 }, week), ...hz({ Back: 12 }, week, 'Pull'),
      ...hz({ Chest: 12, Biceps: 12, Triceps: 12, 'Rear Delts': 12, Quads: 9, Hamstrings: 6, Glutes: 6, Calves: 5, 'Side Delts': 9 }, week, 'FullBody')] }), params);
    assert.strictEqual(r.source, 'horizon');
    const ids = flat(r.plan).map((x) => x.exerciseId);
    assert.ok(ids.includes('EX_back_squat') && ids.includes('EX_barbell_rdl'), 'anchors stay: ' + ids);
    const base = ['EX_back_squat', 'EX_barbell_rdl', 'EX_lying_leg_curl', 'EX_hip_thrust', 'EX_calf_raise', 'EX_lateral_raise_db'];
    const diff = ids.filter((i) => !base.includes(i));
    assert.ok(diff.length <= 1, 'at most one varied accessory: ' + diff);
    if (diff.length) changed++;
  }
  assert.ok(changed >= 1 && changed < 10, 'varies sometimes, not always: ' + changed);
});

test('horizon: only available exercises are added', () => {
  const r = PlanCore.planDay(input({ date: '2026-11-08', gymId: 'GYM_sheraton', sessionType: 'Lower A', templates: [...lowerA, ...oldLegs], horizon: hz({ Hamstrings: 9 }, '2026-11-06', 'Lower A') }), params);
  const base = new Set(lowerA.map((l) => l.Exercise_ID));
  flat(r.plan).filter((x) => !base.has(x.exerciseId)).forEach((x) => assert.ok(availableAt(x.exerciseId, 'GYM_sheraton'), x.exerciseId + ' is not available'));
});

test('horizon: no row for the week/session falls back to the template with a warning', () => {
  const r = PlanCore.planDay(hzIn({ horizon: hz({ Quads: 9 }, '2026-10-30') }), params);
  assert.strictEqual(r.source, 'template');
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'no_horizon'));
  const none = PlanCore.planDay(hzIn({ horizon: undefined }), params);
  assert.strictEqual(none.source, 'template'); assert.ok(none.plan);
});

test('horizon: Week_Start as German text date or Date object still matches the week (no silent drop)', () => {
  const de = PlanCore.planDay(hzIn({ horizon: hz({ Quads: 9 }, '06.11.2026') }), params);
  assert.strictEqual(de.source, 'horizon');
  assert.ok(!de.warnings.some((/** @type {any} */ w) => w.code === 'no_horizon'), 'German dd.mm.yyyy Week_Start must match');
  const dt = PlanCore.planDay(hzIn({ horizon: hz({ Quads: 9 }, /** @type {any} */ (new Date('2026-11-06T00:00:00Z'))) }), params);
  assert.strictEqual(dt.source, 'horizon');
  assert.ok(!dt.warnings.some((/** @type {any} */ w) => w.code === 'no_horizon'), 'Date-object Week_Start must match');
});

test('horizon: an unknown muscle name is reported, not counted as zero', () => {
  const r = PlanCore.planDay(hzIn({ horizon: hz({ Quads: 5, Quadzeps: 4 }) }), params);
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'horizon_unknown_muscle' && /Quadzeps/.test(w.msg)));
});

test('horizon: fractional counting equals the real volume rule (volumeWeek) on the generated plan', () => {
  const rules = { volumeWeek: require('../rules/volumeWeek').volumeWeek };
  const r = PlanCore.planDay(hzIn({ horizon: hz({ Quads: 5, Hamstrings: 4, Glutes: 6, Calves: 3 }) }), params);
  const rows = flat(r.plan).flatMap((x) => Array.from({ length: x.sets }, (_, i) => ({ Date: '2026-11-08', Exercise_ID: x.exerciseId, Role: 'work', Set_No: i + 1, Status: 'done', RIR: 1, Hard_Set: true })));
  const em = Object.fromEntries(exercises.map((e) => [e.Exercise_ID, { direct: exerciseMuscle.filter((m) => m.Exercise_ID === e.Exercise_ID && m.Role === 'direct').map((m) => m.Muscle), indirect: exerciseMuscle.filter((m) => m.Exercise_ID === e.Exercise_ID && m.Role === 'indirect').map((m) => m.Muscle), Mapping_Status: 'mapped', Equipment_Type: e.Equipment_Type, Category: 'strength' }]));
  const real = rules.volumeWeek({ rows, aliasMap: {}, exerciseMap: em, weekStart: '2026-11-06' }, { ...params, core_groups: CORE }).byGroup;
  for (const g of ['Quads', 'Hamstrings', 'Glutes', 'Calves']) assert.ok(Math.abs((real[g] || 0) - (r.weekAfter[g] || 0)) < 1e-9, g + ' ' + real[g] + ' vs ' + r.weekAfter[g]);
});

test('overview: a real planDay result with a superset is listed by planListHtml with every part name (user report: supersets looked empty)', () => {
  const r = PlanCore.planDay(hzIn({ sessionType: 'Upper', horizon: undefined }), params);
  const plan = r.plan || PlanCore.planDay(hzIn({}), params).plan;
  const ss = plan.exercises.filter((/** @type {any} */ e) => e.kind === 'superset');
  const src = ss.length ? plan : PlanCore.planDay(input({ date: '2026-11-08', gymId: 'GYM_sheraton', sessionType: 'Lower A', templates: lowerA }), params).plan;
  const group = src.exercises.filter((/** @type {any} */ e) => e.kind === 'superset');
  assert.ok(group.length, 'fixture must contain a superset');
  const html = require('../client/runner.js').logic.planListHtml(src.exercises);
  group.forEach((/** @type {any} */ e) => e.parts.forEach((/** @type {any} */ p) => assert.ok(html.includes(p.name), 'part missing in overview: ' + p.name)));
});
test('REAL seed: every session type of the seeded weeks plans from HorizonTargets (no unknown muscle, no bad target), week totals inside the corridor', () => {
  /** @type {Record<string, number>} */ const p = {};
  outRows('RuleParams').forEach((r) => { p[r.Param_ID] = Number(r.Value); });
  const hzRows = outRows('HorizonTargets'); assert.ok(hzRows.length > 0, 'seed has rows');
  const gyms = outRows('Gyms').map((g) => g.Gym_ID);
  const base = { timeBudgetMin: 240, templates: outRows('PlanSessions'), exercises: outRows('Exercises'), exerciseMuscle: outRows('ExerciseMuscle'), gymEquipment: outRows('GymEquipment'),
    gyms: outRows('Gyms'), prefs: outRows('Preferences'), weekRows: [], accepted: [], coreGroups: CORE, horizon: hzRows, lowerMuscles: LOWER_SHEET };
  const weeks = [...new Set(hzRows.map((r) => r.Week_Start))];
  for (const wk of weeks) {
    /** @type {Record<string, number>} */ const tot = {};
    hzRows.filter((r) => r.Week_Start === wk).forEach((r) => { tot[r.Muscle] = (tot[r.Muscle] || 0) + Number(r.Target_Sets); });
    Object.keys(tot).forEach((m) => assert.ok(tot[m] <= (m === 'Calves' ? 8 : 16), wk + ' ' + m + ' ' + tot[m] + ' above the corridor/cap'));
    for (const type of [...new Set(hzRows.filter((r) => r.Week_Start === wk).map((r) => r.Session_Type))]) {
      const date = new Date(Date.parse(wk + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
      const r = PlanCore.planDay({ ...base, gymId: gyms.includes('GYM_elz') ? 'GYM_elz' : gyms[0], date, sessionType: type }, p);
      assert.ok(r.ok, wk + ' ' + type + ': ' + (r.err || ''));
      assert.strictEqual(r.source, 'horizon', wk + ' ' + type);
      assert.deepStrictEqual(r.warnings.filter((/** @type {any} */ w) => /^horizon_(unknown_muscle|bad_target)$/.test(w.code)), [], wk + ' ' + type);
    }
  }
});
test('horizon: rows without any usable target count as no horizon (source template + warning)', () => {
  const r = PlanCore.planDay(hzIn({ horizon: hz({ Quadzeps: 4 }) }), params);
  assert.strictEqual(r.source, 'template'); assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'no_horizon'));
});
test('horizon: a mistyped huge target in a later session does not starve this session (reserve is capped)', () => {
  const r = PlanCore.planDay(hzIn({ horizon: [...hz({ Quads: 5 }), ...hz({ Quads: 30 }, '2026-11-06', 'Upper')] }), params);
  assert.ok(vol(r).Quads >= 3, 'Quads ' + vol(r).Quads);
});
test('horizon: the varied accessory does not change when another session was logged in between (re-plan agrees)', () => {
  const a = PlanCore.planDay(hzIn({}), params);
  const weekRows = [{ Date: '2026-11-07', Exercise_ID: 'EX_leg_press', Session_Type: 'Upper', Role: 'work', Set_No: 1 }]; // not a planned type of the week: must not turn today into the last session (D175)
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
  assert.deepStrictEqual(lat.repRange, { min: 4, max: 6 });
  assert.deepStrictEqual(lat.backoffRepRange, { min: 8, max: 10 });
  assert.deepStrictEqual(lat.sets.map((/** @type {any} */ s) => s.reps), [4, 8, 8], 'top at the bottom of 4-6, back-offs at the bottom of 8-10');
});
// ---- A6: pattern attributes for validatePlan's soft warnings (real seed) ----
test('A6/D115 real seed: Exercises carry Movement_Pattern, both exercise maps pass it on, validatePlan stops warning', () => {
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
    const r = PlanCore.planDay(input({ date, gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: exs, exerciseMuscle: exm, timeBudgetMin: 90, horizon: hz({ Back: 6, Biceps: 3 }, date, 'Pull') }), params);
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
    const r = PlanCore.planDay(input({ date, gymId: 'GYM_elz', sessionType: 'Pull', templates: t, exercises: exs, exerciseMuscle: exm, timeBudgetMin: 90, horizon: hz({ Back: 6, Biceps: 6 }, date, 'Pull') }), params);
    if (flat(r.plan).some((x) => x.exerciseId === alt)) swapped++;
  }
  assert.ok(swapped > 0, 'a tag-only pattern must not restrict the variant pool');
});
console.log('all server_plan tests passed');

// ---- D175: the LAST planned session of the week closes the open muscle gaps (no hard-wired split) ----
const D175_TEMPLATES = [...templates, ...tpl('Push', 'GYM_elz', [['EX_bench_press', 3], ['EX_cable_fly', 3]])];
const d175WeekRows = Array.from({ length: 12 }, (_, i) => ({ Date: '2026-11-07', Exercise_ID: 'EX_lat_pulldown', Session_Type: 'Pull', Role: 'work', Set_No: i })); // Back covered, everything else open

test('D175 last session, no type given: the gap-covering unit is picked over the blind rotation order', () => {
  // week plans Pull (logged) + LegsA (today) -> today is the last session; only Back is covered -> LegsA closes the gaps, not Push (blind rotation)
  const horizon = [...hz({ Back: 12 }, '2026-11-06', 'Pull'), ...hz({ Quads: 12 }, '2026-11-06', 'LegsA')];
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: undefined, templates: D175_TEMPLATES, weekRows: d175WeekRows, horizon }), params);
  assert.strictEqual(r.plan.sessionType, 'Lower A', 'gap-closing unit wins; warnings: ' + JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((w) => w.code === 'week_gap_close' && /Quads/.test(w.msg)), 'warning names the gaps: ' + JSON.stringify(r.warnings));
});

test('D175 not the last session: rotation order is unchanged and no week_gap_close fires', () => {
  const horizon = [...hz({ Back: 12 }, '2026-11-06', 'Pull'), ...hz({ Quads: 12 }, '2026-11-06', 'LegsA'), ...hz({ Chest: 12 }, '2026-11-06', 'Push')]; // LegsA + Push still open
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: undefined, templates: D175_TEMPLATES, weekRows: d175WeekRows, horizon }), params);
  assert.strictEqual(r.plan.sessionType, 'Push', 'rotation-next (Push), not the gap-closing Lower A');
  assert.ok(!r.warnings.some((w) => w.code === 'week_gap_close'), JSON.stringify(r.warnings));
});

test('D175 fixed type on the last session: a session-switch proposal is offered and applied when accepted', () => {
  const horizon = hz({ Back: 12 }, '2026-11-06', 'Pull'); // Pull planned + logged -> remaining 0 -> last session
  const base = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'Pull', templates: D175_TEMPLATES, weekRows: d175WeekRows, horizon }), params);
  const sp = base.proposals.find((p) => p.kind === 'session');
  assert.ok(sp && sp.id === 'session:legsa' && sp.applied === false, 'session proposal offered, not applied: ' + JSON.stringify(base.proposals));
  assert.strictEqual(base.plan.sessionType, 'Pull', 'base plan keeps the fixed type');
  const acc = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'Pull', templates: D175_TEMPLATES, weekRows: d175WeekRows, horizon, accepted: ['session:legsa'] }), params);
  assert.strictEqual(acc.plan.sessionType, 'Lower A', 'accepted switch changes the unit');
  assert.ok(acc.proposals.find((p) => p.kind === 'session').applied, 'proposal marked applied');
  assert.ok(acc.warnings.some((w) => w.code === 'week_gap_close'), JSON.stringify(acc.warnings));
});

test('D175 last session without horizon rows: the plan itself is extended to the open week gaps (source gapfill)', () => {
  // no horizon -> full rotation planned; pull/push/upper/fullbody logged -> the fixed Pull... use LegsA as today's last session
  const weekRows = [...d175WeekRows, ...['Push', 'Upper', 'FullBody'].flatMap((t) => Array.from({ length: 4 }, (_, i) => ({ Date: '2026-11-08', Exercise_ID: 'EX_bench_press', Session_Type: t, Role: 'work', Set_No: i })))];
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D175_TEMPLATES, weekRows, horizon: undefined }), params);
  assert.strictEqual(r.source, 'gapfill', 'synthesized targets from the gaps; warnings: ' + JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((w) => w.code === 'week_gap_fill' && /Quads/.test(w.msg)), JSON.stringify(r.warnings));
  const squat = flat(r.plan).find((x) => x.exerciseId === 'EX_back_squat');
  assert.ok(squat && squat.sets > 3, 'open gap grows the plan beyond the template (squat ' + (squat && squat.sets) + ' sets)');
  assert.ok(r.warnings.some((w) => w.code === 'horizon_unfillable'), 'muscles the session pool cannot cover are reported, not silently dropped: ' + JSON.stringify(r.warnings));
});

test('D176 gap fill respects the weekly caps (calves cap 8: logged 6, fill may add at most 2, an oversized horizon target is clamped)', () => {
  const weekRows = [...d175WeekRows, ...['Push', 'Upper', 'FullBody'].flatMap((t) => Array.from({ length: 4 }, (_, i) => ({ Date: '2026-11-08', Exercise_ID: 'EX_bench_press', Session_Type: t, Role: 'work', Set_No: i }))),
    ...Array.from({ length: 6 }, (_, i) => ({ Date: '2026-11-09', Exercise_ID: 'EX_calf_raise', Session_Type: 'Pull', Role: 'work', Set_No: i }))];
  const horizon = hz({ Calves: 9 }, '2026-11-06', 'LegsA'); // own target 9 > room (cap 8 - logged 6) -> clamped to 2
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D175_TEMPLATES, weekRows, horizon }), params);
  assert.strictEqual(r.source, 'horizon');
  assert.ok(r.weekAfter.Calves <= 8 + 1e-9, 'Calves ' + r.weekAfter.Calves + ' within the weekly cap 8');
  assert.ok(r.warnings.some((w) => w.code === 'horizon_clamped' && /Calves/.test(w.msg)), 'clamp is reported: ' + JSON.stringify(r.warnings));
});

test('D175 gap fill is deterministic (bootstrap, preload and re-plan agree)', () => {
  const weekRows = [...d175WeekRows, ...['Push', 'Upper', 'FullBody'].flatMap((t) => Array.from({ length: 4 }, (_, i) => ({ Date: '2026-11-08', Exercise_ID: 'EX_bench_press', Session_Type: t, Role: 'work', Set_No: i })))];
  const a = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D175_TEMPLATES, weekRows, horizon: undefined }), params);
  const b = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D175_TEMPLATES, weekRows, horizon: undefined }), params);
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
});
// ---- D176: before EVERY session the outlook plan of the remaining week is checked (input.weekPlan) ----

test('D176 outlook: later planned sessions whose horizon targets cover a gap prevent the fill', () => {
  const weekPlan = [{ date: '2026-11-10', type: 'LegsA' }, { date: '2026-11-11', type: 'LegsA' }, { date: '2026-11-12', type: 'FullBody' }];
  // the two later days reserve 11 + 11 Quads sets (reserve is capped per session at the session cap), so today must not fill Quads
  const horizon = [...hz({ Quads: 11 }, '2026-11-06', 'LegsA'), ...hz({ Quads: 11 }, '2026-11-06', 'FullBody')];
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D175_TEMPLATES, weekRows: [], horizon, weekPlan }), params);
  assert.ok(r.weekAfter.Quads <= 6, 'Quads stays at template level (later days cover it); weekAfter: ' + JSON.stringify(r.weekAfter));
  assert.ok(!r.warnings.some((w) => w.code === 'week_gap_fill' && /Quads/.test(w.msg)), 'no Quads fill: ' + JSON.stringify(r.warnings));
});

test('D176 outlook: a later planned session without horizon rows still counts via its template coverage', () => {
  const withLater = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D175_TEMPLATES, weekRows: [], horizon: undefined,
    weekPlan: [{ date: '2026-11-10', type: 'LegsA' }, { date: '2026-11-12', type: 'LegsA' }] }), params);
  const lastOnly = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: 'LegsA', templates: D175_TEMPLATES, weekRows: [], horizon: undefined,
    weekPlan: [{ date: '2026-11-10', type: 'LegsA' }] }), params);
  assert.ok(withLater.weekAfter.Quads <= 6, 'later LegsA template covers Quads 6 -> today fills only the rest; ' + JSON.stringify(withLater.weekAfter));
  assert.ok(lastOnly.weekAfter.Quads > withLater.weekAfter.Quads, 'without the later day today fills more: ' + JSON.stringify(lastOnly.weekAfter));
  assert.ok(lastOnly.warnings.some((w) => w.code === 'week_gap_fill'), 'last-only fills: ' + JSON.stringify(lastOnly.warnings));
});

test('D176 outlook: no later training day in the outlook -> today IS the last session (gap-closing pick fires)', () => {
  // horizon still plans more types of the week, but the outlook says nothing after today
  const horizon = [...hz({ Quads: 12 }, '2026-11-06', 'LegsA'), ...hz({ Chest: 12 }, '2026-11-06', 'Push')];
  const r = PlanCore.planDay(input({ date: '2026-11-10', gymId: 'GYM_elz', sessionType: undefined, templates: D175_TEMPLATES, weekRows: [], horizon,
    weekPlan: [{ date: '2026-11-10', type: 'LegsA' }] }), params);
  assert.ok(r.warnings.some((w) => w.code === 'week_gap_close'), 'outlook decides last session: ' + JSON.stringify(r.warnings));
  assert.strictEqual(r.plan.sessionType, 'Lower A');
});

test('Api_plan.gs passes the week outlook plan to PlanCore (weekPlan = split days overlaid with OutlookDays)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/Api_plan.gs'), 'utf8');
  assert.ok(/weekPlan: weekPlan/.test(src) && /horizonDays\(/.test(src) && /applyToDays\(/.test(src) && /Api_cycleSplit_\(/.test(src), 'weekPlan built from Cycle.split_json + OutlookDays');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
