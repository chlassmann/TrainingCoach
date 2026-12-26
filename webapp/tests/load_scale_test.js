// @ts-check
'use strict';
/**
 * P8 max-load mode: a measured new baseline scales all earlier working weights of the exercise by new/old.
 * Pure rule Rules.applyLoadScale + LoadScaleCore (preview, ChangeLog row, scales from ChangeLog). Usage: node tests/load_scale_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { applyLoadScale } = require('../rules/loadScale.js');
const { e1rm } = require('../rules/e1rm.js');
const LoadScaleCore = require('../server/load_scale_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

/** @param {any} o */
const row = (o) => Object.assign({ Granularity: 'set', Status: 'done', Role: 'work', Set_No: 1, Reps: 5, RIR: 1 }, o);
const PARAMS = { 'e1rm.max_reps_rir': 12 };

test('rows of the exercise dated before the event are scaled and rounded to the step; later rows, other exercises untouched', () => {
  const rows = [
    row({ Set_ID: 'A', Date: '2026-12-01', Exercise_ID: 'EX_a', Weight_Kg: 100, Weight_Raw: '100' }),
    row({ Set_ID: 'B', Date: '2026-12-20', Exercise_ID: 'EX_a', Weight_Kg: 62.5, Weight_Raw: '62.5' }),
    row({ Set_ID: 'C', Date: '2026-12-25', Exercise_ID: 'EX_a', Weight_Kg: 110 }),
    row({ Set_ID: 'D', Date: '2026-12-01', Exercise_ID: 'EX_b', Weight_Kg: 50 }),
  ];
  const out = applyLoadScale(rows, [{ exerciseId: 'EX_a', date: '2026-12-25', factor: 1.1 }]);
  assert.strictEqual(out[0].Weight_Kg, 110);
  assert.strictEqual(out[0].Weight_Raw, '110');
  assert.strictEqual(out[1].Weight_Kg, 69); // 68.75 -> nearest 0.5 is 69
  assert.strictEqual(out[2].Weight_Kg, 110, 'event day itself is new basis');
  assert.strictEqual(out[3].Weight_Kg, 50);
  assert.strictEqual(rows[0].Weight_Kg, 100, 'input rows are not mutated');
});

test('two scales compound for rows before both, and a null weight stays null', () => {
  const rows = [row({ Set_ID: 'A', Date: '2026-11-01', Exercise_ID: 'EX_a', Weight_Kg: 100 }), row({ Set_ID: 'B', Date: '2026-11-02', Exercise_ID: 'EX_a', Weight_Kg: null }),
    row({ Set_ID: 'C', Date: '2026-12-10', Exercise_ID: 'EX_a', Weight_Kg: 100 })];
  const out = applyLoadScale(rows, [{ exerciseId: 'EX_a', date: '2026-12-01', factor: 1.1 }, { exerciseId: 'EX_a', date: '2026-12-20', factor: 1.1 }]);
  assert.strictEqual(out[0].Weight_Kg, 121);
  assert.strictEqual(out[1].Weight_Kg, null);
  assert.strictEqual(out[2].Weight_Kg, 110, 'only the later scale applies after the first event');
});

test('no scales -> same rows; invalid factor ignored; per-exercise plate step respected', () => {
  const rows = [row({ Set_ID: 'A', Date: '2026-11-01', Exercise_ID: 'EX_a', Weight_Kg: 20 })];
  assert.deepStrictEqual(applyLoadScale(rows, []), rows);
  assert.strictEqual(applyLoadScale(rows, [{ exerciseId: 'EX_a', date: '2026-12-01', factor: 0 }])[0].Weight_Kg, 20);
  assert.strictEqual(applyLoadScale(rows, [{ exerciseId: 'EX_a', date: '2026-12-01', factor: 1.13 }], { plateStep: { EX_a: 2.5 } })[0].Weight_Kg, 22.5);
});

const SETS = [
  row({ Set_ID: 'A', Date: '2026-12-10', Exercise_ID: 'EX_a', Weight_Kg: 100, Reps: 5, RIR: 0 }), // e1rm 100*(1+5/30)=116.67
  row({ Set_ID: 'W', Date: '2026-12-10', Exercise_ID: 'EX_a', Weight_Kg: 140, Reps: 5, RIR: 0, Role: 'warmup' }),
  row({ Set_ID: 'O', Date: '2026-10-01', Exercise_ID: 'EX_a', Weight_Kg: 200, Reps: 5, RIR: 0 }), // outside the 28 day window
];

test('preview: factor = new e1RM / best e1RM of the last 28 days (warmups and old rows ignored)', () => {
  const r = LoadScaleCore.preview({ exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-25', setRows: SETS, scales: [], params: PARAMS, e1rm, applyLoadScale });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.factor, 1.1);
  assert.strictEqual(r.oldE1rm, 116.7); assert.strictEqual(r.newE1rm, 128.3);
});

test('preview: sets of today are not part of the old basis (they are not rescaled either)', () => {
  const todaySet = row({ Set_ID: 'T', Date: '2026-12-25', Exercise_ID: 'EX_a', Weight_Kg: 300, Reps: 5, RIR: 0 });
  const r = LoadScaleCore.preview({ exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-25', setRows: SETS.concat([todaySet]), scales: [], params: PARAMS, e1rm, applyLoadScale });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.factor, 1.1);
});

test('applyLoadScale: a non-finite Weight_Kg is left alone', () => {
  const rows = [row({ Set_ID: 'N', Date: '2026-12-01', Exercise_ID: 'EX_a', Weight_Kg: NaN, Weight_Raw: 'x' })];
  const out = applyLoadScale(rows, [{ exerciseId: 'EX_a', date: '2026-12-25', factor: 1.1 }]);
  assert.strictEqual(out[0].Weight_Raw, 'x'); assert.ok(Number.isNaN(out[0].Weight_Kg));
});

test('preview: uses already-scaled history (an earlier scale is part of the baseline)', () => {
  const r = LoadScaleCore.preview({ exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-25', setRows: SETS,
    scales: [{ exerciseId: 'EX_a', date: '2026-12-20', factor: 1.1 }], params: PARAMS, e1rm, applyLoadScale });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.factor, 1);
});

test('preview rejects: bad reps, no baseline, absurd factor, bad id, unusable e1rm', () => {
  const base = { exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-25', setRows: SETS, scales: [], params: PARAMS, e1rm, applyLoadScale };
  assert.strictEqual(LoadScaleCore.preview({ ...base, reps: 8 }).ok, false);
  assert.strictEqual(LoadScaleCore.preview({ ...base, reps: 0 }).ok, false);
  assert.strictEqual(LoadScaleCore.preview({ ...base, weightKg: -5 }).ok, false);
  assert.strictEqual(LoadScaleCore.preview({ ...base, exerciseId: '-x' }).ok, false);
  assert.strictEqual(LoadScaleCore.preview({ ...base, today: '25.12.2026' }).ok, false);
  assert.strictEqual(/** @type {any} */ (LoadScaleCore.preview({ ...base, exerciseId: 'EX_none' })).code, 'NO_BASELINE');
  const big = LoadScaleCore.preview({ ...base, weightKg: 400 });
  assert.strictEqual(big.ok, false); assert.strictEqual(big.code, 'FACTOR_RANGE');
});

test('changeRow + scalesFromChangeLog round trip; foreign and broken rows ignored; replay by Change_ID', () => {
  const pv = LoadScaleCore.preview({ exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-25', setRows: SETS, scales: [], params: PARAMS, e1rm, applyLoadScale });
  assert.ok(pv.ok);
  const ch = LoadScaleCore.changeRow(pv, { exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-25', nowIso: '2026-12-25T07:00:00.000Z', opId: 'maxload_EX_a_2026-12-25' });
  assert.strictEqual(ch.Entity, 'exercise'); assert.strictEqual(ch.Action, 'update'); assert.strictEqual(ch.Source, 'user');
  assert.strictEqual(ch.Change_ID, LoadScaleCore.changeId('maxload_EX_a_2026-12-25'));
  const scales = LoadScaleCore.scalesFromChangeLog([ch, { Entity: 'exercise', Action: 'update', Entity_ID: 'EX_a', After_Json: '{"Rev":3}' }, { Entity: 'exercise', After_Json: 'not json' },
    { Entity: 'exercise', Action: 'update', Entity_ID: 'EX_a', After_Json: JSON.stringify({ kind: 'load_scale', date: '2026-12-26', factor: -1 }) }]);
  assert.deepStrictEqual(scales, [{ exerciseId: 'EX_a', date: '2026-12-25', factor: 1.1 }]);
});

test('C4 undo: a cancelling row drops exactly that scale; the other scales stay; undoRow is deterministic per cancelled scale', () => {
  const pv = { ok: /** @type {true} */ (true), oldE1rm: 100, newE1rm: 110, factor: 1.1 };
  const a = LoadScaleCore.changeRow(pv, { exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-10', nowIso: 'n', opId: 'maxload_EX_a_2026-12-10' });
  const b = LoadScaleCore.changeRow(pv, { exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-20', nowIso: 'n', opId: 'maxload_EX_a_2026-12-20' });
  const all = LoadScaleCore.allScales([a, b]);
  assert.deepStrictEqual(all.map((x) => x.date), ['2026-12-10', '2026-12-20']);
  const u = LoadScaleCore.undoRow(all[1], { nowIso: '2026-12-21T08:00:00Z' });
  assert.deepStrictEqual([u.Entity, u.Entity_ID, u.Action, u.Source], ['exercise', 'EX_a', 'update', 'user']);
  assert.strictEqual(JSON.parse(u.After_Json).kind, 'load_scale_undo');
  assert.strictEqual(JSON.parse(u.After_Json).cancels, b.Change_ID);
  assert.strictEqual(u.Change_ID, LoadScaleCore.undoRow(all[1], { nowIso: 'later' }).Change_ID, 'same id on replay');
  const left = LoadScaleCore.scalesFromChangeLog([a, b, u]);
  assert.deepStrictEqual(left.map((x) => x.date), ['2026-12-10']);
  assert.deepStrictEqual(applyLoadScale([row({ Set_ID: 'A', Date: '2026-12-01', Exercise_ID: 'EX_a', Weight_Kg: 100 })], left)[0].Weight_Kg, 110, 'only the remaining scale applies');
  assert.deepStrictEqual(LoadScaleCore.scalesFromChangeLog([u, a, b]).map((x) => x.date), ['2026-12-10'], 'row order does not matter');
});
test('C4 resolveOpId: active scale of the day = duplicate; after an undo the same day gets a fresh opId (-r2, -r3); other day untouched', () => {
  const pv = { ok: /** @type {true} */ (true), oldE1rm: 100, newE1rm: 110, factor: 1.1 };
  const mk = (/** @type {string} */ opId) => LoadScaleCore.changeRow(pv, { exerciseId: 'EX_a', weightKg: 110, reps: 5, rir: 0, today: '2026-12-10', nowIso: 'n', opId });
  assert.deepStrictEqual(LoadScaleCore.resolveOpId([], 'EX_a', '2026-12-10'), { duplicate: false, opId: 'maxload_EX_a_2026-12-10' });
  const a = mk('maxload_EX_a_2026-12-10');
  assert.strictEqual(LoadScaleCore.resolveOpId([a], 'EX_a', '2026-12-10').duplicate, true);
  const ua = LoadScaleCore.undoRow(/** @type {any} */ (LoadScaleCore.latestActive([a], 'EX_a')), { nowIso: 'n' });
  assert.deepStrictEqual(LoadScaleCore.resolveOpId([a, ua], 'EX_a', '2026-12-10'), { duplicate: false, opId: 'maxload_EX_a_2026-12-10-r2' });
  const b = mk('maxload_EX_a_2026-12-10-r2');
  assert.strictEqual(LoadScaleCore.resolveOpId([a, ua, b], 'EX_a', '2026-12-10').duplicate, true);
  const ub = LoadScaleCore.undoRow(/** @type {any} */ (LoadScaleCore.latestActive([a, ua, b], 'EX_a')), { nowIso: 'n' });
  assert.strictEqual(LoadScaleCore.resolveOpId([a, ua, b, ub], 'EX_a', '2026-12-10').opId, 'maxload_EX_a_2026-12-10-r3');
  assert.strictEqual(LoadScaleCore.resolveOpId([a], 'EX_b', '2026-12-10').duplicate, false);
});
test('C4 latestActive: newest active scale of an exercise (by date, then row order); none when all cancelled', () => {
  const pv = { ok: /** @type {true} */ (true), oldE1rm: 100, newE1rm: 110, factor: 1.1 };
  const mk = (/** @type {string} */ ex, /** @type {string} */ d) => LoadScaleCore.changeRow(pv, { exerciseId: ex, weightKg: 110, reps: 5, rir: 0, today: d, nowIso: 'n', opId: 'maxload_' + ex + '_' + d });
  const rows = [mk('EX_a', '2026-12-10'), mk('EX_a', '2026-12-20'), mk('EX_b', '2026-12-22')];
  assert.strictEqual(/** @type {any} */ (LoadScaleCore.latestActive(rows, 'EX_a')).date, '2026-12-20');
  const u = LoadScaleCore.undoRow(/** @type {any} */ (LoadScaleCore.latestActive(rows, 'EX_a')), { nowIso: 'n' });
  assert.strictEqual(/** @type {any} */ (LoadScaleCore.latestActive(rows.concat([u]), 'EX_a')).date, '2026-12-10');
  assert.strictEqual(LoadScaleCore.latestActive(rows, 'EX_none'), null);
});
test('every Sets read site that feeds lastLoad / e1RM applies the scale (guard against a missed site)', () => {
  const dir = path.join(__dirname, '..', 'server');
  for (const f of ['Api.gs', 'Api_devices.gs', 'Api_jobs.gs', 'Api_history.gs']) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(/Rules\.applyLoadScale\(|ApiScale_apply_\(/.test(src), f + ' must apply the scale on its Sets window');
  }
  // the weekly review (per-week e1RM / top-weight tables, deload signals) reads Sets too
  const jobs = fs.readFileSync(path.join(dir, 'Api_jobs.gs'), 'utf8');
  assert.ok(/sets: ApiScale_apply_\(ss, /.test(jobs), 'ApiJobs_loadWeeklyInput_ must scale its Sets');
  // C4-2: the plan-review input (LLM) and the learning tables carry weights too: loose helper (string cells, Date cells)
  const plan = fs.readFileSync(path.join(dir, 'Api_plan.gs'), 'utf8');
  assert.ok(/sets: ApiScale_applyLoose_\(ss, /.test(plan), 'ApiPlan_buildInput_ reviewRows.sets must be scaled');
  // a trailing // comment on the reviewRows line once swallowed readinessRows (code review): both keys must live in code, not in a comment
  const rr = plan.split(/\r?\n/).filter((l) => /sets: ApiScale_applyLoose_\(ss, /.test(l))[0] || '';
  assert.ok(/readinessRows: dateRows\(/.test(rr) && !/\/\/.*readinessRows/.test(rr), 'reviewRows.readinessRows must not be commented out: ' + rr);
  const learning = fs.readFileSync(path.join(dir, 'Api_learning.gs'), 'utf8');
  assert.ok(/ApiScale_applyLoose_\(ss, tables\.Sets/.test(learning), 'ApiLearning_readTables_ must scale tables.Sets');
});
test('C4-2 NL input and post_review stay raw by design: NL sends no history; post_review sees the session\'s own performance', () => {
  const dir = path.join(__dirname, '..', 'server');
  const nl = fs.readFileSync(path.join(dir, 'Api_nl.gs'), 'utf8');
  assert.ok(!/\bSets\b/.test(nl.replace(/\/\/.*$/gm, '')), 'Api_nl.gs reads no Sets: if it ever does, route it through ApiScale_apply_ and extend this guard');
});

if (failed) { console.log(failed + ' FAIL'); process.exit(1); }
console.log('load_scale_test: ok');
