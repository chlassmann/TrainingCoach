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
    const vals = [];
    for (let i = 0; i < 7; i++) vals.push({ field: 'kcal', date: '2026-11-0' + (7 + i % 3) , value: 2800 + i * 10, unit: 'kcal', confidence: 0.9 });
    const dates = ['2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12'];
    const values = dates.map((d, i) => ({ field: 'kcal', date: d, value: 2800 + i * 10, unit: 'kcal', confidence: 0.9, raw: String(2800 + i * 10) }));
    const m = /** @type {any} */ (TcShot.mapResult({ values: values }, WS, 0.8));
    assert.strictEqual(Object.keys(m.days || {}).length, 7);
    assert.strictEqual(vals.length, 7);
  });

  await test('R4 a save of ONE day merges into the stored week: the Monday weight survives (no full-week replace)', () => {
    const current = { metricId: 'B_old', weekStart: '2026-11-06', weights: [null, null, null, 68.3, null, null, null], mean: null, count: 1, waist: null, arm: null, thigh: null, kcal: null, protein: null, photo: false, note: '' };
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('op1', { weekStart: '2026-11-06', days: { '2026-11-10': { weight: 68.5 } }, source: 'manual' }, { current: current, currentMetricId: 'B_old' }, { weekOf: weekOf, nowIso: '2026-11-15T10:00:00Z' }));
    assert.strictEqual(r.ok, true, JSON.stringify(r.err));
    assert.deepStrictEqual(JSON.parse(r.row.Weights_Json), [null, null, null, 68.3, 68.5, null, null]);
  });

  if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
  console.log('all body_import tests passed');
})();
