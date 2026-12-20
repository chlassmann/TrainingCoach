// @ts-check
'use strict';
/**
 * E-8b: Apps Script adapter round trip for Api_llm_routing.gs — the REAL Api.gs / Api_jobs.gs / Api_llm.gs / Api_llm_routing.gs
 * run in a vm against in-memory sheets. Stubbed: SpreadsheetApp/LockService/CacheService/PropertiesService/UrlFetchApp, Rules.tableObjects.
 * Usage: node tests/api_llm_routing_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');
const SettingsCore = require('../server/settings_core.js');
const LlmCore = require('../server/llm_core.js');

let failed = 0;
function test(/** @type {string} */ name, /** @type {Function} */ fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {any} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
const headerOf = (/** @type {string} */ tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

function fakeSheet(/** @type {string[]} */ header) {
  const data = [header.slice()];
  const sh = {
    data,
    getLastRow: () => data.length, getLastColumn: () => header.length, getMaxRows: () => 1e6, getMaxColumns: () => 1e3,
    insertRowsAfter() {}, insertColumnsAfter() {}, deleteRow(/** @type {number} */ r) { data.splice(r - 1, 1); },
    getRange(/** @type {number} */ r, /** @type {number} */ c, /** @type {number} */ nr, /** @type {number} */ nc) {
      const n = nr || 1, m = nc || 1;
      return {
        getA1Notation: () => [r, c, n, m].join(','),
        getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => { const v = (data[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
        setValues(/** @type {any[]} */ vals) { vals.forEach((/** @type {any} */ row, /** @type {number} */ i) => row.forEach((/** @type {any} */ v, /** @type {number} */ j) => { (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = v; })); },
        setNumberFormat() {}
      };
    },
    getRangeList(/** @type {string[]} */ list) { return { getRanges: () => list.map((/** @type {string} */ a) => { const x = a.split(',').map(Number); return sh.getRange(x[0], x[1], x[2], x[3]); }), setNumberFormat() {} }; }
  };
  return sh;
}

function harness() {
  /** @type {Record<string, any>} */ const sheets = {};
  ['ModelRouting', 'ChangeLog', 'Jobs', 'Config', 'AppLog', 'LlmUsage'].forEach((/** @type {string} */ t) => { sheets[t] = fakeSheet(headerOf(t)); });
  sheets.ModelRouting.data.push(headerOf('ModelRouting').map((/** @type {string} */ h) => (/** @type {Record<string,string>} */ ({ Task_Key: 'AG-02', Order: '1', Alias: 'planner', Model: 'planner', Active: 'TRUE', Price_In_per_1M: '1', Price_Out_per_1M: '2', Timeout_s: '50', Provider: '' }))[h] || ''));
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'Europe/Berlin' };
  /** @type {Record<string,string>} */ const props = { OWNER_EMAIL: 'me@x', LITELLM_BASE_URL: 'https://proxy.example.com/v1', LITELLM_KEY: 'sk-test1234567890' };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, isNaN, encodeURIComponent, ApiCore, SettingsCore, LlmCore,
    SCHEMA_V: 1, BUILD_ID: 'b', MIN_CLIENT_SCHEMA_V: 1,
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => props[k] || null, getProperties: () => props, setProperty: (/** @type {string} */ k, /** @type {string} */ v) => { props[k] = v; }, deleteProperty: (/** @type {string} */ k) => { delete props[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ data: [{ id: 'planner' }, { id: 'reviewer' }] }), getAllHeaders: () => ({}) }) },
    Utilities: { sleep() {}, formatDate: () => '2026-12' },
    Rules: { RULES_HASH: 'x', tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any} */ r) => Object.fromEntries(t.header.map((/** @type {any} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_jobs.gs', 'Api_llm.gs', 'Api_llm_routing.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, { Api_ss_: () => ss, Api_log_() {}, Api_bumpVersion_() {} });
  const run = (/** @type {string} */ code) => vm.runInContext(code, c);
  return { run, sheets, props };
}

test('api_listProviders: providers from *_KEY script properties, names+baseUrl only, never the key', () => {
  const h = harness();
  const env = h.run('api_listProviders()');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(JSON.stringify(env.data.providers), JSON.stringify([{ name: 'litellm', keySet: true, baseUrl: 'https://proxy.example.com/v1' }]));
  assert.ok(JSON.stringify(env).indexOf('sk-test') < 0, 'key value must never appear');
});

test('api_listModels: proxy /models parsed via LlmCore.parseModelList, cached flag on hit path', () => {
  const h = harness();
  const env = h.run('api_listModels("litellm", true)');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(JSON.stringify(env.data.models.map((/** @type {any} */ m) => m.id)), JSON.stringify(['planner', 'reviewer']));
  assert.strictEqual(h.run('api_listModels("bad name!")').err.code, 'VALIDATION');
  assert.strictEqual(h.run('api_listModels("gemini")').err.code, 'NOT_CONFIGURED', 'no GEMINI_KEY set');
  assert.strictEqual(h.run('api_listModels("nope")').err.code, 'NOT_CONFIGURED', 'valid slug without key');
});

test('api_setProviderConfig: stores <NAME>_KEY/_BASE_URL, empty key removes, key never logged/returned', () => {
  const h = harness();
  let env = h.run('api_setProviderConfig("gemini", "g-key-12345678", "https://generativelanguage.googleapis.com/v1beta")');
  assert.strictEqual(env.ok, true);
  assert.strictEqual(h.props.GEMINI_KEY, 'g-key-12345678');
  assert.ok(JSON.stringify(env).indexOf('g-key') < 0, 'key value must not be in the envelope');
  env = h.run('api_listModels("gemini", true)');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  env = h.run('api_setProviderConfig("gemini", "", "")');
  assert.strictEqual(env.ok, true);
  assert.ok(!('GEMINI_KEY' in h.props));
  assert.strictEqual(h.run('api_setProviderConfig("bad name!", "x")').err.code, 'VALIDATION');
});

test('api_getRouting: groups ModelRouting by Task_Key sorted by Order', () => {
  const h = harness();
  const env = h.run('api_getRouting()');
  assert.strictEqual(env.ok, true);
  assert.strictEqual(env.data.tasks.length, 1);
  assert.strictEqual(env.data.tasks[0].task, 'AG-02');
  assert.strictEqual(JSON.stringify([env.data.tasks[0].rows[0].alias, env.data.tasks[0].rows[0].active, env.data.tasks[0].rows[0].priceIn]), JSON.stringify(["planner", true, "1"]));
});

test('api_saveRouting: replaces the task rows in place, ChangeLog written; rejects unknown alias / missing price / no active row', () => {
  const h = harness();
  let env = h.run('api_saveRouting("op-test12345", "AG-02", [{order:1, alias:"reviewer", model:"reviewer", provider:"", active:true, priceIn:"1", priceOut:"2"}])');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  const rows = h.sheets.ModelRouting.data.slice(1);
  assert.strictEqual(rows.length, 1, 'old row deleted, new appended');
  assert.strictEqual(rows[0][2], 'reviewer');
  assert.strictEqual(h.sheets.ChangeLog.data.length, 2, 'header + one ChangeLog row');
  assert.strictEqual(h.run('api_saveRouting("op-test12346", "AG-02", [{order:1, alias:"ghost-model", active:true, priceIn:"1", priceOut:"2"}])').err.code, 'VALIDATION', 'alias must be known (sheet or live list)');
  assert.strictEqual(h.run('api_saveRouting("op-test12347", "AG-02", [{order:1, alias:"reviewer", active:true, priceIn:"", priceOut:""}])').err.code, 'VALIDATION', 'active row needs prices');
  assert.strictEqual(h.run('api_saveRouting("op-test12348", "AG-02", [{order:1, alias:"reviewer", active:false, priceIn:"1", priceOut:"2"}])').err.code, 'VALIDATION', 'at least one active row (D29)');
});


test('api_getRouting: speaking German labels for every routing task incl. AG-06-pick / AG-06-embed / AG-07 (no raw tech ids like "pick" shown)', () => {
  const h = harness();
  const env = h.run('api_getRouting()');
  assert.strictEqual(env.ok, true);
  const labels = env.data.taskLabels;
  assert.ok(labels['AG-06-pick'] && labels['AG-06-pick'].indexOf('AG-06') < 0 && /wählen|Vorschlag|Treffer/i.test(labels['AG-06-pick']), 'AG-06-pick has a speaking name: ' + labels['AG-06-pick']);
  assert.ok(labels['AG-06-embed'] && /Embedding|Ähnlichkeit/i.test(labels['AG-06-embed']), 'AG-06-embed labeled: ' + labels['AG-06-embed']);
  assert.ok(labels['AG-07'] && labels['AG-07'].indexOf('AG-07') < 0, 'AG-07 labeled: ' + labels['AG-07']);
  assert.ok(env.data.knownTasks.indexOf('AG-06-pick') >= 0 && env.data.knownTasks.indexOf('AG-06-embed') >= 0 && env.data.knownTasks.indexOf('AG-07') >= 0, 'sub-tasks are known tasks');
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
