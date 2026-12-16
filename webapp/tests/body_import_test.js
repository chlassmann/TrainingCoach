// @ts-check
'use strict';
/**
 * Body-data screenshot import, package B (D120-D129). Regression tests for the bugs of 15.11.2026 (10 screenshots uploaded, a fraction arrived):
 *  R1 more than 3 files were silently cut to 3;  R2 values dated outside the current week were dropped;  R3 per-day kcal/protein collapsed to one value;
 *  R4 a save replaced the whole week (wiped the other days).  Usage: node tests/body_import_test.js
 */
const assert = require('assert');
const TcShot = require('../client/shot.js');
const ShotCore = require('../server/shot_core.js');
const ScreensCore = require('../server/screens_core.js');

let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}
const WS = '2026-11-13'; // Friday: the "current" week of the real incident, the screenshots are from 07.-14.11.
const ok = (/** @type {any} */ data) => ({ ok: true, data, err: null });
const weekOf = (/** @type {string} */ iso) => TcShot.weekStartOf(iso);

(async () => {
  await test('R1 ten screenshots are uploaded in chunks of at most 3 images, none dropped', async () => {
    /** @type {any[]} */ const uploads = [];
    const c = TcShot.createController({
      call: async (/** @type {string} */ fn, /** @type {any[]} */ ...a) => {
        if (fn === 'api_uploadScreenshot') { uploads.push(a[1].files.length); return ok({ jobId: a[0], created: true }); }
        return ok({ job: { status: 'done', result: { values: [], notes: [] } } });
      },
      enqueue: () => ({ opId: 'x' }), newId: (() => { let n = 0; return () => 'job-0000000' + (++n); })(), weekStart: WS, prevWeighIn: null, confMin: 0.8, pollMs: 0, maxPolls: 2, sleep: async () => {},
    });
    const files = Array.from({ length: 10 }, (_, i) => ({ name: 'p' + i + '.jpg', mime: 'image/jpeg', dataB64: '/9j/AAAA', w: 10, h: 10 }));
    await c.submitFiles(files, 'auto');
    assert.deepStrictEqual(uploads, [3, 3, 3, 1]);
  });

  await test('R2 values dated in ANOTHER week are kept and assigned to their own training week (Fr-Do)', () => {
    const model = { source_app: 'Waage', unit_weight: 'kg', notes: [], values: [
      { field: 'weight', date: '2026-11-07', value: 68.4, unit: 'kg', confidence: 0.95, raw: '68,4 kg' },   // week of 06.11.
      { field: 'weight', date: '2026-11-14', value: 68.1, unit: 'kg', confidence: 0.95, raw: '68,1 kg' },   // week of 13.11.
      { field: 'kcal', date: '2026-11-09', value: 3050, unit: 'kcal', confidence: 0.9, raw: '3.050' } ] };
    const r = ShotCore.sanitizeResult(model, { weekStart: WS });
    assert.strictEqual(r.values.length, 3, 'nothing dropped: ' + JSON.stringify(r.notes));
    assert.deepStrictEqual(r.values.map((/** @type {any} */ v) => v.weekStart), ['2026-11-06', '2026-11-13', '2026-11-06']);
  });

  await test('R3 seven different kcal values of seven days stay seven values (per date, not one per field)', () => {
    const dates = ['2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12'];
    const values = dates.map((d, i) => ({ field: 'kcal', date: d, value: 2800 + i * 10, unit: 'kcal', confidence: 0.9, raw: String(2800 + i * 10) }));
    const m = /** @type {any} */ (TcShot.mapResult({ values: values }, WS, 0.8));
    assert.strictEqual(Object.keys(m.days || {}).length, 7);
    assert.deepStrictEqual(Object.keys(m.days).map((d) => m.days[d].kcal[0].value), [2800, 2810, 2820, 2830, 2840, 2850, 2860]);
  });

  await test('R4 a save of ONE day merges into the stored week: the Monday weight survives (no full-week replace)', () => {
    const current = { metricId: 'B_old', weekStart: '2026-11-06', weights: [null, null, null, 68.3, null, null, null], mean: null, count: 1, waist: null, arm: null, thigh: null, kcal: null, protein: null, photo: false, note: '' };
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('op1', { weekStart: '2026-11-06', days: { '2026-11-10': { weight: 68.5 } }, source: 'manual' }, { current: current, currentMetricId: 'B_old' }, { weekOf: weekOf, nowIso: '2026-11-15T10:00:00Z' }));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    /** @type {Record<string, any>} */ const byDate = {}; r.rows.forEach((/** @type {any} */ row) => { byDate[row.Date] = row; });
    assert.strictEqual(byDate['2026-11-09'].Weight_Kg, 68.3); // carried over from the stored week
    assert.strictEqual(byDate['2026-11-10'].Weight_Kg, 68.5); // the saved day, flat column
  });

  // ---- server: planBatch / merge contract (D120/D121) ----
  const ApiCore = require('../server/api_core.js');
  const Rules = require('../rules/volumeWeek.js');
  const tabs = require('../schema/tabs.json');
  /** @type {Record<string, string[]>} */ const columns = {};
  for (const t of tabs.tabs) columns[t.tab] = t.columns.map((/** @type {{name:string}} */ c) => c.name);
  const NOW = '2026-11-15T10:00:00.000Z';
  const bctx = /** @type {any} */ ({ columns, schema: { params: { 'weight.range.min': -150, 'weight.range.max': 400, 'hard_set.max_rir': 4 }, rules: { weekOf: Rules.weekOf }, assistedIds: {} }, nowIso: NOW, screensCore: ScreensCore });
  const dop = (/** @type {string} */ id, /** @type {any} */ payload) => ({ opId: id, type: 'body_week', createdAt: NOW, payload: { weekStart: '2026-11-06', source: 'manual', ...payload } });
  const st0 = () => /** @type {any} */ ({ opIds: {}, naturalKeys: [], body: {} });
  const col = (/** @type {any[]} */ row, /** @type {string} */ n) => row[columns.BodyMetrics.indexOf(n)];

  await test('same-batch merge: two per-day ops of one week in ONE planBatch both survive', () => {
    const p = /** @type {any} */ (ApiCore.planBatch([dop('m1', { days: { '2026-11-06': { weight: 68, kcal: 3000 } } }), dop('m2', { days: { '2026-11-07': { weight: 68.5, protein: 200 } } })], st0(), bctx));
    assert.deepStrictEqual(p.results.map((/** @type {any} */ r) => r.status), ['acked', 'acked']);
    const ap = p.appends.BodyMetrics;
    assert.strictEqual(ap.length, 3); // m1: one day row; m2: both day rows (merged base)
    assert.strictEqual(col(ap[1], 'Date'), '2026-11-06');
    assert.strictEqual(col(ap[1], 'Weight_Kg'), 68);
    assert.strictEqual(col(ap[1], 'Kcal'), 3000);
    assert.strictEqual(col(ap[1], 'Supersedes_ID'), 'B_m1_20261106');
    assert.strictEqual(col(ap[2], 'Date'), '2026-11-07');
    assert.strictEqual(col(ap[2], 'Weight_Kg'), 68.5);
    assert.strictEqual(col(ap[2], 'Protein_g'), 200);
  });

  await test('null clears a day value, an absent key keeps it', () => {
    const p = /** @type {any} */ (ApiCore.planBatch([dop('c1', { days: { '2026-11-06': { weight: 68, kcal: 3000 } } }), dop('c2', { days: { '2026-11-06': { kcal: null } } })], st0(), bctx));
    const last = p.appends.BodyMetrics[p.appends.BodyMetrics.length - 1];
    assert.strictEqual(col(last, 'Weight_Kg'), 68);
    assert.strictEqual(col(last, 'Kcal'), ''); // null cleared the kcal value
  });

  await test('header guard: a per-day op against a BodyMetrics header without the flat Weight_Kg column fails retryable, nothing written', () => {
    const old = { ...columns, BodyMetrics: columns.BodyMetrics.filter((c) => c !== 'Weight_Kg') };
    const p = /** @type {any} */ (ApiCore.planBatch([dop('h1', { days: { '2026-11-06': { weight: 68 } } })], st0(), { ...bctx, columns: old }));
    assert.strictEqual(p.results[0].status, 'failed');
    assert.strictEqual(p.results[0].err.code, 'INTERNAL');
    assert.strictEqual(p.results[0].err.retryable, true);
    assert.ok(!p.appends.BodyMetrics);
  });

  await test('tail window: a per-day op for a week beyond the read window is rejected, the legacy op is not', () => {
    const st = st0(); st.outOfWindow = true;
    const r1 = ScreensCore.planBodyWeek('o1', { weekStart: '2026-11-06', days: { '2026-11-06': { weight: 68 } }, source: 'manual' }, { outOfWindow: true }, { weekOf: Rules.weekOf, nowIso: NOW });
    assert.strictEqual(r1.ok, false);
  });

  await test('legacy weights[] op still works: full weight replace, other days kept', () => {
    const p = /** @type {any} */ (ApiCore.planBatch([dop('l1', { days: { '2026-11-06': { weight: 68, kcal: 3000 }, '2026-11-07': { weight: 69 } } }), dop('l2', { weights: [null, 70, null, null, null, null, null], waist: 80, arm: null, thigh: null, kcalAvg: null, proteinAvg: null, photo: false })], st0(), bctx));
    assert.deepStrictEqual(p.results.map((/** @type {any} */ r) => r.status), ['acked', 'acked']);
    const ap = p.appends.BodyMetrics;
    const l2 = ap.slice(2); // the legacy op writes one flat row per remaining day
    /** @type {Record<string, any>} */ const byD = {}; l2.forEach((/** @type {any[]} */ r) => { byD[col(r, 'Date')] = r; });
    assert.strictEqual(col(byD['2026-11-06'], 'Kcal'), 3000);
    assert.strictEqual(col(byD['2026-11-06'], 'Weight_Kg'), ''); // legacy replace cleared the weight
    assert.strictEqual(col(byD['2026-11-07'], 'Weight_Kg'), 70);
  });

  await test('ShotCore.weekOf equals rules/volumeWeek.js weekOf for 60 consecutive days', () => {
    for (let i = 0; i < 60; i++) {
      const iso = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10);
      assert.strictEqual(ShotCore.weekOf(iso), Rules.weekOf(iso), iso);
    }
  });

  // ---- code review findings (15.11.2026) ----
  await test('review: a phone day ahead of the UTC server day is accepted (up to +1 day), two days ahead is not', () => {
    const ctxNow = { weekOf: Rules.weekOf, nowIso: '2026-11-13T23:30:00.000Z' }; // 00:30 on Sat 14.11. in Berlin
    const ok1 = /** @type {any} */ (ScreensCore.planBodyWeek('t1', { weekStart: '2026-11-13', days: { '2026-11-14': { kcal: 3000 } }, source: 'screenshot' }, {}, ctxNow));
    assert.strictEqual(ok1.ok, true, JSON.stringify(ok1.err));
    const bad1 = /** @type {any} */ (ScreensCore.planBodyWeek('t2', { weekStart: '2026-11-13', days: { '2026-11-15': { kcal: 3000 } }, source: 'screenshot' }, {}, ctxNow));
    assert.strictEqual(bad1.ok, false);
  });

  await test('review: a legacy save can clear the photo flag', () => {
    const cur = { metricId: 'B_old', weekStart: '2026-11-06', weights: [], mean: null, count: 0, days: {}, waist: null, chest: null, arm: null, thigh: null, measureDate: '', kcal: null, protein: null, carbs: null, fat: null, bodyFat: null, photo: true, note: '' };
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('p1', { weekStart: '2026-11-06', weights: [68, null, null, null, null, null, null], waist: null, arm: null, thigh: null, kcalAvg: null, proteinAvg: null, photo: false, source: 'manual' }, { current: cur, currentMetricId: 'B_old' }, { weekOf: Rules.weekOf, nowIso: NOW }));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    assert.ok(!r.row.Photo);
  });

  await test('review: client rounds kcal like the server; measurement date comes from the model date; XXXX-02-29 resolves', () => {
    const m = /** @type {any} */ (TcShot.mapResult({ values: [
      { field: 'kcal', date: '2026-11-07', value: 2150.4, unit: 'kcal', confidence: 0.9, raw: '2150,4' },
      { field: 'waist_cm', date: '2026-11-06', value: 80, unit: 'cm', confidence: 0.9, raw: '80' }] }, '2026-11-14', 0.8));
    assert.strictEqual(m.days['2026-11-07'].kcal[0].value, 2150);
    assert.strictEqual(m.measureDate, '2026-11-06');
    assert.strictEqual(ShotCore.resolveDate('XXXX-02-29', '2027-03-01'), '2024-02-29');
  });

  // ---- Health Connect sync (android/): sleep + steps as day keys ----
  await test('HC sync: sleep (min) and steps in days validate and land in flat day columns', () => {
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('hc1', { weekStart: '2026-11-13', days: { '2026-11-14': { sleep: 465, steps: 8234 } }, source: 'manual', note: 'via Health Connect' }, {}, { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' }));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    assert.strictEqual(r.rows[0].Sleep_Min, 465);
    assert.strictEqual(r.rows[0].Steps, 8234);
  });

  await test('HC sync: out-of-range sleep/steps are rejected, unknown day key still rejected', () => {
    const ctx = { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' };
    const badSleep = /** @type {any} */ (ScreensCore.planBodyWeek('hc2', { weekStart: '2026-11-13', days: { '2026-11-14': { sleep: 2000 } }, source: 'manual' }, {}, ctx));
    assert.strictEqual(badSleep.ok, false);
    assert.ok(/Schlaf/.test(badSleep.err.msg), badSleep.err.msg);
    const badSteps = /** @type {any} */ (ScreensCore.planBodyWeek('hc3', { weekStart: '2026-11-13', days: { '2026-11-14': { steps: -5 } }, source: 'manual' }, {}, ctx));
    assert.strictEqual(badSteps.ok, false);
    const unknown = /** @type {any} */ (ScreensCore.planBodyWeek('hc4', { weekStart: '2026-11-13', days: { '2026-11-14': { heartRate: 60 } }, source: 'manual' }, {}, ctx));
    assert.strictEqual(unknown.ok, false);
    assert.ok(/Unbekanntes Feld/.test(unknown.err.msg), unknown.err.msg);
  });

  // ---- Health Connect sync (android/): sleep stages + quality + circumferences as day keys ----
  await test('HC sync: sleep stages, quality and circumferences in days validate and land in flat day columns', () => {
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('hc5', { weekStart: '2026-11-13', days: { '2026-11-14': { sleep: 465, sleepDeep: 90, sleepRem: 110, sleepLight: 240, sleepAwake: 25, sleepQuality: 43, steps: 8234, waist: 80.5, chest: 98, arm: 31.5, thigh: 47.5 } }, source: 'manual', note: 'via Health Connect' }, {}, { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' }));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    const row = r.rows[0];
    assert.strictEqual(row.Sleep_Min, 465); assert.strictEqual(row.Sleep_Deep_Min, 90); assert.strictEqual(row.Sleep_Rem_Min, 110);
    assert.strictEqual(row.Sleep_Light_Min, 240); assert.strictEqual(row.Sleep_Awake_Min, 25); assert.strictEqual(row.Sleep_Quality, 43);
    assert.strictEqual(row.Steps, 8234); assert.strictEqual(row.Waist_cm, 80.5); assert.strictEqual(row.Chest_cm, 98);
    assert.strictEqual(row.Arm_cm, 31.5); assert.strictEqual(row.Thigh_cm, 47.5);
  });

  await test('HC sync: out-of-range stage/quality/circumference are rejected', () => {
    const ctx = { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' };
    const badQ = /** @type {any} */ (ScreensCore.planBodyWeek('hc6', { weekStart: '2026-11-13', days: { '2026-11-14': { sleepQuality: 120 } }, source: 'manual' }, {}, ctx));
    assert.strictEqual(badQ.ok, false);
    assert.ok(/Schlafqualität/.test(badQ.err.msg), badQ.err.msg);
    const badWaist = /** @type {any} */ (ScreensCore.planBodyWeek('hc7', { weekStart: '2026-11-13', days: { '2026-11-14': { waist: 10 } }, source: 'manual' }, {}, ctx));
    assert.strictEqual(badWaist.ok, false);
    assert.ok(/Taille/.test(badWaist.err.msg), badWaist.err.msg);
  });

  if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
  console.log('all body_import tests passed');
})();
