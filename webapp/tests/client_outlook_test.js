// @ts-check
'use strict';
/**
 * E-10 client: pure helpers of client/outlook.js (week grouping Fr-Do, day formatting, weekday caps, save payload incl.
 * range mode, opId shape). DOM rendering is NOT covered here (stub context) -> user checks in docs/webapp/handoff/E-10-user-checks.md.
 * Usage: node tests/client_outlook.js
 */
const assert = require('assert');
const TcOutlook = require('../client/outlook.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const T = TcOutlook.__test;

test('weekOf: Fr-Do grouping boundary (Thu vs Fri)', () => {
  assert.strictEqual(T.weekOf('2026-11-20'), '2026-11-20'); // Fr
  assert.strictEqual(T.weekOf('2026-11-26'), '2026-11-20'); // Do
  assert.strictEqual(T.weekOf('2026-11-27'), '2026-11-27'); // next Fr
});

test('fmtDay + capOf: German label, Mo-Fr 60 / Sa-So 75', () => {
  assert.strictEqual(T.fmtDay('2026-11-24'), 'Di 24. Nov');
  assert.strictEqual(T.capOf('2026-11-23'), 60); // Mo
  assert.strictEqual(T.capOf('2026-11-28'), 75); // Sa
  assert.strictEqual(T.capOf('2026-11-29'), 75); // So
});

test('groupByWeek: rows grouped and sorted by Fr-Do week then date', () => {
  const g = T.groupByWeek([
    { Date: '2026-11-26', Training: 'auto' },
    { Date: '2026-11-24', Training: 'yes' },
    { Date: '2026-11-27', Training: 'no' }
  ]);
  assert.deepStrictEqual(g.map((w) => w.weekStart), ['2026-11-20', '2026-11-27']);
  assert.deepStrictEqual(g[0].rows.map((r) => r.Date), ['2026-11-24', '2026-11-26']);
});

test('buildSavePayload: single day passes through; range expands and validates', () => {
  const edit = { Date: '2026-11-24', Training: 'yes', Gym_ID: 'GYM_sheraton', Time_Budget_Min: 45, Session_Type_Override: '', Note: '' };
  const one = T.buildSavePayload(edit, { range: false, from: '', to: '' });
  assert.ok(one.ok && one.days.length === 1 && one.days[0].Date === '2026-11-24');
  const range = T.buildSavePayload(edit, { range: true, from: '2026-11-24', to: '2026-11-28' });
  assert.ok(range.ok, JSON.stringify(range));
  assert.strictEqual(range.days.length, 5);
  assert.strictEqual(range.days[4].Date, '2026-11-28');
  assert.ok(!T.buildSavePayload(edit, { range: true, from: '2026-11-28', to: '2026-11-24' }).ok);
  assert.ok(!T.buildSavePayload(edit, { range: true, from: '2026-11-01', to: '2026-12-31' }).ok);
  assert.ok(!T.buildSavePayload(edit, { range: true, from: 'x', to: '2026-11-24' }).ok);
});

test('newOpId: unique, 8+ chars, charset-safe', () => {
  const a = T.newOpId(), b = T.newOpId();
  assert.ok(a !== b);
  assert.ok(/^[A-Za-z0-9_.:-]{8,64}$/.test(a), a);
});

test('E-10 (D152) save(): enqueues queue op outlook_save (offline-capable, no direct call), op passes the server validator; D143 replan offer on Training=no', () => {
  const ApiCore = require('../server/api_core.js');
  /** @type {Array<{opId:string, type:string, payload:any, createdAt:string}>} */
  const ops = [];
  const ctx = {
    queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { const op = { opId: 'opq' + (ops.length + 1), type: t, payload: p, createdAt: '2026-11-27T10:00:00Z' }; ops.push(op); return op; } },
    call: () => Promise.resolve({ ok: true, data: { days: [], baseRev: 0, today: '2026-11-27', enabled: true } }),
    isoToday: () => '2026-11-27',
  };
  const st = T._st;
  st.sheet = { Date: '2026-11-28', Training: 'no', Gym_ID: '', Time_Budget_Min: 45, Session_Type_Override: '', Note: '', range: false, from: '', to: '' };
  st.today = '2026-11-27'; st.baseRev = 0; st.saving = false; st.msg = ''; st.err = ''; st.offerReplan = false;
  TcOutlook.save(ctx, () => {});
  assert.strictEqual(ops.length, 1, 'one queued op, no direct api_saveOutlook call needed');
  assert.strictEqual(ops[0].type, 'outlook_save');
  const v = ApiCore.validateOp({ opId: ops[0].opId, type: ops[0].type, payload: ops[0].payload }, { params: {}, rules: { parseWeight: () => ({ parse: 'ok', num: 0 }) } });
  assert.ok(v.ok, 'queue op must pass the server validator: ' + JSON.stringify(v));
  assert.strictEqual(st.offerReplan, true, 'D143: Training=no -> replan offer');
  assert.ok(st.msg.includes('Plan anpassen'));
  assert.strictEqual(st.sheet, null, 'sheet closed after enqueue');
});

if (failed) { console.log('client_outlook: ' + failed + ' FAILED'); process.exit(1); }
console.log('client_outlook: all ok');
