// @ts-check
'use strict';
/**
 * P5-3: routing editor prefill (client/screens.js). Picking a model calls api_modelMeta and fills Preis In/Out, Max Tokens and Timeout;
 * the note says "live @ ... (Quelle: ...)"; a failed lookup (ok:false or offline) leaves every field untouched.
 * Fake DOM like client_screens_test.js. Usage: node tests/client_routing_prefill_test.js
 */
const assert = require('assert');
const TcScreens = require('../client/screens.js');

let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

class El {
  /** @type {any[]} */ children = [];
  /** @type {Record<string,any>} */ attrs = {};
  /** @type {Record<string,any[]>} */ l = {};
  className = ''; disabled = false; value = ''; checked = false; nodeType = 1;
  /** @param {string} tag */ constructor(tag) { this.tag = tag; }
  get firstChild() { return this.children[0] || null; }
  /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
  /** @param {any} c */ removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
  /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; }
  /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
  scrollIntoView() {}
  /** @returns {string} */ get text() { return this.children.map((/** @type {any} */ c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
}
class Txt { t = ''; text = ''; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
/** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
const tick = () => new Promise((r) => setTimeout(r, 0));

/** @param {(fn:string, args:any[]) => any} metaFn @param {string=} startTimeout Timeout_s of the routing row (default 30) */
async function mount(metaFn, startTimeout) {
  /** @type {any[]} */ const calls = [];
  const root = new El('div');
  Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t), documentElement: { dataset: {} } } });
  /** @type {Record<string,string>} */ const store = {};
  const routing = { taskLabels: { 'AG-12': 'Session-Bewertung' }, tasks: [{ task: 'AG-12', rows: [{ order: 1, alias: 'old-model', model: 'old-model', provider: '', active: true, priceIn: '1', priceOut: '2', timeoutS: startTimeout || '30', maxTokens: '2000', temperature: '0,2' }] }] };
  const ctx = {
    root, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
    lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; }, isoToday: () => '2026-12-23', banner: () => {}, $: () => null,
    call: (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
      calls.push([fn, ...args]);
      if (fn === 'api_getSettings') return Promise.resolve({ ok: true, data: { config: {} } });
      if (fn === 'api_listProviders') return Promise.resolve({ ok: true, data: { providers: [] } });
      if (fn === 'api_getRouting') return Promise.resolve({ ok: true, data: routing });
      if (fn === 'api_modelMeta') return metaFn(fn, args);
      return Promise.reject(new Error('offline'));
    },
    bootstrap: () => ({ weekVolume: {}, params: {}, unmapped: [], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 })
  };
  const realSI = globalThis.setInterval;
  /** @type {any} */ (globalThis).setInterval = () => 0;
  try { TcScreens.init(ctx); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
  await tick();
  const tab = findAll(root, (e) => e.tag === 'button' && e.text.includes('Einstellungen'))[0];
  tab.l.click.forEach((/** @type {any} */ f) => f({}));
  await tick(); await tick();
  return { root, calls };
}

/** @param {any} root @param {string} label @returns {any} */
const field = (root, label) => findAll(root, (e) => e.tag === 'input' && e.attrs['aria-label'] === label)[0];
/** @param {any} root */
async function pick(root, /** @type {string} */ alias) {
  const sel = findAll(root, (e) => e.tag === 'select' && e.attrs['aria-label'] === 'Modell AG-12')[0];
  assert.ok(sel, 'model select rendered');
  sel.l.change.forEach((/** @type {any} */ f) => f({ target: { value: alias } }));
  await tick(); await tick();
}

(async () => {
  await test('model pick with a live result fills the 4 fields (price in/out, max tokens = min(task default, limit), timeout) and shows "live @ ... (Quelle: ...)"', async () => {
    const m = await mount(() => Promise.resolve({ ok: true, data: { ok: true, source: 'litellm', fetchedAt: '2026-12-23T20:00:00.000Z', currency: 'EUR', priceIn1M: 0.63, priceOut1M: 5.4, maxCompletion: 1000, prefill: { priceIn: 0.63, priceOut: 5.4, maxTokens: 1000, timeoutS: 40 } } }));
    await pick(m.root, 'old-model');
    const call = m.calls.find((c) => c[0] === 'api_modelMeta');
    assert.ok(call, 'api_modelMeta called');
    assert.deepStrictEqual(call.slice(1), ['', 'old-model', 2000], 'provider, model, the row Max_Tokens as the task default');
    assert.strictEqual(field(m.root, 'Preis In AG-12').value, '0,63');
    assert.strictEqual(field(m.root, 'Preis Out AG-12').value, '5,4');
    assert.strictEqual(field(m.root, 'Max Tokens AG-12').value, '1000');
    assert.strictEqual(field(m.root, 'Timeout Sekunden AG-12').value, '40', 'a higher suggestion raises the existing 30 s');
    const note = findAll(m.root, (e) => e.attrs['data-meta'] === 'note')[0];
    assert.ok(note && /live @ .*\(Quelle: litellm\)/.test(note.text), 'annotation: ' + (note && note.text));
    assert.strictEqual(field(m.root, 'Temperatur AG-12').value, '0,2', 'untouched field stays');
  });

  await test('ok:false from the catalog leaves price/limit fields untouched and says so', async () => {
    const m = await mount(() => Promise.resolve({ ok: true, data: { ok: false, code: 'NOT_FOUND', msg: 'Modell in keiner Katalogquelle gefunden.' } }));
    await pick(m.root, 'old-model');
    assert.strictEqual(field(m.root, 'Preis In AG-12').value, '1');
    assert.strictEqual(field(m.root, 'Preis Out AG-12').value, '2');
    assert.strictEqual(field(m.root, 'Max Tokens AG-12').value, '2000');
    assert.strictEqual(field(m.root, 'Timeout Sekunden AG-12').value, '30');
    const note = findAll(m.root, (e) => e.attrs['data-meta'] === 'note')[0];
    assert.ok(note && /unverändert/.test(note.text), 'note: ' + (note && note.text));
  });

  await test('a prefill never LOWERS an existing timeout (live bug: AG-02 80 s became 16 s and every call failed)', async () => {
    const m = await mount(() => Promise.resolve({ ok: true, data: { ok: true, source: 'litellm', fetchedAt: '2026-12-23T20:00:00.000Z', currency: 'EUR', prefill: { maxTokens: 1000, timeoutS: 30 } } }));
    await pick(m.root, 'old-model');
    assert.strictEqual(field(m.root, 'Max Tokens AG-12').value, '1000', 'max tokens is still prefilled');
    assert.strictEqual(field(m.root, 'Timeout Sekunden AG-12').value, '30', 'existing 30 s stays (suggestion 30 is not higher)');
    const m2 = await mount(() => Promise.resolve({ ok: true, data: { ok: true, source: 'litellm', fetchedAt: '2026-12-23T20:00:00.000Z', currency: 'EUR', prefill: { maxTokens: 500, timeoutS: 30 } } }), '80');
    await pick(m2.root, 'old-model');
    assert.strictEqual(field(m2.root, 'Timeout Sekunden AG-12').value, '80', 'an existing 80 s is kept when the suggestion is 30 s');
  });

  await test('offline (rejected call) leaves the fields untouched', async () => {
    const m = await mount(() => Promise.reject(new Error('offline')));
    await pick(m.root, 'old-model');
    assert.strictEqual(field(m.root, 'Preis In AG-12').value, '1');
    assert.strictEqual(field(m.root, 'Max Tokens AG-12').value, '2000');
    assert.ok(/Keine Verbindung/.test(findAll(m.root, (e) => e.attrs['data-meta'] === 'note')[0].text));
  });

  await test('a limits-only result (no usd_eur: no prices) fills max tokens/timeout but keeps the prices', async () => {
    const m = await mount(() => Promise.resolve({ ok: true, data: { ok: true, source: 'gemini', fetchedAt: '2026-12-23T20:00:00.000Z', currency: '', maxCompletion: 4000, note: 'Preise nicht übernommen: Config-Key usd_eur fehlt (kein geschätzter Kurs).', prefill: { maxTokens: 2000, timeoutS: 40 } } }));
    await pick(m.root, 'old-model');
    assert.strictEqual(field(m.root, 'Preis In AG-12').value, '1');
    assert.strictEqual(field(m.root, 'Preis Out AG-12').value, '2');
    assert.strictEqual(field(m.root, 'Timeout Sekunden AG-12').value, '40');
    assert.ok(/usd_eur/.test(findAll(m.root, (e) => e.attrs['data-meta'] === 'note')[0].text));
  });

  await test('a Max Tokens value the user typed after a prefill becomes the new task default for the next pick (review: taskMax was pinned)', async () => {
    const m = await mount(() => Promise.resolve({ ok: true, data: { ok: true, source: 'litellm', fetchedAt: '2026-12-23T20:00:00.000Z', currency: 'EUR', prefill: { maxTokens: 8000, timeoutS: 32 } } }));
    await pick(m.root, 'old-model');
    const mt = field(m.root, 'Max Tokens AG-12');
    mt.l.input.forEach((/** @type {any} */ f) => f({ target: { value: '1234' } }));
    await pick(m.root, 'old-model');
    const calls = m.calls.filter((c) => c[0] === 'api_modelMeta');
    assert.deepStrictEqual([calls[0][3], calls[1][3]], [2000, 1234]);
  });

  if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
  console.log('all client_routing_prefill tests passed');
})();
