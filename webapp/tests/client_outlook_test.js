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

test('groupByWeek: rows grouped and sorted by Fr-Do week then date', () => {  const g = T.groupByWeek([
    { Date: '2026-11-26', Training: 'auto' },
    { Date: '2026-11-24', Training: 'yes' },
    { Date: '2026-11-27', Training: 'no' }
  ]);
  assert.deepStrictEqual(g.map((w) => w.weekStart), ['2026-11-20', '2026-11-27']);
  assert.deepStrictEqual(g[0].rows.map((r) => r.Date), ['2026-11-24', '2026-11-26']);
});

test('expandRange: 21 days from today, stored rows overlay their date, nothing stored -> all "auto" (no dead-end list)', () => {
  const empty = T.expandRange('2026-11-30', [], 21);
  assert.strictEqual(empty.length, 21);
  assert.strictEqual(empty[0].Date, '2026-11-30');
  assert.strictEqual(empty[20].Date, '2026-12-20');
  assert.strictEqual(empty[0].Training, 'auto');
  const stored = [{ Date: '2026-12-01', Training: 'no', Time_Budget_Min: 45 }, { Date: '2025-01-01', Training: 'no' }]; // second row outside the range
  const merged = T.expandRange('2026-11-30', stored, 21);
  const dec1 = merged.find((d) => d.Date === '2026-12-01');
  assert.strictEqual(dec1.Training, 'no');
  assert.strictEqual(dec1.Time_Budget_Min, 45, 'stored row wins');
  assert.ok(!merged.some((d) => d.Date === '2025-01-01'), 'rows outside the range are not generated');
  assert.strictEqual(merged.find((d) => d.Date === '2026-12-02').Training, 'auto');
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

// ---- DOM glue: the async load answer must re-render (regression 30.11.2026: the tab stayed at "Laden …" forever) ----

/** @returns {any} minimal element for the module's h() (same shape as tests/client_flow_test.js) */
function fakeEl() {
  /** @type {any} */ const n = { tag: 'div', children: [], attrs: {}, hidden: false, className: '', value: '', _text: '', listeners: {}, parentNode: null,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false } };
  Object.defineProperty(n, 'textContent', { get() { return n._text + n.children.map((/** @type {any} */ c) => c.textContent).join(''); }, set(v) { n._text = String(v); n.children = []; } });
  n.setAttribute = (/** @type {string} */ k, /** @type {string} */ v) => { n.attrs[k] = String(v); };
  n.getAttribute = (/** @type {string} */ k) => (k in n.attrs ? n.attrs[k] : null);
  n.appendChild = (/** @type {any} */ c) => { c.parentNode = n; n.children.push(c); return c; };
  n.addEventListener = (/** @type {string} */ t, /** @type {Function} */ f) => { (n.listeners[t] = n.listeners[t] || []).push(f); };
  n.querySelectorAll = () => [];
  return n;
}

(async () => {
  try {
    const g = /** @type {any} */ (globalThis);
    const prevDoc = g.document;
    g.document = { createElement: () => fakeEl(), createTextNode: (/** @type {string} */ s) => { const t = fakeEl(); t._text = s; return t; }, getElementById: () => null, body: fakeEl() };
    T._st.today = ''; T._st.days = []; T._st.loading = false; T._st.err = ''; T._st.msg = ''; T._st.sheet = null; T._st.gyms = null; T._st.enabled = true; T._st.baseRev = 0; // the earlier save test left the module state populated
    let rerenders = 0;
    const ctx = { isoToday: () => '2026-11-30', call: () => Promise.resolve({ data: { days: [{ Date: '2026-11-30', Training: 'auto', Time_Budget_Min: '', Gym_ID: '', Note: '', Session_Type_Override: '' }], baseRev: 7, today: '2026-11-30', enabled: true } }) };
    const root1 = fakeEl();
    TcOutlook.renderInto(ctx, root1, () => { rerenders++; });
    assert.ok(root1.textContent.includes('Laden …'), 'the first paint shows the loading hint (synchronous)');
    await new Promise((r) => setImmediate(r)); // let load's .then run
    assert.strictEqual(rerenders, 1, 'the arrived answer re-renders exactly once — before the fix nothing ever re-rendered');
    assert.strictEqual(T._st.days.length, 1, 'the day row arrived in the module state');
    const root2 = fakeEl();
    TcOutlook.renderInto(ctx, root2, () => { rerenders++; });
    assert.ok(!root2.textContent.includes('Laden …'), 'the next paint shows the data, not the loading hint');
    assert.ok(root2.textContent.includes('Mo 30. Nov'), 'the day row is painted: ' + root2.textContent.slice(0, 120));
    assert.ok(root2.textContent.includes('Di 1. Dez'), 'the generated grid shows unstored days too — an empty OutlookDays tab is not a dead end');
    console.log('ok   renderInto: a finished load re-renders (regression 30.11.2026: "Laden …" never cleared)');
    g.document = prevDoc;
  } catch (e) {
    failed++;
    console.log('FAIL renderInto: a finished load re-renders\n  ' + (/** @type {Error} */ (e).stack));
  }
  if (failed) { console.log('client_outlook: ' + failed + ' FAILED'); process.exit(1); }
  console.log('client_outlook: all ok');
})();
