// @ts-check
'use strict';
/** MIG-34 tests: client pure logic + controller (TcShot) and server pure core (ShotCore). Usage: node tests/client_shot.js */
const assert = require('assert');
const TcShot = require('../client/shot.js');
const ShotCore = require('../server/shot_core.js');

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
  const o = Object.assign({ prev: 68.3, results: [ok({ status: 'done', result: ShotCore.mockResult(WS) })] }, overrides);
  let n = 0;
  /** @type {{pending:string[], rejected:any[]}} */ const q = { pending: [], rejected: [] };
  const c = TcShot.createController({
    call: async (/** @type {string} */ fn, /** @type {any[]} */ ...a) => {
      calls.push([fn, ...a]);
      if (fn === 'api_shotSubmit') return ok({ jobId: a[0] });
      const r = o.results[Math.min(n++, o.results.length - 1)];
      if (r instanceof Error) throw r;
      return r;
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
  await test('mapResult: dates to days, confidence per field, units, undated forced low', () => {
    const m = TcShot.mapResult(ShotCore.mockResult(WS), WS, 0.8);
    assert.strictEqual(m.fields.w0.value, '68,4');
    assert.strictEqual(m.fields.w2.conf, 0.52);
    assert.strictEqual(m.fields.w4, undefined);
    assert.strictEqual(m.fields.kcal.value, '3050');
    assert.strictEqual(m.fields.waist, undefined); // null value skipped
    const lb = TcShot.mapResult({ unit_weight: 'lb', values: [{ field: 'weight', date: '2026-11-07', value: 150, unit: 'lb', confidence: 0.99 }, { field: 'weight', date: null, value: 68.4, unit: 'kg', confidence: 0.99 }, { field: 'arm_cm', date: null, value: 13.5, unit: 'in', confidence: 0.9 }] }, WS, 0.8);
    assert.strictEqual(lb.fields.w1.value, '68,0');
    assert.strictEqual(lb.fields.w0.value, '68,4');
    assert.ok(lb.fields.w0.conf < 0.8, 'undated weight is always marked');
    assert.strictEqual(lb.fields.arm.value, '34,3');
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
    const p = TcShot.buildPayload({ weekStart: WS, weights: ['68,4', '', '68,5', '', '', '', ''], others: { waist: '82,5', arm: '', thigh: '', kcal: '3.050', protein: '142' }, photo: false, source: 'screenshot', confirmedPlaus: true });
    assert.deepStrictEqual(p, { weekStart: WS, weights: [68.4, null, 68.5, null, null, null, null], waist: 82.5, arm: null, thigh: null, kcalAvg: 3050, proteinAvg: 142, photo: false, source: 'screenshot', confirm: true });
  });

  await test('flow: upload+poll prefills, NOTHING queued, save blocked until marks cleared and outlier confirmed', async () => {
    const { c, enq, calls } = mk({ results: [ok({ status: 'running' }), ok({ status: 'done', result: ShotCore.mockResult(WS) })] });
    await c.submitFiles(FILES, 'auto');
    assert.deepStrictEqual(calls.map((x) => x[0]), ['api_shotSubmit', 'api_shotResult', 'api_shotResult']);
    assert.deepStrictEqual(calls[0][2].context, { weekStart: WS, kind: 'auto' });
    let v = c.view();
    assert.strictEqual(v.state.phase, 'prefilled');
    assert.strictEqual(v.fields.w0, '68,4');
    assert.deepStrictEqual(v.marked.sort(), ['kcal', 'w2']);
    assert.strictEqual(v.gate.enabled, false);
    assert.strictEqual(c.save(), null);
    assert.strictEqual(enq.length, 0, 'no write before confirmation');
    c.applyAll();
    v = c.view();
    assert.deepStrictEqual(v.marked, []);
    assert.strictEqual(v.gate.reason, 'plausibility');
    assert.strictEqual(c.save(), null);
    c.confirmPlaus(2, 70.1);
    assert.strictEqual(c.view().gate.enabled, false);
    c.confirmPlaus(3, 68.5);
    assert.strictEqual(c.view().gate.enabled, true);
    assert.strictEqual(enq.length, 0);
    assert.ok(c.save());
    assert.strictEqual(enq.length, 1);
    assert.strictEqual(enq[0].t, 'body_week');
    assert.strictEqual(enq[0].p.source, 'screenshot');
    assert.strictEqual(enq[0].p.confirm, true);
    assert.strictEqual(enq[0].p.kcalAvg, 3050);
    assert.strictEqual(c.view().state.phase, 'queued', 'not saved until acked');
    assert.strictEqual(c.save(), null, 'second save without change does nothing');
  });
  await test('editing a marked field clears its mark', async () => {
    const { c } = mk();
    await c.submitFiles(FILES, 'auto');
    c.setField('kcal', '3000');
    assert.deepStrictEqual(c.view().marked, ['w2']);
    c.setField('w2', '68,6');
    assert.deepStrictEqual(c.view().marked, []);
    assert.strictEqual(c.view().gate.enabled, true);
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
  await test('manually typed fields are not overwritten by the extraction', async () => {
    const { c } = mk();
    c.setField('w0', '68,0');
    await c.submitFiles(FILES, 'auto');
    assert.strictEqual(c.view().fields.w0, '68,0');
    assert.strictEqual(c.view().state.skipped, 1);
  });
  await test('failures: server error, failed job, timeout, thrown call -> German message, no prefill, no write', async () => {
    for (const results of [[{ ok: false, data: null, err: { code: 'BUDGET', msg: 'Budget erreicht.' } }], [ok({ status: 'failed' })], [ok({ status: 'running' })], [new Error('net')]]) {
      const { c, enq } = mk({ results, maxPolls: 2 });
      await c.submitFiles(FILES, 'body');
      const v = c.view();
      assert.strictEqual(v.state.phase, 'error');
      assert.ok(/^Screenshot konnte nicht gelesen werden, bitte manuell eintragen/.test(v.state.msg), v.state.msg);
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
  await test('ShotCore.mockResult deterministic, dated from weekStart; validJobId', () => {
    assert.deepStrictEqual(ShotCore.mockResult(WS), ShotCore.mockResult(WS));
    assert.strictEqual(ShotCore.mockResult(WS).values[2].date, '2026-11-08');
    assert.strictEqual(ShotCore.mockResult(null).values[0].date, null);
    assert.strictEqual(ShotCore.addDays('2026-12-30', 3), '2027-01-02');
    assert.strictEqual(ShotCore.validJobId('job-12345678'), true);
    assert.strictEqual(ShotCore.validJobId("x'; drop"), false);
    assert.strictEqual(ShotCore.validJobId(5), false);
  });

  // ---------- fix round B ----------
  const CUR = { weekStart: WS, weights: [68.4, null, 68.5, null, null, null, null], waist: 82.5, arm: null, thigh: null, kcal: 3050, protein: 142, photo: true, note: 'Morgens nüchtern' };
  await test('B1 bodyState returns prevWeighIn (last weight of previous week) for the Körper form prefill', () => {
    const ScreensCore = require('../server/screens_core.js');
    const w = ScreensCore.latestBodyWeeks([{ Metric_ID: 'B1', Week_Start: '2026-10-30', Weights_Json: '[80,79.5,null]', Weight_Mean_Kg: '', Supersedes_ID: '' }]);
    assert.strictEqual(ScreensCore.bodyState(w, WS).prevWeighIn, 79.5);
    assert.strictEqual(ScreensCore.bodyState([], WS).prevWeighIn, null);
  });
  await test('B1 prefill from current week: full-replace save keeps every other field (no wipe), note carried', () => {
    const { c, enq } = mk({ prev: null });
    c.loadState({ current: CUR, prevWeighIn: 68.3 });
    const v = c.view();
    assert.strictEqual(v.fields.w0, '68,4'); assert.strictEqual(v.fields.waist, '82,5'); assert.strictEqual(v.fields.kcal, '3050'); assert.strictEqual(v.state.photo, true);
    assert.strictEqual(v.gate.reason, 'clean', 'prefill alone is not a change');
    c.setField('w1', '68,6');
    assert.ok(c.save());
    assert.deepStrictEqual(enq[0].p.weights, [68.4, 68.6, 68.5, null, null, null, null]);
    assert.strictEqual(enq[0].p.waist, 82.5); assert.strictEqual(enq[0].p.kcalAvg, 3050); assert.strictEqual(enq[0].p.note, 'Morgens nüchtern'); assert.strictEqual(enq[0].p.photo, true);
    c.setField('w1', '72'); assert.strictEqual(c.view().gate.reason, 'plausibility', 'prev from loadState drives the X25 check');
  });
  await test('B1 loadState never overwrites what the user typed or a screenshot prefill', async () => {
    const a = mk(); a.c.setField('w0', '70'); a.c.loadState({ current: CUR, prevWeighIn: 68.3 });
    assert.strictEqual(a.c.view().fields.w0, '70'); assert.strictEqual(a.c.view().fields.waist, '');
    const b = mk(); await b.c.submitFiles(FILES, 'auto'); b.c.loadState({ current: CUR, prevWeighIn: 68.3 });
    assert.strictEqual(b.c.view().fields.w1, '68,3'); assert.strictEqual(b.c.view().fields.waist, '');
  });
  await test('B3 emptied form cannot be saved (no rejected op after "saved"); clear message reason', () => {
    const { c, enq } = mk();
    c.setField('w0', '68,4'); c.setField('w0', '');
    assert.strictEqual(c.view().gate.reason, 'empty'); assert.strictEqual(c.save(), null); assert.strictEqual(enq.length, 0);
    const d = mk(); d.c.loadState({ current: { ...CUR, weights: [68.4], waist: null, kcal: null, protein: null, photo: false }, prevWeighIn: null });
    d.c.setField('w0', ''); assert.strictEqual(d.c.view().gate.reason, 'empty'); assert.strictEqual(d.c.save(), null);
    d.c.togglePhoto(); assert.strictEqual(d.c.view().gate.enabled, true, 'photo alone is a value');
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
    assert.strictEqual(c2.view().state.msg, 'Die Screenshot-Erkennung ist noch nicht aktiv. Bitte die Werte von Hand eintragen.');
    assert.deepStrictEqual(calls, ['api_shotSubmit']); assert.strictEqual(enq.length, 0);
    c2.setField('w0', '68,4'); assert.ok(c2.save()); assert.strictEqual(enq.length, 1);
  });
  await test('B2 mock result is flagged (mock:true) and the controller exposes it for the "Testdaten" notice', async () => {
    assert.strictEqual(ShotCore.mockResult(WS).mock, true);
    const { c } = mk(); await c.submitFiles(FILES, 'auto');
    assert.strictEqual(c.view().state.mock, true); assert.ok(/Testdaten/.test(c.view().state.msg));
    const real = mk({ results: [ok({ status: 'done', result: { source_app: 'X', values: [{ field: 'weight', date: WS, value: 68, unit: 'kg', confidence: 0.99 }] } })] });
    await real.c.submitFiles(FILES, 'auto'); assert.strictEqual(real.c.view().state.mock, false);
  });
  await test('B2 ShotCore.mockEnabled only for exactly "1"; availability envelope', () => {
    assert.strictEqual(ShotCore.mockEnabled('1'), true);
    for (const v of [null, undefined, '', '0', 'true', 1, ' 1']) assert.strictEqual(ShotCore.mockEnabled(/** @type {any} */ (v)), false, String(v));
    assert.strictEqual(ShotCore.NOT_AVAILABLE_MSG, 'Die Screenshot-Erkennung ist noch nicht aktiv. Bitte die Werte von Hand eintragen.');
    assert.deepStrictEqual(ShotCore.notAvailable(), { err: { code: 'NOT_AVAILABLE', msg: ShotCore.NOT_AVAILABLE_MSG } });
  });
  await test('B2 Api_shot.gs gates the mock on script property SHOT_MOCK (vm, stubs)', () => {
    const vm = require('vm'); const fs = require('fs'); const path = require('path');
    /** @param {string|null} prop */
    const run = (prop) => {
      const cache = /** @type {Record<string,string>} */ ({});
      const ctx = vm.createContext({ ShotCore, MIN_CLIENT_SCHEMA_V: 1, guard: (/** @type {Function} */ fn) => { const r = fn(); return r.err ? { ok: false, data: null, err: r.err } : { ok: true, data: r.data, err: null }; },
        PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'SHOT_MOCK' ? prop : null) }) },
        CacheService: { getScriptCache: () => ({ put: (/** @type {string} */ k, /** @type {string} */ v) => { cache[k] = v; }, get: (/** @type {string} */ k) => cache[k] || null }) } });
      vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api_shot.gs'), 'utf8'), ctx);
      const payload = { files: [{ name: 'a.jpg', mime: 'image/jpeg', dataB64: '/9j/xxxx', w: 1, h: 1 }], context: { weekStart: WS, kind: 'auto' } };
      return { sub: vm.runInContext('api_shotSubmit', ctx)('job-12345678', payload), res: vm.runInContext('api_shotResult', ctx)('job-12345678') };
    };
    for (const p of [null, '0', '']) { const r = run(p); assert.strictEqual(r.sub.err.code, 'NOT_AVAILABLE'); assert.strictEqual(r.res.err.code, 'NOT_AVAILABLE'); assert.strictEqual(r.sub.err.msg, ShotCore.NOT_AVAILABLE_MSG); }
    const r = run('1'); assert.strictEqual(r.sub.ok, true); assert.strictEqual(r.res.data.result.mock, true);
  });


  if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
  console.log('all client_shot tests passed');
})();
