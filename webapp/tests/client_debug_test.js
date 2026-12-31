// @ts-check
'use strict';

const assert = require('assert');
const TcDebug = require('../client/debug.js');
const { El, findAll, fire, install } = require('./fake_dom.js');

async function flush() {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

async function main() {
  assert.strictEqual(TcDebug.prettyBody('{"content":"hallo","n":1}'), '{\n  "content": "hallo",\n  "n": 1\n}');
  assert.strictEqual(TcDebug.prettyBody('nicht JSON'), 'nicht JSON');
  assert.strictEqual(TcDebug.prettyBody(''), '(Leerer Antworttext)');
  const formatted = TcDebug.formatEntry({ task: 'AG-02', model: 'planner', provider: 'gemini', status: 200, latencyMs: 123, attempt: 2, fallback: true, body: '{"content":"hallo"}', bodyTruncated: true, bodyChars: 90000 });
  assert.ok(formatted.includes('Aufgabe: AG-02'));
  assert.ok(formatted.includes('HTTP-Status: 200'));
  assert.ok(formatted.includes('Versuch: 2 (Fallback)'));
  assert.ok(formatted.includes('"content": "hallo"'));
  assert.ok(formatted.includes('90000 Zeichen ursprünglich'));

  install();
  const body = new El('body');
  Object.assign(globalThis.document, { body });
  const realSetInterval = globalThis.setInterval;
  /** @type {any} */ (globalThis).setInterval = () => 0;
  const oldEntry = { id: 'old', task: 'AG-01', model: 'alt', status: 200, body: '{"content":"alt"}' };
  const freshEntry = { id: 'fresh', task: 'AG-02', model: 'planner', status: 200, latencyMs: 42, body: '{"content":"neu"}' };
  let entries = [oldEntry], settingsEnabled = true, serverEnabled = true;
  const call = (/** @type {string} */ fn) => {
    if (fn === 'api_getSettings') return Promise.resolve({ ok: true, data: { config: { llm_debug: { value: settingsEnabled ? 'TRUE' : 'FALSE' } } } });
    if (fn === 'api_llmDebug') return Promise.resolve({ ok: true, data: { enabled: serverEnabled, entries: entries } });
    return Promise.reject(new Error('unexpected call ' + fn));
  };
  let debug;
  try {
    debug = TcDebug.init({ call, doc: globalThis.document });
    await flush();
    assert.strictEqual(debug.getState().enabled, true);
    assert.strictEqual(debug.getState().initialized, true);
    assert.strictEqual(findAll(body, (e) => e.attrs.role === 'dialog').length, 0, 'existing log entries do not pop up on the baseline poll');

    entries = [oldEntry, freshEntry];
    await debug.poll(false);
    let dialogs = findAll(body, (e) => e.attrs.role === 'dialog');
    assert.strictEqual(dialogs.length, 1, 'a new response opens an in-app dialog');
    assert.ok(dialogs[0].text.includes('neu'));
    assert.ok(!dialogs[0].text.includes('alt'), 'only new responses are shown');
    assert.strictEqual(dialogs[0].attrs['aria-modal'], 'true');
    const close = findAll(dialogs[0], (e) => e.tag === 'button' && e.text.includes('Schließen'))[0];
    assert.ok(close);
    fire(close, 'click');
    assert.strictEqual(findAll(body, (e) => e.attrs.role === 'dialog').length, 0);

    const second = { id: 'second', task: 'AG-03', model: 'reviewer', status: 500, body: '{"error":"kaputt"}' };
    entries = [oldEntry, freshEntry, second];
    await debug.poll(false);
    dialogs = findAll(body, (e) => e.attrs.role === 'dialog');
    assert.strictEqual(dialogs.length, 1);
    assert.ok(dialogs[0].text.includes('kaputt') && dialogs[0].text.includes('HTTP-Status: 500'));
    serverEnabled = false;
    await debug.poll(false);
    assert.strictEqual(debug.getState().enabled, false);
    assert.strictEqual(findAll(body, (e) => e.attrs.role === 'dialog').length, 0, 'switching debug off closes the dialog immediately');

    settingsEnabled = false;
    await debug.refresh();
    entries = [oldEntry, freshEntry, second];
    await debug.poll(false);
    assert.strictEqual(findAll(body, (e) => e.attrs.role === 'dialog').length, 0, 'disabled debug never polls or shows responses');

    settingsEnabled = true;
    serverEnabled = true;
    await debug.refresh();
    await flush();
    assert.strictEqual(debug.getState().enabled, true);
    assert.strictEqual(findAll(body, (e) => e.attrs.role === 'dialog').length, 0, 're-enabling starts with a fresh baseline, not a flood of old pop-ups');
  } finally {
    if (debug) debug.destroy();
    /** @type {any} */ (globalThis).setInterval = realSetInterval;
  }
  install();
  const retryBody = new El('body');
  Object.assign(globalThis.document, { body: retryBody });
  const realSetInterval2 = globalThis.setInterval;
  let tick = () => {};
  /** @type {any} */ (globalThis).setInterval = (/** @type {()=>void} */ fn) => { tick = fn; return 0; };
  /** @type {Array<(env:any)=>void>} */
  const pending = [];
  let settingsCalls = 0;
  const call2 = (/** @type {string} */ fn) => {
    if (fn === 'api_getSettings') {
      settingsCalls++;
      if (settingsCalls === 1) return Promise.reject(new Error('offline'));
      return new Promise((resolve) => pending.push(resolve));
    }
    if (fn === 'api_llmDebug') return Promise.resolve({ ok: true, data: { enabled: true, entries: [] } });
    return Promise.reject(new Error('unexpected call ' + fn));
  };
  let debug2;
  try {
    debug2 = TcDebug.init({ call: call2, doc: globalThis.document });
    await flush();
    assert.strictEqual(debug2.getState().settingsLoaded, false, 'an offline initial settings read is not treated as debug off');
    /** @type {any} */ (globalThis.document).hidden = true;
    tick();
    await flush();
    assert.strictEqual(settingsCalls, 1, 'no server call while the page is hidden');
    /** @type {any} */ (globalThis.document).hidden = false;
    tick();
    await flush();
    assert.strictEqual(settingsCalls, 2, 'the timer retries the failed initial settings read');
    const older = pending[0];
    const newerRequest = debug2.refresh();
    const newer = pending[1];
    newer({ ok: true, data: { config: { llm_debug: { value: 'TRUE' } } } });
    await newerRequest;
    await flush();
    assert.strictEqual(debug2.getState().enabled, true);
    older({ ok: true, data: { config: { llm_debug: { value: 'FALSE' } } } });
    await flush();
    assert.strictEqual(debug2.getState().enabled, true, 'a late older settings response cannot overwrite the newer toggle state');
  } finally {
    if (debug2) debug2.destroy();
    /** @type {any} */ (globalThis).setInterval = realSetInterval2;
  }
  console.log('client_debug_test: ok');
}

main().catch((e) => { console.error(e); process.exit(1); });
