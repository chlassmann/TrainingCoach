// @ts-check
'use strict';
/**
 * P7 pref_save client form (client/prefs.js, card "Regeln" in Einstellungen): pure helpers (draft, validate, payload = TAB-03 editable
 * columns + baseRev on update), list/create/edit/deactivate through the queue, STALE_REV reload hint, and the card inside TcScreens.
 * The server op `pref_save` and the read endpoint `api_listPreferences` are built by the server session: here the endpoint is STUBBED
 * and the queue is a fake, so nothing asserts server acceptance (no ApiCore.validateOp check until the op lands). Usage: node tests/client_prefs_test.js
 */
const assert = require('assert');
const TcPrefs = require('../client/prefs.js');
const TcScreens = require('../client/screens.js');
const { El, findAll, fire, install } = require('./fake_dom.js');

const T = TcPrefs.__test;
let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { T.reset(); await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}
const RULES = [
  { Rule_ID: 'PR_001', Priority: 'hard', Scope_Type: 'exercise', Scope_Value: 'EX_lateral_raise', Rule_Type: 'pairing', Rule_Json: '{"in_superset":"dumbbell_only"}', Text_DE: 'Seitheben im Supersatz nur mit Kurzhanteln', Stated_On: '2026-10-12', Source: 'chat', Active: 'TRUE', Supersedes: '', rev: 3 },
  { Rule_ID: 'PR_002', Priority: 'soft', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'note', Rule_Json: '', Text_DE: 'Keine Burpees', Stated_On: '2026-10-13', Source: 'app', Active: 'FALSE', Supersedes: '', rev: 1 }
];
const EDITABLE = ['Priority', 'Scope_Type', 'Scope_Value', 'Rule_Type', 'Rule_Json', 'Text_DE', 'Active', 'Supersedes'];

/** @param {any[]} rejected @returns {{ctx:any, ops:any[], calls:string[]}} */
function mkCtx(rejected = [], opts = /** @type {{flush?:boolean, pending?:number, listAfter?:any[]}} */ ({})) {
  /** @type {any[]} */ const ops = [];
  /** @type {string[]} */ const calls = [];
  const ctx = {
    queue: { pending: () => opts.pending || 0, enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { const op = { opId: 'op' + (ops.length + 1), type: t, payload: p }; ops.push(op); return op; }, rejected: () => rejected },
    kick: () => { calls.push('kick'); return opts.flush ? Promise.resolve() : undefined; },
    call: (/** @type {string} */ fn) => { calls.push(fn); const after = opts.listAfter && calls.includes('kick'); return Promise.resolve({ ok: true, data: { rules: after ? opts.listAfter : RULES } }); }
  };
  return { ctx, ops, calls };
}
/** @param {any} ctx @returns {{box:any, redraw:()=>void}} */
function mount(ctx) {
  install();
  const box = new El('div');
  const redraw = () => { box.children.length = 0; TcPrefs.renderInto(ctx, box, redraw); };
  redraw();
  return { box, redraw };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const btn = (/** @type {any} */ n, /** @type {string} */ s) => { const b = findAll(n, (e) => e.tag === 'button' && (e.text.includes(s) || String(e.attrs['aria-label'] || '').startsWith(s)))[0]; assert.ok(b, 'button ' + s); return b; };

(async () => {
  await test('buildPayload: create = editable columns only, no Rule_ID/baseRev, no server-owned fields', () => {
    const d = T.blankDraft(); d.Text_DE = '  Kein Cardio  ';
    const p = T.buildPayload(d);
    assert.deepStrictEqual(Object.keys(p).sort(), EDITABLE.slice().sort());
    assert.strictEqual(p.Text_DE, 'Kein Cardio'); assert.strictEqual(p.Active, true);
    for (const k of ['Rule_ID', 'baseRev', 'Stated_On', 'Source', 'Rev', 'rev']) assert.ok(!(k in p), k + ' must not be sent on create');
  });

  await test('buildPayload: update adds Rule_ID + baseRev (= the rule rev); missing rev -> 0 (forces STALE_REV, no blind overwrite)', () => {
    const p = T.buildPayload(T.ruleToDraft(RULES[0]));
    assert.strictEqual(p.Rule_ID, 'PR_001'); assert.strictEqual(p.baseRev, 3); assert.strictEqual(p.Active, true);
    assert.strictEqual(p.Rule_Json, '{"in_superset":"dumbbell_only"}');
    assert.strictEqual(T.buildPayload(T.ruleToDraft({ Rule_ID: 'PR_9', Text_DE: 'x' })).baseRev, 0);
  });

  await test('validate: text required, Scope_Value required for exercise/muscle/session_type, Rule_Json must be valid JSON object', () => {
    const d = T.blankDraft();
    assert.ok(!T.validate(d).ok, 'empty text');
    d.Text_DE = 'x'; assert.ok(T.validate(d).ok);
    d.Scope_Type = 'exercise'; assert.ok(!T.validate(d).ok, 'exercise needs a value');
    d.Scope_Value = 'EX_a'; assert.ok(T.validate(d).ok);
    d.Rule_Json = '{oops'; assert.ok(!T.validate(d).ok, 'bad json');
    d.Rule_Json = '5'; assert.ok(!T.validate(d).ok, 'scalar json');
    d.Rule_Json = '{"a":1}'; assert.ok(T.validate(d).ok);
    d.Priority = 'maybe'; assert.ok(!T.validate(d).ok, 'enum');
  });

  await test('list: loads api_listPreferences, shows active rules, hides inactive until toggled, no delete button', async () => {
    const { ctx, calls } = mkCtx(); const { box } = mount(ctx);
    await tick();
    assert.ok(calls.includes('api_listPreferences'));
    assert.ok(box.text.includes('Seitheben im Supersatz nur mit Kurzhanteln'));
    assert.ok(!box.text.includes('Keine Burpees'), 'inactive hidden');
    fire(btn(box, 'Inaktive anzeigen'), 'click');
    assert.ok(box.text.includes('Keine Burpees'));
    assert.strictEqual(findAll(box, (e) => e.tag === 'button' && /lösch/i.test(e.text + (e.attrs['aria-label'] || ''))).length, 0, 'never delete');
  });

  await test('create: "Regel speichern" enqueues ONE pref_save without Rule_ID/baseRev, kicks the queue, shows the rule as pending', async () => {
    const { ctx, ops, calls } = mkCtx(); const { box } = mount(ctx); await tick();
    fire(btn(box, 'Neue Regel'), 'click');
    fire(findAll(box, (e) => e.attrs.id === 'pref-text')[0], 'input', { target: { value: 'Kein Cardio' } });
    fire(btn(box, 'Regel speichern'), 'click');
    assert.strictEqual(ops.length, 1); assert.strictEqual(ops[0].type, 'pref_save');
    assert.ok(!('Rule_ID' in ops[0].payload) && !('baseRev' in ops[0].payload));
    assert.strictEqual(ops[0].payload.Text_DE, 'Kein Cardio');
    assert.ok(calls.includes('kick'));
    assert.ok(box.text.includes('Kein Cardio') && box.text.includes('wird übertragen'));
  });

  await test('regression: after the flush drains the queue the list reloads from the server (no stuck "wird übertragen", buttons enabled, real Rule_ID)', async () => {
    const saved = RULES.concat([{ Rule_ID: 'PR_003', Priority: 'soft', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'note', Rule_Json: '', Text_DE: 'Kein Cardio', Stated_On: '2026-12-25', Source: 'app', Active: 'TRUE', Supersedes: '', rev: 1 }]);
    const { ctx } = mkCtx([], { flush: true, listAfter: saved }); const { box, redraw } = mount(ctx); await tick();
    fire(btn(box, 'Neue Regel'), 'click');
    fire(findAll(box, (e) => e.attrs.id === 'pref-text')[0], 'input', { target: { value: 'Kein Cardio' } });
    fire(btn(box, 'Regel speichern'), 'click');
    assert.ok(box.text.includes('wird übertragen'));
    await tick(); await tick(); redraw();
    assert.ok(!box.text.includes('wird übertragen'), 'pending marker cleared');
    assert.ok(btn(box, 'Regel bearbeiten: Kein Cardio') && !btn(box, 'Regel bearbeiten: Kein Cardio').disabled, 'edit enabled on the server row');
  });

  await test('offline (ops still queued after the flush): keep the optimistic overlay, do not reload', async () => {
    const { ctx, calls } = mkCtx([], { flush: true, pending: 1 }); const { box, redraw } = mount(ctx); await tick();
    fire(btn(box, 'Neue Regel'), 'click');
    fire(findAll(box, (e) => e.attrs.id === 'pref-text')[0], 'input', { target: { value: 'Kein Cardio' } });
    fire(btn(box, 'Regel speichern'), 'click');
    await tick(); await tick(); redraw();
    assert.strictEqual(calls.filter((c) => c === 'api_listPreferences').length, 1, 'only the initial load');
    assert.ok(box.text.includes('Kein Cardio') && box.text.includes('wird übertragen'));
  });

  await test('regression: a list load resolving while ops are still queued keeps the optimistic row and its pending marker', async () => {
    const { ctx } = mkCtx([], { pending: 1 }); const { box, redraw } = mount(ctx); await tick();
    fire(btn(box, 'Regel bearbeiten: Seitheben'), 'click');
    fire(findAll(box, (e) => e.attrs.id === 'pref-text')[0], 'input', { target: { value: 'Seitheben neu' } });
    fire(btn(box, 'Regel speichern'), 'click');
    await TcPrefs.load(ctx, redraw, true); redraw();
    assert.ok(box.text.includes('Seitheben neu') && box.text.includes('wird übertragen'));
    assert.ok(btn(box, 'Regel bearbeiten: Seitheben neu').disabled, 'edit stays disabled while the op is queued (no stale baseRev)');
  });

  await test('create with empty text: nothing enqueued, German error shown, form stays open', async () => {
    const { ctx, ops } = mkCtx(); const { box } = mount(ctx); await tick();
    fire(btn(box, 'Neue Regel'), 'click');
    fire(btn(box, 'Regel speichern'), 'click');
    assert.strictEqual(ops.length, 0);
    assert.ok(box.text.includes('Bitte den Regeltext eingeben'));
    assert.strictEqual(findAll(box, (e) => e.attrs.id === 'pref-form').length, 1);
  });

  await test('edit: pref_save carries Rule_ID + baseRev=3 and the changed text', async () => {
    const { ctx, ops } = mkCtx(); const { box } = mount(ctx); await tick();
    fire(btn(box, 'Regel bearbeiten: Seitheben'), 'click');
    fire(findAll(box, (e) => e.attrs.id === 'pref-text')[0], 'input', { target: { value: 'Seitheben nur mit Kurzhanteln' } });
    fire(btn(box, 'Regel speichern'), 'click');
    assert.strictEqual(ops.length, 1);
    assert.strictEqual(ops[0].payload.Rule_ID, 'PR_001'); assert.strictEqual(ops[0].payload.baseRev, 3);
    assert.strictEqual(ops[0].payload.Text_DE, 'Seitheben nur mit Kurzhanteln'); assert.strictEqual(ops[0].payload.Active, true);
  });

  await test('deactivate: pref_save with Active=false + baseRev, rule leaves the active list (never deleted)', async () => {
    const { ctx, ops } = mkCtx(); const { box } = mount(ctx); await tick();
    fire(btn(box, 'Regel deaktivieren: Seitheben'), 'click');
    assert.strictEqual(ops.length, 1);
    assert.strictEqual(ops[0].payload.Active, false); assert.strictEqual(ops[0].payload.baseRev, 3); assert.strictEqual(ops[0].payload.Rule_ID, 'PR_001');
    assert.ok(!box.text.includes('Seitheben im Supersatz'), 'gone from the active list');
    assert.ok(box.text.includes('Regel deaktiviert'));
  });

  await test('STALE_REV: rejected pref_save shows the reload hint; "Neu laden" reloads the list and dismisses the hint', async () => {
    const rejected = [{ op: { opId: 'old1', type: 'pref_save', payload: {} }, err: { code: 'STALE_REV', msg: 'x' } }, { op: { opId: 'o2', type: 'set_log', payload: {} }, err: { code: 'STALE_REV', msg: 'x' } }];
    const { ctx, calls } = mkCtx(rejected); const { box } = mount(ctx); await tick();
    assert.ok(box.text.includes('inzwischen geändert'), 'hint visible');
    assert.strictEqual(T.staleEntries(ctx, {}).length, 1, 'only pref_save entries count');
    const before = calls.filter((c) => c === 'api_listPreferences').length;
    fire(btn(box, 'Neu laden'), 'click'); await tick();
    assert.strictEqual(calls.filter((c) => c === 'api_listPreferences').length, before + 1);
    assert.ok(!box.text.includes('inzwischen geändert'), 'hint dismissed');
  });

  await test('load failure: German error, no crash', async () => {
    const { ctx } = mkCtx(); ctx.call = () => Promise.reject(new Error('offline'));
    const { box } = mount(ctx); await tick();
    assert.ok(box.text.includes('Regeln konnten nicht geladen werden'));
  });

  await test('endpoint not deployed yet (error envelope): error line shown, form still usable', async () => {
    const { ctx, ops } = mkCtx(); ctx.call = () => Promise.resolve({ ok: false, err: { code: 'NOT_FOUND', msg: 'Funktion fehlt' } });
    const { box } = mount(ctx); await tick();
    assert.ok(box.text.includes('Funktion fehlt'));
    fire(btn(box, 'Neue Regel'), 'click');
    fire(findAll(box, (e) => e.attrs.id === 'pref-text')[0], 'input', { target: { value: 'A' } });
    fire(btn(box, 'Regel speichern'), 'click');
    assert.strictEqual(ops.length, 1);
  });

  await test('Einstellungen shows the Regeln card (list + button) next to the read-only parameter card', async () => {
    install();
    const root = new El('div');
    /** @type {Record<string,string>} */ const store = {};
    /** @type {any} */ const ctx = {
      root, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      call: (/** @type {string} */ fn) => (fn === 'api_listPreferences' ? Promise.resolve({ ok: true, data: { rules: RULES } }) : Promise.reject(new Error('offline'))),
      bootstrap: () => ({ weekVolume: {}, params: {}, unmapped: [], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 })
    };
    const realSI = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
    await tick();
    fire(btn(root, 'Einstellungen'), 'click'); for (let i = 0; i < 5; i++) await tick();
    assert.ok(root.text.includes('Seitheben im Supersatz'), 'rule listed: ' + root.text.slice(root.text.indexOf('Regeln'), root.text.indexOf('Regeln') + 300));
    assert.ok(root.text.includes('Neue Regel') && root.text.includes('Rechenparameter'));
  });

  if (failed) { console.error('client_prefs_test: ' + failed + ' failed'); process.exit(1); }
  console.log('client_prefs_test: ok');
})();
