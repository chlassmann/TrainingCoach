// Regression (31.12.2026): the emulated UrlFetchApp only answered prefetched URLs and returned 503 "Externer Abruf nicht
// vorbereitet" for everything else, so every LLM job, research fetch and catalog job failed under Node without one network
// request. UrlFetchApp must perform real, synchronous HTTP (method, headers, payload, muteHttpExceptions, timeout, fetchAll).
// The bridge blocks the main event loop while it waits, so the test server runs in a worker thread (own event loop).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { assembleDist } from '../webapp/build.mjs';
import { createGasRuntimeFromSnapshot } from '../gas_runtime.mjs';
import { buildDefaultSeedTabs } from '../firestore_store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schemaTabs = JSON.parse(fs.readFileSync(path.join(ROOT, 'webapp', 'schema', 'tabs.json'), 'utf8')).tabs;
const dist = assembleDist();

const SERVER_CODE = `
const http = require('node:http');
const { parentPort } = require('node:worker_threads');
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.url === '/echo') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-probe': 'yes' });
      res.end(JSON.stringify({ method: req.method, ct: req.headers['content-type'] || '', auth: req.headers['authorization'] || '', body }));
    } else if (req.url === '/fail') {
      res.writeHead(500, { 'content-type': 'text/plain' }); res.end('boom secret-token-123');
    } else if (req.url === '/slow') {
      setTimeout(() => { res.writeHead(200); res.end('late'); }, 3000);
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: '/echo' }); res.end();
    } else if (req.url.startsWith('/n/')) {
      setTimeout(() => { res.writeHead(200); res.end(req.url.slice(3)); }, 300);
    } else { res.writeHead(404); res.end('nope'); }
  });
});
srv.listen(0, '127.0.0.1', () => parentPort.postMessage(srv.address().port));
parentPort.on('message', (m) => { if (m === 'stop') srv.close(() => process.exit(0)); });
`;

/** @type {Worker} */ let worker;
/** @type {string} */ let base;
/** @type {any} */ let g;
/** @type {any} */ let rt;

before(async () => {
  worker = new Worker(SERVER_CODE, { eval: true });
  const port = await new Promise((resolve) => worker.once('message', resolve));
  base = `http://127.0.0.1:${port}`;
  const tabs = buildDefaultSeedTabs(schemaTabs).map((t, i) => ({ sheetId: i + 1, title: t.title, rowCount: 1000, colCount: 60, values: t.values }));
  rt = createGasRuntimeFromSnapshot(dist.files, { meta: { spreadsheetId: 'firestore:u1', title: 'T', timeZone: 'Europe/Berlin' }, tabs, system: {} }, 'me@example.com');
  g = rt.context;
});

after(async () => {
  worker.postMessage('stop');
  await new Promise((resolve) => worker.once('exit', resolve));
});

test('ApiLlm_fetch_ (the LLM adapter) reaches the network: POST, JSON payload, headers, status, body, response headers', () => {
  const r = g.ApiLlm_fetch_(base + '/echo', { headers: { Authorization: 'Bearer k1' }, payload: { a: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r).slice(0, 300));
  const echo = JSON.parse(r.body);
  assert.equal(echo.method, 'POST');
  assert.equal(echo.ct, 'application/json');
  assert.equal(echo.auth, 'Bearer k1');
  assert.deepEqual(JSON.parse(echo.body), { a: 1 });
  assert.equal(r.headers['x-probe'], 'yes');
});

test('GET is the default; an object payload is form-encoded (Apps Script semantics)', () => {
  const get = g.UrlFetchApp.fetch(base + '/echo');
  assert.equal(JSON.parse(get.getContentText()).method, 'GET');
  const post = g.UrlFetchApp.fetch(base + '/echo', { method: 'post', payload: { x: 'a b', y: 2 } });
  const echo = JSON.parse(post.getContentText());
  assert.equal(echo.ct, 'application/x-www-form-urlencoded');
  assert.equal(echo.body, 'x=a+b&y=2');
});

test('muteHttpExceptions: true returns 4xx/5xx; false throws without quoting the response body', () => {
  const muted = g.UrlFetchApp.fetch(base + '/fail', { muteHttpExceptions: true });
  assert.equal(muted.getResponseCode(), 500);
  assert.equal(muted.getContentText(), 'boom secret-token-123');
  assert.throws(() => g.UrlFetchApp.fetch(base + '/fail'), (/** @type {any} */ e) => /500/.test(e.message) && !/secret-token/.test(e.message));
});

test('timeout option aborts and throws an error the LLM adapter classifies as timeout', () => {
  assert.throws(() => g.UrlFetchApp.fetch(base + '/slow', { timeout: 300 }), /timeout/i);
  const r = g.ApiLlm_fetch_; // ApiLlm_fetch_ itself has no timeout option; its catch maps /timeout/ -> 'timeout'
  assert.equal(typeof r, 'function');
});

test('followRedirects defaults to true; false returns the 3xx', () => {
  assert.equal(g.UrlFetchApp.fetch(base + '/redirect').getResponseCode(), 200);
  assert.equal(g.UrlFetchApp.fetch(base + '/redirect', { followRedirects: false, muteHttpExceptions: true }).getResponseCode(), 302);
});

test('fetchAll runs requests in parallel and keeps the order', () => {
  const t0 = Date.now();
  const out = g.UrlFetchApp.fetchAll([base + '/n/a', { url: base + '/n/b' }, { url: base + '/n/c', method: 'get' }]);
  assert.deepEqual(out.map((/** @type {any} */ r) => r.getContentText()), ['a', 'b', 'c']);
  assert.ok(Date.now() - t0 < 2000, 'three 300 ms requests must not run one after another plus overhead each');
});

test('research adapter (fetchText) gets real bodies', () => {
  const r = g.ApiResearch_fetchText_(base + '/echo');
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).method, 'GET');
});

test('network failure throws (status 0 in the adapters), non-http schemes are refused', () => {
  const dead = g.ApiLlm_fetch_('http://127.0.0.1:1/x', { headers: {}, payload: {} });
  assert.equal(dead.status, 0);
  assert.throws(() => g.UrlFetchApp.fetch('file:///etc/passwd'), /http/i);
});

test('prefetched responses still win and make no network call', () => {
  rt.setHttpResponses({ [base + '/fail']: { status: 200, body: 'cached', headers: {} } });
  try {
    assert.equal(g.UrlFetchApp.fetch(base + '/fail').getContentText(), 'cached');
  } finally {
    rt.clearHttpResponses();
  }
});
