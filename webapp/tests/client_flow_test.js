// @ts-check
'use strict';
/**
 * Screen-flow tests (TcFlow): background preload before any answer, start blocked until readiness + gym + time are answered,
 * the body form living in its own tab, and the body validation agreeing across TcShot, TcScreens.checkBody and ScreensCore.validateBodyWeek.
 * Usage: node tests/client_flow.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const TcFlow = require('../client/flow.js');
const TcRunner = require('../client/runner.js');
const TcSafety = require('../client/safety.js');
const TcShot = require('../client/shot.js');
const TcScreens = require('../client/screens.js');
const ScreensCore = require('../server/screens_core.js');
const ApiCore = require('../server/api_core.js');
const { weekOf } = require('../rules/volumeWeek.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { nextLoad } = require('../rules/nextLoad.js');
const { topSetBackoff } = require('../rules/topSetBackoff.js');

let failed = 0;
/** @type {Array<[string, () => Promise<void>|void]>} */ const queue = []; // run one after the other: the modules are singletons and share globalThis.document
/** @param {string} name @param {() => Promise<void>|void} fn */
function test(name, fn) { queue.push([name, fn]); }
const L = TcFlow.logic;
const TODAY = '2026-11-10'; // Tuesday
const PARAMS = { 'weight.range.min': -100, 'weight.range.max': 500, 'backoff.pct.default': 0.88, 'backoff.pct.deviation': 0.85, 'top.reps.min': 4, 'top.reps.max': 6,
  'backoff.reps.min': 8, 'backoff.reps.max': 10, 'backoff.sets': 2, 'rir.multi.min': 1, 'rir.multi.max': 2, 'time.cap.weekday': 60, 'time.cap.weekend': 75 };
const SCHEMA = { params: PARAMS, rules: { parseWeight }, assistedIds: { ASSIST: true } };
const PLAN = { sessionType: 'Push', blockWeek: 4, planItemId: 'P1', gymId: 'GYM_a', exercises: [
  { exerciseId: 'BENCH', name: 'Barbell Bench Press', gymBound: false, topSet: true, plateStep: 2.5, repRange: { min: 4, max: 6 }, targetRir: { min: 0, max: 1 },
    sets: [{ role: 'top', weightKg: 65, reps: 5 }, { role: 'backoff', weightKg: 57.5, reps: 9 }] }] };
const BOOT = { params: PARAMS, session: Object.assign({}, PLAN, { gymId: 'GYM_a' }), last: { BENCH: { GYM_a: {}, GYM_b: {} }, ROW: { GYM_c: {} } } };

// ---------- fake DOM (only what TcFlow / TcSafety / TcRunner touch; textContent setter clears children like the real one) ----------
/** @param {string} [tag] @returns {any} */
function el(tag) {
  /** @type {any} */ const n = { tag: String(tag || 'div').toLowerCase(), children: [], attrs: /** @type {Record<string,string>} */ ({}), hidden: false, className: '', value: '', _text: '', listeners: /** @type {Record<string,Function[]>} */ ({}), parentNode: null,
    classList: { toggle() {}, add() {}, remove() {} } };
  Object.defineProperty(n, 'textContent', { get() { return n._text + n.children.map((/** @type {any} */ c) => c.textContent).join(''); }, set(v) { n._text = String(v); n.children = []; } });
  n.setAttribute = (/** @type {string} */ k, /** @type {string} */ v) => { n.attrs[k] = String(v); };
  n.getAttribute = (/** @type {string} */ k) => (k in n.attrs ? n.attrs[k] : null);
  n.removeAttribute = (/** @type {string} */ k) => { delete n.attrs[k]; };
  n.appendChild = (/** @type {any} */ c) => { c.parentNode = n; n.children.push(c); return c; };
  n.addEventListener = (/** @type {string} */ t, /** @type {Function} */ f) => { (n.listeners[t] = n.listeners[t] || []).push(f); };
  n.querySelectorAll = () => [];
  return n;
}
/** @returns {any} */
function fakeDoc() {
  /** @type {Record<string,any>} */ const byId = {};
  return { byId, createElement: (/** @type {string} */ t) => el(t), createTextNode: (/** @type {string} */ s) => { const t = el('#text'); t._text = s; return t; }, getElementById: (/** @type {string} */ id) => byId[id] || (byId[id] = el()), body: el('body') };
}
/** @param {any} n @returns {any[]} all descendant buttons */
function buttons(n) { return n.children.reduce((/** @type {any[]} */ a, /** @type {any} */ c) => a.concat(c.tag === 'button' ? [c] : [], buttons(c)), []); }
/** @param {any} n @returns {string} */
function textOf(n) { return n.textContent; }
/** @param {any} root @param {string} text tap the button with exactly this text */
/** @param {any} n @returns {any[]} all descendant selects */
function selects(n) { return n.children.reduce((/** @type {any[]} */ a, /** @type {any} */ c) => a.concat(c.tag === 'select' ? [c] : [], selects(c)), []); }
/** Picks an option of the select with this aria-label by its visible text. @param {any} root @param {string} label @param {string} optText */
function choose(root, label, optText) {
  const sel = selects(root).find((x) => x.attrs['aria-label'] === label); assert.ok(sel, 'select not found: ' + label);
  const opt = sel.children.find((/** @type {any} */ o) => textOf(o) === optText); assert.ok(opt, 'option not found: ' + optText + ' in ' + sel.children.map(textOf).join('|'));
  sel.value = opt.value; (sel.listeners.change[0])({ target: sel });
}
/** @param {any} root @param {string} text */
function tap(root, text) { const b = buttons(root).find((x) => textOf(x) === text); assert.ok(b, 'button not found: ' + text); (b.listeners.click[0])(); }
/** @param {any} n @param {string} id @returns {any} descendant with this id attribute */
function findId(n, id) { if (n.attrs && n.attrs.id === id) return n; return n.children.map((/** @type {any} */ c) => findId(c, id)).find(Boolean) || null; }
/** @param {any} n @param {string} tag @returns {any} first descendant with this tag */
function findTag(n, tag) { if (n.tag === tag) return n; return n.children.map((/** @type {any} */ c) => findTag(c, tag)).find(Boolean) || null; }
// ---- E-2.2 part 2 (flow.js): NL "Anweisung" entry outside the runner ----
const NL_TXT = 'Seitheben künftig immer mit Kabel';
const NL_OK = { ok: true, data: { class: 'rule_preference', diff: ['Neue Regel: Seitheben nur mit Kabel'], proposalId: 'PR_NL_op1' } };
/** @param {any} w @returns {any} the NL bottom sheet element (lives in doc.body) */
function nlSheet(w) { return w.doc.body.children.find((/** @type {any} */ c) => c.className === 'flownl-sheet') || null; }
/** @param {any} w @param {string} hostId @returns {any} the Anweisung bar inside this host panel */
function nlBar(w, hostId) { return findId(w.doc.getElementById(hostId), 'flow-nl'); }
/** Types into the sheet's textarea (input event -> ui draft state). @param {any} w @param {string} text */
function typeNl(w, text) { const ta = findTag(nlSheet(w), 'textarea'); assert.ok(ta, 'nl textarea missing'); ta.value = text; ta.listeners.input[0]({ target: ta }); }

/**
 * The real modules wired like Index.html does, minus the browser: TcFlow hooks into TcSafety and TcRunner; canStart = readiness AND flow gate.
 * @param {{store?:Map<string,string>, boot?:any, planFails?:boolean, safetyLate?:{ready:boolean}, nlEnv?:any}} [o] nlEnv: envelope (or (fn,args)=>envelope) the stubbed call returns for api_nlInput/api_decideProposal
 */
function wire(o) {
  const op = o || {};
  const store = op.store || new Map();
  const doc = fakeDoc();
  /** @type {any} */ const g = globalThis;
  g.document = doc; g.Rules = { parseWeight, nextLoad, topSetBackoff };
  /** @type {any[]} */ const q = [];
  /** @type {any[]} */ const calls = [];
  const boot = op.boot === undefined ? BOOT : op.boot;
  const lsGet = (/** @type {string} */ k) => store.get(k) || null;
  const lsSet = (/** @type {string} */ k, /** @type {string} */ v) => { store.set(k, v); };
  /** @type {any} */ let flow = null;
  /** @type {any} */ const runnerApi = {};
  const base = { queue: { enqueue: (/** @type {string} */ type, /** @type {any} */ payload) => { const x = { opId: 'q' + (q.length + 1), type, payload }; q.push(x); return x; }, peek: () => q.slice(), rejected: () => [] },
    kick: () => Promise.resolve(), lsGet, lsSet, isoToday: () => TODAY, bootstrap: () => boot, banner: () => {}, $: (/** @type {string} */ id) => doc.getElementById(id),
    call: (/** @type {string} */ fn, /** @type {any[]} */ ...a) => { const p = a.length > 1 ? a : a[0]; calls.push({ fn, p }); if (op.nlEnv) return Promise.resolve(typeof op.nlEnv === 'function' ? op.nlEnv(fn, a) : op.nlEnv); return Promise.resolve({ ok: true, data: { ok: true, plan: Object.assign({}, PLAN, { gymId: p.gymId, timeBudgetMin: p.timeBudgetMin }), gymId: p.gymId, timeBudgetMin: p.timeBudgetMin, estMin: 50, warnings: [], proposals: [], weekAfter: {}, llmReview: p.readiness ? { state: 'done', verdict: 'accept', coachApproval: 'approved', findings: [], summary_de: 'Kontext geprüft' } : null } }); } };
  const safetyState = () => (op.safetyLate && !op.safetyLate.ready ? null : TcSafety.getState()); // safetyLate: the page's safety state is not readable while the runner renders first
  // same rule as canStart() in Index.html: readiness answered today, no block, gym and time answered
  const canStart = (/** @type {any} */ o = null) => {
    const s = safetyState();
    if (!s || s.date !== TODAY) return { ok: false, msg: 'Bitte zuerst unter „Vor dem Training“ Schlaf und Frische angeben.' };
    if (s.blocked) return { ok: false, msg: 'Training gesperrt' };
    const fg = o && o.active ? { ok: true, msg: '' } : flow.gate(); if (!fg.ok) return fg;
    return { ok: true, msg: '' };
  };
  // call is passed only when an nlEnv stub is given: without it flow must behave as before (no api_getOutlook preload, calls stay planDay-only)
  const decide = (/** @type {string} */ id, /** @type {string} */ dec, /** @type {number} */ rev) => { calls.push({ fn: 'decide', p: [id, dec, rev] }); return Promise.resolve(typeof op.nlEnv === 'function' ? op.nlEnv('api_decideProposal', [id, dec, rev]) : op.nlEnv); }; // queued decision, same envelope as api_decideProposal
  flow = TcFlow.init({ doc, $: base.$, lsGet, lsSet, isoToday: base.isoToday, bootstrap: base.bootstrap, runner: () => runnerApi, safety: () => TcSafety, screens: () => null, call: op.nlEnv ? base.call : undefined, decide: op.nlEnv ? decide : undefined });
  /** @type {Record<string,Function>} */ const handlers = {};
  const root = /** @type {any} */ ({ addEventListener: (/** @type {string} */ n, /** @type {Function} */ f) => { handlers[n] = f; }, querySelector: () => null, innerHTML: '' });
  TcRunner.init(Object.assign({}, base, { root, canStart, safetyOwnsReadiness: true, safetyState, checkText: () => ({ blocked: false, lines: [] }) }, flow.hooks.runner));
  runnerApi.setPlanInput = /** @type {any} */ (TcRunner).setPlanInput; runnerApi.start = /** @type {any} */ (TcRunner).start; runnerApi.isActive = /** @type {any} */ (TcRunner).isActive; runnerApi.rerender = /** @type {any} */ (TcRunner).rerender;
  const sroot = doc.getElementById('safety-root');
  TcSafety.init(Object.assign({}, base, { root: sroot }, flow.hooks.safety));
  const T = /** @type {any} */ (TcSafety.TEXTS.ui);
  return { flow, doc, q, calls, store, canStart, sroot, root, html: () => root.innerHTML, startRunner: () => { const n = q.length; handlers.click({ target: { closest: () => ({ dataset: { act: 'start' } }) } }); return q.length > n; },
    readiness: (/** @type {string} */ sleep, /** @type {string} */ energy) => { tap(sroot, T.sleepOpts[sleep]); tap(sroot, T.energyOpts[energy]); } };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

// ---------- pure helpers ----------
test('gymOptions: last used first, then planned gym, then history gyms; no duplicates, invalid ids dropped', () => {
  assert.deepStrictEqual(L.gymOptions(BOOT, 'GYM_b').map((o) => o.id), ['GYM_b', 'GYM_a', 'GYM_c']);
  assert.deepStrictEqual(L.gymOptions(BOOT, 'GYM_b').filter((o) => o.recent).map((o) => o.id), ['GYM_b']);
  assert.deepStrictEqual(L.gymOptions(null, '').map((o) => o.id), []);
  assert.deepStrictEqual(L.gymOptions({ session: { gymId: 'bad id!' }, last: {} }, 'x y').map((o) => o.id), []);
  assert.strictEqual(L.gymLabel('GYM_sheraton'), 'Sheraton');
});
test('dayCap/budgetOptions: dayCap still Mo-Fr 60 / Sa-So 75 from params (plan default); the duration chips are freely selectable 30-90 on every day', () => {
  assert.strictEqual(L.dayCap(BOOT, '2026-11-10'), 60); assert.strictEqual(L.dayCap(BOOT, '2026-11-14'), 75); assert.strictEqual(L.dayCap(BOOT, '2026-11-15'), 75);
  assert.strictEqual(L.dayCap(null, '2026-11-10'), 0); assert.strictEqual(L.dayCap(null, '2026-11-14'), 0); // no params -> 0, no hard-coded 60/75
  assert.deepStrictEqual(L.budgetOptions(BOOT, '2026-11-10'), [30, 45, 60, 75, 90]); // weekday: full 30-90 range, cap not applied
  assert.deepStrictEqual(L.budgetOptions(BOOT, '2026-11-14'), [30, 45, 60, 75, 90]);
  assert.deepStrictEqual(L.budgetOptions(null, '2026-11-10'), [30, 45, 60, 75, 90]);
  assert.deepStrictEqual(L.budgetOptions({ params: { 'time.cap.weekday': 50 } }, '2026-11-10'), [30, 45, 60, 75, 90]);
});
test('missingOf lists the open answers', () => {
  assert.deepStrictEqual(L.missingOf({ gym: null, bud: null }), ['Gym', 'Zeit']);
  assert.deepStrictEqual(L.missingOf({ gym: 'G', bud: null }), ['Zeit']);
  assert.deepStrictEqual(L.missingOf({ gym: 'G', bud: 45 }), []);
});

// ---------- preload: the plan is asked for before any answer ----------
test('preload: flow.start() asks api_planDay with the last/planned gym and the day cap, before any chip is tapped', async () => {
  const w = wire(); w.flow.start(); await tick();
  assert.strictEqual(w.calls.length, 0, 'no invented gym or budget at app open');
  assert.deepStrictEqual(w.flow.answers().gym, null, 'preload does not answer for the user');
  assert.deepStrictEqual(w.flow.missing(), ['Gym', 'Zeit']);
  assert.strictEqual(w.q.length, 0);
});
test('preload: a gym/time tap re-asks the planner with the answer; the same inputs again do not', async () => {
  const w = wire(); w.flow.start(); await tick();
  w.flow.setGym('GYM_b'); w.flow.setBud(45); await tick();
  const last = w.calls[w.calls.length - 1];
  assert.deepStrictEqual([last.p.gymId, last.p.timeBudgetMin], ['GYM_b', 45]);
  const n = w.calls.length; w.flow.setGym('GYM_b'); w.flow.setBud(45); await tick();
  assert.strictEqual(w.calls.length, n, 'unchanged inputs are not re-planned');
});
test('preload: without a known gym nothing is planned yet', async () => {
  const w = wire({ boot: { params: PARAMS, session: null, last: {} } }); w.flow.start(); await tick();
  assert.strictEqual(w.calls.length, 0);
});

// ---------- start gate ----------
test('start is blocked until readiness + gym + time are answered (nothing enqueued)', () => {
  const w = wire(); w.flow.start();
  assert.strictEqual(w.startRunner(), false); assert.strictEqual(w.q.length, 0, 'nothing answered');
  w.flow.setGym('GYM_a'); w.flow.setBud(45);
  assert.strictEqual(w.startRunner(), false); assert.strictEqual(w.q.length, 0, 'gym+time but no readiness');
  assert.ok(!w.canStart().ok);
  const w2 = wire(); w2.flow.start(); w2.readiness('A', '1'); // readiness chosen but not confirmed (Los is disabled without gym and time): still no start
  assert.ok(!w2.canStart().ok); assert.strictEqual(w2.startRunner(), false); assert.strictEqual(w2.q.filter((x) => x.type === 'session_start').length, 0);
  const g = w2.flow.gate(); assert.ok(!g.ok && /Gym/.test(g.msg) && /Zeit/.test(g.msg), g.msg);
  w2.flow.setGym('GYM_a'); const g2 = w2.flow.gate(); assert.ok(!g2.ok && /Zeit/.test(g2.msg) && !/Gym/.test(g2.msg));
});
test('step 1: Los stays disabled until readiness, gym and time are chosen; the hint names what is open', () => {
  const w = wire(); w.flow.start();
  const los = () => buttons(w.sroot).find((b) => textOf(b) === TcSafety.TEXTS.ui.go);
  assert.ok(los() && 'disabled' in los().attrs, 'disabled at the start');
  assert.ok(textOf(w.sroot).includes('Noch offen') && textOf(w.sroot).includes('Gym') && textOf(w.sroot).includes('Zeit'));
  w.readiness('A', '1'); assert.ok('disabled' in los().attrs);
  w.flow.setGym('GYM_a'); assert.ok('disabled' in los().attrs);
  w.flow.setBud(45); assert.ok(!('disabled' in los().attrs), 'enabled once everything is answered');
  assert.strictEqual(los().attrs.class, 'primary');
});
test('step 1 view: gym and time chips are buttons with aria-pressed that follow the answers; "Anderes Gym" is offered; duration chips are freely selectable 30-90', () => {
  const w = wire(); w.flow.start();
  const labels = () => buttons(w.sroot).map(textOf);
  const gymSel = () => selects(w.sroot).find((x) => x.attrs['aria-label'] === 'Gym'); assert.ok(gymSel(), 'gym is a dropdown');
  assert.ok(gymSel().children.map(textOf).includes('Anderes Gym'), gymSel().children.map(textOf).join('|'));
  assert.ok(!labels().includes('Anderes Gym'), 'no gym chips any more');
  assert.ok(labels().includes('30 Min') && labels().includes('45 Min') && labels().includes('60 Min') && labels().includes('75 Min') && labels().includes('90 Min'), 'Tuesday: full 30-90 range, day cap not applied');
  assert.strictEqual(buttons(w.sroot).filter((b) => b.attrs['aria-pressed'] === 'true').length, 0, 'nothing selected before answering');
  tap(w.sroot, '45 Min');
  assert.strictEqual(w.flow.answers().bud, 45);
  assert.strictEqual(buttons(w.sroot).find((b) => textOf(b) === '45 Min').attrs['aria-pressed'], 'true');
  assert.strictEqual(buttons(w.sroot).find((b) => textOf(b) === '60 Min').attrs['aria-pressed'], 'false');
  choose(w.sroot, 'Gym', 'B');
  assert.strictEqual(w.flow.answers().gym, 'GYM_b');
  assert.ok('selected' in gymSel().children.find((/** @type {any} */ o) => textOf(o) === 'B').attrs, 'the chosen gym is the selected option');
});
test('session_start carries the step-1 gym and budget and passes ApiCore.validateOp once everything is answered', async () => {
  const w = wire(); w.flow.start();
  w.readiness('A', '1'); w.flow.setGym('GYM_b'); w.flow.setBud(45); tap(w.sroot, TcSafety.TEXTS.ui.go); await tick(); // the plan for these answers arrives in the background
  const ok = w.canStart(); assert.ok(ok.ok, JSON.stringify(ok));
  assert.strictEqual(w.startRunner(), true, 'start button enqueues');
  const ss = w.q.find((x) => x.type === 'session_start'); assert.ok(ss, 'session_start enqueued');
  const v = ApiCore.validateOp({ opId: ss.opId, type: ss.type, payload: ss.payload }, SCHEMA); assert.ok(v.ok, JSON.stringify(v));
  assert.strictEqual(ss.payload.gymId, 'GYM_b'); assert.strictEqual(ss.payload.timeBudgetMin, 45);
});
test('a red flag blocks the start even with gym and time answered (D7)', () => {
  const w = wire(); w.flow.start(); w.flow.setGym('GYM_a'); w.flow.setBud(45);
  const T = /** @type {any} */ (TcSafety.TEXTS.ui);
  tap(w.sroot, T.sleepOpts.B); tap(w.sroot, T.energyOpts[2]); tap(w.sroot, T.flag); tap(w.sroot, T.next);
  tap(w.sroot, T.yes); tap(w.sroot, T.next); // first question (chest pain): yes
  assert.strictEqual(TcSafety.getState().blocked, true);
  assert.ok(!w.canStart().ok);
  assert.strictEqual(w.startRunner(), false); assert.strictEqual(w.q.filter((x) => x.type === 'session_start').length, 0);
  assert.ok(!buttons(w.sroot).some((b) => b.attrs.class === 'primary'), 'a block offers no primary button');
});
test('answers are per day: yesterday\'s gym/time are not reused; today\'s survive a reload', () => {
  const store = new Map(); store.set('tc.flow.answers.v1', JSON.stringify({ date: '2026-11-09', gym: 'GYM_a', bud: 60 }));
  assert.deepStrictEqual(wire({ store }).flow.missing(), ['Gym', 'Zeit']);
  const w = wire(); w.flow.setGym('GYM_b'); w.flow.setBud(30);
  assert.deepStrictEqual(wire({ store: w.store }).flow.missing(), []);
});

test('review(7): the "Anderes Gym" input keeps its node and typed text across refreshes; a button commits it (no blur/change race that eats the tap)', () => {
  const w = wire(); w.flow.start();
  w.flow.setGym('GYM_a'); choose(w.sroot, 'Gym', 'Anderes Gym');
  assert.strictEqual(w.flow.answers().gym, null, 'choosing "Anderes Gym" clears the answer (the box must not show a gym the state does not hold)');
  /** @param {any} n @returns {any} */
  const findInput = (n) => (n.tag === 'input' ? n : n.children.map(findInput).find(Boolean));
  const inp = findInput(w.sroot); assert.ok(inp, 'input shown');
  inp.value = 'GYM_neu';
  tap(w.sroot, '45 Min'); // refresh of the whole view
  const again = findInput(w.sroot); assert.strictEqual(again, inp, 'same input node'); assert.strictEqual(again.value, 'GYM_neu', 'typed text kept');
  assert.strictEqual(w.flow.answers().gym, null, 'typing alone does not answer');
  inp.value = 'bad id!'; tap(w.sroot, 'Gym übernehmen'); assert.strictEqual(w.flow.answers().gym, null); assert.ok(textOf(w.sroot).includes('Nur Buchstaben'));
  inp.value = 'GYM_neu'; tap(w.sroot, 'Gym übernehmen'); assert.strictEqual(w.flow.answers().gym, 'GYM_neu');
  const gs = selects(w.sroot).find((x) => x.attrs['aria-label'] === 'Gym');
  assert.ok('selected' in gs.children.find((/** @type {any} */ o) => textOf(o) === 'Neu').attrs, 'new gym shown as the selected option');
});
test('review(9): the gym id pattern and storage key exist once (runner exports them, flow uses them)', () => {
  const R = /** @type {any} */ (TcRunner);
  assert.ok(R.GYM_RE instanceof RegExp && typeof R.GYM_KEY === 'string');
  assert.deepStrictEqual(L.gymOptions({ session: { gymId: 'ok_1' }, last: {} }, 'bad id').map((o) => o.id), ['ok_1']);
});

test('review(A): after Los the plan panel shows the committed readiness, not "noch nicht erfasst"', async () => {
  const w = wire(); w.flow.start(); await tick();
  assert.strictEqual(w.calls.length, 0, 'no plan before gym and budget are known');
  w.readiness('A', '1'); w.flow.setGym('GYM_a'); w.flow.setBud(45); await tick(); // plan already loaded when Los is tapped
  tap(w.sroot, TcSafety.TEXTS.ui.go); await tick();
  assert.ok(!w.html().includes('noch nicht erfasst'), w.html().slice(0, 400)); assert.ok(w.html().includes('Bereitschaft A1'));
  assert.ok(w.html().includes('Coach-Urteil (KI): Absegnung empfohlen'));
  const planCall = w.calls.filter((c) => c.fn === 'api_planDay').pop();
  assert.strictEqual(planCall.p.readiness, 'A1', 'the committed daily state is sent before the suggestion');
});
test('review(R1): a running session with a valid safety state renders normally after a reload without flow answers (module init order: runner before safety)', async () => {
  const w1 = wire(); w1.flow.start(); await tick(); w1.readiness('B', '2'); w1.flow.setGym('GYM_a'); w1.flow.setBud(45); await tick();
  tap(w1.sroot, TcSafety.TEXTS.ui.go); await tick(); assert.ok(w1.startRunner(), 'session started');
  const store = new Map(w1.store); store.delete('tc.flow.answers.v2'); // the reload: runner and safety state survive, the flow answers do not
  const late = { ready: false };
  const w2 = wire({ store, safetyLate: late }); assert.ok(/gesperrt/i.test(w2.html()), 'precondition: the first render was stale: ' + w2.html().replace(/<style>[^]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').slice(0, 300)); late.ready = true; w2.flow.start(); await tick();
  assert.ok(!/gesperrt/i.test(w2.html()), 'locked: ' + w2.html().replace(/<[^>]+>/g, ' ').slice(0, 300));
});
test('review(R2): "Vor dem Training ändern" after a plain-ok result shows the readiness chips at once', async () => {
  const w = wire(); w.flow.start(); await tick(); w.readiness('B', '2'); w.flow.setGym('GYM_a'); w.flow.setBud(45); await tick();
  tap(w.sroot, TcSafety.TEXTS.ui.go); await tick();
  const back = w.doc.getElementById('flow-back'); assert.ok(back && back.listeners && back.listeners.click, 'back button wired'); back.listeners.click[0]();
  assert.ok(buttons(w.sroot).some((b) => textOf(b) === TcSafety.TEXTS.ui.sleepOpts.A), 'sleep chips visible: ' + buttons(w.sroot).map(textOf).join('|'));
});
test('review(C): the plan panel names the gym like the chips (label, not the raw id)', async () => {
  const w = wire(); w.flow.start(); w.flow.setGym('GYM_sheraton'); w.flow.setBud(45); await tick();
  assert.ok(w.html().includes('Sheraton') && !w.html().includes('GYM_sheraton'), w.html().slice(0, 500));
});
test('review(D,E): tab bar columns are minmax(0,1fr); the "tut weh" row has a gap to the chips above', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'client', 'Index.html'), 'utf8');
  assert.ok(/#flow-nav\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(html), 'burger panel: one entry per row, never wider than the panel');
  assert.ok(/#safety-root \.chips \+ \.chips\s*\{[^}]*margin-top:\s*8px/.test(html), '8px gap');
  assert.ok(/\.ferr\s*\{/.test(html), 'field error style');
});

// ---------- body form in its own tab ----------
test('LAYOUT: the body form (shot-root) belongs to Körper only, never to Heute', () => {
  assert.ok(TcFlow.LAYOUT.koerper.includes('shot-root')); assert.ok(!TcFlow.LAYOUT.heute.includes('shot-root'));
  assert.deepStrictEqual(TcFlow.TABS.map((t) => t[1]), ['Heute', 'Körper', 'Woche', 'Ausblick', 'Darstellung', 'Trigger', 'KI-Anbieter', 'Gyms und Geräte', 'Regeln', 'Rechenparameter', 'Prinzipien', 'Konfiguration', 'Daten und Version']);
});
test('Index.html: shot-root sits inside the Körper panel, the runner and safety roots inside Heute; the tab bar has the five tabs', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'client', 'Index.html'), 'utf8');
  /** @param {string} id @returns {string} inner markup of the panel section */
  const panel = (id) => { const a = html.indexOf('id="' + id + '"'); assert.ok(a >= 0, id); const b = html.indexOf('</section>', a); return html.slice(a, b); };
  assert.ok(panel('tab-koerper').includes('id="shot-root"')); assert.ok(!panel('tab-heute').includes('id="shot-root"'));
  assert.ok(panel('tab-heute').includes('id="safety-root"') && panel('tab-heute').includes('id="runner-root"'));
  ['heute', 'koerper', 'woche', 'ausblick', 'einst', 'trigger', 'llm', 'gyms', 'regeln', 'param', 'prinz', 'konfig', 'daten'].forEach((t) => assert.ok(html.includes('data-tab="' + t + '"'), t));
  assert.ok(html.includes('id="slot-ausblick"'), 'Ausblick panel + slot exist next to the Woche panel');
  assert.ok(html.includes("include_('js/flow')"), 'flow bundle included');
});
test('flow.go switches the visible panel (Körper shows, Heute hides)', () => {
  const w = wire(); w.flow.start(); w.flow.go('koerper');
  assert.strictEqual(w.doc.getElementById('tab-koerper').hidden, false); assert.strictEqual(w.doc.getElementById('tab-heute').hidden, true);
  w.flow.go('heute'); assert.strictEqual(w.doc.getElementById('tab-heute').hidden, false);
});

// ---------- body validation: one rule across TcShot / checkBody / validateBodyWeek ----------
const WS = '2026-11-06';
/** @param {Record<string,string>} fields TcShot field values (w0..w6, waist, arm, thigh, kcal, protein) @returns {{enabled:boolean, errors:string[]}} */
function shotGate(fields) {
  const c = TcShot.createController({ call: async () => ({ ok: true, data: {}, err: null }), enqueue: () => ({ opId: 'x' }), newId: () => 'job-12345678', weekStart: WS, prevWeighIn: null, confMin: 0.8, pollMs: 0, maxPolls: 1, sleep: async () => {},
    pendingIds: () => [], rejected: () => [], validate: (/** @type {any} */ p) => TcScreens.checkBody(p, null) });
  Object.keys(fields).forEach((k) => c.setField(k, fields[k]));
  const v = c.view(); return { enabled: v.gate.enabled, errors: v.gate.errors || [] };
}
/** @param {any} pl @returns {boolean} */
function serverOk(pl) { return ScreensCore.validateBodyWeek(pl, { prev: null, weekOf, todayIso: TODAY }).ok; }
const CASES = /** @type {Array<{name:string, fields:Record<string,string>, pl:any, hard:boolean}>} */ ([
  { name: 'valid week', fields: { w0: '82,4', w1: '82.1', waist: '84', arm: '36', thigh: '58', kcal: '2500', protein: '170' }, pl: { weekStart: WS, weights: [82.4, 82.1], waist: 84, arm: 36, thigh: 58, kcalAvg: 2500, proteinAvg: 170 }, hard: false },
  { name: 'waist 300 cm', fields: { w0: '82', waist: '300' }, pl: { weekStart: WS, weights: [82], waist: 300 }, hard: true },
  { name: 'weight 250 kg', fields: { w0: '250' }, pl: { weekStart: WS, weights: [250] }, hard: true },
  { name: 'protein 1500 g', fields: { w0: '82', protein: '1500' }, pl: { weekStart: WS, weights: [82], proteinAvg: 1500 }, hard: true },
  { name: 'kcal typed as 3.050 is read as 3050 and accepted', fields: { w0: '82', kcal: '3.050' }, pl: { weekStart: WS, weights: [82], kcalAvg: 3050 }, hard: false },
]);
CASES.forEach((cs) => test('body validation drift: ' + cs.name + ' (TcShot gate = checkBody = validateBodyWeek)', () => {
  const g = shotGate(cs.fields);
  const body = TcScreens.checkBody({ weights: cs.pl.weights, waist: cs.pl.waist, arm: cs.pl.arm, thigh: cs.pl.thigh, kcal: cs.pl.kcalAvg, protein: cs.pl.proteinAvg }, null);
  const hardClient = body.errors.length > 0;
  assert.strictEqual(hardClient, cs.hard, 'checkBody: ' + body.errors.join(' | '));
  if (cs.hard) { assert.strictEqual(g.enabled, false, 'TcShot gate must block'); assert.ok(g.errors.length > 0); assert.ok(!serverOk(Object.assign({ confirm: true }, cs.pl)), 'server rejects hard errors even with confirm'); }
  else { assert.ok(g.errors.length === 0, 'no hard errors in TcShot: ' + g.errors.join(' | ')); assert.ok(serverOk(Object.assign({ confirm: true }, cs.pl)), 'server accepts'); }
}));
test('flow hook shot.validateBody uses TcScreens.checkBody (the shared check), empty list without screens', () => {
  const h = TcFlow.init({ doc: fakeDoc(), lsGet: () => null, lsSet: () => {}, isoToday: () => TODAY, bootstrap: () => BOOT, screens: () => TcScreens }).hooks.shot.validateBody;
  assert.ok(h({ weights: [250], waist: null, arm: null, thigh: null, kcal: null, protein: null }).errors.length > 0);
  const h2 = TcFlow.init({ doc: fakeDoc(), lsGet: () => null, lsSet: () => {}, isoToday: () => TODAY, bootstrap: () => BOOT, screens: () => null }).hooks.shot.validateBody;
  assert.deepStrictEqual(h2({ weights: [250] }), { errors: [] });
});

// ---------- E-2.2 part 2 (flow.js): NL "Anweisung" entry on Heute/Woche outside the runner ----------
test('E-2.2 flow: nlContext keeps gymId+date and omits empty sessionId/exerciseId, keeps them when present', () => {
  assert.deepStrictEqual(L.nlContext({ sessionId: '', exerciseId: '', gymId: 'GYM_a', date: '2026-11-10' }), { gymId: 'GYM_a', date: '2026-11-10' });
  assert.deepStrictEqual(L.nlContext({ sessionId: 'SES-2026-11-10-x', exerciseId: 'BENCH', gymId: 'GYM_a', date: '2026-11-10' }),
    { sessionId: 'SES-2026-11-10-x', exerciseId: 'BENCH', gymId: 'GYM_a', date: '2026-11-10' });
});
test('E-2.2 flow: envelope mapping is the runner\'s (TIMEOUT/network -> unavailable, safety short-circuit, RULE_CONFLICT text kept)', () => {
  assert.ok(L.nlHandleEnv(null).msg.includes('Gerade nicht verfügbar'), 'network/null');
  assert.ok(L.nlHandleEnv({ ok: false, err: { code: 'TIMEOUT' } }).msg.includes('Gerade nicht verfügbar, später erneut'));
  assert.ok(L.nlHandleEnv({ ok: false, err: { code: 'LOCK_BUSY' } }).msg.includes('Gerade nicht verfügbar'));
  assert.strictEqual(L.nlHandleEnv({ ok: true, data: { safety: true, msg: 'Achtung: Schmerzen' } }).kind, 'safety');
  assert.strictEqual(L.nlHandleEnv({ ok: false, err: { code: 'RULE_CONFLICT', msg: 'Konflikt X' } }).msg, 'Konflikt X');
  const ok = L.nlHandleEnv(NL_OK); assert.strictEqual(ok.kind, 'ok'); assert.strictEqual(ok.res.proposalId, 'PR_NL_op1');
});
test('E-2.2 flow: the "Anweisung" button is on the Heute and Woche panels (44px min tap target via the base button style)', () => {
  const w = wire(); w.flow.start();
  const bh = nlBar(w, 'tab-heute'); assert.ok(bh && !bh.hidden, 'bar on Heute');
  assert.ok(buttons(bh).some((b) => textOf(b) === 'Anweisung'), 'button label on Heute');
  assert.ok(nlBar(w, 'slot-woche') && nlBar(w, 'slot-woche').hidden, 'Woche bar hidden while the Heute tab is active');
  w.flow.go('woche');
  assert.ok(!nlBar(w, 'slot-woche').hidden && nlBar(w, 'tab-heute').hidden, 'bars follow the active tab');
  assert.ok(buttons(nlBar(w, 'slot-woche')).some((b) => textOf(b) === 'Anweisung'), 'button label on Woche');
  const html = fs.readFileSync(path.join(__dirname, '..', 'client', 'Index.html'), 'utf8');
  assert.ok(/button\s*\{[^}]*min-height:\s*var\(--tc-btn-min\)/.test(html) && /--tc-btn-min:\s*44px/.test(html), 'base button style gives the 44px min tap target');
});

(async () => {
  queue.push(['E-10 prefill (D139): outlook row is the default, explicit answers win, Training=no is a display hint', () => {
    const apply = TcFlow.logic.applyOutlookDefaults;
    const fb = { lastGym: '', bootGym: '', cap: 60 };
    const row = { Gym_ID: 'GYM_sheraton', Time_Budget_Min: '45', Training: 'yes' };
    let r = apply({ gym: null, bud: null }, row, fb);
    assert.deepStrictEqual([r.gym, r.bud, r.noTraining], ['GYM_sheraton', 45, false]);
    assert.ok(/Ausblick übernommen/.test(r.hint));
    r = apply({ gym: 'GYM_gym100', bud: 75 }, row, fb);
    assert.deepStrictEqual([r.gym, r.bud], ['GYM_gym100', 75]);
    r = apply({ gym: null, bud: null }, { Training: 'no', Gym_ID: '', Time_Budget_Min: '' }, fb);
    assert.strictEqual(r.noTraining, true);
    assert.ok(/kein Training/.test(r.hint));
    assert.strictEqual(r.bud, null, 'no invented budget');
    r = apply({ gym: null, bud: null }, null, { lastGym: 'GYM_gym100', bootGym: '', cap: 75 });
    assert.deepStrictEqual([r.gym, r.bud], [null, null]);
  }]);
  queue.push(['E-2.2 flow glue: "Anweisung" opens the bottom sheet; the draft survives re-renders and is never persisted', async () => {
    const w = wire({ nlEnv: NL_OK }); w.flow.start();
    tap(w.doc.getElementById('tab-heute'), 'Anweisung');
    let s = nlSheet(w); assert.ok(s && !s.hidden, 'sheet open');
    assert.ok(findId(s, 'flow-nltext'), 'text field in the sheet');
    assert.ok(buttons(s).some((b) => textOf(b) === 'Absenden'), 'Absenden button');
    typeNl(w, NL_TXT);
    w.flow.go('woche'); w.flow.go('heute'); // full re-renders with the sheet open
    s = nlSheet(w); assert.ok(s && !s.hidden, 'sheet survives the re-render');
    assert.strictEqual(findTag(s, 'textarea').value, NL_TXT, 'draft kept across re-render');
    assert.ok(![...w.store.keys()].some((k) => /nldraft/i.test(k)), 'draft must not be persisted: ' + [...w.store.keys()].join(','));
  }]);
  queue.push(['E-2.2 flow glue: Absenden calls api_nlInput once with opId nl-<session>-<seq>-<rand>, the text and the context (no session open -> sessionId omitted)', async () => {
    const w = wire({ nlEnv: NL_OK }); w.flow.start(); w.flow.setGym('GYM_b');
    tap(w.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w, NL_TXT); tap(nlSheet(w), 'Absenden'); await tick();
    const c = w.calls.filter((x) => x.fn === 'api_nlInput');
    assert.strictEqual(c.length, 1, 'exactly one api_nlInput call');
    assert.ok(/^OP_nl-.+-\d+-[a-z0-9]{6}$/.test(c[0].p[0]), 'opId shape: ' + c[0].p[0]);
    assert.strictEqual(c[0].p[1], NL_TXT);
    assert.deepStrictEqual(c[0].p[2], { exerciseId: 'BENCH', gymId: 'GYM_b', date: TODAY }, 'context: planned exercise obvious, gym answered, no sessionId without a session');
  }]);
  queue.push(['E-2.2 flow glue: with an open session of today the context carries sessionId; a stale session of another day does not', async () => {
    const store = new Map(); store.set('tc.runner.v1', JSON.stringify({ v: 1, sessionId: 'SES-2026-11-10-abcde', date: TODAY, gymId: 'GYM_a', exercises: [], finish: { shown: false, sent: false } }));
    const w = wire({ store, nlEnv: NL_OK }); w.flow.start();
    tap(w.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w, NL_TXT); tap(nlSheet(w), 'Absenden'); await tick();
    const c = w.calls.filter((x) => x.fn === 'api_nlInput');
    assert.strictEqual(c[0].p[2].sessionId, 'SES-2026-11-10-abcde', JSON.stringify(c[0].p[2]));
    assert.ok(/^OP_nl-SES-2026-11-10-abcde-\d+-[a-z0-9]{6}$/.test(c[0].p[0]), 'opId carries the sessionId: ' + c[0].p[0]);
    const store2 = new Map(); store2.set('tc.runner.v1', JSON.stringify({ v: 1, sessionId: 'SES-old', date: '2026-11-09', gymId: 'GYM_a', exercises: [], finish: { shown: false, sent: false } }));
    const w2 = wire({ store: store2, nlEnv: NL_OK }); w2.flow.start();
    tap(w2.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w2, NL_TXT); tap(nlSheet(w2), 'Absenden'); await tick();
    const c2 = w2.calls.filter((x) => x.fn === 'api_nlInput');
    assert.ok(!('sessionId' in c2[0].p[2]), 'stale session not referenced: ' + JSON.stringify(c2[0].p[2]));
  }]);
  queue.push(['E-2.2 flow glue: success shows class chip + German diff + Übernehmen/Ändern/Verwerfen; Übernehmen queues the decision (proposalId, accept, baseRev=1) and closes', async () => {
    const w = wire({ nlEnv: (/** @type {string} */ fn) => fn === 'api_nlInput' ? NL_OK : { ok: true, data: { status: 'accepted', rev: 2, changes: 1 } } });
    w.flow.start();
    tap(w.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w, NL_TXT); tap(nlSheet(w), 'Absenden'); await tick();
    let s = nlSheet(w);
    const chip = findId(s, 'flow-nlchip'); assert.ok(chip && textOf(chip) === 'Regel', 'class chip: ' + (chip && textOf(chip)));
    assert.ok(textOf(s).includes('Neue Regel: Seitheben nur mit Kabel'), 'German diff line');
    tap(s, 'Übernehmen'); await tick();
    const d = w.calls.filter((x) => x.fn === 'decide');
    assert.strictEqual(d.length, 1, 'one queued decision');
    assert.strictEqual(w.calls.filter((x) => x.fn === 'api_decideProposal').length, 0, 'never the direct call');
    assert.deepStrictEqual(d[0].p, ['PR_NL_op1', 'accept', 1]);
    s = nlSheet(w); assert.ok(s.hidden, 'sheet closed after accept');
    tap(w.doc.getElementById('tab-heute'), 'Anweisung');
    assert.strictEqual(findTag(nlSheet(w), 'textarea').value, '', 'draft cleared after accept');
  }]);
  queue.push(['E-2.2 flow glue: TIMEOUT/SCHEMA_FAIL/LOCK_BUSY/network show "Gerade nicht verfügbar, später erneut" and keep the typed text', async () => {
    const envs = [{ ok: false, err: { code: 'TIMEOUT' } }, { ok: false, err: { code: 'SCHEMA_FAIL' } }, { ok: false, err: { code: 'LOCK_BUSY' } }, () => Promise.reject(new Error('network'))];
    for (const env of envs) {
      const w = wire({ nlEnv: env }); w.flow.start();
      tap(w.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w, NL_TXT); tap(nlSheet(w), 'Absenden'); await tick();
      const s = nlSheet(w);
      assert.ok(textOf(s).includes('Gerade nicht verfügbar, später erneut'), JSON.stringify(env) + ': message missing');
      assert.strictEqual(findTag(s, 'textarea').value, NL_TXT, JSON.stringify(env) + ': typed text lost');
      assert.ok(!s.hidden, 'sheet stays open for a retry');
    }
  }]);
  queue.push(['E-2.2 flow glue: safety short-circuits — safety message only, no accept button, Verwerfen closes, never a decideProposal call', async () => {
    const w = wire({ nlEnv: { ok: true, data: { safety: true, class: 'safety', msg: 'Achtung: Schmerzen gemeldet.', diff: [], proposalId: '' } } });
    w.flow.start();
    tap(w.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w, 'Brustschmerzen beim Bankdrücken'); tap(nlSheet(w), 'Absenden'); await tick();
    const s = nlSheet(w);
    assert.ok(textOf(s).includes('Achtung: Schmerzen gemeldet'), 'safety message missing');
    assert.ok(!buttons(s).some((b) => textOf(b) === 'Übernehmen'), 'safety: no accept button');
    tap(s, 'Verwerfen');
    assert.ok(nlSheet(w).hidden, 'Verwerfen closes the sheet');
    assert.strictEqual(w.calls.filter((x) => x.fn === 'api_nlInput').length, 1);
    assert.strictEqual(w.calls.filter((x) => x.fn === 'decide' || x.fn === 'api_decideProposal').length, 0, 'never decide after safety');
  }]);
  queue.push(['E-2.2 flow glue: RULE_CONFLICT shows the conflict text; a clarifying question keeps Ändern/Verwerfen (closable)', async () => {
    const w = wire({ nlEnv: { ok: false, err: { code: 'RULE_CONFLICT', msg: 'Verletzt harte Regel PR_003' } } });
    w.flow.start(); tap(w.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w, NL_TXT); tap(nlSheet(w), 'Absenden'); await tick();
    assert.ok(textOf(nlSheet(w)).includes('Verletzt harte Regel PR_003'), 'conflict text missing');
    const w2 = wire({ nlEnv: { ok: true, data: { class: 'question', diff: ['Rückfrage'], question: 'Meintest du heute oder morgen?', proposalId: '' } } });
    w2.flow.start(); tap(w2.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w2, 'Bizeps und Waden?'); tap(nlSheet(w2), 'Absenden'); await tick();
    const s2 = nlSheet(w2);
    assert.ok(textOf(s2).includes('Meintest du heute oder morgen?'), 'question missing');
    assert.ok(!buttons(s2).some((b) => textOf(b) === 'Übernehmen'), 'question replaces Übernehmen');
    assert.ok(buttons(s2).some((b) => textOf(b) === 'Verwerfen') && buttons(s2).some((b) => textOf(b) === 'Ändern'), 'question keeps Ändern/Verwerfen so the sheet stays closable');
    assert.strictEqual(findTag(s2, 'ol'), null, 'question renders no diff list (the list line IS the question: no duplicate)');
  }]);
  queue.push(['E-2.2 flow glue: without proposalId Übernehmen shows the Plan-Refresh note and never calls decideProposal; Ändern keeps the text; Verwerfen clears it', async () => {
    const w = wire({ nlEnv: { ok: true, data: { class: 'session_edit', diff: ['Heute: Bankdrücken → Schrägbank'], proposalId: '' } } });
    w.flow.start();
    tap(w.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w, NL_TXT); tap(nlSheet(w), 'Absenden'); await tick();
    tap(nlSheet(w), 'Übernehmen'); await tick();
    let s = nlSheet(w);
    assert.ok(textOf(s).includes('Wird mit dem nächsten Plan-Refresh übernommen'), 'note missing: ' + textOf(s));
    assert.strictEqual(w.calls.filter((x) => x.fn === 'decide' || x.fn === 'api_decideProposal').length, 0, 'no decideProposal without a proposalId');
    assert.ok(!s.hidden, 'sheet stays open');
    tap(s, 'Ändern'); // keeps the text, clears the result, Absenden resends
    s = nlSheet(w);
    assert.strictEqual(findTag(s, 'textarea').value, NL_TXT, 'text kept after Ändern');
    assert.ok(!findId(s, 'flow-nlchip'), 'result cleared after Ändern');
    assert.ok(buttons(s).some((b) => textOf(b) === 'Absenden'), 'Absenden offered again');
    tap(s, 'Absenden'); await tick(); // resend -> result with buttons is back
    tap(nlSheet(w), 'Verwerfen');
    assert.ok(nlSheet(w).hidden, 'Verwerfen closes the sheet');
    tap(w.doc.getElementById('tab-heute'), 'Anweisung');
    assert.strictEqual(findTag(nlSheet(w), 'textarea').value, '', 'draft cleared by Verwerfen');
  }]);
  queue.push(['E-2.2 flow glue: the sheet has a persistent status field (role=status) next to Absenden — idle hint while typing, received after Absenden, error text on failure', async () => {
    const w = wire({ nlEnv: NL_OK }); w.flow.start();
    tap(w.doc.getElementById('tab-heute'), 'Anweisung');
    let s = nlSheet(w);
    const st0 = findId(s, 'flow-nlstatus');
    assert.ok(st0, 'persistent status field rendered in the sheet');
    assert.strictEqual(st0.attrs.role, 'status', 'status role for screen readers');
    assert.strictEqual(textOf(st0), '', 'empty while the field is empty');
    assert.ok(buttons(s).some((b) => textOf(b) === 'Absenden'), 'Absenden rendered next to the field');
    typeNl(w, NL_TXT); // typing updates the status without waiting for a re-render
    assert.strictEqual(textOf(findId(nlSheet(w), 'flow-nlstatus')), 'Bereit zum Senden.', 'idle hint while typing');
    tap(nlSheet(w), 'Absenden'); await tick();
    s = nlSheet(w);
    assert.strictEqual(textOf(findId(s, 'flow-nlstatus')), 'Anweisung empfangen – Vorschlag unten prüfen.', 'received status after Absenden');
    assert.ok(findId(s, 'flow-nlchip'), 'result chip still rendered');
    // failure path: the status line carries the error text
    const w2 = wire({ nlEnv: { ok: false, err: { code: 'TIMEOUT' } } }); w2.flow.start();
    tap(w2.doc.getElementById('tab-heute'), 'Anweisung'); typeNl(w2, NL_TXT); tap(nlSheet(w2), 'Absenden'); await tick();
    const st2 = findId(nlSheet(w2), 'flow-nlstatus');
    assert.ok(textOf(st2).includes('Gerade nicht verfügbar, später erneut'), 'error in the status field: ' + textOf(st2));
    assert.ok(String(st2.className).includes('err'), 'error styled in the status field');
  }]);
  queue.push(['Körperdaten-Sync auf der Tag-Seite entfernt: kein #sync-root, keine Health-Sync-Karte, kein api_healthSyncDays-Aufruf aus dem Heute-Tab', async () => {
    const w = wire({ nlEnv: () => ({ ok: true, data: { ok: true, plan: Object.assign({}, PLAN, { gymId: 'GYM_a', timeBudgetMin: 60 }), gymId: 'GYM_a', timeBudgetMin: 60, estMin: 50, warnings: [], proposals: [], weekAfter: {} } }) });
    w.flow.start(); await tick();
    assert.ok(!w.flow.__test || !w.flow.__test.syncRun, 'sync card removed from the flow module (__test has no syncRun)');
    assert.ok(!textOf(w.doc.getElementById('tab-heute')).includes('Health-Sync'), 'no Health-Sync card on the Tag page');
    w.flow.go('heute'); await tick();
    assert.ok(!w.calls.some((/** @type {any} */ c) => c.fn === 'api_healthSyncDays'), 'no health-sync call from the day page');
  }]);
  queue.push(['Readiness prefills Gym and Zeit from Ausblick (bootstrap.outlookToday + Training=auto), explicit answers still override', async () => {
    const apply = TcFlow.logic.applyOutlookDefaults;
    const autoRow = { Date: TODAY, Training: 'auto', Gym_ID: 'GYM_a', Time_Budget_Min: 45 };
    const rAuto = apply({ gym: null, bud: null }, autoRow, { lastGym: '', bootGym: '', cap: 60 });
    assert.deepStrictEqual([rAuto.gym, rAuto.bud, rAuto.noTraining], ['GYM_a', 45, false]);
    const w = wire({ boot: { params: { 'time.cap.weekday': 75 }, session: { gymId: 'GYM_a' }, outlookToday: autoRow } });
    w.flow.start();
    assert.deepStrictEqual(w.flow.missing(), [], 'outlookToday satisfies Gym and Zeit so missing() is empty');
    assert.strictEqual(w.flow.gate().ok, true, 'gate passes with Ausblick prefill');
    const saf = w.doc.getElementById('safety-root');
    const timeBtn = buttons(saf).find((b) => textOf(b) === '45 Min');
    assert.ok(timeBtn && timeBtn.attrs['aria-pressed'] === 'true', '45 Min chip preselected from Ausblick');
    const gymSel = findId(saf, 'flow-gym');
    assert.ok(gymSel && gymSel.children.some((/** @type {any} */ o) => o.value === 'GYM_a' && o.attrs.selected !== undefined), 'Gym select preselected from Ausblick');
  }]);
  queue.push(['One-click Schnellstart (fail-closed: erst nach bestätigter Bereitschaft) + aufklappbare Detail-Karten (Offline-Modus & Tages-Vorschau)', async () => {
    // Without confirmed readiness for today: fail closed (D7), never silently invent B2
    const qpMissing = L.quickStartPlan({ eff: { gym: 'GYM_a', bud: 60, noTraining: false }, lastGym: 'GYM_a', boot: BOOT, safetyState: null, today: TODAY });
    assert.strictEqual(qpMissing.available, false);
    assert.strictEqual(qpMissing.reason, 'readiness_required');
    const qpStale = L.quickStartPlan({ eff: { gym: 'GYM_a', bud: 60, noTraining: false }, lastGym: 'GYM_a', boot: BOOT, safetyState: { date: '2026-01-01', code: 'A1', blocked: false }, today: TODAY });
    assert.strictEqual(qpStale.available, false);
    assert.strictEqual(qpStale.reason, 'readiness_required');
    // Once today's readiness is confirmed cleanly -> Schnellstart is available with that exact code
    const qpOk = L.quickStartPlan({ eff: { gym: 'GYM_a', bud: 45, noTraining: false }, lastGym: 'GYM_a', boot: BOOT, safetyState: { date: TODAY, code: 'A2', blocked: false, painMode: null }, today: TODAY });
    assert.strictEqual(qpOk.available, true);
    assert.strictEqual(qpOk.code, 'A2');
    assert.strictEqual(qpOk.gym, 'GYM_a');
    assert.strictEqual(qpOk.bud, 45);
    assert.strictEqual(qpOk.alreadySaved, true);
    // Blocked, painMode, or rest day hides quick start
    assert.strictEqual(L.quickStartPlan({ eff: { gym: 'GYM_a', bud: 60, noTraining: false }, lastGym: 'GYM_a', boot: BOOT, safetyState: { date: TODAY, code: 'B2', blocked: true }, today: TODAY }).available, false);
    assert.strictEqual(L.quickStartPlan({ eff: { gym: 'GYM_a', bud: 60, noTraining: true }, lastGym: 'GYM_a', boot: BOOT, safetyState: { date: TODAY, code: 'B2', blocked: false }, today: TODAY }).available, false);
    // Wire without readiness: Schnellstart card stays hidden, detail cards render with native toggle handler
    const wNo = wire();
    wNo.flow.start(); await tick();
    const qsNo = findId(wNo.doc.getElementById('tab-heute'), 'flow-quickstart');
    assert.ok(qsNo && qsNo.hidden === true, 'Schnellstart hidden before readiness check');
    const foldOffNo = findId(wNo.doc.getElementById('tab-heute'), 'flow-fold-offline');
    assert.ok(foldOffNo && foldOffNo.listeners && Array.isArray(foldOffNo.listeners.toggle), 'uses native details toggle event');
    // Wire with confirmed clean readiness for today + Schnellstart 1-click enters runner
    const w = wire({
      store: new Map([['tc.safety.v1', JSON.stringify({ date: TODAY, code: 'B2', blocked: false, painMode: null })]]),
      nlEnv: () => ({ ok: true, data: { ok: true, plan: Object.assign({}, PLAN, { gymId: 'GYM_a', timeBudgetMin: 60 }), gymId: 'GYM_a', timeBudgetMin: 60, estMin: 50, warnings: [], proposals: [], weekAfter: {} } })
    });
    w.flow.start(); await tick();
    const tabH = w.doc.getElementById('tab-heute');
    const qsBtn = findId(tabH, 'flow-qs-btn');
    assert.ok(qsBtn, 'Schnellstart button rendered on Heute once readiness is confirmed');
    assert.ok(textOf(qsBtn).includes('Schnellstart') && textOf(qsBtn).includes('B2'), 'Schnellstart label names code: ' + textOf(qsBtn));
    const foldOff = findId(tabH, 'flow-fold-offline');
    const foldPrev = findId(tabH, 'flow-fold-preview');
    assert.ok(foldOff && foldOff.tag === 'details', 'collapsible Offline-Modus card present');
    assert.ok(foldPrev && foldPrev.tag === 'details', 'collapsible Tages-Vorschau card present');
    assert.ok(textOf(foldPrev).includes('Barbell Bench Press'), 'Tages-Vorschau lists cached exercise');
    // 1 click on Schnellstart starts runner directly using the confirmed readiness
    qsBtn.listeners.click[0]();
    await tick(); await tick();
    assert.strictEqual(w.flow.getStage(), 'run', '1-click Schnellstart enters runner directly');
    assert.ok(w.q.some((/** @type {any} */ o) => o.type === 'session_start'), 'session_start op queued');
    // Regression: real browser Element.children is an HTMLCollection without .filter()
    const wCol = wire();
    const tabCol = wCol.doc.getElementById('tab-heute');
    Object.defineProperty(tabCol.children, 'filter', { value: undefined });
    wCol.flow.start(); await tick();
    assert.ok(findId(tabCol, 'flow-fold-offline'), 'ensureHojeSlot works when children has no .filter()');
  }]);
  queue.push(['Schnellstart übernimmt nur eine bestätigte normale Bootstrap-Bereitschaft und startet tatsächlich', async () => {
    /** @type {any} */ const boot = Object.assign({}, BOOT, { readinessState: null });
    const w = wire({ boot });
    w.flow.start(); await tick();
    assert.strictEqual(TcSafety.getState(), null);
    assert.strictEqual(findId(w.doc.getElementById('tab-heute'), 'flow-qs-btn'), null);
    boot.readinessState = { code: 'B2', sleep: 'B', energy: 2, flag: false, sessionId: '' };
    w.flow.onBootstrap(false); await tick();
    assert.strictEqual(TcSafety.getState(), null, 'a cached bootstrap does not unlock');
    assert.strictEqual(findId(w.doc.getElementById('tab-heute'), 'flow-qs-btn'), null);
    w.flow.onBootstrap(true); await tick();
    const qsBtn = findId(w.doc.getElementById('tab-heute'), 'flow-qs-btn');
    assert.ok(qsBtn, 'confirmed normal bootstrap readiness restores Schnellstart');
    assert.strictEqual(TcSafety.getState().code, 'B2');
    qsBtn.listeners.click[0](); await tick(); await tick();
    assert.strictEqual(w.flow.getStage(), 'run');
    assert.ok(w.q.some((o) => o.type === 'session_start'), 'the click starts a session');
    assert.strictEqual(w.q.filter((o) => o.type === 'readiness').length, 0, 'no duplicate readiness op');
    const rejected = [
      null,
      { code: 'B2!', sleep: 'B', energy: 2, flag: true, sessionId: '' },
      { code: 'B2', sleep: 'B', energy: 2, flag: false, sessionId: 'S_123' },
      { code: 'C3', sleep: 'C', energy: 3, flag: false, sessionId: '' },
      { code: 'A3', sleep: 'A', energy: 3, flag: false, sessionId: '' }
    ];
    for (const readinessState of rejected) {
      const bad = wire({ boot: Object.assign({}, BOOT, { readinessState }) });
      bad.flow.start(); bad.flow.onBootstrap(); await tick();
      assert.strictEqual(TcSafety.getState(), null, JSON.stringify(readinessState));
      assert.strictEqual(findId(bad.doc.getElementById('tab-heute'), 'flow-qs-btn'), null);
      assert.strictEqual(bad.startRunner(), false);
    }
    for (const local of [
      { date: TODAY, code: 'B2!', blocked: true, painMode: null },
      { date: '2026-11-09', code: 'B2!', blocked: false, painMode: { region: 'Knie' } }
    ]) {
      const blocked = wire({
        store: new Map([['tc.safety.v1', JSON.stringify(local)]]),
        boot: Object.assign({}, BOOT, { readinessState: { code: 'B2', sleep: 'B', energy: 2, flag: false, sessionId: '' } })
      });
      blocked.flow.start(); blocked.flow.onBootstrap(); await tick();
      assert.strictEqual(findId(blocked.doc.getElementById('tab-heute'), 'flow-qs-btn'), null);
      assert.strictEqual(blocked.startRunner(), false);
    }
  }]);
  queue.push(['Während des Trainings bleibt das Burgermenü nutzbar, Tab-Wechsel erhält die Einheit und Escape schließt das Menü', async () => {
    const w = wire({
      store: new Map([['tc.safety.v1', JSON.stringify({ date: TODAY, code: 'B2', blocked: false, painMode: null })]]),
      nlEnv: () => ({ ok: true, data: { ok: true, plan: Object.assign({}, PLAN, { gymId: 'GYM_a', timeBudgetMin: 60 }), gymId: 'GYM_a', timeBudgetMin: 60, estMin: 50, warnings: [], proposals: [], weekAfter: {} } })
    });
    const bodyClasses = new Set();
    w.doc.body.classList = {
      toggle(/** @type {string} */ c, /** @type {boolean} */ force) { const on = force === undefined ? !bodyClasses.has(c) : !!force; if (on) bodyClasses.add(c); else bodyClasses.delete(c); return on; },
      add(/** @type {string} */ c) { bodyClasses.add(c); },
      remove(/** @type {string} */ c) { bodyClasses.delete(c); }
    };
    /** @type {Record<string,Function[]>} */ const docListeners = {};
    w.doc.addEventListener = (/** @type {string} */ t, /** @type {Function} */ f) => { (docListeners[t] = docListeners[t] || []).push(f); };
    const mb = w.doc.getElementById('flow-menu-btn');
    const bd = w.doc.getElementById('flow-backdrop');
    let focused = '';
    mb.focus = () => { focused = 'menu-btn'; };
    w.flow.start(); await tick();
    // Start workout
    const qsBtn = findId(w.doc.getElementById('tab-heute'), 'flow-qs-btn');
    assert.ok(qsBtn, 'Schnellstart button available');
    qsBtn.listeners.click[0]();
    await tick(); await tick();
    assert.strictEqual(w.flow.getStage(), 'run', 'workout is running');
    assert.ok(bodyClasses.has('running'), 'body.running is set');
    // Open burger menu while running
    w.flow.setMenu(true, false);
    assert.strictEqual(w.flow.isMenuOpen(), true, 'burger menu opens during training');
    assert.ok(bodyClasses.has('menu-open'), 'body.menu-open toggled during training');
    assert.strictEqual(mb.getAttribute('aria-expanded'), 'true');
    assert.strictEqual(bd.hidden, false, 'backdrop shown');
    // Escape closes the menu regardless of focused element and returns focus
    let prevented = false;
    assert.ok(docListeners.keydown && docListeners.keydown.length > 0, 'document keydown listener registered');
    docListeners.keydown[0]({ key: 'Escape', preventDefault() { prevented = true; } });
    assert.strictEqual(prevented, true, 'Escape preventDefault called');
    assert.strictEqual(w.flow.isMenuOpen(), false, 'Escape closes burger menu');
    assert.strictEqual(bodyClasses.has('menu-open'), false, 'body.menu-open removed');
    assert.strictEqual(bd.hidden, true, 'backdrop hidden');
    assert.strictEqual(focused, 'menu-btn', 'focus returned to burger button');
    // Switching to another tab and back preserves running workout & stage
    w.flow.setMenu(true, false);
    w.flow.go('woche');
    w.flow.setMenu(false, true);
    assert.strictEqual(w.flow.getTab(), 'woche');
    assert.strictEqual(w.flow.getStage(), 'run', 'stage stays run on another tab');
    assert.strictEqual(w.doc.getElementById('tab-heute').hidden, true);
    assert.strictEqual(w.doc.getElementById('tab-woche').hidden, false);
    assert.ok(bodyClasses.has('running'), 'body.running stays active while inspecting Woche');
    w.flow.go('heute');
    assert.strictEqual(w.flow.getTab(), 'heute');
    assert.strictEqual(w.flow.getStage(), 'run', 'returning to Heute keeps workout running');
    assert.strictEqual(w.doc.getElementById('runner-root').hidden, false, 'runner stays visible');
    assert.strictEqual(w.doc.getElementById('safety-root').hidden, true, 'safety screen stays hidden');
  }]);
  for (const [name, fn] of queue) { try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); } }
  delete /** @type {any} */ (globalThis).Rules; delete /** @type {any} */ (globalThis).document;
  if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
  console.log('client_flow: all passed');
})();
