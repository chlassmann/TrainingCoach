// @ts-check
'use strict';
/** Issue #124 (7): every Einstellungen section is a collapsible details/summary; first open, rest closed; state lives in st only. Usage: node tests/client_settings_fold_test.js */
const assert = require('assert');
const TcScreens = require('../client/screens.js');

class El {
  /** @type {any[]} */ children = [];
  /** @type {Record<string,any>} */ attrs = {};
  /** @type {Record<string,any[]>} */ l = {};
  className = ''; disabled = false; value = ''; checked = false; nodeType = 1; open = false;
  /** @param {string} tag */ constructor(tag) { this.tag = tag; }
  get firstChild() { return this.children[0] || null; }
  /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
  /** @param {any} c */ removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
  /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; if (k === 'open') this.open = true; }
  /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
  scrollIntoView() {}
  /** @returns {string} */ get text() { return this.children.map((/** @type {any} */ c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
}
class Txt { t = ''; text = ''; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
/** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };

(async () => {
  Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t), documentElement: { dataset: {} } } });
  const root = new El('div');
  /** @type {Record<string,string>} */ const store = {};
  const ctx = {
    root, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
    lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; }, isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
    call: () => Promise.reject(new Error('offline')),
    bootstrap: () => ({ weekVolume: {}, params: {}, unmapped: [], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 }),
  };
  const realSI = globalThis.setInterval;
  /** @type {any} */ (globalThis).setInterval = () => 0;
  try { TcScreens.init(/** @type {any} */ (ctx)); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
  await new Promise((r) => setTimeout(r, 0));
  /** @type {any} */ (TcScreens).showTab('einst'); await new Promise((r) => setTimeout(r, 0));

  const folds = () => findAll(root, (e) => e.tag === 'details');
  const fs0 = folds();
  assert.ok(fs0.length >= 1, 'the Darstellung page section is a details element');
  fs0.forEach((d) => {
    const sum = d.children[0];
    assert.strictEqual(sum.tag, 'summary', 'summary is the first child (native keyboard toggle)');
    assert.ok(sum.attrs['aria-expanded'] === 'true' || sum.attrs['aria-expanded'] === 'false', 'aria-expanded set');
  });
  assert.strictEqual(fs0[0].attrs['data-fold'], 'Darstellung');
  assert.strictEqual(fs0[0].attrs.open, '', 'Darstellung open');
  // every Einstellungen sub-page shows its section(s) open by default
  /** @type {any} */ (TcScreens).showTab('llm'); await new Promise((r) => setTimeout(r, 0));
  const llm = folds().filter((d) => d.attrs['data-fold'] === 'LLM: Anbieter & Modell-Routing')[0];
  assert.ok(llm, 'LLM card is collapsible too');
  assert.strictEqual(llm.attrs.open, '', 'a sub-page section is open by default');
  // closing it survives a re-render (state in st only)
  llm.open = false; llm.l.toggle.forEach((/** @type {any} */ f) => f({ target: llm }));
  assert.strictEqual(llm.children[0].attrs['aria-expanded'], 'false');
  /** @type {any} */ (TcScreens).showTab('heute'); /** @type {any} */ (TcScreens).showTab('llm'); await new Promise((r) => setTimeout(r, 0));
  const again = folds().filter((d) => d.attrs['data-fold'] === 'LLM: Anbieter & Modell-Routing')[0];
  assert.strictEqual(again.attrs.open, undefined, 'closed section stays closed after re-render');
  console.log('client_settings_fold: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
