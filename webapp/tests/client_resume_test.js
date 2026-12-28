// @ts-check
'use strict';

// Issue #141 (2): on mobile, locking the screen or switching apps suspends the page; google.script.run then fails with
// "Keine Verbindung" although the server finished (or keeps running) the work. TcResume retries a retry-safe call once
// when the page becomes visible again, instead of surfacing the error.

const assert = require('assert');
const TcResume = require('../client/resume.js');

let failed = 0;
/** @type {Promise<void>[]} */ const pending = [];
/** @param {string} name @param {() => Promise<void>|void} fn */
function test(name, fn) {
  pending.push(Promise.resolve().then(fn).then(() => console.log('ok   ' + name), (e) => { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }));
}

/** Minimal document with visibilitychange. */
function fakeDoc() {
  /** @type {Array<() => void>} */ const ls = [];
  const doc = {
    hidden: false,
    /** @param {string} ev @param {() => void} f */
    addEventListener(ev, f) { if (ev === 'visibilitychange') ls.push(f); },
    /** @param {boolean} h */
    set(h) { doc.hidden = h; ls.slice().forEach((f) => f()); }
  };
  return doc;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('a safe call that fails while the page is hidden is retried once on visible', async () => {
  const doc = fakeDoc(); const r = TcResume.create({ doc });
  let n = 0;
  const p = r.wrap('api_getJob', () => { n++; if (n === 1) { doc.set(true); return Promise.reject(new Error('Keine Verbindung')); } return Promise.resolve({ ok: true, n }); });
  let settled = false; p.then(() => { settled = true; }, () => { settled = true; });
  await tick();
  assert.strictEqual(n, 1); assert.strictEqual(settled, false, 'waits while hidden instead of failing');
  doc.set(false); const res = await p;
  assert.strictEqual(n, 2); assert.deepStrictEqual(res, { ok: true, n: 2 });
});

test('the page was hidden during the call and is visible again at failure: retried right away', async () => {
  const doc = fakeDoc(); const r = TcResume.create({ doc });
  let n = 0;
  const res = await r.wrap('api_planDay', () => { n++; if (n === 1) { doc.set(true); doc.set(false); return Promise.reject(new Error('Keine Verbindung')); } return Promise.resolve('ok'); });
  assert.strictEqual(res, 'ok'); assert.strictEqual(n, 2);
});

test('a failure with the page visible the whole time is not retried', async () => {
  const doc = fakeDoc(); const r = TcResume.create({ doc });
  let n = 0;
  await assert.rejects(r.wrap('api_getJob', () => { n++; return Promise.reject(new Error('Keine Verbindung')); }), /Keine Verbindung/);
  assert.strictEqual(n, 1);
});

test('a non-idempotent call is never retried, even after backgrounding', async () => {
  const doc = fakeDoc(); const r = TcResume.create({ doc });
  let n = 0;
  await assert.rejects(r.wrap('api_assignExercise', () => { n++; doc.set(true); doc.set(false); return Promise.reject(new Error('Keine Verbindung')); }));
  assert.strictEqual(n, 1);
});

test('a real server error after backgrounding is not retried (no second AG-03 call / LLM charge)', async () => {
  const doc = fakeDoc(); const r = TcResume.create({ doc });
  let n = 0;
  await assert.rejects(r.wrap('api_planDay', () => { n++; doc.set(true); doc.set(false); return Promise.reject(new Error('AG-03 fehlgeschlagen: Timeout')); }), /AG-03/);
  assert.strictEqual(n, 1);
});

test('an error without a message counts as a lost connection and is retried', async () => {
  const doc = fakeDoc(); const r = TcResume.create({ doc });
  let n = 0;
  const res = await r.wrap('api_planDay', () => { n++; if (n === 1) { doc.set(true); doc.set(false); return Promise.reject(new Error('')); } return Promise.resolve('ok'); });
  assert.strictEqual(res, 'ok'); assert.strictEqual(n, 2);
});

test('lostConnection: transport texts yes, server answers no', () => {
  ['', 'Keine Verbindung', 'NetworkError when attempting to fetch resource.', 'Failed to fetch', 'Load failed'].forEach((m) => assert.ok(TcResume.lostConnection(new Error(m)), m));
  assert.ok(TcResume.lostConnection(undefined));
  ['AG-03 fehlgeschlagen: Timeout', 'Exceeded maximum execution time'].forEach((m) => assert.ok(!TcResume.lostConnection(new Error(m)), m));
});

test('only one retry: a second background failure is surfaced', async () => {
  const doc = fakeDoc(); const r = TcResume.create({ doc });
  let n = 0;
  await assert.rejects(r.wrap('api_getJob', () => { n++; doc.set(true); doc.set(false); return Promise.reject(new Error('Keine Verbindung')); }), /Keine Verbindung/);
  assert.strictEqual(n, 2);
});

test('retry-safe list: reads, job polling, planDay and opId-deduplicated enqueue', () => {
  ['api_getJob', 'api_processJobs', 'api_planDay', 'api_enqueueJob', 'api_getOutlook', 'api_listProposals', 'api_weekPlan', 'api_bodyState'].forEach((f) => assert.ok(TcResume.retrySafe(f), f));
  ['api_assignExercise', 'api_createExercise', 'api_saveConfig', 'api_uploadScreenshot', 'api_maxLoad', 'api_e'].forEach((f) => assert.ok(!TcResume.retrySafe(f), f));
});

test('without a document (Node, old browser) the call passes through unchanged', async () => {
  const r = TcResume.create({});
  await assert.rejects(r.wrap('api_getJob', () => Promise.reject(new Error('y'))), /y/);
  assert.strictEqual(await r.wrap('api_getJob', () => Promise.resolve(3)), 3);
});

test('an unsafe call failing while hidden rejects at once (no wait for visible)', async () => {
  const doc = fakeDoc(); const r = TcResume.create({ doc });
  doc.set(true);
  await assert.rejects(r.wrap('api_saveConfig', () => Promise.reject(new Error('z'))), /z/);
});

test('freeze without visibilitychange counts as backgrounding', async () => {
  /** @type {Record<string, () => void>} */ const ls = {};
  const doc = { hidden: false, /** @param {string} ev @param {() => void} f */ addEventListener(/** @type {string} */ ev, /** @type {() => void} */ f) { ls[ev] = f; } };
  const r = TcResume.create({ doc });
  let n = 0;
  const res = await r.wrap('api_getJob', () => { n++; if (n === 1) { ls.freeze(); return Promise.reject(new Error('Keine Verbindung')); } return Promise.resolve('ok'); });
  assert.strictEqual(res, 'ok'); assert.strictEqual(n, 2);
});

test('regex negatives: api_getaway / api_listen are not safe', () => {
  assert.ok(!TcResume.retrySafe('api_getaway')); assert.ok(!TcResume.retrySafe('api_listen'));
});

Promise.all(pending).then(() => {
  if (failed) process.exitCode = 1;
  else console.log('client_resume_test: ok');
});
