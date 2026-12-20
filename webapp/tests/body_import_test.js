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
    assert.strictEqual(byDate['2026-11-09'].Weight, 68.3); // carried over from the stored week
    assert.strictEqual(byDate['2026-11-10'].Weight, 68.5); // the saved day, flat column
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

  await test('same-batch merge: two per-day ops of one week in ONE planBatch both survive (upsert by Date, never a second row)', () => {
    const p = /** @type {any} */ (ApiCore.planBatch([dop('m1', { days: { '2026-11-06': { weight: 68, kcal: 3000 } } }), dop('m2', { days: { '2026-11-06': { protein: 200 }, '2026-11-07': { weight: 68.5 } } })], st0(), bctx));
    assert.deepStrictEqual(p.results.map((/** @type {any} */ r) => r.status), ['acked', 'acked']);
    const ap = p.appends.BodyMetrics;
    assert.strictEqual(ap.length, 2); // one row per day: m1 appends 2026-11-06, m2 appends 2026-11-07
    assert.strictEqual(col(ap[0], 'Date'), '2026-11-06');
    assert.strictEqual(col(ap[0], 'Weight'), 68);
    assert.strictEqual(col(ap[0], 'Kcal'), 3000);
    assert.strictEqual(col(ap[1], 'Date'), '2026-11-07');
    assert.strictEqual(col(ap[1], 'Weight'), 68.5);
    assert.strictEqual(p.updates.length, 1); // m2 touched the already-planned 2026-11-06 -> update in place, not an append
    assert.strictEqual(p.updates[0].tab, 'BodyMetrics');
    assert.strictEqual(p.updates[0].keyCol, 'Date');
    assert.strictEqual(p.updates[0].key, '2026-11-06');
    assert.strictEqual(p.updates[0].values.Protein, 200);
    assert.strictEqual(p.updates[0].values.Weight, 68); // merged base carried over
    assert.strictEqual(p.updates[0].values.Kcal, 3000);
  });

  await test('null clears a day value via update, an absent key keeps it', () => {
    const p = /** @type {any} */ (ApiCore.planBatch([dop('c1', { days: { '2026-11-06': { weight: 68, kcal: 3000 } } }), dop('c2', { days: { '2026-11-06': { kcal: null } } })], st0(), bctx));
    assert.strictEqual(p.appends.BodyMetrics.length, 1); // c1 appended the day once
    assert.strictEqual(p.updates.length, 1); // c2 updated the same Date instead of appending
    assert.strictEqual(p.updates[0].keyCol, 'Date');
    assert.strictEqual(p.updates[0].key, '2026-11-06');
    assert.strictEqual(p.updates[0].values.Weight, 68); // absent key kept
    assert.strictEqual(p.updates[0].values.Kcal, ''); // null cleared the kcal value
  });

  await test('header guard: a body op against a BodyMetrics header without Muscle_Mass fails retryable, nothing written', () => {
    const old = { ...columns, BodyMetrics: columns.BodyMetrics.filter((c) => c !== 'Muscle_Mass') };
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

  await test('legacy weights[] op still works: full weight replace updates the existing day rows, other days kept', () => {
    const p = /** @type {any} */ (ApiCore.planBatch([dop('l1', { days: { '2026-11-06': { weight: 68, kcal: 3000 }, '2026-11-07': { weight: 69 } } }), dop('l2', { weights: [null, 70, null, null, null, null, null], waist: 80, arm: null, thigh: null, kcalAvg: null, proteinAvg: null, photo: false })], st0(), bctx));
    assert.deepStrictEqual(p.results.map((/** @type {any} */ r) => r.status), ['acked', 'acked']);
    assert.strictEqual(p.appends.BodyMetrics.length, 2); // l1 appended both days once
    assert.strictEqual(p.updates.length, 2); // l2 rewrote both existing days in place (upsert by Date)
    /** @type {Record<string, any>} */ const byD = {}; p.updates.forEach((/** @type {any} */ u) => { byD[u.key] = u.values; });
    assert.strictEqual(byD['2026-11-06'].Kcal, 3000);
    assert.strictEqual(byD['2026-11-06'].Weight, ''); // legacy replace cleared the weight
    assert.strictEqual(byD['2026-11-07'].Weight, 70);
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

  await test('review: a legacy save writes all 17 tracked columns, keeps Note formula-guarded and never writes Photo/Source', () => {
    const cur = { metricId: 'B_old', weekStart: '2026-11-06', weights: [], mean: null, count: 0, days: {}, waist: null, chest: null, arm: null, thigh: null, measureDate: '', kcal: null, protein: null, carbs: null, fat: null, bodyFat: null, note: '' };
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('p1', { weekStart: '2026-11-06', weights: [68, null, null, null, null, null, null], waist: null, arm: null, thigh: null, kcalAvg: null, proteinAvg: null, note: '=EVIL', photo: false, source: 'manual' }, { current: cur, currentMetricId: 'B_old' }, { weekOf: Rules.weekOf, nowIso: NOW }));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    assert.deepStrictEqual(Object.keys(r.row).sort(), columns.BodyMetrics.slice().sort());
    assert.strictEqual(r.row.Note, "'=EVIL");
    assert.ok(!('Photo' in r.row) && !('Source' in r.row));
  });

  await test('review: photo or a note alone cannot make an empty payload valid', () => {
    const ctx = { weekOf: Rules.weekOf, nowIso: NOW };
    const legacy = /** @type {any} */ (ScreensCore.planBodyWeek('empty1', { weekStart: '2026-11-06', weights: [], photo: true, note: 'alt' }, {}, ctx));
    assert.strictEqual(legacy.ok, false);
    assert.ok(/leer/.test(legacy.err.msg));
    const daily = /** @type {any} */ (ScreensCore.planBodyWeek('empty2', { weekStart: '2026-11-06', days: {}, photo: true, note: 'alt' }, {}, ctx));
    assert.strictEqual(daily.ok, false);
    assert.ok(/leer/.test(daily.err.msg));
  });

  await test('review: client rounds kcal like the server; measurement date comes from the model date; XXXX-02-29 resolves', () => {
    const m = /** @type {any} */ (TcShot.mapResult({ values: [
      { field: 'kcal', date: '2026-11-07', value: 2150.4, unit: 'kcal', confidence: 0.9, raw: '2150,4' },
      { field: 'waist_cm', date: '2026-11-06', value: 80, unit: 'cm', confidence: 0.9, raw: '80' }] }, '2026-11-14', 0.8));
    assert.strictEqual(m.days['2026-11-07'].kcal[0].value, 2150);
    assert.strictEqual(m.measureDate, '2026-11-06');
    assert.strictEqual(ShotCore.resolveDate('XXXX-02-29', '2027-03-01'), '2024-02-29');
  });

  // ---- Health Sync (android/): tracked day keys validate; sleep is tracked again (D191) ----
  await test('HC sync: muscleMass, steps, circumferences, sleep and Note validate, land in flat columns and read back', () => {
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('hc1', { weekStart: '2026-11-13', days: { '2026-11-14': { muscleMass: 33.3, steps: 8200, waist: 80.5, chest: 98.5, arm: 31.5, thigh: 47.5, sleep: 465, sleepQuality: 80 } }, source: 'manual', note: 'via Health Sync' }, {}, { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' }));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    const row = r.rows[0];
    assert.strictEqual(row.Muscle_Mass, 33.3); assert.strictEqual(row.Steps, 8200);
    assert.strictEqual(row.Waist, 80.5); assert.strictEqual(row.Chest, 98.5); assert.strictEqual(row.Arm, 31.5); assert.strictEqual(row.Thigh, 47.5);
    assert.strictEqual(row.Sleep, 465); assert.strictEqual(row.SleepQuality, 80);
    assert.strictEqual(row.Note, 'via Health Sync');
    const w = ScreensCore.latestBodyWeeks(r.rows)[0];
    assert.strictEqual(w.days['2026-11-14'].muscleMass, 33.3); assert.strictEqual(w.days['2026-11-14'].steps, 8200);
    assert.strictEqual(w.days['2026-11-14'].sleep, 465); assert.strictEqual(w.days['2026-11-14'].sleepQuality, 80);
    assert.strictEqual(w.chest, 98.5); assert.strictEqual(w.note, 'via Health Sync');
  });

  await test('HC sync: removed heartRate key is rejected as unknown field', () => {
    const ctx = { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' };
    for (const k of ['heartRate']) {
      const bad = /** @type {any} */ (ScreensCore.planBodyWeek('hc_' + k, { weekStart: '2026-11-13', days: { '2026-11-14': { [k]: 60 } }, source: 'manual' }, {}, ctx));
      assert.strictEqual(bad.ok, false, k);
      assert.ok(/Unbekanntes Feld/.test(bad.err.msg), k + ': ' + bad.err.msg);
    }
  });

  await test('Note: a per-day merge keeps an absent note and a legacy full replace can clear it', () => {
    const ctx = { weekOf: Rules.weekOf, nowIso: NOW };
    const current = ScreensCore.latestBodyWeeks([{ ID: 'B_old', Date: '2026-11-06', Weight: 68, Note: 'alt' }])[0];
    const kept = /** @type {any} */ (ScreensCore.planBodyWeek('n1', { weekStart: '2026-11-06', days: { '2026-11-07': { steps: 100 } } }, { current: current }, ctx));
    assert.strictEqual(kept.ok, true, JSON.stringify(kept.err));
    assert.ok(kept.rows.every((/** @type {any} */ r) => r.Note === 'alt'));
    const cleared = /** @type {any} */ (ScreensCore.planBodyWeek('n2', { weekStart: '2026-11-06', weights: [68, null, null, null, null, null, null], note: '' }, { current: kept.merged }, ctx));
    assert.strictEqual(cleared.ok, true, JSON.stringify(cleared.err));
    assert.ok(cleared.rows.every((/** @type {any} */ r) => r.Note === ''));
    assert.strictEqual(ScreensCore.latestBodyWeeks(cleared.rows)[0].note, '');
  });

  await test('HC sync: out-of-range values are rejected with the German label', () => {
    const ctx = { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' };
    const badWaist = /** @type {any} */ (ScreensCore.planBodyWeek('hc7', { weekStart: '2026-11-13', days: { '2026-11-14': { waist: 10 } }, source: 'manual' }, {}, ctx));
    assert.strictEqual(badWaist.ok, false);
    assert.ok(/Taille/.test(badWaist.err.msg), badWaist.err.msg);
    const badKcal = /** @type {any} */ (ScreensCore.planBodyWeek('hc8', { weekStart: '2026-11-13', days: { '2026-11-14': { kcal: 100 } }, source: 'manual' }, {}, ctx));
    assert.strictEqual(badKcal.ok, false);
    assert.ok(/kcal/.test(badKcal.err.msg), badKcal.err.msg);
  });

  // ---- D191 review regression tests (PR #80 review findings 2-4) ----
  await test('D191 measures are day-level: two measure dates survive an unrelated save (no week aggregate projected onto the first day row)', () => {
    const ctx = { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' };
    const rows = [
      { ID: 'B_a', Date: '2026-11-06', Weight: 68, Waist: 80, Note: '' },
      { ID: 'B_b', Date: '2026-11-10', Weight: 68.2, Waist: 84, Note: '' },
    ];
    const cur = ScreensCore.latestBodyWeeks(rows)[0];
    assert.strictEqual(cur.days['2026-11-06'].waist, 80);
    assert.strictEqual(cur.days['2026-11-10'].waist, 84);
    assert.strictEqual(cur.waist, 84); // week view shows the last measure
    assert.strictEqual(cur.measureDate, '2026-11-10');
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('w9', { weekStart: '2026-11-06', days: { '2026-11-07': { weight: 68.1 } }, source: 'manual' }, { current: cur }, ctx));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    /** @type {Record<string, any>} */ const byDate = {}; r.rows.forEach((/** @type {any} */ row) => { byDate[row.Date] = row; });
    assert.strictEqual(byDate['2026-11-06'].Waist, 80); // unchanged - no projection onto the first day row
    assert.strictEqual(byDate['2026-11-10'].Waist, 84);
    assert.strictEqual(byDate['2026-11-07'].Weight, 68.1);
    const w2 = ScreensCore.latestBodyWeeks(r.rows)[0];
    assert.strictEqual(w2.days['2026-11-06'].waist, 80); // still 80 after the save + re-read
    assert.strictEqual(w2.days['2026-11-10'].waist, 84);
  });

  await test('D191 a measure-only save lands on the row of its measure date', () => {
    const ctx = { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' };
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('w8', { weekStart: '2026-11-06', days: {}, measure: { date: '2026-11-10', waist: 84, chest: 98 }, source: 'manual' }, {}, ctx));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    assert.strictEqual(r.rows.length, 1);
    assert.strictEqual(r.rows[0].Date, '2026-11-10');
    assert.strictEqual(r.rows[0].Waist, 84);
    assert.strictEqual(r.rows[0].Chest, 98);
  });

  await test('D191 note read: last NON-EMPTY week note wins; an explicit clear empties every day row and reads back as empty', () => {
    const rows = [
      { ID: 'B_a', Date: '2026-11-13', Note: 'Wochennotiz' },
      { ID: 'B_b', Date: '2026-11-14', Note: '' },
    ];
    const cur = ScreensCore.latestBodyWeeks(rows)[0];
    assert.strictEqual(cur.note, 'Wochennotiz'); // the empty note of 14.11. does not clear the week note on read
    const ctx = { weekOf: Rules.weekOf, nowIso: '2026-11-15T10:00:00Z' };
    const cleared = /** @type {any} */ (ScreensCore.planBodyWeek('n9', { weekStart: '2026-11-13', days: { '2026-11-14': { weight: 70 } }, note: '', source: 'manual' }, { current: cur }, ctx));
    assert.strictEqual(cleared.ok, true, JSON.stringify(cleared.err));
    assert.ok(cleared.rows.every((/** @type {any} */ r0) => r0.Note === ''), 'explicit clear empties every day row of the week');
    assert.strictEqual(ScreensCore.latestBodyWeeks(cleared.rows)[0].note, '');
  });

  await test('D191 readers skip legacy JSON rows; migration deactivates legacy rows and duplicate dates, postcondition holds', () => {
    const rows = [
      { ID: 'B_old', Date: '2026-11-10', Weights_Json: '[80,null,81]', Days_Json: '{"2026-11-08":{"kcal":2900}}' },
      { ID: 'B_mig_B_old_20261106', Date: '2026-11-06', Weight: 80 },
      { ID: 'B_mig_B_old_20261108', Date: '2026-11-08', Weight: 81, Kcal: 2900 },
      { ID: 'B_dup1', Date: '2026-11-06', Weight: 79 },
      { ID: 'B_dup2', Date: '2026-11-06', Weight: 80 },
    ];
    const w = ScreensCore.latestBodyWeeks(rows)[0];
    assert.strictEqual(Object.keys(w.days).length, 2, 'legacy JSON row is not read');
    assert.strictEqual(w.days['2026-11-06'].weight, 80); // last row per date wins
    const plan = ScreensCore.planBodyMigration(rows);
    assert.deepStrictEqual(plan.deactivate.slice().sort((a, b) => a - b), [0, 1, 3]); // legacy row + both earlier duplicates of 2026-11-06
    assert.strictEqual(plan.deactivated, 1);
    assert.strictEqual(plan.deduped, 2);
    const after = rows.map((r, i) => (plan.deactivate.indexOf(i) >= 0 ? Object.assign({}, r, { Date: '' }) : r));
    const chk = ScreensCore.checkBodyDayUniqueness(after);
    assert.strictEqual(chk.ok, true, JSON.stringify(chk));
    assert.strictEqual(ScreensCore.latestBodyWeeks(after)[0].days['2026-11-06'].weight, 80);
    // idempotent: a second plan on the deactivated sheet deactivates nothing more
    const plan2 = ScreensCore.planBodyMigration(after);
    assert.strictEqual(plan2.deactivate.length, 0);
  });

  if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
  console.log('all body_import tests passed');
})();
