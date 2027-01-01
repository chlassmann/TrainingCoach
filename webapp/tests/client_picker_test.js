// @ts-check
'use strict';
/**
 * D86 client tests: TcPicker (filter by session type AND gym, "alle" widening, unknown equipment visible, weekday split, template/last weights),
 * Nachtrag helpers in TcScreens.__test (type chips, date bounds, template prefill, Satz + copy, exerciseId through buildRetroOps), and the
 * flow gym chips from the catalogue. Usage: node tests/client_picker.js
 */
const assert = require('assert');
const P = require('../client/picker.js');
const S = require('../client/screens.js');
const Flow = require('../client/flow.js');

let failed = 0;
/** @type {Array<[string, () => any]>} */ const queue = [];
/** @param {string} name @param {() => any} fn */
function test(name, fn) { queue.push([name, fn]); }

const cat = {
  gyms: [{ gymId: 'GYM_a', name: 'Alpha' }, { gymId: 'GYM_b', name: 'Beta' }],
  sessionTypes: [{ key: 'pull', label: 'Pull' }, { key: 'legsa', label: 'Legs A' }],
  exercises: [
    { exerciseId: 'EX_row', name: 'Rudern', sessionTypes: ['pull'], availableAt: { GYM_a: true, GYM_b: true } },
    { exerciseId: 'EX_lat', name: 'Latzug', sessionTypes: ['pull'], availableAt: { GYM_a: false, GYM_b: true } },
    { exerciseId: 'EX_new', name: 'Neues Gerät', sessionTypes: ['pull'], availableAt: {} },
    { exerciseId: 'EX_sq', name: 'Kniebeuge', sessionTypes: ['legsa'], availableAt: { GYM_a: true, GYM_b: true } },
    { exerciseId: 'EX_x', name: 'Ohne Typ', sessionTypes: [], availableAt: { GYM_a: true } }
  ],
  templates: { 'pull|GYM_a': [{ exerciseId: 'EX_row', name: 'Rudern', sets: 3, reps: 8 }], 'pull|': [{ exerciseId: 'EX_lat', name: 'Latzug', sets: 2, reps: 10 }] }
};
/** @param {any} o */
const ids = (o) => P.filterExercises(cat, o).map((x) => x.exerciseId);

test('musclesOf: swap alternatives share a PRIMARY muscle group with the replaced exercise; others are hidden, empty result keeps the list', () => {
  const c = { sessionTypes: [{ key: 'push' }], exercises: [
    { exerciseId: 'EX_bench', name: 'Bankdrücken', sessionTypes: ['push'], primaryMuscles: ['Chest'], secondaryMuscles: ['Triceps'] },
    { exerciseId: 'EX_incline_db', name: 'Schrägbank KH', sessionTypes: ['push'], primaryMuscles: ['Chest'], secondaryMuscles: [] },
    { exerciseId: 'EX_pushdown', name: 'Trizeps Pushdown', sessionTypes: ['push'], primaryMuscles: ['Triceps'], secondaryMuscles: [] },
    { exerciseId: 'EX_squat', name: 'Kniebeuge', sessionTypes: ['push'], primaryMuscles: ['Quads'], secondaryMuscles: [] }
  ] };
  const alt = P.filterExercises(c, { type: 'push', musclesOf: 'EX_bench' }).map((x) => x.exerciseId);
  assert.deepStrictEqual(alt.sort(), ['EX_incline_db'], 'only same primary group (Chest); Triceps-only and Quads hidden');
  // no overlap -> filter dropped, never an empty dead end
  const none = P.filterExercises(c, { type: 'push', musclesOf: 'EX_squat' }).map((x) => x.exerciseId);
  assert.ok(none.includes('EX_bench') && none.includes('EX_squat'), 'squat alone in Quads: unfiltered list stays');
  // unknown ref id -> unfiltered
  assert.strictEqual(P.filterExercises(c, { type: 'push', musclesOf: 'EX_nope' }).length, 4);
});

test('swap picker helpers: muscleOptions, manufacturerOptions, exerciseDefaults, explicit muscle/manufacturer/q filters, registerLocal', () => {
  const c = {
    gyms: [{ gymId: 'GYM_a', name: 'Alpha' }],
    muscles: ['Back', 'Chest', 'Quads'],
    manufacturers: ['gym80', 'Matrix', 'Technogym'],
    devices: { GYM_a: [{ equipmentId: 'EQ1', manufacturer: 'gym80', label: 'gym80 Chest Press' }, { equipmentId: 'EQ2', manufacturer: 'Matrix', label: 'Matrix Press' }] },
    exercises: [
      { exerciseId: 'EX_cp_g80', name: 'Chest Press', primaryMuscles: ['Chest'], availableAt: { GYM_a: true }, deviceAt: { GYM_a: 'gym80 Chest Press' }, manufacturersAt: { GYM_a: ['gym80'] } },
      { exerciseId: 'EX_cp_mx', name: 'Incline Press', primaryMuscles: ['Chest'], availableAt: { GYM_a: true }, deviceAt: { GYM_a: 'Matrix Press' }, manufacturersAt: { GYM_a: ['Matrix'] } },
      { exerciseId: 'EX_row', name: 'Row', primaryMuscles: ['Back'], availableAt: { GYM_a: true }, deviceAt: { GYM_a: 'gym80 Row' }, manufacturersAt: { GYM_a: ['gym80'] } },
      { exerciseId: 'EX_sq', name: 'Squat', primaryMuscles: ['Quads'], availableAt: { GYM_a: false }, deviceAt: { GYM_b: 'Technogym Squat' }, manufacturersAt: { GYM_b: ['Technogym'] } }
    ]
  };
  assert.deepStrictEqual(P.muscleOptions(c), ['Back', 'Chest', 'Quads']);
  assert.deepStrictEqual(P.manufacturerOptions(c, 'GYM_a', false), ['gym80', 'Matrix']);
  assert.deepStrictEqual(P.manufacturerOptions(c, 'GYM_a', true), ['gym80', 'Matrix', 'Technogym']);
  assert.deepStrictEqual(P.exerciseDefaults(c, 'EX_cp_g80', 'GYM_a'), { muscle: 'Chest', manufacturer: 'gym80' });
  // Explicit muscle + manufacturer + excludeId
  assert.deepStrictEqual(P.filterExercises(c, { gym: 'GYM_a', muscle: 'Chest', manufacturer: 'Matrix', excludeId: 'EX_cp_g80' }).map((x) => x.exerciseId), ['EX_cp_mx']);
  // Free text hits manufacturer and muscle
  assert.deepStrictEqual(P.filterExercises(c, { gym: 'GYM_a', q: 'matrix incline' }).map((x) => x.exerciseId), ['EX_cp_mx']);
  assert.deepStrictEqual(P.filterExercises(c, { gym: 'GYM_a', q: 'back' }).map((x) => x.exerciseId), ['EX_row']);
  // registerLocal adds a freshly created exercise into the cached catalog
  P.reset(JSON.parse(JSON.stringify(c)));
  P.registerLocal({ exerciseId: 'EX_new1', name: 'Converging Fly', primaryMuscles: ['Chest'], gym: 'GYM_a', manufacturer: 'Life Fitness' });
  const added = P.filterExercises(P.get(), { gym: 'GYM_a', muscle: 'Chest', q: 'converging' });
  assert.strictEqual(added.length, 1);
  assert.strictEqual(added[0].exerciseId, 'EX_new1');
  assert.ok(P.manufacturerOptions(P.get(), 'GYM_a', false).includes('Life Fitness'));
  P.reset(null);
});


// ---------- E-9 Wave 2: device picker helpers (gym device pages in screens.js reuse these) ----------

const DEVS = [
  { equipmentId: 'EQ_gym80_3001', manufacturer: 'gym80', model: '3001 Beinstrecker (leg extension)', movement: 'leg extension (unverified)', primaryMuscles: 'quads (unverified)', musclesVerified: false },
  { equipmentId: 'EQ_gym80_3002', manufacturer: 'gym80', model: '3002 Beinbeuger liegend', movement: 'lying leg curl (unverified)', primaryMuscles: 'hamstrings (unverified)', musclesVerified: false },
  { equipmentId: 'EQ_tg_chest', manufacturer: 'Technogym', model: 'Chest Press', movement: 'chest press', primaryMuscles: 'chest', musclesVerified: true },
  { equipmentId: 'EQ_matrix_leg', manufacturer: 'Matrix', model: 'VS-S01 Leg Extension', movement: 'leg extension', primaryMuscles: 'quads', musclesVerified: false },
];

test('D170 selectModel/filterExercises: the gym\u2019s manufacturer device label is appended to the option (mapped pick, not free text)', () => {
  const c = { sessionTypes: [{ key: 'pull' }], exercises: [
    { exerciseId: 'EX_lat_covers', name: 'Lat Covers', sessionTypes: ['pull'], availableAt: { GYM_sheraton: true }, deviceAt: { GYM_sheraton: 'Life Fitness Lat Pulldown (Latzug)' } },
    { exerciseId: 'EX_row', name: 'Rudern', sessionTypes: ['pull'], availableAt: { GYM_sheraton: true }, deviceAt: {} },
  ] };
  const m = P.selectModel(c, { type: 'Pull', gym: 'GYM_sheraton' });
  assert.strictEqual(m.options[1].label, 'Lat Covers \u00b7 Life Fitness Lat Pulldown (Latzug)');
  assert.strictEqual(m.options[2].label, 'Rudern', 'no device -> plain label');
  assert.strictEqual(P.filterExercises(c, { type: 'Pull', gym: 'GYM_sheraton' })[0].device, 'Life Fitness Lat Pulldown (Latzug)');
  assert.strictEqual(P.filterExercises(c, { type: 'Pull', gym: 'GYM_other' })[0].device, '', 'other gym: no label');
});

test('E-9 deviceLabel: manufacturer + leading model number ("gym80 3001"), fallback to the id', () => {
  assert.strictEqual(P.deviceLabel(DEVS[0]), 'gym80 3001');
  assert.strictEqual(P.deviceLabel(DEVS[2]), 'Technogym Chest');
  assert.strictEqual(P.deviceLabel({ equipmentId: 'EQ_x', manufacturer: '', model: '' }), 'EQ_x');
});

test('E-9 filterDevices: manufacturer chip (case-insensitive) + token search over model/movement/muscles', () => {
  assert.strictEqual(P.filterDevices(DEVS, { q: '', manufacturer: '' }).length, 4);
  assert.deepStrictEqual(P.filterDevices(DEVS, { q: '', manufacturer: 'gym80' }).map((d) => d.equipmentId), ['EQ_gym80_3001', 'EQ_gym80_3002']);
  assert.deepStrictEqual(P.filterDevices(DEVS, { q: 'leg extension', manufacturer: '' }).map((d) => d.equipmentId).sort(), ['EQ_gym80_3001', 'EQ_matrix_leg'], 'movement hit, both tokens');
  assert.deepStrictEqual(P.filterDevices(DEVS, { q: 'quads', manufacturer: 'matrix' }).map((d) => d.equipmentId), ['EQ_matrix_leg'], 'muscle hit + manufacturer');
  assert.deepStrictEqual(P.filterDevices(DEVS, { q: 'beinbeuger', manufacturer: 'TECHNOGYM' }), [], 'manufacturer match is exact, case-insensitive');
  assert.deepStrictEqual(P.filterDevices(DEVS, { q: 'chest press', manufacturer: 'technogym' }).map((d) => d.equipmentId), ['EQ_tg_chest']);
});

test('E-9 deviceMusclesText: "(ungeprüft)" only while Muscles_Verified=FALSE (the raw "(unverified)" seed suffix is replaced)', () => {
  assert.strictEqual(P.deviceMusclesText(DEVS[0]), 'quads (ungeprüft)');
  assert.strictEqual(P.deviceMusclesText(DEVS[2]), 'chest');
});

test('picker ignores legacy type and respects gym availability', () => {
  const expected = ['EX_row', 'EX_new', 'EX_sq', 'EX_x'];
  assert.deepStrictEqual(ids({ type: 'Pull', gym: 'GYM_a' }), expected);
  assert.deepStrictEqual(ids({ type: 'Legs A', gym: 'GYM_a' }), expected);
  assert.deepStrictEqual(ids({ type: 'pull', gym: 'GYM_b' }), ['EX_row', 'EX_lat', 'EX_new', 'EX_sq', 'EX_x']);
});
test('picker "alle" widens and marks missing; search is token based', () => {
  const all = P.filterExercises(cat, { type: 'pull', gym: 'GYM_a', all: true });
  assert.strictEqual(all.length, 5);
  assert.strictEqual(all.find((x) => x.exerciseId === 'EX_lat')?.missing, true);
  assert.strictEqual(all.find((x) => x.exerciseId === 'EX_row')?.missing, false);
  assert.deepStrictEqual(ids({ all: true, q: 'knie' }), ['EX_sq']);
  assert.deepStrictEqual(ids({ type: 'pull', gym: 'GYM_b', q: 'lat xyz' }), []);
  assert.deepStrictEqual(P.filterExercises(null, {}), []);
});
test('weekdayType ignores legacy cached splits', () => {
  try { P.reset({ weekdaySplit: { 5: 'pull' } }); assert.strictEqual(P.weekdayType('2026-11-06'), ''); }
  finally { P.reset(null); }
  assert.strictEqual(P.weekdayType('bad'), '');
});
test('typeKey normalises spellings', () => {
  assert.deepStrictEqual(['Legs A', 'LegsA', 'Lower A', 'Full Body', 'Lower B'].map(P.typeKey), ['legsa', 'legsa', 'legsa', 'fullbody', 'fullbody']);
});
test('form catalogue omits template and split fields', () => {
  const FormCore = require('../server/form_core.js');
  const sc = FormCore.formCatalog({ exercises: [], exerciseMuscle: [], gymEquipment: [], gyms: [] });
  assert.strictEqual(sc.weekdaySplit, undefined);
  assert.strictEqual(sc.templates, undefined);
  assert.strictEqual(sc.sessionTypes, undefined);
});
test('catalogue typeAliases/weekdaySplit override the fallback (one place to change)', () => {
  const c = { typeAliases: { lowera: 'legsa', lowerb: 'fullbody', upperb: 'upper' }, weekdaySplit: { 2: 'push' } };
  try {
    P.reset(c);
    assert.strictEqual(P.typeKey('Upper B'), 'upper');
    assert.strictEqual(P.weekdayType('2026-11-10'), ''); // Di
    assert.strictEqual(P.weekdayType('2026-11-06'), ''); // Fr no longer in the split
    assert.strictEqual(P.filterExercises({ sessionTypes: [{ key: 'legsa' }], exercises: [{ exerciseId: 'EX_q', name: 'Q', sessionTypes: ['legsa'] }] }, { type: 'Lower A' }).length, 1); // catalogue without maps -> fallback aliases
  } finally { P.reset(null); }
  assert.strictEqual(P.weekdayType('2026-11-06'), '', 'without a catalogue there is no split (sheet-only, no fallback)');
});

const boot = { last: { EX_row: { GYM_a: [{ Weight_Raw: '62,5' }, { Weight_Raw: '60' }, { Weight_Kg: 57.5 }] } } };
test('history weights remain available without template prefill', () => {
  assert.deepStrictEqual(P.lastWeights(boot, 'EX_row', 'GYM_a'), ['62,5', '60', '57,5']);
  assert.deepStrictEqual(P.lastWeights(boot, 'EX_row', 'GYM_b'), []);
  assert.strictEqual(S.__test.prefillRetro(cat, boot, 'Pull', 'GYM_a'), null);
});
test('pickedRetroRow retains history weights without inventing reps or RIR', () => {
  const cat2 = Object.assign({}, cat, { templates: { 'pull|GYM_a': [{ exerciseId: 'EX_row', name: 'Rudern', sets: 3, reps: 8, rir: 2 }], 'pull|': [{ exerciseId: 'EX_lat', name: 'Latzug', sets: 2, reps: 10 }] } });
  assert.deepStrictEqual(S.__test.pickedRetroRow(cat2, boot, 'Pull', 'GYM_a', { name: 'Rudern', exerciseId: 'EX_row' }).sets[0], { w: '62,5', r: '', i: '' }, 'weight from last session, no template values');
  assert.deepStrictEqual(S.__test.pickedRetroRow(cat2, boot, 'Pull', 'GYM_b', { name: 'Latzug', exerciseId: 'EX_lat' }).sets[0], { w: '', r: '', i: '' }, 'no history or template values');
  assert.deepStrictEqual(S.__test.pickedRetroRow(cat2, boot, 'Pull', 'GYM_a', { name: 'Eigenes Ding', exerciseId: '' }).sets[0], { w: '', r: '', i: '' }, 'free text: nothing invented');
});
test('Satz +: copies weight, reps and RIR; empty start when none', () => {
  assert.deepStrictEqual(S.__test.nextRetroSet({ w: '60', r: '8', i: '2' }), { w: '60', r: '8', i: '2' });
  assert.deepStrictEqual(S.__test.nextRetroSet(undefined), { w: '', r: '', i: '' });
});
test('date bounds: today and 26 weeks back; retroTypeOf maps catalogue keys to chips', () => {
  assert.deepStrictEqual(S.__test.retroDateBounds('2026-11-12'), { min: '2026-05-14', max: '2026-11-12' });
  assert.strictEqual(S.__test.retroTypeOf('legsa'), 'LegsA');
  assert.strictEqual(S.__test.retroTypeOf('fullbody'), 'FullBody');
  assert.strictEqual(S.__test.retroTypeOf(''), '');
});
test('buildRetroOps: a picked exerciseId wins over the alias lookup, free text stays unmapped', () => {
  const r = S.__test.buildRetroOps({ date: '2026-11-07', type: 'Push', gym: 'GYM_a', min: '55', exs: [
    { name: 'Rudern', exerciseId: 'EX_row', sets: [{ w: '60', r: '8', i: '2' }] },
    { name: 'Eigene Übung', sets: [{ w: '10', r: '12', i: '1' }] }] }, '2026-11-12', {}, () => 0.5);
  assert.ok(r.ok, r.err);
  const sets = r.ops.filter((o) => o.type === 'set_add');
  assert.strictEqual(sets[0].payload.exerciseId, 'EX_row');
  assert.ok(!sets[1].payload.exerciseId);
});
test('flow gymOptions: catalogue gyms (last used first) else derived fallback', () => {
  const o = Flow.logic.gymOptions(null, 'GYM_b', cat);
  assert.deepStrictEqual(o.map((g) => [g.id, g.label, g.recent]), [['GYM_b', 'Beta', true], ['GYM_a', 'Alpha', false]]);
  const fb = Flow.logic.gymOptions({ last: { EX_row: { GYM_a: [] } } }, '', null);
  assert.deepStrictEqual(fb.map((g) => g.id), ['GYM_a']);
});

test('picker filter: type Other / empty / not in the catalogue skips the type filter, the gym filter stays', () => {
  const all = ['EX_row', 'EX_new', 'EX_sq', 'EX_x'];
  assert.deepStrictEqual(ids({ type: 'Other', gym: 'GYM_a' }), all);
  assert.deepStrictEqual(ids({ type: '', gym: 'GYM_a' }), all);
  assert.deepStrictEqual(ids({ type: 'Upper', gym: 'GYM_a' }), all, 'Upper has no template in this catalogue');
  assert.deepStrictEqual(ids({ type: 'Other', gym: 'GYM_b' }), ['EX_row', 'EX_lat', 'EX_new', 'EX_sq', 'EX_x']);
});
test('D86 prefill is planned, not performed: untouchedPlanned lists prefilled exercises nobody touched', () => {
  const rows = [{ name: 'Rudern', planned: true, touched: false, sets: [] }];
  assert.deepStrictEqual(S.__test.untouchedPlanned(rows), ['Rudern']);
  rows[0].touched = true; // any edit or the "wie geplant" tap
  assert.deepStrictEqual(S.__test.untouchedPlanned(rows), []);
  assert.deepStrictEqual(S.__test.untouchedPlanned([{ name: 'Frei', sets: [] }]), [], 'picked or typed rows are never planned');
});
test('buildRetroOps drops a picked row (id, no values) instead of failing; typed name without sets still fails', () => {
  const base = { date: '2026-11-07', type: 'Push', gym: 'GYM_a', min: '' };
  const ok = S.__test.buildRetroOps(Object.assign({ exs: [{ name: 'Rudern', exerciseId: 'EX_row', sets: [{ w: '', r: '', i: '' }] }, { name: 'Latzug', exerciseId: 'EX_lat', sets: [{ w: '50', r: '8', i: '1' }] }] }, base), '2026-11-12', {}, () => 0.5);
  assert.ok(ok.ok, ok.err); assert.strictEqual(ok.ops.filter((o) => o.type === 'set_add').length, 1);
  const none = S.__test.buildRetroOps(Object.assign({ exs: [{ name: 'Rudern', exerciseId: 'EX_row', sets: [{ w: '', r: '', i: '' }] }] }, base), '2026-11-12', {}, () => 0.5);
  assert.strictEqual(none.ok, false);
  const typed = S.__test.buildRetroOps(Object.assign({ exs: [{ name: 'Eigene', sets: [{ w: '', r: '', i: '' }] }] }, base), '2026-11-12', {}, () => 0.5);
  assert.ok(!typed.ok && /Satz/.test(typed.err));
});
test('RIR chips offer 0 to 5 and no empty chip (an empty RIR is rejected by validateHistEdit)', () => {
  assert.deepStrictEqual(S.__test.RIR_CHIPS, ['0', '1', '2', '3', '4', '5']);
  assert.strictEqual(S.__test.validateHistEdit({ weight: '60', reps: '8', rir: '' }).ok, false);
  assert.strictEqual(S.__test.validateHistEdit({ weight: '60', reps: '8', rir: '0,5' }).ok, true);
});
test('date change to Mo/Do: untouched prefill is cleared with the type; touched rows keep the previous type', () => {
  P.reset({ weekdaySplit: { 5: 'pull', 6: 'push', 0: 'legsa', 2: 'upper', 3: 'fullbody' } }); // split from the sheet via catalogue
  try {
  const mk = (/** @type {boolean} */ touched) => { const exs = [{ name: 'Rudern', planned: true, touched: touched, sets: [] }]; return { date: '2026-11-06', type: 'Pull', typeTouched: false, dirty: touched, exs }; };
  const a = mk(false); S.__test.applyRetroDate(a, '2026-11-09');
  assert.deepStrictEqual([a.date, a.type, a.exs.length], ['2026-11-09', 'Pull', 1]);
  const b = mk(true); S.__test.applyRetroDate(b, '2026-11-09');
  assert.deepStrictEqual([b.date, b.type, b.exs.length], ['2026-11-09', 'Pull', 1]);
  const c = mk(false); S.__test.applyRetroDate(c, '2026-11-07');
  assert.strictEqual(c.type, 'Pull');
  const d = mk(false); d.typeTouched = true; S.__test.applyRetroDate(d, '2026-11-09');
  assert.strictEqual(d.type, 'Pull', 'a chosen type is never overwritten by the weekday');
  } finally { P.reset(null); }
});

test('legacy template RIR is not used for retroactive entry', () => {
  assert.strictEqual(S.__test.prefillRetro(cat, boot, 'Pull', 'GYM_a'), null);
});
test('retroPrepare validates BEFORE the untouched-plan confirm: missing RIR is reported with the exercise name, confirm only when all valid', () => {
  const base = { date: '2026-11-07', type: 'Pull', gym: 'GYM_a', min: '' };
  const c2 = JSON.parse(JSON.stringify(cat)); c2.templates['pull|GYM_a'][0].rir = 1;
  const bad = [{ name: 'Rudern', exerciseId: 'EX_row', planned: true, touched: false, sets: [{ w: '60', r: '8', i: '' }] }];
  const r1 = S.__test.retroPrepare(Object.assign({ exs: bad }, base), '2026-11-12', {}, () => 0.5);
  assert.ok(!r1.ok && /Rudern/.test(r1.err) && /RIR/.test(r1.err)); assert.deepStrictEqual(r1.confirm, []);
  const good = [{ name: 'Rudern', exerciseId: 'EX_row', planned: true, touched: false, sets: [{ w: '60', r: '8', i: '1' }] }];
  const r2 = S.__test.retroPrepare(Object.assign({ exs: good }, base), '2026-11-12', {}, () => 0.5);
  assert.ok(r2.ok, r2.err); assert.deepStrictEqual(r2.confirm, ['Rudern']);
  good[0].touched = true;
  assert.deepStrictEqual(S.__test.retroPrepare(Object.assign({ exs: good }, base), '2026-11-12', {}, () => 0.5).confirm, []);
});

test('lastWeights keeps positions: set n gets weight n, a missing weight stays empty', () => {
  const b = { last: { EX_row: { GYM_a: [{ Weight_Raw: '60' }, {}, { Weight_Raw: '55' }] } } };
  assert.deepStrictEqual(P.lastWeights(b, 'EX_row', 'GYM_a'), ['60', '', '55']);
  assert.strictEqual(S.__test.prefillRetro(cat, b, 'Pull', 'GYM_a'), null);
});
test('clearUntouchedPlanned: a type/gym without template clears untouched planned rows, touched rows stay', () => {
  const a = { dirty: false, exs: [{ name: 'Rudern', planned: true, touched: false, sets: [] }] };
  S.__test.clearUntouchedPlanned(a); assert.strictEqual(a.exs.length, 0);
  const b = { dirty: true, exs: [{ name: 'Rudern', planned: true, touched: false, sets: [] }] }; b.exs[0].touched = true;
  S.__test.clearUntouchedPlanned(b); assert.strictEqual(b.exs.length, 1);
});
test('applyRetroDate preserves manually entered type and rows', () => {
  P.reset({ weekdaySplit: { 5: 'pull', 6: 'push', 0: 'legsa', 2: 'upper', 3: 'fullbody' } }); // split from the sheet via catalogue
  try {
  const exs = [{ name: 'Rudern', planned: true, touched: false, sets: [] }]; exs[0].touched = true;
  const f = { date: '2026-11-06', type: 'Pull', typeTouched: false, dirty: true, exs };
  assert.strictEqual(S.__test.applyRetroDate(f, '2026-11-07'), '');
  assert.deepStrictEqual([f.date, f.type, f.exs.length], ['2026-11-07', 'Pull', 1]);
  assert.strictEqual(S.__test.applyRetroDate(f, '2026-11-13'), '', 'same type: nothing to confirm');
  } finally { P.reset(null); }
});
test('offline picker ignores the previous split-bearing catalogue cache', async () => {
  P.reset(null);
  const old = JSON.stringify({ weekdaySplit: { 5: 'pull' }, exercises: [{ exerciseId: 'old', name: 'Old' }] });
  /** @type {string[]} */ const seen = [];
  const result = await P.load({ lsGet: (/** @type {string} */ k) => { seen.push(k); return k === 'tc.formcatalog.v2' ? old : null; } });
  assert.strictEqual(result, null);
  assert.deepStrictEqual(seen, ['tc.formcatalog.v4']);
  P.reset(null);
});
test('catalogue load failure: cached for 60 s (no refetch), error exposed for the form, retry afterwards, success clears it', async () => {
  P.reset(null);
  let calls = 0, now = 1000, ok = false;
  const ctx = { now: () => now, call: () => { calls++; return Promise.resolve(ok ? { ok: true, data: cat } : { ok: false, err: { code: 'BUNDLE_STALE', msg: 'alle dist-Dateien hochladen' } }); } };
  await P.load(ctx); await P.load(ctx);
  assert.strictEqual(calls, 1); assert.ok(/BUNDLE_STALE/.test(P.error()) && /dist/.test(P.error()));
  now += 61000; ok = true; await P.load(ctx);
  assert.strictEqual(calls, 2); assert.strictEqual(P.error(), ''); assert.ok(P.get());
  P.reset(null);
});

test('dropdown model: options = filtered exercises (id as value), missing ones marked, placeholder first, "alle" widens', () => {
  const m = P.selectModel(cat, { type: 'pull', gym: 'GYM_a' });
  assert.deepStrictEqual(m.options.map((o) => o.value), ['', 'EX_row', 'EX_new', 'EX_sq', 'EX_x']);
  assert.ok(/wählen/i.test(m.options[0].label));
  const all = P.selectModel(cat, { type: 'pull', gym: 'GYM_a', all: true });
  assert.strictEqual(all.options.length, 6);
  assert.ok(/nicht in diesem Gym/.test(/** @type {any} */ (all.options.find((o) => o.value === 'EX_lat')).label));
  assert.strictEqual(P.selectModel(null, { type: 'pull', gym: 'GYM_a' }).options.length, 1, 'no catalogue: placeholder only');
});
test('moveItem swaps within bounds and reports whether it moved', () => {
  const a = ['a', 'b', 'c'];
  assert.strictEqual(P.moveItem(a, 0, -1), false); assert.strictEqual(P.moveItem(a, 2, 1), false); assert.deepStrictEqual(a, ['a', 'b', 'c']);
  assert.strictEqual(P.moveItem(a, 1, -1), true); assert.deepStrictEqual(a, ['b', 'a', 'c']);
  assert.strictEqual(P.moveItem(a, 1, 1), true); assert.deepStrictEqual(a, ['b', 'c', 'a']);
});
test('Nachtrag dropdown options: a value that is not in the list (empty type on Di/Do, no gym yet) gets a placeholder, a known one does not', () => {
  /** @type {Array<[string,string]>} */ const o = [['pull', 'Pull'], ['push', 'Push']];
  assert.deepStrictEqual(S.__test.ddOptions(o, '').map((x) => x[0]), ['', 'pull', 'push']);
  assert.ok(/wählen/.test(S.__test.ddOptions(o, '')[0][1]));
  assert.deepStrictEqual(S.__test.ddOptions(o, 'push').map((x) => x[0]), ['pull', 'push']);
});
test('Nachtrag: moveRetroExercise reorders exercises and marks the form dirty', () => {
  const f = { exs: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], dirty: false };
  assert.strictEqual(S.__test.moveRetroExercise(f, 0, -1), false); assert.strictEqual(f.dirty, false);
  assert.strictEqual(S.__test.moveRetroExercise(f, 2, -1), true);
  assert.deepStrictEqual(f.exs.map((e) => e.name), ['A', 'C', 'B']); assert.strictEqual(f.dirty, true);
});
test('Nachtrag: exerciseOrder in the ops follows the reordered list', () => {
  const f = { date: '2026-11-10', type: 'Pull', gym: 'GYM_a', min: '', exs: [
    { name: 'Rudern', exerciseId: 'EX_row', sets: [{ w: '60', r: '8', i: '2' }] }, { name: 'Latzug', exerciseId: 'EX_lat', sets: [{ w: '50', r: '10', i: '2' }] }] };
  S.__test.moveRetroExercise(f, 1, -1);
  const r = S.__test.retroPrepare(f, '2026-11-12', null, () => 0.5);
  assert.ok(r.ok, r.err);
  const sets = r.ops.filter((o) => o.type === 'set_add');
  assert.deepStrictEqual(sets.map((o) => o.payload.exerciseId + ':' + o.payload.exerciseOrder), ['EX_lat:0', 'EX_row:1']);
});
test('B7/B8: offline retro entry of an exercise already done in that week is built (never blocked) and reports the repeat; the local history is updated after saving', () => {
  const f = { date: '2026-11-10', type: 'Pull', gym: 'GYM_a', min: '', exs: [{ name: 'Rudern', exerciseId: 'EX_row', sets: [{ w: '60', r: '8', i: '2' }] }, { name: 'Latzug', exerciseId: 'EX_lat', sets: [{ w: '50', r: '10', i: '2' }] }] };
  const boot = { weekExerciseDates: { EX_row: ['2026-11-07'], EX_lat: ['2026-11-04'] } }; // Latzug: previous week
  const r = /** @type {any} */ (S.__test.retroPrepare(f, '2026-11-12', null, () => 0.5, boot.weekExerciseDates));
  assert.ok(r.ok, r.err);
  assert.strictEqual(r.ops.filter((/** @type {any} */ o) => o.type === 'set_add').length, 2);
  assert.deepStrictEqual(r.weekRepeats, ['Rudern']);
  S.__test.noteRetroHistory(boot, r.ops);
  assert.deepStrictEqual(boot.weekExerciseDates.EX_row, ['2026-11-07', '2026-11-10']);
  assert.deepStrictEqual(boot.weekExerciseDates.EX_lat, ['2026-11-04', '2026-11-10']);
  assert.deepStrictEqual(/** @type {any} */ (S.__test.retroPrepare(f, '2026-11-12', null, () => 0.5)).weekRepeats, [], 'no history known: no warning');
});
test('runner moveExercise: any exercise (including started ones) can move; the open tab follows', () => {
  /** @type {any} */ (globalThis).TcPicker = P; const R = require('../client/runner.js');
  const mk = (/** @type {string} */ n, /** @type {string[]} */ rows) => ({ name: n, rows: rows.map((s, i) => ({ no: i + 1, status: s })) });
  /** @type {any} */ const st = { cur: 1, exercises: [mk('A', ['pending']), mk('B', ['pending']), mk('C', ['done', 'pending']), mk('D', ['pending'])] };
  assert.strictEqual(R.logic.moveExercise(st, 2, -1), true, 'started C can move earlier');
  assert.deepStrictEqual(st.exercises.map((/** @type {any} */ e) => e.name), ['A', 'C', 'B', 'D']); assert.strictEqual(st.cur, 2, 'cur follows B');
  assert.strictEqual(R.logic.moveExercise(st, 1, 1), true, 'started C can move later');
  assert.deepStrictEqual(st.exercises.map((/** @type {any} */ e) => e.name), ['A', 'B', 'C', 'D']); assert.strictEqual(st.cur, 1, 'cur follows B back');
  assert.strictEqual(R.logic.moveExercise(st, 1, -1), true);
  assert.deepStrictEqual(st.exercises.map((/** @type {any} */ e) => e.name), ['B', 'A', 'C', 'D']); assert.strictEqual(st.cur, 0, 'cur follows the moved exercise');
  delete /** @type {any} */ (globalThis).TcPicker;
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name); console.log(e instanceof Error ? e.stack : e); }
  }
  console.log(failed ? failed + ' FAILED' : 'client_picker: all passed');
  process.exit(failed ? 1 : 0);
})();
