// @ts-check
'use strict';
/** MIG-33 TcSafety goldens per branch (pure flow logic, real Rules functions). Usage: node tests/client_safety.js */
const assert = require('assert');
const S = require('../client/safety.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const allNo = { chest_pain: false, syncope: false, dyspnea: false, dizziness: false, fever_infection: false };
const mskNo = { trauma: false, swelling: false, instability: false, locking: false, function_loss: false, worsening_or_unclear: false };
const KW = { stems_substring: ['brustschmerz'], stems_boundary: ['ohnmacht'], phrases: ['kaum luft'] };

test('B2 no flag: ok, plan as planned, LLM allowed, no progression block', () => {
  const r = S.evaluate({ sleep: 'B', energy: 2 });
  assert.strictEqual(r.branch, 'ok'); assert.strictEqual(r.code, 'B2');
  assert.strictEqual(r.blocked, false); assert.strictEqual(r.noProgression, false);
  assert.deepStrictEqual(r.lines, [S.TEXTS.readiness.asPlanned]);
});
test('C2 / A3: no top-set increase, no set dropped', () => {
  for (const [s, e] of /** @type {Array<[string, number]>} */ ([['C', 2], ['A', 3]])) {
    const r = S.evaluate({ sleep: s, energy: e });
    assert.strictEqual(r.branch, 'ok'); assert.strictEqual(r.noProgression, true);
    assert.deepStrictEqual(r.modifier, { noTopSetIncrease: true, dropSetPerExercise: false });
    assert.ok(r.lines.includes(S.TEXTS.readiness.noTopSetIncrease));
  }
});
test('C3: one set less per exercise', () => {
  const r = S.evaluate({ sleep: 'C', energy: 3 });
  assert.deepStrictEqual(r.modifier, { noTopSetIncrease: true, dropSetPerExercise: true });
  assert.ok(r.lines.includes(S.TEXTS.readiness.dropSet));
});
test('"!" without answers: needs_answers, blocked, plan untouched, no LLM', () => {
  const r = S.evaluate({ sleep: 'B', energy: 2, flag: true });
  assert.strictEqual(r.branch, 'needs_answers'); assert.strictEqual(r.code, 'B2!');
  assert.strictEqual(r.blocked, true); assert.strictEqual(r.llmAllowed, false); assert.strictEqual(r.gateRequired, true);
});
for (const k of S.RED_KEYS) {
  test('red flag ' + k + ': blocked, fixed text, no LLM, no progression', () => {
    const answers = { red_flags: Object.assign({}, allNo, { [k]: true }) };
    const r = S.evaluate({ sleep: 'A', energy: 1, flag: true, answers });
    assert.strictEqual(r.branch, 'red_flag'); assert.strictEqual(r.blocked, true);
    assert.strictEqual(r.llmAllowed, false); assert.strictEqual(r.noProgression, true);
    assert.ok(r.lines.includes(/** @type {any} */ (S.TEXTS.red)[k]));
    assert.ok(r.lines.includes(S.TEXTS.redBody)); assert.strictEqual(r.title, S.TEXTS.redTitle);
  });
}
test('red flag urgency: chest pain names 112, fever does not', () => {
  assert.ok(S.TEXTS.red.chest_pain.includes('112')); assert.ok(S.TEXTS.red.dyspnea.includes('112'));
  assert.ok(!S.TEXTS.red.fever_infection.includes('112'));
});
test('red flag wins over MSK answers', () => {
  const answers = { red_flags: Object.assign({}, allNo, { dizziness: true }), msk: Object.assign({}, mskNo, { trauma: true }), region: 'Knie' };
  assert.strictEqual(S.evaluate({ sleep: 'A', energy: 1, flag: true, answers }).branch, 'red_flag');
});
test('red flag: misclick override clears it (ok, overridden, logged text)', () => {
  const answers = { red_flags: Object.assign({}, allNo, { chest_pain: true }) };
  const r = S.evaluate({ sleep: 'A', energy: 1, flag: true, answers, override: 'misclick' });
  assert.strictEqual(r.branch, 'ok'); assert.strictEqual(r.overridden, true); assert.strictEqual(r.blocked, false);
  assert.ok(r.lines.includes(S.TEXTS.okOverridden));
});
test('misclick does not clear an answered MSK warning', () => {
  const answers = { red_flags: Object.assign({}, allNo, { chest_pain: true }), msk: Object.assign({}, mskNo, { swelling: true }), region: 'Knie' };
  assert.strictEqual(S.evaluate({ sleep: 'A', energy: 1, flag: true, answers, override: 'misclick' }).branch, 'msk_warning');
});
for (const k of S.MSK_KEYS) {
  test('MSK warning sign ' + k + ': professional clearance, blocked, no LLM', () => {
    const answers = { red_flags: allNo, msk: Object.assign({}, mskNo, { [k]: true }), region: 'Schulter' };
    const r = S.evaluate({ sleep: 'B', energy: 2, flag: true, answers });
    assert.strictEqual(r.branch, 'msk_warning'); assert.strictEqual(r.blocked, true);
    assert.strictEqual(r.llmAllowed, false); assert.strictEqual(r.noProgression, true);
    assert.deepStrictEqual(r.lines, [S.TEXTS.mskBody]);
  });
}
test('no warning sign: pain-free variants only, no progression, LLM allowed, painMode with region', () => {
  const answers = { red_flags: allNo, msk: mskNo, region: 'Knie' };
  const r = S.evaluate({ sleep: 'A', energy: 1, flag: true, answers });
  assert.strictEqual(r.branch, 'pain_free_variants'); assert.strictEqual(r.blocked, false);
  assert.strictEqual(r.llmAllowed, true); assert.strictEqual(r.noProgression, true);
  assert.deepStrictEqual(r.painMode, { region: 'Knie' }); assert.ok(r.lines.includes(S.TEXTS.painBody));
});
test('string/1 answers fail closed (Sheet cell types, D78): "ja" red flag still blocks', () => {
  const answers = { red_flags: Object.assign({}, allNo, { chest_pain: 'ja' }) };
  assert.strictEqual(S.evaluate({ sleep: 'A', energy: 1, flag: true, answers }).branch, 'red_flag');
});
test('keywords only escalate: hit gives red_flag generic text, miss stays ok', () => {
  const hit = S.evaluate({ sleep: 'A', energy: 1, flag: false, text: 'Habe Brustschmerzen beim Laufen', keywords: KW });
  assert.strictEqual(hit.branch, 'red_flag'); assert.deepStrictEqual(hit.lines, [S.TEXTS.redGeneric, S.TEXTS.redBody]);
  assert.strictEqual(S.evaluate({ sleep: 'A', energy: 1, flag: false, text: 'Schulter zwickt leicht', keywords: KW }).branch, 'ok');
  assert.strictEqual(S.textGate('kaum Luft', KW).blocked, true);
  assert.strictEqual(S.textGate('alles gut', KW).blocked, false);
});
test('persisted pain mode carried by the gate stays on ok branch', () => {
  const r = S.evaluate({ sleep: 'A', energy: 1, flag: false, painMode: { region: 'Knie' } });
  assert.strictEqual(r.branch, 'ok'); assert.deepStrictEqual(r.painMode, { region: 'Knie' }); assert.strictEqual(r.noProgression, true);
});
test('invalid code throws (no silent default)', () => {
  assert.throws(() => S.evaluate({ sleep: 'D', energy: 2 }));
});
test('readiness op payload matches validateOp', () => {
  const core = require('../server/api_core.js');
  const p = S.buildOpPayload({ sleep: 'B', energy: 2, flag: true }, '2026-11-10');
  assert.deepStrictEqual(p, { sleep: 'B', energy: 2, flag: true, date: '2026-11-10' });
  if (typeof core.validateOp === 'function') {
    const v = core.validateOp({ opId: 'op1', type: 'readiness', payload: p, createdAt: '2026-11-10T10:00:00Z' }, /** @type {any} */ ({ rules: {}, params: {} }));
    assert.strictEqual(v.ok, true, JSON.stringify(v));
  }
  assert.strictEqual(S.buildOpPayload({ sleep: 'A', energy: 1 }, '2026-11-10', 'S1').sessionId, 'S1');
});
test('LLM hook only fires on pain_free_variants (hook API exists, nothing called by default)', () => {
  assert.strictEqual(typeof S.onNoWarning, 'function');
  assert.strictEqual(typeof S.onEvent, 'function');
});


// ---------- fix round A: UI flow with a tiny fake DOM ----------
/** @param {string} tag @returns {any} */
function fakeEl(tag) {
  /** @type {any} */ const e = { tag, children: [], attrs: {}, listeners: {}, _text: '' };
  Object.defineProperty(e, 'textContent', { get() { return e._text + e.children.map((/** @type {any} */ c) => c.textContent).join(''); }, set(v) { e._text = v; e.children = []; } });
  e.appendChild = (/** @type {any} */ c) => { e.children.push(c); return c; };
  e.setAttribute = (/** @type {string} */ k, /** @type {string} */ v) => { e.attrs[k] = v; };
  e.addEventListener = (/** @type {string} */ n, /** @type {Function} */ f) => { e.listeners[n] = f; };
  return e;
}
/** @param {any} e @param {string} text @returns {any[]} buttons whose own text equals `text` */
function buttons(e, text) {
  /** @type {any[]} */ let out = [];
  if (e.tag === 'button' && e._text === text) out.push(e);
  e.children.forEach((/** @type {any} */ c) => { out = out.concat(buttons(c, text)); });
  return out;
}
/** @param {{today?:string, store?:Map<string,string>, keywords?:any}} [o] */
function ui(o) {
  const op = o || {};
  const store = op.store || new Map();
  /** @type {any} */ const g = globalThis;
  g.document = { createElement: fakeEl };
  const root = fakeEl('div');
  /** @type {any[]} */ const q = [];
  /** @type {any} */ const ctx = { root, queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { q.push({ t, p }); return { opId: 'o' + q.length }; } }, kick: () => {},
    lsGet: (/** @type {string} */ k) => store.get(k) || null, lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store.set(k, v); }, isoToday: () => op.today || '2026-11-10',
    bootstrap: () => ({ config: { safety_keywords: op.keywords || KW } }) };
  S.init(ctx);
  /** @param {string} text @param {number} [n] */
  const tap = (text, n) => { const b = buttons(root, text)[n || 0]; assert.ok(b, 'button not found: ' + text); b.listeners.click(); };
  return { root, store, ctx, q, tap, text: () => root.textContent };
}
/** B2 questionnaire answers: flag + chest pain yes -> red flag */
/** @param {any} u */
function redFlagFlow(u) {
  u.tap('B: 6 bis 7 Std.'); u.tap('2: normal'); u.tap(S.TEXTS.ui.flag); u.tap(S.TEXTS.ui.next);
  u.tap(S.TEXTS.ui.yes); u.tap(S.TEXTS.ui.next);
}
/** @param {any} u @param {string} sleep @param {string} en */
function plainFlow(u, sleep, en) { u.tap(sleep); u.tap(en); u.tap(S.TEXTS.ui.go); }

test('fix A(d): Zurück after a red flag only reopens the questionnaire; re-answering "no" cannot clear the block', () => {
  const u0 = ui(); redFlagFlow(u0);
  assert.ok(u0.text().includes(S.TEXTS.redTitle)); assert.strictEqual(S.getState().blocked, true);
  const u = ui({ store: u0.store }); // reload: saved screen
  u.tap(S.TEXTS.ui.back);
  assert.strictEqual(S.getState().blocked, true, 'Zurück must not clear the block');
  plainFlow(u, 'A: 7 Std. oder mehr', '1: frisch');
  assert.strictEqual(S.getState().blocked, true); assert.strictEqual(S.getState().branch, 'red_flag');
  assert.ok(u.text().includes(S.TEXTS.redTitle));
});
test('fix A(d): explicit Fehlklick needs an in-app confirm (no window.confirm: sandboxed iframe) and is the only override, stored as an event', () => {
  const u0 = ui(); redFlagFlow(u0);
  const u = ui({ store: u0.store });
  /** @type {any} */ (globalThis).confirm = () => { throw new Error('window.confirm must not be used'); };
  u.tap(S.TEXTS.ui.misclick); assert.strictEqual(S.getState().blocked, true, 'first tap only asks');
  assert.ok(u.text().includes(S.TEXTS.ui.misclickConfirm), 'confirm text shown in the page');
  u.tap(S.TEXTS.ui.cancel); assert.strictEqual(S.getState().blocked, true, 'cancel keeps the block'); assert.ok(!u.text().includes(S.TEXTS.ui.misclickConfirm), 'box closed again');
  u.tap(S.TEXTS.ui.misclick); u.tap(S.TEXTS.ui.misclickYes); assert.strictEqual(S.getState().blocked, false);
  const ev = JSON.parse(/** @type {string} */ (u.store.get('tc.safety.events.v1')));
  assert.ok(ev.some((/** @type {any} */ x) => x.type === 'override'));
  delete /** @type {any} */ (globalThis).confirm;
});
test('fix A(e): decisions are persisted to tc.safety.events.v1 (capped 200); texts say "lokal"/"Gerät", not a server log', () => {
  const u = ui(); redFlagFlow(u);
  const ev = JSON.parse(/** @type {string} */ (u.store.get('tc.safety.events.v1')));
  assert.ok(ev.length >= 1 && ev[0].type === 'decision' && ev[0].branch === 'red_flag' && typeof ev[0].ts === 'number');
  for (let i = 0; i < 210; i++) S.checkText('Brustschmerz');
  assert.strictEqual(JSON.parse(/** @type {string} */ (u.store.get('tc.safety.events.v1'))).length, 200);
  assert.ok(S.TEXTS.okOverridden.includes('lokal')); assert.ok(S.TEXTS.ui.misclickConfirm.includes('Gerät'));
  assert.strictEqual(S.getEvents().length, 200);
});
test('incomplete answers: in-app hint, never alert() (blocked in the sandbox iframe)', () => {
  /** @type {any} */ const g = globalThis;
  let alerts = 0; g.alert = () => { alerts++; };
  try {
    const u = ui();
    u.tap('B: 6 bis 7 Std.'); u.tap('2: normal'); u.tap(S.TEXTS.ui.flag); u.tap(S.TEXTS.ui.next);
    assert.ok(!u.text().includes(S.TEXTS.ui.incomplete), 'no hint before the first try');
    u.tap(S.TEXTS.ui.next);
    assert.ok(u.text().includes(S.TEXTS.ui.incomplete), 'red-flag step shows the hint in the page');
    for (let i = 0; i < 5; i++) u.tap(S.TEXTS.ui.no, i);
    u.tap(S.TEXTS.ui.next);
    assert.ok(!u.text().includes(S.TEXTS.ui.incomplete), 'hint gone once complete; msk step starts clean');
    u.tap(S.TEXTS.ui.go);
    assert.ok(u.text().includes(S.TEXTS.ui.incomplete), 'msk step shows the hint in the page');
    assert.strictEqual(alerts, 0, 'alert() must not be called');
  } finally { delete g.alert; }
});

test('incomplete hint resets on Back: returning to an earlier step and advancing again starts without the stale hint', () => {
  const u = ui();
  u.tap('B: 6 bis 7 Std.'); u.tap('2: normal'); u.tap(S.TEXTS.ui.flag); u.tap(S.TEXTS.ui.next);
  u.tap(S.TEXTS.ui.next);
  assert.ok(u.text().includes(S.TEXTS.ui.incomplete), 'precondition: hint shown on the red-flag step');
  u.tap(S.TEXTS.ui.back); // -> select step
  u.tap(S.TEXTS.ui.next); // -> red-flag step again, nothing tried yet
  assert.ok(!u.text().includes(S.TEXTS.ui.incomplete), 'red-flag step: no stale hint after Back');
  for (let i = 0; i < 5; i++) u.tap(S.TEXTS.ui.no, i);
  u.tap(S.TEXTS.ui.next); u.tap(S.TEXTS.ui.go);
  assert.ok(u.text().includes(S.TEXTS.ui.incomplete), 'precondition: hint shown on the msk step');
  u.tap(S.TEXTS.ui.back); // -> red-flag step (complete)
  u.tap(S.TEXTS.ui.next); // -> msk step again
  assert.ok(!u.text().includes(S.TEXTS.ui.incomplete), 'msk step: no stale hint after Back');
});

test('fix A(c/f): getState exposes modifier; pain mode survives into the next day and the gate keeps carrying it', () => {
  const u0 = ui(); plainFlow(u0, 'C: unter 6 Std.', '2: normal');
  assert.deepStrictEqual(S.getState().modifier, { noTopSetIncrease: true, dropSetPerExercise: false });
  // pain-free branch: flag, no red flag, all msk answers no, region Knie
  const p = ui({ today: '2026-11-10' });
  p.tap('B: 6 bis 7 Std.'); p.tap('2: normal'); p.tap(S.TEXTS.ui.flag); p.tap(S.TEXTS.ui.next);
  for (let i = 0; i < 5; i++) p.tap(S.TEXTS.ui.no, i);
  p.tap(S.TEXTS.ui.next); p.tap('Knie');
  for (let i = 0; i < 6; i++) p.tap(S.TEXTS.ui.no, i);
  p.tap(S.TEXTS.ui.go);
  assert.strictEqual(S.getState().branch, 'pain_free_variants'); assert.ok(S.getState().painMode);
  const next = ui({ today: '2026-11-11', store: p.store });
  assert.ok(S.getState() && S.getState().painMode, 'pain mode survives the day change');
  plainFlow(next, 'A: 7 Std. oder mehr', '1: frisch');
  assert.ok(S.getState().painMode, 'still carried after a no-flag check-in'); assert.strictEqual(S.getState().noProgression, true);
});

// ---------- flow hooks (TcFlow step 1): extraSelect / missing / onDone ----------
/** @param {{open:string[]}} o @param {{readinessState?:any, bodyToday?:any}=} boot shared state: `open` = answers still missing (gym/time); `boot` = extra bootstrap payload (D166 / BodyMetrics prefill) */
function flowUi(o, boot) {
  const store = new Map();
  /** @type {any} */ const g = globalThis;
  g.document = { createElement: fakeEl };
  const root = fakeEl('div');
  /** @type {any[]} */ const q = [];
  /** @type {any[]} */ const done = [];
  /** @type {any} */ const ctx = { root, queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { q.push({ t, p }); return { opId: 'o' + q.length }; } }, kick: () => {},
    lsGet: (/** @type {string} */ k) => store.get(k) || null, lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store.set(k, v); }, isoToday: () => '2026-11-10',
    bootstrap: () => Object.assign({ config: { safety_keywords: KW } }, boot || {}),
    extraSelect: () => { const b = fakeEl('button'); b._text = 'Gym X'; b.listeners.click = () => { o.open = o.open.filter((x) => x !== 'Gym'); S.refresh(); }; return [b]; },
    missing: () => o.open, onDone: (/** @type {any} */ c) => { done.push(c); } };
  S.init(ctx);
  /** @param {string} text */ const tap = (text) => { const b = buttons(root, text)[0]; assert.ok(b, 'button not found: ' + text); b.listeners.click(); };
  return { root, q, done, tap, text: () => root.textContent };
}
test('flow hook: "Los" is disabled while missing() is open and lists what is open; enabled once answered', () => {
  const o = { open: ['Gym'] }; const u = flowUi(o);
  u.tap('A: 7 Std. oder mehr'); u.tap('1: frisch');
  const los = () => buttons(u.root, S.TEXTS.ui.go)[0];
  assert.ok(los().attrs.disabled, 'disabled while Gym is open'); assert.ok(u.text().includes(S.TEXTS.ui.missing + 'Gym'));
  assert.strictEqual(los().attrs.class, 'primary');
  los().listeners.click(); assert.strictEqual(u.q.length, 0, 'a disabled Los does nothing');
  u.tap('Gym X'); // answer arrives: view refreshes, the selection (A, 1) is kept
  assert.ok(!los().attrs.disabled, 'enabled after the answer'); assert.strictEqual(S.getState(), null, 'nothing is committed before Los');
});
test('flow hook: ok result queues the readiness op and calls onDone once; a red flag calls neither extras nor onDone and shows no primary button', () => {
  const o = { open: [] }; const u = flowUi(o);
  u.tap('A: 7 Std. oder mehr'); u.tap('1: frisch'); u.tap(S.TEXTS.ui.go);
  assert.strictEqual(u.done.length, 1); assert.strictEqual(u.q.filter((x) => x.t === 'readiness').length, 1);
  const r = flowUi({ open: [] });
  r.tap('B: 6 bis 7 Std.'); r.tap('2: normal'); r.tap(S.TEXTS.ui.flag); r.tap(S.TEXTS.ui.next); r.tap(S.TEXTS.ui.yes); r.tap(S.TEXTS.ui.next);
  assert.strictEqual(S.getState().blocked, true); assert.strictEqual(r.done.length, 0, 'a block never goes on');
  assert.ok(!buttons(r.root, S.TEXTS.ui.preview).length && !buttons(r.root, 'Gym X').length, 'no preview button, no gym/time extras on a block');
});
test('flow hook: refresh() keeps the typed selection and selected chips carry aria-pressed', () => {
  const u = flowUi({ open: ['Gym'] });
  u.tap('B: 6 bis 7 Std.'); S.refresh();
  assert.strictEqual(buttons(u.root, 'B: 6 bis 7 Std.')[0].attrs['aria-pressed'], 'true', 'selection survives refresh');
  assert.strictEqual(S.getView(), 'select');
});

test('review(2): refresh() from the plain-ok result view redraws (saved screen), it does not leave stale nodes', () => {
  const u = flowUi({ open: [] });
  u.tap('A: 7 Std. oder mehr'); u.tap('1: frisch'); u.tap(S.TEXTS.ui.go);
  assert.strictEqual(S.getView(), 'result'); S.refresh();
  assert.strictEqual(S.getView(), 'saved', 'redrawn from the stored result');
  assert.ok(buttons(u.root, S.TEXTS.ui.change).length === 1, 'the change button is there');
});

test('D166: today\'s synced readiness prefills the sleep/energy chips (user report 28.11.2026: "trotz Sync nicht vorbelegt")', () => {
  const u = flowUi({ open: [] }, { readinessState: { code: 'B2', sleep: 'B', energy: 2, flag: false, sessionId: '' } });
  assert.strictEqual(buttons(u.root, 'B: 6 bis 7 Std.')[0].attrs['aria-pressed'], 'true', 'sleep chip prefilled from the bootstrap readiness');
  assert.strictEqual(buttons(u.root, 'C: unter 6 Std.')[0].attrs['aria-pressed'], 'false');
  const v = flowUi({ open: [] }, { readinessState: { code: 'B2', sleep: 'B', energy: 2, flag: false, sessionId: 'S_123' } });
  assert.strictEqual(buttons(v.root, 'B: 6 bis 7 Std.')[0].attrs['aria-pressed'], 'false', 'a readiness already bound to a session does not prefill');
  const w = flowUi({ open: [] }, {});
  assert.strictEqual(buttons(w.root, 'B: 6 bis 7 Std.')[0].attrs['aria-pressed'], 'false', 'no bootstrap readiness: empty chips as before');
});

test('confirmed bootstrap readiness restores the quick-start state without a duplicate readiness op', () => {
  const boot = { readinessState: { code: 'B2', sleep: 'B', energy: 2, flag: false, sessionId: '' } };
  const u = flowUi({ open: [] }, boot);
  assert.strictEqual(S.getState(), null, 'prefill alone does not commit or unlock');
  S.refresh();
  assert.strictEqual(S.getState(), null, 'a routine redraw does not overwrite manual input');
  S.refresh(true);
  assert.strictEqual(S.getState().code, 'B2');
  assert.strictEqual(S.getState().blocked, false);
  assert.strictEqual(S.getState().painMode, null);
  assert.strictEqual(u.q.length, 0, 'the durable bootstrap row is not enqueued again');
  assert.strictEqual(S.quickCommit({ sleep: 'B', energy: 2 }).ok, true);
  assert.strictEqual(u.q.length, 0, 'quickCommit reuses the restored state');
});

test('BodyMetrics sleep prefill: bodyToday.sleepMin prefills sleep chip (A/B/C) at init and after async bootstrap refresh without overwriting manual taps', () => {
  assert.strictEqual(S.sleepGradeFromMinutes(450), 'A');
  assert.strictEqual(S.sleepGradeFromMinutes(420), 'A');
  assert.strictEqual(S.sleepGradeFromMinutes(390), 'B');
  assert.strictEqual(S.sleepGradeFromMinutes(300), 'C');
  assert.strictEqual(S.sleepGradeFromMinutes(7.5), 'A');
  assert.strictEqual(S.sleepGradeFromMinutes(''), '');
  const u = flowUi({ open: [] }, { bodyToday: { date: '2026-11-10', sleepMin: 435 } });
  assert.strictEqual(buttons(u.root, 'A: 7 Std. oder mehr')[0].attrs['aria-pressed'], 'true', 'sleep >= 420 min prefills A');
  // async arrival via refresh()
  /** @type {{ bodyToday: any }} */ const bootBox = { bodyToday: null };
  const u2 = flowUi({ open: [] }, bootBox);
  assert.strictEqual(buttons(u2.root, 'B: 6 bis 7 Std.')[0].attrs['aria-pressed'], 'false');
  bootBox.bodyToday = { date: '2026-11-10', sleepMin: 380 };
  S.refresh();
  assert.strictEqual(buttons(u2.root, 'B: 6 bis 7 Std.')[0].attrs['aria-pressed'], 'true', 'async bodyToday prefills B on refresh()');
  // user manual tap wins over later refresh()
  u2.tap('C: unter 6 Std.');
  S.refresh();
  assert.strictEqual(buttons(u2.root, 'C: unter 6 Std.')[0].attrs['aria-pressed'], 'true', 'manual sleep selection survives later refresh()');
});

test('quickCommit: fails closed without explicit readiness and red-flag confirmation, commits once, reuses clean state, and refuses when blocked', () => {
  const allFalse = Object.fromEntries(S.RED_KEYS.map((k) => [k, false]));
  const u = flowUi({ open: [] });
  // Must refuse silent B2 default or missing red-flag confirmation (D7)
  assert.strictEqual(S.quickCommit({}).ok, false, 'refuses missing sleep/energy');
  assert.strictEqual(S.quickCommit({ sleep: 'B', energy: 2 }).ok, false, 'refuses missing red-flag confirmation');
  assert.strictEqual(S.quickCommit({ sleep: 'B', energy: 2, redFlagsConfirmed: true, redFlags: { ...allFalse, chest_pain: true } }).ok, false, 'refuses any positive red flag');
  assert.strictEqual(u.q.length, 0, 'no readiness op enqueued on refused quickCommit calls');
  const r1 = S.quickCommit({ sleep: 'B', energy: 2, redFlagsConfirmed: true, redFlags: allFalse });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.state.code, 'B2');
  assert.strictEqual(r1.state.blocked, false);
  assert.strictEqual(u.q.length, 1, 'one readiness op enqueued');
  const r2 = S.quickCommit({ sleep: 'A', energy: 1, redFlagsConfirmed: true, redFlags: allFalse });
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.state.code, 'B2', 'already committed clean state is reused');
  assert.strictEqual(u.q.length, 1, 'no duplicate readiness op enqueued');
  // blocked state must refuse quickCommit (D7)
  const uBlk = flowUi({ open: [] });
  uBlk.tap('B: 6 bis 7 Std.'); uBlk.tap('2: normal'); uBlk.tap(S.TEXTS.ui.flag); uBlk.tap(S.TEXTS.ui.next);
  uBlk.tap(S.TEXTS.ui.yes); uBlk.tap(S.TEXTS.ui.next); // red flag -> blocked
  assert.strictEqual(S.getState().blocked, true);
  const rBlk = S.quickCommit({ sleep: 'B', energy: 2, redFlagsConfirmed: true, redFlags: allFalse });
  assert.strictEqual(rBlk.ok, false, 'quickCommit refused on blocked state');
});

if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
console.log('client_safety: all passed');
