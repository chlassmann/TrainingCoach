// @ts-check
'use strict';
/**
 * E-8 Darstellung (D136, display slice ported from claude/e-wave1-83082f ab18d68): TcSettings pure helpers + the
 * Darstellung card in Einstellungen (theme/font/buttons apply at once, persist per device in localStorage tc.display.v1,
 * survive a re-render). Usage: node tests/client_settings_test.js
 */
const assert = require('assert');
const TcSettings = require('../client/settings.js');
const TcScreens = require('../client/screens.js');
const { El, findAll, fire, install } = require('./fake_dom.js');

let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const PARAMS = { 'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 20, 'session.group_cap': 11, 'cap.week.calves': 8, 'hard_set.max_rir': 4, 'indirect.weight': 0.5 };

(async () => {
  await test('TcSettings: defaults, valid() whitelist, loadDisplay with corrupt cache -> defaults', () => {
    assert.deepStrictEqual(TcSettings.defaults(), { theme: 'system', size: 'm', buttons: 'normal' });
    assert.ok(TcSettings.valid({ theme: 'dark', size: 'xl', buttons: 'big' }));
    assert.ok(!TcSettings.valid({ theme: 'blue', size: 'm', buttons: 'normal' }));
    assert.ok(!TcSettings.valid({ theme: 'dark', size: 'xxl', buttons: 'normal' }));
    assert.ok(!TcSettings.valid(null));
    /** @type {Record<string,string>} */ const store = {};
    const lsGet = (/** @type {string} */ k) => (k in store ? store[k] : null);
    assert.deepStrictEqual(TcSettings.loadDisplay(lsGet), { theme: 'system', size: 'm', buttons: 'normal' }, 'empty store -> defaults');
    store[TcSettings.LS_DISPLAY] = '{corrupt';
    assert.deepStrictEqual(TcSettings.loadDisplay(lsGet), { theme: 'system', size: 'm', buttons: 'normal' }, 'corrupt cache -> defaults');
    store[TcSettings.LS_DISPLAY] = JSON.stringify({ theme: 'dark', size: 'l', buttons: 'big', extra: 1 });
    assert.deepStrictEqual(TcSettings.loadDisplay(lsGet), { theme: 'dark', size: 'l', buttons: 'big' }, 'valid stored copy wins, unknown keys dropped');
    store[TcSettings.LS_DISPLAY] = JSON.stringify({ theme: 'dark', size: 'huge', buttons: 'big' });
    assert.deepStrictEqual(TcSettings.loadDisplay(lsGet), { theme: 'system', size: 'm', buttons: 'normal' }, 'partially invalid -> defaults');
  });

  await test('TcSettings: applyDisplay persists via lsSet + sets data-* on <html>, rejects invalid; applyStored reads back', () => {
    /** @type {Record<string,string>} */ const store = {};
    const lsSet = (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; };
    const docEl = { dataset: /** @type {Record<string,string>} */ ({}) };
    const realDoc = globalThis.document;
    Object.assign(globalThis, { document: { documentElement: docEl } });
    try {
      assert.ok(TcSettings.applyDisplay({ lsSet }, { theme: 'dark', size: 'xl', buttons: 'big' }));
      assert.strictEqual(docEl.dataset.theme, 'dark'); assert.strictEqual(docEl.dataset.size, 'xl'); assert.strictEqual(docEl.dataset.buttons, 'big');
      assert.deepStrictEqual(JSON.parse(store[TcSettings.LS_DISPLAY]), { theme: 'dark', size: 'xl', buttons: 'big' }, 'persisted');
      assert.ok(!TcSettings.applyDisplay({ lsSet }, { theme: 'blue', size: 'm', buttons: 'normal' }), 'invalid rejected');
      assert.strictEqual(docEl.dataset.theme, 'dark', 'rejected input does not touch <html>');
      const lsGet = (/** @type {string} */ k) => (k in store ? store[k] : null);
      docEl.dataset = {};
      assert.ok(TcSettings.applyStored(lsGet));
      assert.strictEqual(docEl.dataset.theme, 'dark', 'applyStored restores the persisted theme');
    } finally { Object.assign(globalThis, { document: realDoc }); }
  });

  await test('Darstellung card in Einstellungen: renders the three chip rows, applies + persists on tap, survives re-render; existing cards stay', async () => {
    install();
    const docEl = { dataset: /** @type {Record<string,string>} */ ({}) };
    const realDoc = globalThis.document;
    globalThis.document = Object.assign(globalThis.document || {}, { documentElement: docEl });
    /** @type {Record<string,string>} */ const store = {};
    const root = new El('div');
    /** @type {any} */ const ctx = {
      root, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      call: () => Promise.reject(new Error('offline')),
      bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 }),
    };
    const realSI = globalThis.setInterval;
    /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
    await new Promise((r) => setTimeout(r, 0));
    const click = (/** @type {string} */ s) => { const b = findAll(root, (e) => e.tag === 'button' && e.text.includes(s))[0]; assert.ok(b, 'button ' + s); fire(b, 'click'); };
    click('Einstellungen'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('Darstellung'), 'Darstellung card renders');
    for (const s of ['Design', 'Schriftgröße', 'Schaltflächen']) assert.ok(root.text.includes(s), 'chip row ' + s);
    assert.ok(root.text.includes('Verbindung') && root.text.includes('Version'), 'existing cards stay below');
    assert.ok(root.text.includes('dieses Gerät'), 'per-device note');
    // Darstellung rows are dropdowns (no buttons): defaults selected System / M / Normal
    const sel = (/** @type {string} */ label) => { const s = findAll(root, (e) => e.tag === 'select' && e.attrs['aria-label'] === label)[0]; assert.ok(s, 'select ' + label); return s; };
    const chosen = (/** @type {string} */ label) => findAll(sel(label), (e) => e.tag === 'option' && e.attrs.selected !== undefined).map((e) => e.text.trim()).join();
    const pick = (/** @type {string} */ label, /** @type {string} */ text) => { const o = findAll(sel(label), (e) => e.tag === 'option' && e.text.trim() === text)[0]; assert.ok(o, 'option ' + text); sel(label).value = o.value; fire(sel(label), 'change', { target: sel(label) }); };
    assert.strictEqual(findAll(root, (e) => e.tag === 'button' && e.attrs['aria-pressed'] === 'true' && ['Dunkel', 'XL', 'Groß', 'System', 'Normal'].includes(e.text.trim())).length, 0, 'no chip buttons left');
    assert.deepStrictEqual([chosen('Design'), chosen('Schriftgröße'), chosen('Schaltflächen')], ['System', 'M', 'Normal'], 'defaults selected');
    pick('Design', 'Dunkel'); pick('Schriftgröße', 'XL'); pick('Schaltflächen', 'Groß');
    assert.strictEqual(docEl.dataset.theme, 'dark'); assert.strictEqual(docEl.dataset.size, 'xl'); assert.strictEqual(docEl.dataset.buttons, 'big');
    assert.deepStrictEqual(JSON.parse(store[TcSettings.LS_DISPLAY]), { theme: 'dark', size: 'xl', buttons: 'big' }, 'persisted in tc.display.v1');
    assert.deepStrictEqual([chosen('Design'), chosen('Schriftgröße'), chosen('Schaltflächen')], ['Dunkel', 'XL', 'Groß'], 'selected options follow the pick');
    click('Heute'); click('Einstellungen'); await new Promise((r) => setTimeout(r, 0));
    assert.deepStrictEqual([chosen('Design'), chosen('Schriftgröße'), chosen('Schaltflächen')], ['Dunkel', 'XL', 'Groß'], 'choice survives re-render');
    globalThis.document = realDoc;
  });

  await test('TcSettings.learningProgressDe: x/24 line, reasons, off hint, null without data', () => {
    assert.strictEqual(TcSettings.learningProgressDe(null, 'shadow'), null);
    const l = { required: 24, finished: 10, eligible: 7, largestScope: 5, reasons: { unverified: 2, no_context: 1 } };
    const text = String(TcSettings.learningProgressDe(l, 'shadow'));
    assert.ok(text.includes('5/24') && text.includes('7 zählen') && text.includes('2 ohne verifizierten Plan-Snapshot') && text.includes('1 ohne Kontextangabe'), text);
    assert.ok(!/Lernen ist aus/.test(text), 'no off hint in shadow');
    assert.ok(/Lernen ist aus/.test(String(TcSettings.learningProgressDe(l, 'off'))), 'off mode explains why nothing is verified');
  });

  if (failed) { console.error('client_settings_test: ' + failed + ' failed'); process.exit(1); }
  console.log('client_settings_test: ok');
})();
