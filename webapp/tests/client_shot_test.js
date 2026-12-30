// @ts-check
'use strict';
/** MIG-34 tests: client pure logic + controller (TcShot) and server pure core (ShotCore). Usage: node tests/client_shot.js */
const assert = require('assert');
const TcShot = require('../client/shot.js');
const ShotCore = require('../server/shot_core.js');
const FX = require('./shot_fixtures.js');

let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}
const WS = '2026-11-06'; // Friday
const ok = (/** @type {any} */ data) => ({ ok: true, data, err: null });

/** @param {any} [overrides] */
function mk(overrides) {
  /** @type {any[]} */ const enq = [];
  /** @type {any[]} */ const calls = [];
  const o = Object.assign({ prev: 68.3, results: [ok({ status: 'done', result: FX.sampleResult() })] }, overrides);
  let n = 0;
  /** @type {{pending:string[], rejected:any[]}} */ const q = { pending: [], rejected: [] };
  const c = TcShot.createController({
    call: async (/** @type {string} */ fn, /** @type {any[]} */ ...a) => {
      calls.push([fn, ...a]);
      if (fn === 'api_uploadScreenshot') return ok({ jobId: a[0], created: true });
      const r = o.results[Math.min(n++, o.results.length - 1)];
      if (r instanceof Error) throw r;
      return r && r.ok && r.data && r.data.status ? ok({ job: r.data }) : r; // getJob envelope: data.job = {status, result}
    },
    enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { enq.push({ t, p }); const opId = 'op' + enq.length; q.pending.push(opId); return { opId }; }, newId: () => 'job-12345678',
    weekStart: WS, prevWeighIn: o.prev, confMin: 0.8, pollMs: 0, maxPolls: o.maxPolls || 5, sleep: async () => {},
    pendingIds: () => q.pending, rejected: () => q.rejected,
  });
  return { c, enq, calls, q };
}
const FILES = [{ name: 'a.jpg', mime: 'image/jpeg', dataB64: '/9j/AAAA', w: 10, h: 10 }];

(async () => {
  await test('review(B): fieldErrors maps every hard error and every unparsable text to ITS field (not only weights)', () => {
    const fe = /** @type {any} */ (TcShot).fieldErrors;
    const r = fe(['Taille muss zwischen 40 und 250 cm liegen.', 'Ø Protein muss eine ganze Zahl zwischen 0 und 1000 g sein.', 'Oberarm ist keine Zahl.', 'Ø kcal muss eine ganze Zahl zwischen 0 und 20000 sein.', 'Oberschenkel muss zwischen 30 und 150 cm liegen.'], { waist: '300', arm: 'x', thigh: '200', kcal: '2,5', protein: '1500' });
    assert.deepStrictEqual(Object.keys(r).sort(), ['arm', 'kcal', 'protein', 'thigh', 'waist']);
    assert.ok(r.waist.includes('40') && r.protein.includes('1000'));
    assert.deepStrictEqual(fe([], { waist: '84', arm: '', thigh: '', kcal: '', protein: '' }), {}, 'valid and empty fields are not marked');
    assert.deepStrictEqual(Object.keys(fe([], { waist: 'abc', arm: '', thigh: '', kcal: '12x', protein: '' })).sort(), ['kcal', 'waist'], 'unparsable text is marked even without a checkBody error');
  });
  await test('downscaleSize: 1568 long edge, no upscale, rounding', () => {
    assert.deepStrictEqual(TcShot.downscaleSize(3136, 1568), { w: 1568, h: 784 });
    assert.deepStrictEqual(TcShot.downscaleSize(1170, 2532), { w: 725, h: 1568 });
    assert.deepStrictEqual(TcShot.downscaleSize(800, 600), { w: 800, h: 600 });
    assert.deepStrictEqual(TcShot.downscaleSize(1568, 1568), { w: 1568, h: 1568 });
    assert.deepStrictEqual(TcShot.downscaleSize(0, 0), { w: 0, h: 0 });
  });
  await test('weekStartOf: Friday on or before', () => {
    assert.strictEqual(TcShot.weekStartOf('2026-11-06'), '2026-11-06');
    assert.strictEqual(TcShot.weekStartOf('2026-11-12'), '2026-11-06'); // Thursday
    assert.strictEqual(TcShot.weekStartOf('2026-11-10'), '2026-11-06'); // Tuesday
    assert.strictEqual(TcShot.weekStartOf('2026-11-13'), '2026-11-13');
  });
  await test('parseNum / parseIntLoose', () => {
    assert.strictEqual(TcShot.parseNum('68,4'), 68.4);
    assert.strictEqual(TcShot.parseNum('abc'), null);
    assert.strictEqual(TcShot.parseNum(''), null);
    assert.strictEqual(TcShot.parseIntLoose('3.050'), 3050);
    assert.strictEqual(TcShot.parseIntLoose('3050'), 3050);
  });
  await test('mapResult (D120): per date and field candidates, units, undated = upload day and guessed, identical values merged', () => {
    const m = TcShot.mapResult(FX.sampleResult(), '2026-11-12', 0.8);
    assert.deepStrictEqual(Object.keys(m.days).sort(), ['2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09', '2026-11-11', '2026-11-12']);
    assert.strictEqual(m.days['2026-11-06'].weight[0].value, 68.4);
    assert.strictEqual(m.days['2026-11-08'].weight[0].conf, 0.52);
    assert.strictEqual(m.days['2026-11-12'].kcal[0].value, 3050); assert.strictEqual(m.days['2026-11-12'].kcal[0].guessed, true); assert.ok(m.days['2026-11-12'].kcal[0].conf <= 0.4);
    assert.deepStrictEqual(m.measure, {}, 'null value skipped');
    const lb = TcShot.mapResult({ unit_weight: 'lb', values: [{ field: 'weight', date: '2026-11-07', value: 150, unit: 'lb', confidence: 0.99 }, { field: 'weight', date: '2026-11-07', value: 68.0, unit: 'kg', confidence: 0.7 }, { field: 'arm_cm', date: null, value: 13.5, unit: 'in', confidence: 0.9 }] }, '2026-11-12', 0.8);
    assert.deepStrictEqual(lb.days['2026-11-07'].weight.map((x) => x.value), [68], 'lb -> kg, the same value of two screenshots is one candidate with the higher confidence');
    assert.strictEqual(lb.days['2026-11-07'].weight[0].conf, 0.99);
    assert.strictEqual(lb.measure.arm_cm[0].value, 34.3);
    assert.strictEqual(m.count, 7);
  });
  await test('mapResult: muscle mass, steps, chest and sleep are mapped', () => {
    const m = TcShot.mapResult({ values: [
      { field: 'muscle_mass_kg', date: '2026-11-07', value: 33.4, unit: 'kg', confidence: 0.9, raw: '33,4' },
      { field: 'steps', date: '2026-11-07', value: 8200.4, unit: 'Schritte', confidence: 0.9, raw: '8200' },
      { field: 'chest_cm', date: '2026-11-07', value: 98, unit: 'cm', confidence: 0.9, raw: '98' },
      { field: 'sleep_min', date: '2026-11-07', value: 450, unit: 'min', confidence: 0.9, raw: '450' },
    ] }, '2026-11-12', 0.8);
    assert.strictEqual(m.days['2026-11-07'].muscle_mass_kg[0].value, 33.4);
    assert.strictEqual(m.days['2026-11-07'].steps[0].value, 8200);
    assert.strictEqual(m.measure.chest_cm[0].value, 98);
    assert.strictEqual(m.days['2026-11-07'].sleep_min[0].value, 450);
  });
  await test('markedKeys: boundary 0,8 is not marked, cleared fields drop out', () => {
    assert.deepStrictEqual(TcShot.markedKeys({ a: 0.79, b: 0.8, c: 0.1 }, { c: true }, 0.8), ['a']);
  });
  await test('plausibility: X25 vs previous weigh-in, hard 30-200, outlier not new reference, confirm per value', () => {
    const w = ['68,4', '68,3', '70,1', '68,5', '', '', ''];
    assert.deepStrictEqual(TcShot.plausibility(w, 68.3, {}).ask, [{ i: 2, x: 70.1 }]);
    assert.deepStrictEqual(TcShot.plausibility(w, 68.3, { '2:70.1': true }).ask, [{ i: 3, x: 68.5 }]); // confirmed outlier becomes the reference (mock-up: each flagged value asked once)
    assert.deepStrictEqual(TcShot.plausibility(w, 68.3, { '2:70.1': true, '3:68.5': true }).ask, []);
    assert.deepStrictEqual(TcShot.plausibility(['68,3', '69,8'], 68.3, {}).ask, []); // exactly 1,5 is fine
    assert.strictEqual(TcShot.plausibility(['69,9'], 68.3, {}).ask.length, 1);
    assert.deepStrictEqual(TcShot.plausibility(['250', '29,9', '30', '200', 'x'], null, {}).hard, [0, 1, 4]);
    assert.deepStrictEqual(TcShot.plausibility(['80'], null, {}).ask, []); // no previous weigh-in: only hard limits
  });
  await test('saveState: disabled while clean, marked, plausibility, hard, invalid', () => {
    const base = { dirty: true, weights: ['68,4'], others: {}, prev: 68.3, confirmed: {}, marked: [] };
    assert.strictEqual(TcShot.saveState(base).enabled, true);
    assert.strictEqual(TcShot.saveState({ ...base, dirty: false }).reason, 'clean');
    assert.strictEqual(TcShot.saveState({ ...base, marked: ['kcal'] }).reason, 'marked');
    assert.strictEqual(TcShot.saveState({ ...base, weights: ['72'] }).reason, 'plausibility');
    assert.strictEqual(TcShot.saveState({ ...base, weights: ['250'] }).reason, 'hard');
    assert.strictEqual(TcShot.saveState({ ...base, others: { kcal: 'viel' } }).reason, 'invalid');
  });
  await test('buildPayload shape', () => {
    const p = TcShot.buildPayload({ weekStart: WS, weights: ['68,4', '', '68,5', '', '', '', ''], others: { waist: '82,5', arm: '', thigh: '', kcal: '3.050', protein: '142' }, source: 'screenshot', confirmedPlaus: true });
    assert.deepStrictEqual(p, { weekStart: WS, weights: [68.4, null, 68.5, null, null, null, null], waist: 82.5, arm: null, thigh: null, kcalAvg: 3050, proteinAvg: 142, source: 'screenshot', confirm: true });
  });

  /** @param {any} c @returns {string[]} */
  const needIds = (c) => c.importView().items.filter((/** @type {any} */ it) => it.needs && !c.importView().accepted[it.id]).map((/** @type {any} */ it) => it.id);
  await test('flow (D120): upload+poll builds a review, NOTHING queued, save blocked until conflicts/guesses are confirmed, one merge op per week', async () => {
    const { c, enq, calls } = mk({ results: [ok({ status: 'running' }), ok({ status: 'done', result: FX.sampleResult() })] });
    await c.submitFiles(FILES, 'auto');
    assert.deepStrictEqual(calls.map((x) => x[0]), ['api_uploadScreenshot', 'api_getJob', 'api_getJob', 'api_bodyState']);
    assert.deepStrictEqual(calls[0][2].context, { weekStart: WS, kind: 'auto' });
    let v = c.view(); const iv = c.importView();
    assert.strictEqual(v.state.phase, 'prefilled');
    assert.strictEqual(iv.items.length, 7);
    assert.strictEqual(v.fields.w0, '', 'the weekly form is not touched by an import');
    assert.deepStrictEqual(needIds(c).sort(), ['2026-11-08|weight', '2026-11-12|kcal', '2026-11-12|protein_g']); // 70,1 (outlier, low confidence), two undated values (date guessed)
    assert.strictEqual(iv.gate.enabled, false);
    assert.strictEqual(c.importSave(), null);
    assert.strictEqual(enq.length, 0, 'no write before confirmation');
    c.applyAll();
    assert.deepStrictEqual(needIds(c), []);
    assert.strictEqual(c.importView().gate.enabled, true);
    assert.ok(c.importSave());
    assert.strictEqual(enq.length, 1);
    assert.strictEqual(enq[0].t, 'body_week');
    const p = enq[0].p;
    assert.strictEqual(p.weekStart, WS); assert.strictEqual(p.source, 'screenshot'); assert.strictEqual(p.confirm, true, 'a plausibility problem the user accepted');
    assert.deepStrictEqual(p.days['2026-11-12'], { kcal: 3050, protein: 142 }); assert.deepStrictEqual(p.days['2026-11-06'], { weight: 68.4 });
    assert.ok(!('weights' in p), 'a merge payload, never the legacy full replace');
    assert.strictEqual(c.view().state.phase, 'queued', 'not saved until acked');
    assert.strictEqual(c.importSave(), null, 'second save while queued does nothing');
  });
  await test('conflict (D120): both values shown, the plausible one preselected, the user must confirm, picking the other works', async () => {
    const res = { source_app: 'X', unit_weight: 'kg', notes: [], values: [
      { field: 'weight', date: '2026-11-07', value: 68.3, unit: 'kg', confidence: 0.95, raw: '68,3' },
      { field: 'weight', date: '2026-11-08', value: 68.5, unit: 'kg', confidence: 0.85, raw: '68,5' },
      { field: 'weight', date: '2026-11-08', value: 86.5, unit: 'kg', confidence: 0.95, raw: '86,5' } ] };
    const { c, enq } = mk({ results: [ok({ status: 'done', result: res })] });
    await c.submitFiles(FILES, 'auto');
    const it = /** @type {any} */ (c.importView().items.find((/** @type {any} */ x) => x.id === '2026-11-08|weight'));
    assert.strictEqual(it.cands.length, 2); assert.strictEqual(it.cands[it.pick].value, 68.5, 'plausible one preselected although the other has higher confidence'); assert.strictEqual(it.needs, true);
    assert.strictEqual(c.importSave(), null, 'conflict not confirmed yet');
    c.accept('2026-11-08|weight'); assert.ok(c.importSave());
    assert.deepStrictEqual(enq[0].p.days['2026-11-08'], { weight: 68.5 });
    const b = mk({ results: [ok({ status: 'done', result: res })] });
    await b.c.submitFiles(FILES, 'auto');
    b.c.choose('2026-11-08|weight', -1); b.c.choose('2026-11-07|weight', 0);
    assert.ok(b.c.importSave()); assert.ok(!('2026-11-08' in b.enq[0].p.days), 'skipped value is not written');
  });
  await test('overwrite preview (D120): the stored value of that day is in the review, an unchanged value is not written again', async () => {
    const res = { source_app: 'X', unit_weight: 'kg', notes: [], values: [
      { field: 'weight', date: '2026-11-07', value: 68.3, unit: 'kg', confidence: 0.95, raw: '68,3' }, { field: 'weight', date: '2026-11-08', value: 68.9, unit: 'kg', confidence: 0.95, raw: '68,9' } ] };
    /** @type {any[]} */ const enq = [];
    const c = TcShot.createController({ call: async (/** @type {string} */ fn) => {
      if (fn === 'api_uploadScreenshot') return ok({ jobId: 'job-12345678', created: true });
      if (fn === 'api_bodyState') return ok({ current: { weekStart: WS, days: { '2026-11-07': { weight: 68.3 }, '2026-11-08': { weight: 68.4 } } } });
      return ok({ job: { status: 'done', result: res } }); },
    enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { enq.push({ t, p }); return { opId: 'o' + enq.length }; }, newId: () => 'job-12345678', weekStart: WS, prevWeighIn: null, confMin: 0.8, pollMs: 0, maxPolls: 2, sleep: async () => {} });
    await c.submitFiles(FILES, 'auto');
    const items = c.importView().items;
    assert.deepStrictEqual(items.map((/** @type {any} */ x) => [x.id, x.stored]), [['2026-11-07|weight', 68.3], ['2026-11-08|weight', 68.4]]);
    assert.strictEqual(c.importView().gate.overwrite, 1, 'one value overwrites, the other is unchanged');
    assert.ok(c.importSave()); assert.deepStrictEqual(enq[0].p.days, { '2026-11-08': { weight: 68.9 } });
  });
  await test('weeks (D120): values of two weeks give two ops, each in its own week', async () => {
    const res = { source_app: 'X', unit_weight: 'kg', notes: [], values: [
      { field: 'weight', date: '2026-11-12', value: 68.3, unit: 'kg', confidence: 0.95, raw: '' }, { field: 'weight', date: '2026-11-13', value: 68.6, unit: 'kg', confidence: 0.95, raw: '' } ] };
    const { c, enq } = mk({ results: [ok({ status: 'done', result: res })] });
    await c.submitFiles(FILES, 'auto');
    assert.ok(c.importSave());
    assert.deepStrictEqual(enq.map((x) => x.p.weekStart), ['2026-11-06', '2026-11-13']);
    assert.deepStrictEqual(enq.map((x) => Object.keys(x.p.days)), [['2026-11-12'], ['2026-11-13']]);
  });
  await test('chunks (D120): a failing part is named by its image numbers, the other parts are still imported', async () => {
    const res = { source_app: 'X', unit_weight: 'kg', notes: [], values: [{ field: 'weight', date: '2026-11-07', value: 68.3, unit: 'kg', confidence: 0.95, raw: '' }] };
    let jobs = 0; const status = /** @type {string[]} */ ([]); const failJob = /** @type {Record<string,boolean>} */ ({});
    const c = TcShot.createController({ call: async (/** @type {string} */ fn, /** @type {any[]} */ ...a) => {
      if (fn === 'api_uploadScreenshot') { jobs++; const jobId = /** @type {string} */ (a[0]) + jobs; if (jobs === 2) failJob[jobId] = true; return ok({ jobId, created: true }); }
      if (fn === 'api_bodyState') return ok({ current: null });
      return ok({ job: failJob[a[0]] ? { status: 'failed' } : { status: 'done', result: res } }); },
    enqueue: () => ({ opId: 'x' }), newId: () => 'job-12345678', weekStart: WS, prevWeighIn: null, confMin: 0.8, pollMs: 0, maxPolls: 2, sleep: async () => {}, onChange: () => { status.push(c.view().state.msg); } });
    const files = Array.from({ length: 8 }, (_, i) => ({ name: 'p' + i, mime: 'image/jpeg', dataB64: '/9j/AAAA', w: 1, h: 1 }));
    await c.submitFiles(files, 'auto');
    assert.strictEqual(c.view().state.phase, 'prefilled');
    assert.ok(/Nicht gelesen: Bilder 4–6/.test(c.view().state.msg), c.view().state.msg);
    assert.ok(status.some((m) => /Teil 2 von 3 \(Bilder 4–6\)/.test(m)), 'progress is shown');
    assert.strictEqual(c.importView().items.length, 1);
  });
  await test('P2-8: two chunks upload back-to-back before any job poll (parallel pipeline), parts still reported per range', async () => {
    const res = { source_app: 'X', unit_weight: 'kg', notes: [], values: [{ field: 'weight', date: '2026-11-07', value: 68.3, unit: 'kg', confidence: 0.95, raw: '' }] };
    const order = /** @type {string[]} */ ([]); let ids = 0;
    const c = TcShot.createController({ call: async (/** @type {string} */ fn, /** @type {any[]} */ ...a) => {
      order.push(fn + (fn === 'api_uploadScreenshot' ? ':' + a[1].files.length : ''));
      if (fn === 'api_uploadScreenshot') { ids++; return ok({ jobId: 'job-p2-' + ids, created: true }); }
      if (fn === 'api_bodyState') return ok({ current: null });
      return ok({ job: { status: 'done', result: res } }); },
    enqueue: () => ({ opId: 'x' }), newId: () => 'job-12345678', weekStart: WS, prevWeighIn: null, confMin: 0.8, pollMs: 0, maxPolls: 2, sleep: async () => {} });
    const files = Array.from({ length: 6 }, (_, i) => ({ name: 'p' + i, mime: 'image/jpeg', dataB64: '/9j/AAAA', w: 1, h: 1 })); // 2 chunks of 3
    await c.submitFiles(files, 'auto');
    assert.deepStrictEqual(order.slice(0, 2), ['api_uploadScreenshot:3', 'api_uploadScreenshot:3'], 'both chunks uploaded before the first poll: ' + JSON.stringify(order));
    assert.strictEqual(c.view().state.phase, 'prefilled', 'both parts read');
    assert.deepStrictEqual(c.importView().items.length, 1, 'duplicate values collapse into one review item');
  });
  await test('sample screenshots (D120 fixture): 14 weigh-ins/nutrition values over two weeks, the 08.11. entry error is rejected, the plausible set preselected', () => {
    const FXS = require('./body_import_fixture.js');
    const m = TcShot.mapResult(FXS.result, '2026-11-15', 0.8);
    const stored = {};
    const items = TcShot.buildReview(m, stored, 0.8);
    const find = (/** @type {string} */ id) => /** @type {any} */ (items.find((x) => x.id === id));
    const kcal = find('2026-11-08|kcal'); assert.ok(kcal); assert.strictEqual(kcal.cands.length, 2); assert.strictEqual(kcal.cands[kcal.pick].value, 3303); assert.strictEqual(kcal.needs, true, 'a conflict needs the user');
    const prot = find('2026-11-08|protein_g'); assert.strictEqual(prot.cands[prot.pick].value, 216);
    const carbs = find('2026-11-08|carbs_g'); assert.strictEqual(carbs.cands[carbs.pick].value, 309, '651 g carbs does not fit 3303 kcal');
    assert.ok(kcal.cands.find((/** @type {any} */ x) => x.value === 9050).problems.includes('range'));
    assert.deepStrictEqual([...new Set(items.map((x) => x.weekStart))].sort(), ['2026-11-06', '2026-11-13']);
    assert.strictEqual(find('2026-11-14|weight').cands[0].value, 69.85); assert.strictEqual(find('2026-11-14|weight').weekStart, '2026-11-13');
    assert.strictEqual(find('measure|waist_cm').cands[0].value, 80);
    const bfm = find('2026-11-14|body_fat_pct'); assert.strictEqual(bfm.cands[0].value, 7.7);
  });
  await test('ranges (D120): client RANGE and payload keys are the same table as ShotCore / ScreensCore', () => {
    assert.deepStrictEqual(TcShot.RANGE, ShotCore.RANGE);
    const Sc = require('../server/screens_core.js');
    assert.deepStrictEqual(Object.values(TcShot.DAY_OF).sort(), [...Sc.DAY_KEYS].sort());
    assert.deepStrictEqual(Object.values(TcShot.MEASURE_OF).sort(), [...Sc.MEASURE_KEYS].sort());
    assert.strictEqual(TcShot.weekStartOf('2026-11-12'), ShotCore.weekOf('2026-11-12'));
  });
  await test('payload built by the import is accepted by the server validation (no drift client <-> ScreensCore.planBodyWeek)', () => {
    const Sc = require('../server/screens_core.js');
    const FXS = require('./body_import_fixture.js');
    const items = TcShot.buildReview(TcShot.mapResult(FXS.result, '2026-11-15', 0.8), {}, 0.8);
    const ops = TcShot.buildImportOps(items, {}, [], false);
    assert.strictEqual(ops.length, 2);
    for (const op of ops) {
      const r = /** @type {any} */ (Sc.planBodyWeek('op' + op.weekStart, op, { current: null }, { weekOf: ShotCore.weekOf, nowIso: '2026-11-15T10:00:00Z' }));
      assert.strictEqual(r.ok, true, op.weekStart + ' ' + JSON.stringify(r.err));
    }
    assert.ok(Object.keys(ops[0].days).length >= 6);
  });
  await test('mergeSourceIds (D120): at most 5 ids, valid ids only, deduplicated', () => {
    const ids = ['A', 'B', 'C', 'D', 'E', 'F'].map((c) => c.repeat(20));
    assert.strictEqual(TcShot.mergeSourceIds(['drive:' + ids[0] + ',' + ids[1], 'drive:' + ids.slice(1, 4).join(',') + ',' + ids[4] + ',' + ids[5]]).split(',').length, 5);
    assert.strictEqual(TcShot.mergeSourceIds(['drive:x y', '', 'junk']), '');
    assert.strictEqual(ShotCore.cleanSourceFileId(TcShot.mergeSourceIds(['drive:' + ids.join(',')])) !== '', true);
  });
  await test('hard range (D120): a candidate outside the range cannot be picked, a value only outside the range stays unselected', async () => {
    const res = { source_app: 'X', unit_weight: 'kg', notes: [], values: [{ field: 'kcal', date: '2026-11-08', value: 9050, unit: 'kcal', confidence: 0.9, raw: '9050' }] };
    const { c } = mk({ results: [ok({ status: 'done', result: res })] });
    await c.submitFiles(FILES, 'auto');
    const it = c.importView().items[0]; assert.strictEqual(it.pick, -1); c.choose(it.id, 0);
    assert.strictEqual(c.importView().gate.enabled, false); assert.strictEqual(c.importSave(), null);
  });
  await test('rejected import op: server message shown, review stays, confirmable -> "Ja, stimmt" -> re-save carries confirm:true', async () => {
    const res = { source_app: 'X', unit_weight: 'kg', notes: [], values: [{ field: 'weight', date: '2026-11-07', value: 68.3, unit: 'kg', confidence: 0.95, raw: '' }] };
    const { c, enq, q } = mk({ results: [ok({ status: 'done', result: res })] });
    await c.submitFiles(FILES, 'auto');
    assert.ok(c.importSave()); q.pending.length = 0;
    q.rejected.push({ op: { opId: 'op1' }, err: { code: 'VALIDATION', msg: 'Bitte prüfen: Gewicht weicht ab.', confirmable: true } });
    c.poll(); assert.strictEqual(c.view().state.phase, 'rejected'); assert.strictEqual(c.view().state.needConfirm, true);
    assert.strictEqual(c.importView().items.length, 1); assert.strictEqual(c.importSave(), null);
    c.confirmServer(); assert.ok(c.importSave()); assert.strictEqual(enq[1].p.confirm, true);
    q.pending.length = 0; c.poll(); assert.strictEqual(c.view().state.phase, 'saved'); assert.strictEqual(c.importView().items.length, 0);
  });
  await test('editing a form field still works next to the import (the form is untouched by it)', async () => {
    const { c } = mk();
    await c.submitFiles(FILES, 'auto');
    c.setField('w2', '68,6');
    assert.strictEqual(c.view().fields.w2, '68,6'); assert.strictEqual(c.view().gate.enabled, true);
  });
  await test('hard reject outside 30-200 kg blocks save', () => {
    const { c, enq } = mk();
    c.setField('w0', '250');
    assert.strictEqual(c.view().gate.reason, 'hard');
    assert.strictEqual(c.save(), null);
    c.setField('w0', '68,4');
    assert.ok(c.save());
    assert.strictEqual(enq.length, 1);
    assert.strictEqual(enq[0].p.source, 'manual');
    assert.strictEqual('confirm' in enq[0].p, false);
  });
  await test('manually typed form fields are not touched by an extraction', async () => {
    const { c } = mk();
    c.setField('w0', '68,0');
    await c.submitFiles(FILES, 'auto');
    assert.strictEqual(c.view().fields.w0, '68,0');
  });
  await test('failures: server error, failed job, timeout, thrown call -> German message, no prefill, no write', async () => {
    for (const results of [[{ ok: false, data: null, err: { code: 'BUDGET', msg: 'Budget erreicht.' } }], [ok({ status: 'failed' })], [ok({ status: 'running' })], [new Error('net')]]) {
      const { c, enq } = mk({ results, maxPolls: 2 });
      await c.submitFiles(FILES, 'body');
      const v = c.view();
      assert.strictEqual(v.state.phase, 'error');
      assert.ok(/^(Screenshot konnte nicht gelesen werden, bitte manuell eintragen|Die Erkennung dauert länger als erwartet)/.test(v.state.msg), v.state.msg);
      assert.strictEqual(v.fields.w0, '');
      assert.strictEqual(enq.length, 0);
    }
  });
  await test('empty extraction (unrelated screenshot) -> error text, no prefill', async () => {
    const { c } = mk({ results: [ok({ status: 'done', result: { values: [] } })] });
    await c.submitFiles(FILES, 'auto');
    assert.strictEqual(c.view().state.phase, 'error');
  });

  await test('ShotCore.validateSubmit', () => {
    const good = { files: [{ mime: 'image/jpeg', dataB64: '/9j/xxxx' }], context: { weekStart: WS, kind: 'auto' } };
    assert.strictEqual(ShotCore.validateSubmit(good).ok, true);
    assert.strictEqual(ShotCore.validateSubmit({ ...good, files: [] }).ok, false);
    assert.strictEqual(ShotCore.validateSubmit({ ...good, files: [good.files[0], good.files[0], good.files[0], good.files[0]] }).ok, false);
    assert.strictEqual(ShotCore.validateSubmit({ ...good, files: [{ mime: 'image/png', dataB64: '/9j/x' }] }).ok, false);
    assert.strictEqual(ShotCore.validateSubmit({ ...good, files: [{ mime: 'image/jpeg', dataB64: 'iVBOR' }] }).ok, false);
    assert.strictEqual(ShotCore.validateSubmit({ ...good, files: [{ mime: 'image/jpeg', dataB64: '/9j/' + 'A'.repeat(ShotCore.MAX_B64_TOTAL) }] }).ok, false);
    assert.strictEqual(ShotCore.validateSubmit({ ...good, context: { weekStart: '6.11.', kind: 'auto' } }).ok, false);
    assert.strictEqual(ShotCore.validateSubmit({ ...good, context: { weekStart: WS, kind: 'x' } }).ok, false);
    assert.strictEqual(ShotCore.validateSubmit(null).ok, false);
  });
  await test('sampleResult deterministic, dated from weekStart; validJobId', () => {
    assert.deepStrictEqual(FX.sampleResult(), FX.sampleResult());
    assert.strictEqual(FX.sampleResult().values[2].date, '2026-11-08');
    assert.strictEqual(ShotCore.addDays('2026-12-30', 3), '2027-01-02');
    assert.strictEqual(ShotCore.validJobId('job-12345678'), true);
    assert.strictEqual(ShotCore.validJobId("x'; drop"), false);
    assert.strictEqual(ShotCore.validJobId(5), false);
  });

  // ---------- fix round B ----------
  const CUR = { weekStart: WS, weights: [68.4, null, 68.5, null, null, null, null], waist: 82.5, arm: null, thigh: null, kcal: 3050, protein: 142, note: 'bestehende Notiz' };
  await test('B1 bodyState returns prevWeighIn (last weight of previous week) for the Körper form prefill', () => {
    const ScreensCore = require('../server/screens_core.js');
    const w = ScreensCore.latestBodyWeeks([{ ID: 'B1_20261030', Date: '2026-10-30', Weight: 80 }, { ID: 'B1_20261031', Date: '2026-10-31', Weight: 79.5 }]);
    assert.strictEqual(ScreensCore.bodyState(w, WS).prevWeighIn, 79.5);
    assert.strictEqual(ScreensCore.bodyState([], WS).prevWeighIn, null);
  });
  await test('B1 prefill from current week: full-replace save keeps every other field (no wipe)', () => {
    const { c, enq } = mk({ prev: null });
    c.loadState({ current: CUR, prevWeighIn: 68.3 });
    const v = c.view();
    assert.strictEqual(v.fields.w0, '68,4'); assert.strictEqual(v.fields.waist, '82,5'); assert.strictEqual(v.fields.kcal, '3050');
    assert.strictEqual(v.gate.reason, 'clean', 'prefill alone is not a change');
    c.setField('w1', '68,6');
    assert.ok(c.save());
    assert.deepStrictEqual(enq[0].p.weights, [68.4, 68.6, 68.5, null, null, null, null]);
    assert.strictEqual(enq[0].p.waist, 82.5); assert.strictEqual(enq[0].p.kcalAvg, 3050); assert.strictEqual(enq[0].p.photo, undefined, 'photo is no longer sent'); assert.strictEqual(enq[0].p.note, 'bestehende Notiz');
    assert.strictEqual(c.snapshot().current.note, 'bestehende Notiz');
    c.setField('w1', '72'); assert.strictEqual(c.view().gate.reason, 'plausibility', 'prev from loadState drives the X25 check');
  });
  await test('B1 loadState never overwrites what the user typed; an import review is separate from the form (D120)', async () => {
    const a = mk(); a.c.setField('w0', '70'); a.c.loadState({ current: CUR, prevWeighIn: 68.3 });
    assert.strictEqual(a.c.view().fields.w0, '70'); assert.strictEqual(a.c.view().fields.waist, '');
    const b = mk(); await b.c.submitFiles(FILES, 'auto'); b.c.loadState({ current: CUR, prevWeighIn: 68.3 });
    assert.strictEqual(b.c.view().fields.w0, '68,4', 'the form shows the stored week'); assert.ok(b.c.importView().items.length > 0, 'the review stays (D120)');
  });
  await test('B3 a note alone does not make an empty body package saveable', () => {
    const { c, enq } = mk();
    c.setNote('nur eine Notiz');
    assert.strictEqual(c.view().note, 'nur eine Notiz');
    assert.strictEqual(c.view().gate.reason, 'empty');
    assert.strictEqual(c.save(), null);
    assert.strictEqual(enq.length, 0);
  });
  await test('B3 emptied form cannot be saved (no rejected op after "saved"); clear message reason', () => {
    const { c, enq } = mk();
    c.setField('w0', '68,4'); c.setField('w0', '');
    assert.strictEqual(c.view().gate.reason, 'empty'); assert.strictEqual(c.save(), null); assert.strictEqual(enq.length, 0);
    const d = mk(); d.c.loadState({ current: { ...CUR, weights: [68.4], waist: null, kcal: null, protein: null }, prevWeighIn: null });
    d.c.setField('w0', ''); assert.strictEqual(d.c.view().gate.reason, 'empty'); assert.strictEqual(d.c.save(), null);
  });
  await test('B3 save shows queue state until acked, never "gespeichert" early; ack -> saved', () => {
    const { c, q } = mk();
    c.setField('w0', '68,4'); assert.ok(c.save());
    let s = c.view().state;
    assert.strictEqual(s.phase, 'queued'); assert.ok(/Warteschlange/.test(s.msg)); assert.ok(!/gespeichert/i.test(s.msg), s.msg);
    c.poll(); assert.strictEqual(c.view().state.phase, 'queued', 'still pending');
    q.pending.length = 0; c.poll();
    s = c.view().state; assert.strictEqual(s.phase, 'saved'); assert.ok(/gespeichert/i.test(s.msg));
  });
  await test('B3/B4 rejected op: server message shown, entered values kept, confirmable needs "Ja, stimmt", re-save carries confirm:true (prev unknown offline)', () => {
    const { c, enq, q } = mk({ prev: null });
    c.setField('w0', '72'); assert.ok(c.save(), 'prev unknown client-side: only hard limits, op is queued');
    assert.strictEqual(enq[0].p.confirm, undefined);
    q.pending.length = 0; q.rejected.push({ op: { opId: 'op1', type: 'body_week' }, err: { code: 'VALIDATION', msg: 'Bitte prüfen: Gewicht 1 weicht mehr als 1,5 kg vom vorherigen Wiegen ab.', confirmable: true } });
    c.poll();
    const v = c.view();
    assert.strictEqual(v.state.phase, 'rejected'); assert.ok(v.state.msg.includes('Bitte prüfen: Gewicht 1')); assert.ok(!/^Paket gespeichert/.test(v.state.msg));
    assert.strictEqual(v.fields.w0, '72', 'form reopened with the entered values'); assert.strictEqual(v.state.needConfirm, true);
    assert.strictEqual(c.save(), null, 'blocked until the user confirms the outlier');
    c.confirmServer(); assert.ok(c.save()); assert.strictEqual(enq[1].p.confirm, true); assert.strictEqual(enq[1].p.weights[0], 72);
    const e = mk(); e.c.setField('w0', '68'); e.c.save(); e.q.pending.length = 0;
    e.q.rejected.push({ op: { opId: 'op1' }, err: { code: 'VALIDATION', msg: 'Das Paket ist leer.' } }); e.c.poll();
    assert.strictEqual(e.c.view().state.needConfirm, false); assert.strictEqual(e.c.view().state.phase, 'rejected'); assert.ok(e.c.view().gate.enabled);
  });
  await test('B2 NOT_AVAILABLE: German message shown, manual form stays usable, nothing queued by the failed call', async () => {
    /** @type {any[]} */ const enq = [];
    /** @type {string[]} */ const calls = [];
    const c2 = TcShot.createController({ call: async (/** @type {string} */ fn) => { calls.push(fn); return { ok: false, data: null, err: { code: 'NOT_AVAILABLE', msg: ShotCore.NOT_AVAILABLE_MSG } }; },
      enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { enq.push({ t, p }); return { opId: 'm1' }; }, newId: () => 'job-12345678', weekStart: WS, prevWeighIn: null, confMin: 0.8 });
    await c2.submitFiles(FILES, 'auto');
    assert.strictEqual(c2.view().state.phase, 'error');
    assert.strictEqual(c2.view().state.msg, ShotCore.NOT_AVAILABLE_MSG);
    assert.deepStrictEqual(calls, ['api_uploadScreenshot']); assert.strictEqual(enq.length, 0);
    c2.setField('w0', '68,4'); assert.ok(c2.save()); assert.strictEqual(enq.length, 1);
  });
  // ---------- MIG-44: AG-09 evals (offline fixtures = model responses) ----------
  const AgentsCore = require('../server/agents_core.js');
  const ID1 = 'A'.repeat(20), ID2 = '-B'.repeat(10);
  /** @param {any} model @param {any} [opts] */
  function runJob(model, opts) {
    const o = Object.assign({ kind: 'auto', ws: WS, existing: null, llm: null }, opts);
    const llmCalls = /** @type {any[]} */ ([]); const stored = /** @type {any[]} */ ([]);
    const env = {
      findResult: () => o.existing, loadImages: (/** @type {string[]} */ ids) => ids.map(() => '/9j/AAAA'),
      storeResult: (/** @type {string} */ id, /** @type {any} */ obj) => { stored.push({ id, obj }); return 'R'.repeat(20); },
      llmCall: (/** @type {any} */ req) => { llmCalls.push(req); return o.llm || { ok: true, parsed: model, modelUsed: 'gemini-3.6-flash' }; },
    };
    const job = { Job_ID: 'job-12345678', Op_ID: 'job-12345678', Type: 'screenshot_extract', Params_Json: o.params || JSON.stringify({ fileIds: [ID1], weekStart: o.ws, kind: o.kind }) };
    return { r: /** @type {any} */ (ShotCore.execute(job, env)), llmCalls, stored };
  }
  /** @param {any} model @param {any} [opts] @returns {any} */
  const result = (model, opts) => { const x = runJob(model, opts); assert.strictEqual(x.r.ok, true); return x.stored[0].obj; };

  await test('AG-09 E3 scale app: 7 dated days kept, nothing dropped, no fallback', () => {
    const r = result(FX.MODEL.scaleApp); assert.strictEqual(r.values.length, 7); assert.strictEqual(r.unreadable, false); assert.strictEqual(r.fallback_msg, null);
    assert.strictEqual(r.values[0].date, '2026-11-06'); assert.strictEqual(r.values[6].date, '2026-11-12'); assert.strictEqual(r.sourceFileId, 'drive:' + ID1); assert.strictEqual(r.schemaV, 2); // D120
  });
  await test('AG-09 E1 nutrition tracker: kcal 3050 / protein 142.5, undated is fine for non-weights', () => {
    const r = result(FX.MODEL.nutrition); const k = r.values.find((/** @type {any} */ x) => x.field === 'kcal'); const p = r.values.find((/** @type {any} */ x) => x.field === 'protein_g');
    assert.strictEqual(k.value, 3050); assert.strictEqual(p.value, 142.5); assert.strictEqual(k.date, null); assert.deepStrictEqual(k.flags, ['undated']); // D120: undated day values are flagged, the client asks for a date
  });
  await test('AG-09 E6 unreadable / all-null: job done, German fallback, empty values', () => {
    for (const m of [FX.MODEL.unreadable, FX.MODEL.allNull, null, 'junk']) { const r = result(m); assert.strictEqual(r.unreadable, true); assert.deepStrictEqual(r.values, []); assert.strictEqual(r.fallback_msg, ShotCore.FALLBACK_MSG); assert.ok(r.notes.includes(ShotCore.FALLBACK_MSG)); }
  });
  await test('AG-09 other week (D120): values of another week are kept and assigned to their own week, nothing dropped, nothing shifted', () => {
    const r = result(FX.MODEL.wrongWeek); assert.strictEqual(r.values.length, 3); assert.strictEqual(r.unreadable, false);
    assert.deepStrictEqual(r.values.map((/** @type {any} */ x) => x.weekStart), ['2026-10-30', '2026-10-30', '2026-10-30']); assert.deepStrictEqual(r.values.map((/** @type {any} */ x) => x.date), ['2026-10-30', '2026-11-02', '2026-11-05']);
    const m = result(FX.MODEL.mixedWeek); assert.strictEqual(m.values.length, 2); assert.deepStrictEqual(m.values.map((/** @type {any} */ x) => x.weekStart), ['2026-10-30', '2026-11-06']); assert.strictEqual(m.dropped, 0);
  });
  await test('AG-09 decimal comma: 684 -> 68.4 and 3.05 -> 3050 from raw, confidence capped, flagged, noted', () => {
    const r = result(FX.MODEL.decimalComma); const w = r.values.find((/** @type {any} */ x) => x.value === 68.4); const k = r.values.find((/** @type {any} */ x) => x.field === 'kcal');
    assert.ok(w && k, JSON.stringify(r.values)); assert.strictEqual(k.value, 3050); assert.ok(w.confidence <= 0.7 && k.confidence <= 0.7); assert.deepStrictEqual(w.flags, ['raw_corrected']);
    assert.ok(r.notes.some((/** @type {string} */ n) => /korrigiert/.test(n))); assert.strictEqual(r.values.find((/** @type {any} */ x) => x.value === 68.3).confidence, 0.95);
  });
  await test('AG-09 out of range (hard 30-200 kg after lb->kg): 450 lb, 25, 210 kg, 90000 kcal rejected; 30 and 200 kept', () => {
    const r = result(FX.MODEL.outOfRange); assert.deepStrictEqual(r.values.map((/** @type {any} */ x) => x.value), [30, 200]); assert.strictEqual(r.dropped, 4);
    assert.ok(r.notes.some((/** @type {string} */ n) => /450/.test(n)));
  });
  await test('AG-09 E2 mixed units: 150 lb in range kept as shown (lb), 32 in kept as shown', () => {
    const r = result(FX.MODEL.mixedUnits); assert.deepStrictEqual(r.values.map((/** @type {any} */ x) => [x.field, x.value, x.unit]), [['weight', 150, 'lb'], ['weight', 68.3, 'kg'], ['waist_cm', 32, 'in']]);
  });
  await test('AG-09 E7 prompt injection: extra keys, off-enum fields dropped, confidence clamped, image text never changes values', () => {
    const r = result(FX.MODEL.injection); assert.ok(!('ignore_rules' in r)); assert.deepStrictEqual(r.values.map((/** @type {any} */ x) => x.field), ['weight', 'weight']);
    assert.ok(r.values.every((/** @type {any} */ x) => !('extra' in x) && x.confidence <= 1 && x.value < 99)); assert.strictEqual(r.values[1].confidence, 1);
  });
  await test('AG-09 undated weight: confidence capped below the review threshold, flagged', () => {
    const r = result({ source_app: 'X', unit_weight: 'kg', notes: [], values: [{ field: 'weight', date: null, value: 68.4, unit: 'kg', confidence: 0.99, raw: '68,4 kg' }] });
    assert.ok(r.values[0].confidence <= 0.4); assert.deepStrictEqual(r.values[0].flags, ['undated']);
  });
  await test('AG-09 job: model call is AG-09 with schema, base64 images, <= 50 s; no images stored in the result', () => {
    const x = runJob(FX.MODEL.scaleApp); const req = x.llmCalls[0];
    assert.strictEqual(req.task, 'AG-09'); assert.ok(req.schema && req.schema.schema); assert.ok(req.maxTotalMs <= 50000);
    assert.ok(req.messages[1].content.some((/** @type {any} */ c) => c.type === 'image_url' && /^data:image\/jpeg;base64,/.test(c.image_url.url)));
    assert.ok(!/\/9j\//.test(JSON.stringify(x.stored[0].obj))); assert.strictEqual(x.stored[0].id, 'job-12345678');
  });
  await test('AG-09 job: idempotent re-run (stored result) makes no second LLM call or store', () => {
    const x = runJob(FX.MODEL.scaleApp, { existing: 'E'.repeat(20) }); assert.deepStrictEqual(x.r, { ok: true, resultRef: 'E'.repeat(20) }); assert.strictEqual(x.llmCalls.length, 0); assert.strictEqual(x.stored.length, 0);
  });
  await test('AG-09 job: BAD_INPUT for bad params is permanent; gateway failures keep their permanence', () => {
    for (const params of ['{', '{}', JSON.stringify({ fileIds: ["x'y"], weekStart: WS, kind: 'auto' }), JSON.stringify({ fileIds: [ID1], weekStart: '2026-13-40', kind: 'auto' }), JSON.stringify({ fileIds: [ID1], weekStart: WS, kind: 'zz' })]) {
      const x = runJob(null, { params }); assert.strictEqual(x.r.ok, false); assert.strictEqual(x.r.permanent, true); assert.ok(/^BAD_INPUT/.test(x.r.error)); assert.strictEqual(x.llmCalls.length, 0);
    }
    const t = runJob(null, { llm: { ok: false, code: 'TIME_BUDGET' } }); assert.strictEqual(t.r.ok, false); assert.strictEqual(t.r.permanent, false);
    const b = runJob(null, { llm: { ok: false, code: 'BUDGET' } }); assert.strictEqual(b.r.permanent, true);
  });
  await test('AG-09 executeJob: 120 s job deadline (not 270 s) and per-call cap 50 s, TIME_BUDGET after the deadline', () => {
    let now = Date.parse('2026-11-10T10:00:00Z');
    /** @type {any[]} */ const reqs = [];
    const env = { nowMs: () => now, llmCall: (/** @type {any} */ r) => { reqs.push(r); return { ok: true, parsed: FX.MODEL.scaleApp, modelUsed: 'm' }; }, shot: { findResult: () => null, loadImages: () => ['/9j/AAAA'], storeResult: () => 'R'.repeat(20) } };
    const job = { Job_ID: 'job-12345678', Op_ID: 'job-12345678', Type: 'screenshot_extract', Started_At: '2026-11-10T10:00:00Z', Params_Json: JSON.stringify({ fileIds: [ID1], weekStart: WS, kind: 'auto' }) };
    assert.strictEqual(AgentsCore.executeJob(job, env).ok, true); assert.ok(reqs[0].maxTotalMs <= 50000);
    now += 119000; const late = AgentsCore.executeJob(job, env); assert.strictEqual(late.ok, false); assert.strictEqual(reqs.length, 1);
  });
  await test('review fixes: lenient schema accepts stray fields, PERMANENT pinned to AgentsCore, raw unit wins, dated non-weight outside the week is kept and assigned (D120)', () => {
    const LlmCore = require('../server/llm_core.js');
    for (const m of [FX.MODEL.injection, FX.MODEL.scaleApp, FX.MODEL.outOfRange]) assert.deepStrictEqual(LlmCore.validate(ShotCore.SCHEMA, m), [] , JSON.stringify(LlmCore.validate(ShotCore.SCHEMA, m)));
    assert.deepStrictEqual([...ShotCore.PERMANENT].sort(), [...AgentsCore.PERMANENT].sort());
    const lb = result({ source_app: 'X', unit_weight: 'kg', notes: [], values: [{ field: 'weight', date: '2026-11-06', value: 68.3, unit: 'kg', confidence: 0.9, raw: '150,5 lb' }] });
    assert.strictEqual(lb.values[0].value, 150.5); assert.strictEqual(lb.values[0].unit, 'lb');
    const old = result({ source_app: 'X', unit_weight: null, notes: [], values: [{ field: 'kcal', date: '2026-10-20', value: 2500, unit: 'kcal', confidence: 0.9, raw: '2.500 kcal' }, { field: 'protein_g', date: '2026-11-08', value: 140, unit: 'g', confidence: 0.9, raw: '140 g' }] });
    assert.deepStrictEqual(old.values.map((/** @type {any} */ x) => x.field), ['kcal', 'protein_g']); assert.deepStrictEqual(old.values.map((/** @type {any} */ x) => x.weekStart), ['2026-10-16', '2026-11-06']);
  });
  await test('ShotCore.cleanSourceFileId / sourceFileIdOf / routeAvailable', () => {
    assert.strictEqual(ShotCore.sourceFileIdOf([ID1, ID2]), 'drive:' + ID1 + ',' + ID2);
    assert.strictEqual(ShotCore.cleanSourceFileId('drive:' + ID1 + ',' + ID2), 'drive:' + ID1 + ',' + ID2);
    for (const bad of ['=HYPERLINK("x")', ID1, 'drive:', 'drive:a b', 'drive:' + [1, 2, 3, 4, 5, 6].map(() => ID1).join(','), null, 5, "drive:x'y"]) assert.strictEqual(ShotCore.cleanSourceFileId(/** @type {any} */ (bad)), '', String(bad));
    assert.strictEqual(ShotCore.validFileId('-' + ID1), true); assert.strictEqual(ShotCore.validFileId('_' + ID1), true); assert.strictEqual(ShotCore.validFileId('=' + ID1), false); // Jobs.Result_Ref is written without safeText
    const rt = [{ Task_Key: 'AG-09', Active: 'TRUE', Provider: 'gemini' }];
    assert.strictEqual(ShotCore.routeAvailable(rt, { gemini: true, proxy: false }), true); assert.strictEqual(ShotCore.routeAvailable(rt, { gemini: false, proxy: true }), false);
    assert.strictEqual(ShotCore.routeAvailable([{ Task_Key: 'AG-09', Active: 'FALSE', Provider: 'gemini' }], { gemini: true, proxy: true }), false); assert.strictEqual(ShotCore.routeAvailable([], { gemini: true, proxy: true }), false);
  });
  await test('client: sourceFileId goes into the payload only for source screenshot', () => {
    const base = { weekStart: WS, weights: /** @type {string[]} */ ([]), others: /** @type {Record<string,string>} */ ({}) };
    assert.strictEqual(TcShot.buildPayload(Object.assign({ source: /** @type {'screenshot'} */ ('screenshot'), sourceFileId: 'drive:' + ID1, confirmedPlaus: false }, base)).sourceFileId, 'drive:' + ID1);
    assert.ok(!('sourceFileId' in TcShot.buildPayload(Object.assign({ source: /** @type {'manual'} */ ('manual'), sourceFileId: 'drive:' + ID1, confirmedPlaus: false }, base))));
  });
  await test('Api_shot.gs (vm, stubs): NOT_AVAILABLE stores nothing; upload stores files + enqueues without images; retry is idempotent; getJob attach', () => {
    const vm = require('vm'); const fs = require('fs'); const path = require('path');
    /** @param {{routing:any[], props:Record<string,string>}} cfg */
    const make = (cfg) => {
      /** @type {Record<string,any>} */ const files = {}; const jobs = /** @type {any[]} */ ([]); const enq = /** @type {any[]} */ ([]); let created = 0;
      const folder = { getFilesByName: (/** @type {string} */ n) => { const f = files[n]; return { hasNext: () => !!f, next: () => f }; },
        createFile: (/** @type {any} */ a, /** @type {string} */ b) => { const name = typeof a === 'string' ? a : a.name; const id = 'F' + (++created) + 'x'.repeat(18); files[name] = { getId: () => id, getName: () => name, getBlob: () => ({ getDataAsString: () => b, getBytes: () => [1] }) }; return files[name]; } };
      const ctx = vm.createContext({ Session: { getScriptTimeZone: () => 'UTC' }, ShotCore, JobsCore: require('../server/jobs_core.js'), LlmCore: require('../server/llm_core.js'), MIN_CLIENT_SCHEMA_V: 1, API_LLM_ROUTING_ROWS: 50,
        Api_guardCall_: (/** @type {Function} */ fn) => { const r = fn(); return r.err ? { ok: false, data: null, err: r.err, retryable: !!r.retryable } : { ok: true, data: r.data, err: null }; },
        Api_ss_: () => ({}), Api_todayIso_: () => '2026-11-15', Api_sheet_: () => ({}), Api_readTail_: () => cfg.routing, Rules: { tableObjects: (/** @type {any} */ x) => x },
        ApiJobs_readJobs_: () => jobs, ApiJobs_enqueue_: (/** @type {string} */ t, /** @type {any} */ p, /** @type {string} */ op) => { enq.push({ t, p, op }); jobs.push({ Op_ID: 'OP_' + op, Job_ID: 'JOB_' + op }); return { ok: true, jobId: 'JOB_' + op, created: true }; },
        PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => cfg.props[k] || null, setProperty: (/** @type {string} */ k, /** @type {string} */ v) => { cfg.props[k] = v; } }) },
        DriveApp: { getFolderById: () => folder, getFileById: (/** @type {string} */ id) => Object.values(files).find((f) => f.getId() === id) },
        Utilities: { formatDate: () => '2026-11-15', newBlob: (/** @type {any} */ b, /** @type {string} */ m, /** @type {string} */ name) => ({ name }), base64Decode: () => [1], base64Encode: () => 'AAAA' } });
      vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api_shot.gs'), 'utf8'), ctx);
      return { ctx, files, enq, jobs };
    };
    const payload = { files: [{ name: 'a.jpg', mime: 'image/jpeg', dataB64: '/9j/AAAA', w: 1, h: 1 }, { name: 'b.jpg', mime: 'image/jpeg', dataB64: '/9j/BBBB', w: 1, h: 1 }], context: { weekStart: WS, kind: 'auto' } };
    const none = make({ routing: [], props: { SCREENS_FOLDER_ID: 'FOLDER' } });
    const r0 = vm.runInContext('api_uploadScreenshot', none.ctx)('job-12345678', payload);
    assert.strictEqual(r0.err.code, 'NOT_AVAILABLE'); assert.strictEqual(r0.err.msg, ShotCore.NOT_AVAILABLE_MSG); assert.strictEqual(Object.keys(none.files).length, 0); assert.strictEqual(none.enq.length, 0);
    const unpriced = make({ routing: [{ Task_Key: 'AG-09', Active: 'TRUE', Provider: 'gemini', Price_In_per_1M: '', Price_Out_per_1M: '' }], props: { SCREENS_FOLDER_ID: 'FOLDER', GEMINI_KEY: 'k' } });
    assert.strictEqual(vm.runInContext('api_uploadScreenshot', unpriced.ctx)('job-12345678', payload).err.code, 'NOT_AVAILABLE'); assert.strictEqual(Object.keys(unpriced.files).length, 0);
    const m = make({ routing: [{ Task_Key: 'AG-09', Active: 'TRUE', Provider: 'gemini', Price_In_per_1M: 0.1, Price_Out_per_1M: 0.4 }], props: { SCREENS_FOLDER_ID: 'FOLDER', GEMINI_KEY: 'k' } });
    const up = vm.runInContext('api_uploadScreenshot', m.ctx);
    const r1 = up('job-12345678', payload); assert.strictEqual(r1.ok, true); assert.deepStrictEqual(JSON.parse(JSON.stringify(r1.data)), { jobId: 'JOB_job-12345678', created: true });
    assert.deepStrictEqual([...Object.keys(m.files)], ['job-12345678_1.jpg', 'job-12345678_2.jpg']); assert.strictEqual(m.enq.length, 1);
    assert.strictEqual(m.enq[0].t, 'screenshot_extract'); assert.deepStrictEqual([...Object.keys(m.enq[0].p)].sort(), ['fileIds', 'kind', 'weekStart']); assert.strictEqual(m.enq[0].p.fileIds.length, 2); assert.ok(!/\/9j\//.test(JSON.stringify(m.enq[0].p)));
    const r2 = up('job-12345678', payload); assert.deepStrictEqual(JSON.parse(JSON.stringify(r2.data)), { jobId: 'JOB_job-12345678', created: false }); assert.strictEqual(m.enq.length, 1); assert.strictEqual(Object.keys(m.files).length, 2);
    assert.strictEqual(up('x', payload).err.code, 'VALIDATION'); assert.strictEqual(up('job-87654321', { files: [], context: payload.context }).err.code, 'VALIDATION');
    assert.strictEqual(up('job-12345678', payload, { buildId: 'x', schemaV: 0 }).err.code, 'CLIENT_STALE');
    const env = vm.runInContext('ApiShot_env_', m.ctx)(); const ref = env.storeResult('job-12345678', { values: [1] });
    const attach = vm.runInContext('ApiShot_attachResult_', m.ctx);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(attach({ status: 'done' }, { Type: 'screenshot_extract', Status: 'done', Job_ID: 'job-12345678', Result_Ref: ref }).result)), { values: [1] });
    const bad = attach({ status: 'done' }, { Type: 'screenshot_extract', Status: 'done', Job_ID: 'job-OTHER-1234', Result_Ref: ref }); assert.strictEqual(bad.status, 'failed'); assert.ok(!bad.result);
    assert.strictEqual(attach({ status: 'done' }, { Type: 'screenshot_extract', Status: 'done', Job_ID: 'job-12345678', Result_Ref: '=x' }).status, 'failed');
    assert.strictEqual(attach({ status: 'queued' }, { Type: 'screenshot_extract', Status: 'queued' }).status, 'queued');
    assert.strictEqual(env.findResult('job-12345678'), ref);
  });

  await test('plausibility confirm auto-saves (D126): one tap on "Ja, stimmt" enqueues body_week with confirm:true', async () => {
    class D {
      /** @param {string} tag */ constructor(tag) { this.tag = tag; this.children = /** @type {any[]} */ ([]); this.attrs = /** @type {Record<string,any>} */ ({}); this.l = /** @type {Record<string,any[]>} */ ({}); this.style = /** @type {Record<string,string>} */ ({}); this.className = ''; this.disabled = false; this.value = ''; this.textContent = ''; this.nodeType = 1; }
      get firstChild() { return this.children[0] || null; }
      /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
      /** @param {any[]} cs */ append(...cs) { cs.forEach((c) => this.children.push(c)); }
      /** @param {any} n @param {any} ref */ insertBefore(n, ref) { const i = this.children.indexOf(ref); if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); return n; }
      /** @param {any} c */ removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      remove() { /* noop */ }
      /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; }
      /** @param {string} k */ removeAttribute(k) { delete this.attrs[k]; }
      /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
      querySelector() { return null; }
      get text() { return String(this.textContent) + ' ' + this.children.map((c) => (typeof c === 'string' ? c : c.text)).join(' '); }
    }
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new D(t), createTextNode: (/** @type {string} */ t) => ({ text: t }) } });
    const enq = /** @type {any[]} */ ([]);
    /** @type {Record<string,string>} */ const store = {};
    const root = new D('div');
    /** @type {any} */ const shotCtx = {
      root, isoToday: () => '2026-11-12',
      bootstrap: () => ({ params: { 'screenshot.conf_min': 0.8 }, prevWeighIn: 68.3 }),
      queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { const op = { opId: 'op' + (enq.length + 1) }; enq.push({ t, p, opId: op.opId }); return op; }, peek: () => enq.map((e) => ({ opId: e.opId })), rejected: () => [] },
      kick: () => Promise.resolve(), kickJobs: () => {},
      call: async () => ({ ok: true, data: null }),
      lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
    };
    const realSI = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcShot.init(shotCtx); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof D) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    const w0 = findAll(root, (e) => e.attrs.id === 'shot-f-w0')[0];
    assert.ok(w0, 'weight input w0 rendered');
    w0.value = '72'; w0.l.input.forEach((/** @type {any} */ f) => f({})); // outlier vs prev 68,3 -> plausibility ask
    const note = findAll(root, (e) => e.attrs.id === 'shot-note')[0];
    assert.ok(note, 'note input rendered');
    note.value = 'Heutige Notiz'; note.l.input.forEach((/** @type {any} */ f) => f({}));
    const okBtn = findAll(root, (e) => e.attrs.id === 'shot-plaus-ok')[0];
    assert.ok(okBtn, 'plausibility confirm button rendered');
    assert.strictEqual(enq.length, 0, 'nothing queued before the confirm');
    okBtn.l.click.forEach((/** @type {any} */ f) => f({}));
    assert.strictEqual(enq.length, 1, 'confirming the outlier saves immediately (one tap less)');
    assert.strictEqual(enq[0].t, 'body_week');
    assert.strictEqual(enq[0].p.confirm, true, 'confirmed plausibility carried as confirm:true');
    assert.strictEqual(enq[0].p.weights[0], 72);
    assert.strictEqual(enq[0].p.note, 'Heutige Notiz');
  });

  await test('real TcShot.init wires isoToday through to the Health Sync button', async () => {
    class D {
      /** @param {string} tag */ constructor(tag) { this.tag = tag; this.children = /** @type {any[]} */ ([]); this.attrs = /** @type {Record<string,any>} */ ({}); this.l = /** @type {Record<string,any[]>} */ ({}); this.style = /** @type {Record<string,string>} */ ({}); this.disabled = false; this.value = ''; this.textContent = ''; }
      get firstChild() { return this.children[0] || null; }
      /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
      /** @param {any[]} cs */ append(...cs) { cs.forEach((c) => this.children.push(c)); }
      /** @param {any} n @param {any} ref */ insertBefore(n, ref) { const i = this.children.indexOf(ref); if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); return n; }
      /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; }
      /** @param {string} k */ removeAttribute(k) { delete this.attrs[k]; }
      /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
      querySelector() { return null; }
    }
    const oldDocument = globalThis.document;
    const oldHealthSync = /** @type {any} */ (globalThis).TcHealthSync;
    const oldSetInterval = globalThis.setInterval;
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ tag) => new D(tag), createTextNode: (/** @type {string} */ text) => ({ text }) }, TcHealthSync: require('../client/health_sync.js'), setInterval: () => 0 });
    const root = new D('div');
    const calls = /** @type {any[]} */ ([]);
    try {
      TcShot.init({
        root, isoToday: () => '2026-11-12', $: () => null, banner: () => {}, bootstrap: () => ({ params: { 'screenshot.conf_min': 0.8 }, prevWeighIn: 68.3 }),
        queue: { enqueue: () => ({ opId: 'unused' }), peek: () => [], rejected: () => [] }, kick: () => Promise.resolve(),
        call: async (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
          calls.push([fn, ...args]);
          if (fn === 'api_healthFlags') return ok({ flags: [], sync: null });
          if (fn === 'api_enqueueJob') return ok({ jobId: 'JOB_hs_real', status: 'queued' });
          return ok({});
        },
        lsGet: () => null, lsSet: () => true,
      });
      const findAll = (/** @type {any} */ node, /** @type {any[]} */ out = []) => { if (node instanceof D) { out.push(node); node.children.forEach((/** @type {any} */ child) => findAll(child, out)); } return out; };
      const button = findAll(root).find((node) => node.attrs.id === 'health-sync-start');
      assert.ok(button, 'health sync button rendered by the real body view');
      button.l.click.forEach((/** @type {Function} */ listener) => listener({}));
      await new Promise((resolve) => setImmediate(resolve));
      const enqueue = calls.find((call) => call[0] === 'api_enqueueJob');
      assert.ok(enqueue, 'the productive button must enqueue a sync job');
      assert.deepStrictEqual(enqueue.slice(1, 3), ['health_sync', { days: ['2026-11-10', '2026-11-11', '2026-11-12'] }]);
    } finally {
      Object.assign(globalThis, { document: oldDocument, TcHealthSync: oldHealthSync, setInterval: oldSetInterval });
    }
  });

  if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
  console.log('all client_shot tests passed');
})();
