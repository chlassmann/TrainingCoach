// @ts-check
'use strict';
/**
 * E-10 client: pure helpers of client/outlook.js (week grouping Fr-Do, day formatting, weekday caps, save payload incl.
 * range mode, pendDays/effDay staging merge) + DOM glue: async load re-render, inline segmented control, bulk mode,
 * consolidated transfer (ONE outlook_save op for all open edits). Usage: node tests/client_outlook_test.js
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

test('fmtDay + capOf: German label; cap from RuleParams, fallback 90 when missing', () => {
  assert.strictEqual(T.fmtDay('2026-11-24'), 'Di 24. Nov');
  const P = { 'time.cap.weekday': 90, 'time.cap.weekend': 90 };
  assert.strictEqual(T.capOf('2026-11-23', P), 90); // Mo
  assert.strictEqual(T.capOf('2026-11-28', P), 90); // Sa
  assert.strictEqual(T.capOf('2026-11-29', P), 90); // So
  assert.strictEqual(T.capOf('2026-11-23', {}), 90); // missing params -> fallback 90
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

test('E-10 save(): stages the sheet edit into st.pend (no transfer yet); transfer() sends ALL open edits as ONE consolidated queue op (server validator passes)', () => {
  const ApiCore = require('../server/api_core.js');
  /** @type {Array<{opId:string, type:string, payload:any, createdAt:string}>} */
  const ops = [];
  const ctx = {
    queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { const op = { opId: 'opq' + (ops.length + 1), type: t, payload: p, createdAt: '2026-11-27T10:00:00Z' }; ops.push(op); return op; } },
    call: () => Promise.resolve({ ok: true, data: { days: [], baseRev: 0, today: '2026-11-27', enabled: true } }),
    isoToday: () => '2026-11-27',
  };
  const st = T._st;
  st.today = '2026-11-27'; st.baseRev = 0; st.saving = false; st.msg = ''; st.err = ''; st.offerReplan = false;
  st.sheet = null; st.days = []; st.pend = {}; st.sel = {}; st.bulk = false;
  st.sheet = { Date: '2026-11-28', Training: 'no', Gym_ID: '', Time_Budget_Min: 45, Session_Type_Override: '', Note: '', range: false, from: '', to: '' };
  st.pend = { '2026-11-29': { Training: 'yes' } }; // an inline toggle from earlier must ride along
  TcOutlook.save(ctx, () => {});
  assert.strictEqual(ops.length, 0, 'save() only stages — nothing is sent yet');
  assert.strictEqual(Object.keys(st.pend).length, 2, 'sheet day + earlier inline toggle are both pending');
  assert.strictEqual(st.pend['2026-11-28'].Training, 'no');
  assert.strictEqual(st.sheet, null, 'sheet closed after staging');
  TcOutlook.transfer(ctx, () => {});
  assert.strictEqual(ops.length, 1, 'ONE consolidated queue op for all open edits');
  assert.strictEqual(ops[0].type, 'outlook_save');
  assert.deepStrictEqual(ops[0].payload.days.map((/** @type {any} */ d) => d.Date), ['2026-11-28', '2026-11-29'], 'sorted by date');
  const v = ApiCore.validateOp({ opId: ops[0].opId, type: ops[0].type, payload: ops[0].payload }, { params: {}, rules: { parseWeight: () => ({ parse: 'ok', num: 0 }) } });
  assert.ok(v.ok, 'queue op must pass the server validator: ' + JSON.stringify(v));
  assert.strictEqual(st.offerReplan, true, 'D143: a Training=no in the batch -> replan offer');
  assert.ok(st.msg.includes('Plan anpassen'));
  assert.deepStrictEqual(st.pend, {}, 'pend cleared after transfer');
});

test('P8 manual deload: startDeload enqueues horizon_update {deload:true} with a per-day opId, then reports the outcome', async () => {
  /** @type {any[]} */ const calls = [];
  const ctx = { call: (/** @type {any[]} */ ...a) => { calls.push(a); return Promise.resolve({ data: { jobId: 'J1' } }); } };
  const st = T._st; st.today = '2026-11-27'; st.msg = ''; st.err = ''; st.confirmDeload = true;
  await new Promise((res) => { TcOutlook.startDeload(ctx, () => res(undefined)); });
  assert.deepStrictEqual(calls[0], ['api_enqueueJob', 'horizon_update', { date: '2026-11-27', deload: true }, 'deload_2026-11-27']);
  assert.strictEqual(st.confirmDeload, false);
  assert.ok(st.msg.includes('Deload'), st.msg);
  const bad = { call: () => Promise.resolve({ err: { code: 'VALIDATION', msg: 'Datum ungültig.' } }) };
  await new Promise((res) => { TcOutlook.startDeload(bad, () => res(undefined)); });
  assert.strictEqual(st.err, 'Datum ungültig.');
});

test('manual week re-plan: startReplan enqueues horizon_update under a fresh opId each time (never the weekplan_ key), ignores a double tap, reports the outcome', async () => {
  await new Promise((r) => setTimeout(r, 30)); // TcOutlook state is shared: let the earlier async tests finish first
  /** @type {any[]} */ const calls = [];
  const ctx = { call: (/** @type {any[]} */ ...a) => { calls.push(a); return Promise.resolve({ data: { jobId: 'J2' } }); } };
  const st = T._st; st.today = '2026-11-27'; st.msg = ''; st.err = ''; st.replanning = false;
  await new Promise((res) => { let n = 0; TcOutlook.startReplan(ctx, () => { if (++n === 2) res(undefined); }); });
  assert.deepStrictEqual(calls[0].slice(0, 3), ['api_enqueueJob', 'horizon_update', { date: '2026-11-27' }]);
  assert.ok(/^manual_replan_[a-z0-9_]{8,}$/.test(calls[0][3]) && !/^weekplan_/.test(calls[0][3]), calls[0][3]);
  assert.ok(st.msg.includes('Wochenplan'), st.msg);
  st.replanning = true; TcOutlook.startReplan(ctx, () => {});
  assert.strictEqual(calls.length, 1, 'a second tap while running enqueues nothing');
  st.replanning = false;
  const bad = { call: () => Promise.resolve({ err: { code: 'VALIDATION', msg: 'Datum ungültig.' } }) };
  await new Promise((res) => { let n = 0; TcOutlook.startReplan(bad, () => { if (++n === 2) res(undefined); }); });
  assert.strictEqual(st.err, 'Datum ungültig.');
  const failed = { call: () => Promise.reject(new Error('Firestore: Schreibrecht fehlt')) };
  await new Promise((res) => { let n = 0; TcOutlook.startReplan(failed, () => { if (++n === 2) res(undefined); }); });
  assert.strictEqual(st.err, 'Firestore: Schreibrecht fehlt');
});

test('B4 offerReplan: reports the actual operation status (env.err, created:false), not a blanket success', async () => {
  await new Promise((r) => setTimeout(r, 30));
  const st = T._st; st.today = '2026-11-27'; st.replanOpId = 'replan_abcdefgh';
  const run = (/** @type {any} */ env) => new Promise((res) => { st.offerReplan = true; st.msg = ''; st.err = ''; TcOutlook.offerReplan({ call: () => Promise.resolve(env) }, () => res(undefined)); });
  await run({ err: { code: 'PLAN_FAILED', msg: 'Wochenplan 2026-12-25 konnte nicht erstellt werden.' } });
  assert.strictEqual(st.err, 'Wochenplan 2026-12-25 konnte nicht erstellt werden.');
  assert.strictEqual(st.msg, '', 'no success text on an error');
  assert.strictEqual(st.offerReplan, true, 'the offer stays so the user can retry');
  await run({ data: { jobId: 'J1', created: true, status: 'queued' } });
  assert.ok(st.msg.includes('angestoßen') && !st.err && !st.offerReplan, st.msg);
  await run({ data: { jobId: 'J1', created: false, status: 'running' } });
  assert.ok(st.msg.includes('schon') && !st.err, st.msg);
});

test('F9 offerReplan: after a failed job the retry uses a NEW opId, so the server creates a fresh job', async () => {
  await new Promise((r) => setTimeout(r, 30));
  const st = T._st; st.today = '2026-11-27'; st.replanOpId = 'replan_old'; st.offerReplan = true; st.msg = ''; st.err = '';
  /** @type {string[]} */ const ids = [];
  const ctx = { call: (/** @type {string} */ _fn, /** @type {string} */ _t, /** @type {any} */ _p, /** @type {string} */ opId) => { ids.push(opId); return Promise.resolve(ids.length === 1 ? { data: { jobId: 'J1', created: false, status: 'failed' } } : { data: { jobId: 'J2', created: true, status: 'queued' } }); } };
  await new Promise((res) => TcOutlook.offerReplan(ctx, () => res(undefined)));
  assert.strictEqual(st.offerReplan, true, 'offer stays after a failed job');
  assert.ok(st.err.includes('fehlgeschlagen'), st.err);
  await new Promise((res) => TcOutlook.offerReplan(ctx, () => res(undefined)));
  assert.notStrictEqual(ids[1], ids[0], 'retry must not reuse the failed opId');
  assert.ok(!st.offerReplan && st.msg.includes('angestoßen'), st.msg);
});

test('pendDays: stored values merged with pending overrides, unstored days get defaults, past dates dropped', () => {
  const stored = [{ Date: '2026-11-28', Training: 'yes', Gym_ID: 'GYM_sheraton', Time_Budget_Min: 45, Session_Type_Override: '', Note: 'alt' }];
  const pend = {
    '2026-11-26': { Training: 'no' }, // past -> dropped (server history is read-only, one bad date would reject the batch)
    '2026-11-28': { Training: 'no', Note: '' }, // override on a stored row; empty Note clears it
    '2026-12-05': { Training: 'yes' } // unstored day -> generated defaults for the other fields
  };
  const days = T.pendDays('2026-11-27', stored, pend);
  assert.deepStrictEqual(days.map((/** @type {any} */ d) => d.Date), ['2026-11-28', '2026-12-05'], 'sorted, past dropped');
  assert.strictEqual(days[0].Training, 'no');
  assert.strictEqual(days[0].Gym_ID, 'GYM_sheraton', 'unchanged stored fields ride along');
  assert.strictEqual(days[0].Note, '', 'explicit empty string survives (clears the note)');
  assert.strictEqual(days[1].Time_Budget_Min, '', 'unstored day defaults');
  assert.deepStrictEqual(T.pendDays('2026-11-27', stored, {}), [], 'nothing pending -> empty payload');
});

test('effDay: pending edit overlays the stored row for display', () => {
  const d = { Date: '2026-11-28', Training: 'yes', Gym_ID: 'GYM_x', Time_Budget_Min: 45, Session_Type_Override: '', Note: 'n' };
  assert.strictEqual(T.effDay(d, undefined), d, 'no pending edit -> row as stored');
  assert.deepStrictEqual(T.effDay(d, { Training: 'no' }), { Date: '2026-11-28', Training: 'no', Gym_ID: 'GYM_x', Time_Budget_Min: 45, Session_Type_Override: '', Note: 'n' });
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
    T._st.days = [{ Date: '2026-11-30', Training: 'yes', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: 'Push' }];
    const incomplete = fakeEl(); TcOutlook.renderInto(ctx, incomplete, () => {});
    assert.ok(incomplete.textContent.includes('Standard wird verwendet (letztes Gym / Zeitbudget)'));
    assert.ok(!incomplete.textContent.includes('Push'), 'legacy type is not displayed');
    T._st.days = [{ Date: '2026-11-30', Training: 'auto', Time_Budget_Min: '', Gym_ID: '', Note: '', Session_Type_Override: '' }];
    console.log('ok   renderInto: a finished load re-renders (regression 30.11.2026: "Laden …" never cleared)');

    // ---- inline segmented + bulk mode + consolidated transfer (user request 30.11.2026) ----
    /** @param {any} n @param {(el:any)=>void} fn */
    const walk = (n, fn) => { fn(n); (n.children || []).forEach((/** @type {any} */ c) => walk(c, fn)); };
    /** @param {any} root @param {string} label @returns {any} */
    const byAria = (root, label) => { let f = /** @type {any} */ (null); walk(root, (n) => { if (!f && n.attrs && n.attrs['aria-label'] === label) f = n; }); return f; };
    /** @param {any} root @param {string} txt @returns {any} (fake DOM: every element has tag 'div' — match by text + click listener) */
    const btnText = (root, txt) => { let f = /** @type {any} */ (null); walk(root, (n) => { if (!f && n.textContent === txt && n.listeners && n.listeners.click) f = n; }); return f; };
    /** @type {Array<{opId:string, type:string, payload:any}>} */ const domOps = [];
    // toolbar order: Wochenplan -> Wochenplan neu berechnen -> Mehrfachauswahl -> Aktualisieren
    let wpOpened = 0;
    const ctx2 = {
      isoToday: () => '2026-11-30',
      openWeekPlan: () => { wpOpened++; },
      call: (/** @type {string} */ fn) => {
        if (fn === 'api_formCatalog') return Promise.resolve({ data: { gyms: [{ gymId: 'GYM_sheraton', name: 'Sheraton' }, { gymId: 'GYM_home', name: 'Home' }] } });
        if (fn === 'api_enqueueJob') return Promise.resolve({ data: { jobId: 'JD1', created: true } });
        return Promise.resolve({ data: { days: T._st.days, baseRev: 7, today: '2026-11-30', enabled: true } });
      },
      queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { const op = { opId: 'dom' + (domOps.length + 1), type: t, payload: p }; domOps.push(op); return op; } }
    };
    T._st.pend = {}; T._st.sel = {}; T._st.bulk = false; T._st.msg = ''; T._st.err = ''; T._st.gyms = [{ gymId: 'GYM_sheraton', name: 'Sheraton' }, { gymId: 'GYM_home', name: 'Home' }]; T._st.deloadWeeks = {}; T._st.deloadBusy = {};

    // inline quick-select dropdowns: Zeitbudget, Gym, Training on Di 1. Dez -> pending edit, transfer bar shows 1 open change
    const root3 = fakeEl();
    TcOutlook.renderInto(ctx2, root3, () => { rerenders++; });
    const txt3 = root3.textContent;
    const iWp = txt3.indexOf('Wochenplan');
    const iReplan = txt3.indexOf('Wochenplan neu berechnen');
    const iBulk = txt3.indexOf('Mehrfachauswahl');
    assert.ok(iWp >= 0 && iReplan > iWp && iBulk > iReplan, 'toolbar order: Wochenplan -> Wochenplan neu berechnen -> Mehrfachauswahl');
    btnText(root3, 'Wochenplan').listeners.click[0]();
    assert.strictEqual(wpOpened, 1, 'Wochenplan button in Ausblick opens the week plan popup');

    const deloadChk = byAria(root3, 'Deload starten Woche ab Fr 4. Dez');
    assert.ok(deloadChk && deloadChk.listeners && deloadChk.listeners.change, 'per-week Deload starten checkbox exists for each week');
    deloadChk.listeners.change[0]({ target: { checked: true } });
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(T._st.deloadWeeks['2026-12-04'], true, 'per-week deload checkbox stays checked for that week');

    const timeSel = byAria(root3, 'Zeitbudget Di 1. Dez');
    const gymSel = byAria(root3, 'Gym Di 1. Dez');
    const trainSel = byAria(root3, 'Training Di 1. Dez');
    assert.ok(timeSel && gymSel && trainSel, 'every row carries Zeitbudget, Gym, and Training dropdowns');
    assert.ok(gymSel.textContent.includes('Sheraton'), 'Gym dropdown lists catalog gyms');
    timeSel.listeners.change[0]({ target: { value: '60' } });
    gymSel.listeners.change[0]({ target: { value: 'GYM_sheraton' } });
    trainSel.listeners.change[0]({ target: { value: 'no' } });
    assert.strictEqual(T._st.pend['2026-12-01'].Time_Budget_Min, 60, 'inline Zeitbudget dropdown stages locally');
    assert.strictEqual(T._st.pend['2026-12-01'].Gym_ID, 'GYM_sheraton', 'inline Gym dropdown stages locally');
    assert.strictEqual(T._st.pend['2026-12-01'].Training, 'no', 'inline Training dropdown stages locally');
    const root4 = fakeEl();
    TcOutlook.renderInto(ctx2, root4, () => { rerenders++; });
    assert.ok(root4.textContent.includes('1 Änderung offen'), 'transfer bar counts the open change');
    btnText(root4, 'Übertragen').listeners.click[0]();
    assert.strictEqual(domOps.length, 1, 'one consolidated queue op for the inline change');
    assert.strictEqual(domOps[0].payload.days.length, 1);
    assert.strictEqual(domOps[0].payload.days[0].Date, '2026-12-01');
    assert.strictEqual(domOps[0].payload.days[0].Training, 'no');
    assert.strictEqual(domOps[0].payload.days[0].Gym_ID, 'GYM_sheraton');
    assert.strictEqual(domOps[0].payload.days[0].Time_Budget_Min, 60);
    assert.deepStrictEqual(T._st.pend, {}, 'pend cleared after transfer');

    // bulk: select all 21 days, one "Nein" action for all, ONE transfer op with 21 days
    btnText(root4, 'Mehrfachauswahl').listeners.click[0]();
    assert.strictEqual(T._st.bulk, true, 'bulk mode toggles on');
    const root5 = fakeEl();
    TcOutlook.renderInto(ctx2, root5, () => { rerenders++; });
    let allBox = /** @type {any} */ (null);
    walk(root5, (n) => { if (!allBox && n.textContent.trim() === 'Alle' && n.children && n.children[0] && n.children[0].listeners && n.children[0].listeners.change) allBox = n; });
    assert.ok(allBox, 'bulk bar with select-all exists');
    allBox.children[0].listeners.change[0]({ target: { checked: true } });
    assert.strictEqual(Object.keys(T._st.sel).length, 21, 'select-all marks all 21 days');
    const applyNo = byAria(root5, 'Training für die Auswahl: Nein');
    assert.ok(applyNo, 'bulk apply button for Nein exists');
    applyNo.listeners.click[0]();
    assert.strictEqual(Object.keys(T._st.pend).length, 21, 'one bulk action stages all selected days');
    const root6 = fakeEl();
    TcOutlook.renderInto(ctx2, root6, () => { rerenders++; });
    assert.ok(root6.textContent.includes('21 Änderungen offen'), 'the count reflects the bulk edit');
    btnText(root6, 'Übertragen').listeners.click[0]();
    assert.strictEqual(domOps.length, 2, 'the bulk edit leaves as ONE op too');
    assert.strictEqual(domOps[1].payload.days.length, 21);
    assert.ok(domOps[1].payload.days.every((/** @type {any} */ d) => d.Training === 'no'));
    assert.strictEqual(T._st.bulk, false, 'bulk mode ends after transfer');
    T._st.bulk = false; T._st.sel = {}; T._st.pend = {}; T._st.histByDate = {}; T._st.copyBusy = {};
    // pure copyPrevWeekPlan: copies Training/Gym/Time_Budget_Min/Session_Type_Override from d-7, ignores past days & notes
    const cp = T.copyPrevWeekPlan(
      [{ Date: '2026-12-04' }, { Date: '2026-12-05' }, { Date: '2026-11-29' }],
      {
        '2026-11-27': { Date: '2026-11-27', Training: 'yes', Gym_ID: 'GYM_sheraton', Time_Budget_Min: 60, Session_Type_Override: '', Note: 'einmalig' },
        '2026-11-28': { Date: '2026-11-28', Training: 'no', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '' },
        '2026-11-22': { Date: '2026-11-22', Training: 'yes', Gym_ID: 'GYM_home', Time_Budget_Min: 45 }
      },
      '2026-11-30'
    );
    assert.strictEqual(cp.hasSource, true);
    assert.deepStrictEqual(Object.keys(cp.patches).sort(), ['2026-12-04', '2026-12-05'], 'past target date 2026-11-29 skipped');
    assert.strictEqual(cp.patches['2026-12-04'].Gym_ID, 'GYM_sheraton');
    assert.strictEqual(cp.patches['2026-12-04'].Time_Budget_Min, 60);
    assert.strictEqual('Note' in cp.patches['2026-12-04'], false, 'one-off notes are not copied');

    // DOM: 1-tap "Vorwoche übernehmen" on Week 3 (copies from staged Week 2 with 0 RPC calls) + Week 1 (lazy fetch once)
    /** @type {any[]} */ const prevCalls = [];
    const ctxPrev = {
      isoToday: () => '2026-11-30',
      call: (/** @type {string} */ fn, /** @type {string} */ from, /** @type {string} */ to) => {
        prevCalls.push([fn, from, to]);
        return Promise.resolve({
          data: {
            days: [
              { Date: '2026-11-23', Training: 'yes', Gym_ID: 'GYM_home', Time_Budget_Min: 45, Session_Type_Override: '', Note: 'alt' },
              { Date: '2026-11-25', Training: 'no', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '' }
            ],
            baseRev: 7, today: '2026-11-30', enabled: true
          }
        });
      }
    };
    T._st.today = '2026-11-30'; T._st.days = []; T._st.pend = {}; T._st.histByDate = {}; T._st.copyBusy = {}; T._st.msg = ''; T._st.err = '';
    T.stage('2026-12-04', { Training: 'yes', Gym_ID: 'GYM_sheraton', Time_Budget_Min: 75 }); // Week 2 (Fr 4. Dez)
    const rootPrev = fakeEl();
    TcOutlook.renderInto(ctxPrev, rootPrev, () => {});
    assert.ok(rootPrev.textContent.includes('1× Training'), 'week header shows planned training count');
    const copyW3 = byAria(rootPrev, 'Vorwoche übernehmen für Woche ab Fr 11. Dez');
    assert.ok(copyW3, 'Vorwoche übernehmen button exists per week');
    copyW3.listeners.click[0]();
    assert.strictEqual(prevCalls.length, 0, 'Week 3 copies from in-grid Week 2 with 0 server calls');
    assert.strictEqual(T._st.pend['2026-12-11'].Training, 'yes');
    assert.strictEqual(T._st.pend['2026-12-11'].Gym_ID, 'GYM_sheraton');
    assert.strictEqual(T._st.pend['2026-12-11'].Time_Budget_Min, 75);

    const copyW1 = byAria(rootPrev, 'Vorwoche übernehmen für Woche ab Fr 27. Nov');
    assert.ok(copyW1, 'Vorwoche übernehmen button exists for current week');
    copyW1.listeners.click[0]();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(prevCalls.length, 1, 'Week 1 lazily fetches missing past dates once');
    assert.deepStrictEqual(prevCalls[0], ['api_getOutlook', '2026-11-23', '2026-11-26']);
    assert.strictEqual(T._st.pend['2026-11-30'].Gym_ID, 'GYM_home');
    assert.strictEqual(T._st.pend['2026-11-30'].Time_Budget_Min, 45);
    assert.strictEqual(T._st.pend['2026-12-02'].Training, 'no');

    // DOM: enhanced bulk bar — Mo–Fr quick select + bulk Zeitbudget + bulk Gym
    T._st.pend = {}; T._st.sel = {}; T._st.bulk = true;
    const rootBulk2 = fakeEl();
    TcOutlook.renderInto(ctx2, rootBulk2, () => {});
    const moFrBtn = byAria(rootBulk2, 'Werktage Mo–Fr auswählen');
    assert.ok(moFrBtn, 'Mo–Fr quick-select button exists in bulk bar');
    moFrBtn.listeners.click[0]();
    assert.strictEqual(Object.keys(T._st.sel).length, 15, '21 days from Monday has 15 weekdays Mo-Fr');
    const rootBulk3 = fakeEl();
    TcOutlook.renderInto(ctx2, rootBulk3, () => {});
    const bulkTime = byAria(rootBulk3, 'Zeitbudget für die Auswahl');
    const bulkGym = byAria(rootBulk3, 'Gym für die Auswahl');
    assert.ok(bulkTime && bulkGym, 'bulk Zeitbudget and Gym selectors exist');
    bulkTime.listeners.change[0]({ target: { value: '60' } });
    bulkGym.listeners.change[0]({ target: { value: 'GYM_sheraton' } });
    assert.strictEqual(T._st.pend['2026-11-30'].Time_Budget_Min, 60);
    assert.strictEqual(T._st.pend['2026-11-30'].Gym_ID, 'GYM_sheraton');
    assert.strictEqual(T._st.pend['2026-12-05'], undefined, 'Saturday not selected by Mo–Fr');
    T._st.bulk = false; T._st.sel = {}; T._st.pend = {};
    console.log('ok   Vorwoche uebernehmen + bulk Mo-Fr/Gym/Zeitbudget');
    g.document = prevDoc;
  } catch (e) {
    failed++;
    console.log('FAIL renderInto: a finished load re-renders\n  ' + (/** @type {Error} */ (e).stack));
  }
  try { // D218: weekday-pattern hint
    const st = T._st; st.today = '2026-11-23'; st.enabled = true; st.days = []; st.pend = {}; // Monday
    const pats = [{ dow: 3, planned: 4, missed: 3 }, { dow: 'x', planned: 4, missed: 4 }, { dow: 9, planned: 4, missed: 4 }];
    let hints = T.patternHints(pats, '2026-11-23');
    assert.strictEqual(hints.length, 1, 'invalid dow values are skipped, no endless loop');
    assert.strictEqual(hints[0].nextIso, '2026-11-25');
    assert.ok(/^Mittwoch wurde oft nicht trainiert \(3 von 4/.test(hints[0].text), hints[0].text);
    assert.strictEqual(T.patternHints([{ dow: 1, planned: 3, missed: 3 }], '2026-11-23')[0].nextIso, '2026-11-30', 'today is the flagged weekday: next one is a week away');
    T.stage('2026-11-25', { Training: 'no' });
    assert.strictEqual(T.patternHints(pats, '2026-11-23').length, 0, 'staged "no": hint gone, a second click cannot undo it');
    st.pend = {}; st.days = [{ Date: '2026-11-25', Training: 'no', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '' }];
    assert.strictEqual(T.patternHints(pats, '2026-11-23').length, 0, 'stored "no": no hint');
    st.days = []; st.enabled = false;
    assert.strictEqual(T.patternHints(pats, '2026-11-23').length, 0, 'outlook disabled: no hint');
    st.enabled = true; st.pend = {};
    console.log('ok   patternHints (D218)');
  } catch (e) {
    failed++;
    console.log('FAIL patternHints\n  ' + (/** @type {Error} */ (e).stack));
  }
  if (failed) { console.log('client_outlook: ' + failed + ' FAILED'); process.exit(1); }
  console.log('client_outlook: all ok');
})();
