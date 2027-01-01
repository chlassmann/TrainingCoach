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
const ReviewCore = require('../server/review_core.js');

let failed = 0;
function test(/** @type {string} */ name, /** @type {Function} */ fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {any} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
const headerOf = (/** @type {string} */ tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

function fakeSheet(/** @type {string[]} */ header) {
  const data = [header.slice()];
  const sh = {
    data,
    writes: new Array(),
    getLastRow: () => data.length, getLastColumn: () => header.length, getMaxRows: () => 1e6, getMaxColumns: () => 1e3,
    insertRowsAfter() {}, insertColumnsAfter() {}, deleteRow(/** @type {number} */ r) { data.splice(r - 1, 1); },
    getRange(/** @type {number} */ r, /** @type {number} */ c, /** @type {number} */ nr, /** @type {number} */ nc) {
      const n = nr || 1, m = nc || 1;
      return {
        getA1Notation: () => [r, c, n, m].join(','),
        getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => { const v = (data[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
        setValues(/** @type {any[]} */ vals) { sh.writes.push(vals); vals.forEach((/** @type {any} */ row, /** @type {number} */ i) => row.forEach((/** @type {any} */ v, /** @type {number} */ j) => { (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = v; })); },
        setNumberFormat() {}
      };
    },
    getRangeList(/** @type {string[]} */ list) { return { getRanges: () => list.map((/** @type {string} */ a) => { const x = a.split(',').map(Number); return sh.getRange(x[0], x[1], x[2], x[3]); }), setNumberFormat() {} }; }
  };
  return sh;
}

function harness(/** @type {any[]=} */ configRows = []) {
  /** @type {Record<string, string>} */ const cacheValues = {};
  /** @type {any[]} */ const logEntries = [];
  const capture = (/** @type {any} */ entry) => {
    if (typeof entry !== 'string') { logEntries.push(entry); return; }
    try { logEntries.push(JSON.parse(entry)); } catch { logEntries.push(entry); }
  };
  /** @type {Record<string, any>} */ const sheets = {};
  ['ModelRouting', 'ChangeLog', 'Jobs', 'Config', 'AppLog', 'LlmUsage', 'Cycle', 'DataQuality'].forEach((/** @type {string} */ t) => { sheets[t] = fakeSheet(headerOf(t)); });
  (configRows || []).forEach((/** @type {any} */ r) => sheets.Config.data.push(headerOf('Config').map((/** @type {string} */ h) => r[h] === undefined ? '' : r[h])));
  sheets.ModelRouting.data.push(headerOf('ModelRouting').map((/** @type {string} */ h) => (/** @type {Record<string,string>} */ ({ Task_Key: 'AG-02', Order: '1', Alias: 'planner', Model: 'planner', Active: 'TRUE', Price_In_per_1M: '1', Price_Out_per_1M: '2', Timeout_s: '50', Provider: '' }))[h] || ''));
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'Europe/Berlin' };
  /** @type {Record<string,string>} */ const props = { OWNER_EMAIL: 'me@x', LITELLM_BASE_URL: 'https://proxy.example.com/v1', LITELLM_KEY: 'sk-test1234567890' };
  const lockState = { held: false, acquisitions: 0, releases: 0, waits: /** @type {number[]} */ ([]) };
  let openCount = 0;
  const sandbox = {
    console: { log: capture, info: capture, warn: capture, error: capture }, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, isNaN, encodeURIComponent, ApiCore, SettingsCore, LlmCore, ReviewCore, JobsCore: require('../server/jobs_core.js'),
    SCHEMA_V: 1, BUILD_ID: 'b', MIN_CLIENT_SCHEMA_V: 1,
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => props[k] || null, getProperties: () => props, setProperty: (/** @type {string} */ k, /** @type {string} */ v) => { props[k] = v; }, deleteProperty: (/** @type {string} */ k) => { delete props[k]; } }) },
    CacheService: { getScriptCache: () => ({
      get: (/** @type {string} */ key) => Object.prototype.hasOwnProperty.call(cacheValues, key) ? cacheValues[key] : null,
      put: (/** @type {string} */ key, /** @type {string} */ value) => { cacheValues[key] = String(value); },
      getAll: (/** @type {string[]} */ keys) => Object.fromEntries(keys.filter((/** @type {string} */ key) => Object.prototype.hasOwnProperty.call(cacheValues, key)).map((/** @type {string} */ key) => [key, cacheValues[key]])),
      putAll: (/** @type {Record<string,string>} */ values) => Object.assign(cacheValues, values),
      remove: (/** @type {string} */ key) => { delete cacheValues[key]; },
      removeAll: (/** @type {string[]} */ keys) => keys.forEach((/** @type {string} */ key) => { delete cacheValues[key]; })
    }) },
    SpreadsheetApp: { openById: () => { openCount++; return ss; }, getActive: () => { openCount++; return ss; } },
    LockService: { getScriptLock: () => ({
      hasLock: () => lockState.held,
      tryLock: (/** @type {number} */ waitMs) => { lockState.waits.push(waitMs); if (lockState.held) return false; lockState.held = true; lockState.acquisitions++; return true; },
      releaseLock: () => { lockState.held = false; lockState.releases++; }
    }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ data: [{ id: 'planner' }, { id: 'reviewer' }] }), getAllHeaders: () => ({}) }) },
    Utilities: { sleep() {}, formatDate: () => '2026-12' },
    Rules: { RULES_HASH: 'x', tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any} */ r) => Object.fromEntries(t.header.map((/** @type {any} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_config.gs', 'Api_jobs.gs', 'Api_weekplan.gs', 'Api_llm.gs', 'Api_llm_routing.gs', 'Api_drive_import.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  const apiSs = c.Api_ss_;
  Object.assign(c, { Api_ss_: () => ss, Api_bumpVersion_() {}, ApiWeekPlan_ensure_: () => ({ ok: true, weeks: [] }) }); // B4: week planning has its own test (week_ensure_test); this world has no WeekPlan tab
  const run = (/** @type {string} */ code) => vm.runInContext(code, c);
  return { run, sheets, props, apiSs, openCount: () => openCount, lockState, cacheValues, logEntries };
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

test('api_saveRouting: the live model fetches run BEFORE the script lock is taken (P2-2)', () => {
  const h = harness();
  h.run('var __ev = []; var __realL = LockService; LockService = { getScriptLock: function () { var real = __realL.getScriptLock(); return { tryLock: function (w) { __ev.push("lock"); return real.tryLock(w); }, releaseLock: function () { return real.releaseLock(); }, hasLock: function () { return real.hasLock(); } }; } };'
    + ' UrlFetchApp = { fetch: function () { __ev.push("fetch"); return { getResponseCode: function () { return 200; }, getContentText: function () { return JSON.stringify({ data: [{ id: "planner" }, { id: "reviewer" }] }); } }; } };');
  const env = h.run('api_saveRouting("op-p2fetch01", "AG-02", [{order:1, alias:"reviewer", active:true, priceIn:"1", priceOut:"2"}])');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  const ev = h.run('__ev');
  assert.strictEqual(ev.filter((/** @type {string} */ e) => e === 'fetch').length, 1, 'litellm fetched (gemini: no key -> skipped before any fetch)');
  assert.ok(ev.indexOf('fetch') < ev.indexOf('lock'), 'first fetch happens before the lock: ' + JSON.stringify(ev));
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

test('llm debug: raw model-list responses stay in cache and Cloud Logging receives metadata only', () => {
  const off = harness();
  assert.strictEqual(off.run('api_listModels("litellm", true)').ok, true);
  assert.strictEqual(off.sheets.AppLog.data.length, 1);
  assert.strictEqual(off.logEntries.filter((/** @type {any} */ e) => e && e.fn === 'llm_debug').length, 0);
  assert.strictEqual(off.run('api_llmDebug()').data.enabled, false);

  const h = harness([{ Key: 'llm_debug', Value: 'TRUE', Type: 'bool', Rev: '1' }]);
  assert.strictEqual(h.run('api_listModels("litellm", true)').ok, true);
  assert.strictEqual(h.sheets.AppLog.data.length, 1); assert.strictEqual(h.sheets.AppLog.writes.length, 0);
  const visible = h.run('api_llmDebug()');
  assert.strictEqual(visible.data.enabled, true); assert.strictEqual(visible.data.entries.length, 1);
  const ctx = visible.data.entries[0];
  assert.strictEqual(ctx.task, 'MODEL_LIST'); assert.strictEqual(ctx.status, 200);
  assert.ok(ctx.body.includes('planner') && ctx.body.includes('reviewer'));
  assert.ok(!JSON.stringify(h.cacheValues).includes('sk-test1234567890'));
  const cloud = h.logEntries.filter((/** @type {any} */ e) => e && e.fn === 'llm_debug');
  assert.strictEqual(cloud.length, 1);
  assert.ok(!('body' in cloud[0].context) && !('errorMessage' in cloud[0].context));
  assert.ok(!JSON.stringify(cloud).includes('reviewer') && !JSON.stringify(cloud).includes('sk-test1234567890'));

  const cfgHeader = headerOf('Config'), ki = cfgHeader.indexOf('Key'), vi = cfgHeader.indexOf('Value');
  const cfgRow = h.sheets.Config.data.find((/** @type {any[]} */ r) => r[ki] === 'llm_debug');
  cfgRow[vi] = 'FALSE';
  const hidden = h.run('api_llmDebug()');
  assert.strictEqual(hidden.data.enabled, false); assert.strictEqual(hidden.data.entries.length, 0);
});

test('llm debug: completion bodies and prompts never reach Cloud Logging; long cache entries are bounded', () => {
  const h = harness([{ Key: 'llm_debug', Value: 'TRUE', Type: 'bool', Rev: '1' }]);
  const call = (/** @type {boolean} */ debug) => h.run(`ApiLlm_run_(
    { budgetEur: 30, warnPct: 80, debug: ${debug} },
    Rules.tableObjects(Api_readTail_(Api_sheet_(Api_ss_(), 'ModelRouting'), 300)),
    0,
    { task: 'AG-02', messages: [{ role: 'user', content: 'geheimer-prompt' }], opId: 'op-debug-1', maxTotalMs: 60000 },
    function (url, f) { return { status: 200, headers: {}, body: '{"model":"planner","choices":[{"message":{"content":"rohe Antwort"}}],"usage":{}}' }; }
  )`);
  const out = call(true);
  assert.strictEqual(out.result.ok, true, JSON.stringify(out)); assert.strictEqual(out.result.content, 'rohe Antwort');
  let visible = h.run('api_llmDebug()');
  assert.strictEqual(visible.data.entries.length, 1);
  assert.strictEqual(visible.data.entries[0].task, 'AG-02'); assert.strictEqual(visible.data.entries[0].opId, 'op-debug-1');
  assert.ok(visible.data.entries[0].body.includes('rohe Antwort'));
  assert.strictEqual(call(false).result.ok, true);
  assert.strictEqual(h.run('api_llmDebug()').data.entries.length, 1);

  h.run(`ApiLlm_writeDebug_({ task: 'AG-LONG', model: 'm', status: 200, body: '\\n'.repeat(40000), errorMessage: 'roher Fehler' })`);
  visible = h.run('api_llmDebug()');
  assert.strictEqual(visible.data.entries.length, 2);
  const longCtx = visible.data.entries[1], serialized = JSON.stringify(longCtx);
  assert.ok(serialized.length <= 30000);
  assert.strictEqual(longCtx.bodyTruncated, true); assert.strictEqual(longCtx.bodyChars, 40000);
  const cloud = h.logEntries.filter((/** @type {any} */ e) => e && e.fn === 'llm_debug');
  assert.strictEqual(cloud.length, 2);
  cloud.forEach((/** @type {any} */ entry) => { assert.ok(!('body' in entry.context) && !('errorMessage' in entry.context)); });
  const serializedCloud = JSON.stringify(cloud);
  assert.ok(!serializedCloud.includes('rohe Antwort') && !serializedCloud.includes('roher Fehler') && !serializedCloud.includes('geheimer-prompt') && !serializedCloud.includes('sk-test1234567890'));
  assert.strictEqual(h.sheets.AppLog.writes.length, 0);
});

test('Api_ss_ opens the spreadsheet once per execution', () => {
  const h = harness();
  const first = h.apiSs();
  const second = h.apiSs();
  assert.strictEqual(first, second);
  assert.strictEqual(h.openCount(), 1);
});

test('P1-2 wiring: ApiLlm_run_ forwards timeoutDefaultS into the LlmCore cfg — a blank route Timeout_s uses the Config default, not the code fallback', () => {
  const h = harness();
  h.sheets.ModelRouting.data.push(headerOf('ModelRouting').map((/** @type {string} */ col) => ({ Task_Key: 'AG-XX', Order: '1', Alias: 'blank-timeout', Model: 'blank-timeout', Active: 'TRUE', Price_In_per_1M: '1', Price_Out_per_1M: '2', Timeout_s: '', Provider: '' })[col] || ''));
  h.run('var SEEN = []; ApiLlm_fetch_ = function (url, f) { SEEN.push(f); return { status: 200, headers: {}, body: JSON.stringify({ choices: [{ message: { content: "ok" } }] }) }; };');
  const out = h.run(`ApiLlm_run_({ timeoutDefaultS: 33, debug: false, budgetEur: 30, warnPct: 80, usdEur: undefined }, Rules.tableObjects({ header: Api_header_(Api_sheet_(Api_ss_(), 'ModelRouting')), rows: Api_readTail_(Api_sheet_(Api_ss_(), 'ModelRouting'), 50).rows }), 0, { task: 'AG-XX', messages: [{ role: 'user', content: 'hi' }], sync: false })`);
  assert.strictEqual(out.result.ok, true, JSON.stringify(out.result));
  assert.strictEqual(h.run('SEEN[0] && SEEN[0].timeoutS'), 33, 'the cfg timeout default reached LlmCore (was silently ignored)');
  /* and without a cfg default -> 50, never 1 */
  h.run('SEEN.length = 0;');
  h.run(`ApiLlm_run_({ timeoutDefaultS: undefined, debug: false, budgetEur: 30, warnPct: 80, usdEur: undefined }, Rules.tableObjects({ header: Api_header_(Api_sheet_(Api_ss_(), 'ModelRouting')), rows: Api_readTail_(Api_sheet_(Api_ss_(), 'ModelRouting'), 50).rows }), 0, { task: 'AG-XX', messages: [{ role: 'user', content: 'hi' }], sync: false })`);
  assert.strictEqual(h.run('SEEN[0] && SEEN[0].timeoutS'), 50);
});

test('LlmUsage waits 8000 ms first, retries twice (P1-3), and parks the rows in DataQuality on final lock-busy — the call result is never thrown away', () => {
  const h = harness();
  h.run(`
    var usageSeq = 0;
    ApiLlm_config_ = function () { return { budgetEur: 30, warnPct: 80, usdEur: undefined, debug: false }; };
    ApiLlm_usageRows_ = function () { return []; };
    ApiLlm_run_ = function (cfg, routing, spend, req) {
      usageSeq++;
      return { result: { ok: true }, usageRows: [{ Usage_ID: 'U' + usageSeq, Ts: new Date().toISOString(), Task_Key: req.task, Cost_EUR: 0.01, Cost_Source: 'price_table' }] };
    };
  `);
  for (const sync of ['true', 'false', 'undefined']) {
    const result = h.run(`ApiLlm_call_({ task: 'AG-02', messages: [], sync: ${sync} })`);
    assert.strictEqual(result.ok, true, JSON.stringify(result));
  }
  assert.deepStrictEqual(h.lockState.waits, [8000, 8000, 8000]);
  assert.strictEqual(h.sheets.LlmUsage.data.length, 4);
  h.lockState.held = true;
  const busy = h.run(`ApiLlm_call_({ task: 'AG-02', messages: [], sync: true })`);
  assert.strictEqual(busy.ok, true, JSON.stringify(busy));
  assert.deepStrictEqual(h.lockState.waits.slice(3), [8000, 2000, 2000, 2000], 'P1-3: first try with the full wait, then 2 short retries, then 1 short try for the DQ fallback');
  assert.strictEqual(h.sheets.LlmUsage.data.length, 4, 'no partial write while the lock is held');
  assert.strictEqual(h.sheets.DataQuality.data.length, 1, 'total lock starvation (the DQ try fails too): no DQ row is possible');
  const errors = h.logEntries.filter((/** @type {any} */ entry) => entry && entry.fn === 'llm_usage_write' && entry.level === 'error');
  assert.strictEqual(errors.length, 2, 'one for the lock failure, one carrying the rows inline');
  assert.ok(JSON.stringify(errors[1]).includes('U4'), 'the lost rows are recoverable from the ERROR log');
  h.lockState.held = false;
});

test('Api_guardCall_ writes structured Cloud Logging without sheet writes or locks', () => {
  const h = harness();
  const env = h.run(`Api_guardCall_(function () {
    Api_log_('INFO', 'runtimeTest', 'first', {});
    Api_log_('WARN', 'runtimeTest', 'second', {});
    return { data: { ok: true } };
  }, 'runtimeTest')`);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(h.sheets.AppLog.data.length, 1); assert.strictEqual(h.sheets.AppLog.writes.length, 0);
  assert.strictEqual(h.lockState.acquisitions, 0); assert.strictEqual(h.lockState.releases, 0);
  const entries = h.logEntries.filter((/** @type {any} */ e) => e && e.fn === 'runtimeTest');
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].origin, 'server'); assert.strictEqual(entries[0].appVersion, 'b'); assert.strictEqual(entries[0].schemaV, 1);
  assert.ok(entries[0].logId && entries[0].ts && entries[1].level === 'warn');
});

test('Cloud Logging inside an existing lock neither acquires nor releases that lock', () => {
  const h = harness();
  h.run(`(function () {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(1)) throw new Error('lock not acquired');
    Api_log_('INFO', 'runtimeTest', 'inside lock', {});
    if (!lock.hasLock()) throw new Error('logger released the caller lock');
    lock.releaseLock();
  })()`);
  assert.strictEqual(h.sheets.AppLog.writes.length, 0);
  assert.strictEqual(h.lockState.acquisitions, 1); assert.strictEqual(h.lockState.releases, 1);
  assert.strictEqual(h.logEntries.filter((/** @type {any} */ e) => e && e.fn === 'runtimeTest').length, 1);
});

test('api_enqueueJob logs the rejected type before validation returns', () => {
  const h = harness();
  const env = h.run(`api_enqueueJob('bad_type', {}, 'op-12345678')`);
  assert.strictEqual(env.ok, false); assert.strictEqual(env.err.code, 'VALIDATION');
  const entries = h.logEntries.filter((/** @type {any} */ e) => e && e.fn === 'enqueueJob');
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].context.type, 'bad_type');
  assert.strictEqual(h.sheets.AppLog.writes.length, 0);
});

test('P8 weekPlanTick_: enqueues the week-start horizon_update with the per-week opId, then runs one worker tick', () => {
  const h = harness();
  const out = h.run(`(function () {
    var calls = [];
    Session.getScriptTimeZone = function () { return 'UTC'; }; Utilities.formatDate = function () { return '2026-11-27'; };
    ApiJobs_enqueue_ = function (type, params, opId) { calls.push(['enqueue', type, params, opId]); return { ok: true, jobId: opId }; };
    ApiJobs_processNext_ = function () { calls.push(['tick']); return {}; };
    weekPlanTick_();
    return JSON.stringify(calls);
  })()`);
  const calls = JSON.parse(out);
  assert.strictEqual(calls[0][0], 'enqueue'); assert.strictEqual(calls[0][1], 'horizon_update');
  assert.ok(/^weekplan_\d{4}-\d{2}-\d{2}$/.test(calls[0][3]), calls[0][3]);
  assert.strictEqual(calls[1][0], 'tick');
  const bad = harness();
  bad.run(`var ticked = false; ApiJobs_enqueue_ = function () { return { ok: false, code: 'LOCK_BUSY' }; }; ApiJobs_processNext_ = function () { ticked = true; return {}; }; weekPlanTick_(); if (ticked) throw new Error('must not tick after a failed enqueue');`);
});

/** @param {any} h @param {string} opId @param {string} status */
function seedJob(h, opId, status) {
  const hdr = headerOf('Jobs');
  const row = { Job_ID: 'JOB_' + opId, Type: 'horizon_update', Status: status, Params_Json: '{}', Attempts: 3, Max_Attempts: 3, Created_At: '2026-12-01T00:00:00.000Z', Op_ID: 'OP_' + opId, Rev: 1 };
  h.sheets.Jobs.data.push(hdr.map((/** @type {string} */ k) => ((/** @type {any} */ (row))[k] === undefined ? '' : (/** @type {any} */ (row))[k])));
}
/** @param {any} h @returns {string[]} */
const jobOpIds = (h) => h.sheets.Jobs.data.slice(1).map((/** @type {any[]} */ r) => String(r[headerOf('Jobs').indexOf('Op_ID')]));

test('C3c: a failed deload job (same opId) is re-queued as -r2; a done or queued one stays idempotent', () => {
  const failed = harness();
  seedJob(failed, 'deload_2026-12-25', 'failed');
  const env = failed.run(`api_enqueueJob('horizon_update', { date: '2026-12-25', deload: true }, 'deload_2026-12-25')`);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.created, true, 'failed job must be re-enqueued');
  assert.deepStrictEqual(jobOpIds(failed), ['OP_deload_2026-12-25', 'OP_deload_2026-12-25-r2']);
  const again = failed.run(`api_enqueueJob('horizon_update', { date: '2026-12-25', deload: true }, 'deload_2026-12-25')`);
  assert.strictEqual(again.data.created, false, 'the queued retry is idempotent');
  for (const st of ['done', 'queued']) {
    const h = harness();
    seedJob(h, 'deload_2026-12-25', st);
    const e = h.run(`api_enqueueJob('horizon_update', { date: '2026-12-25', deload: true }, 'deload_2026-12-25')`);
    assert.strictEqual(e.data.created, false, st + ' stays idempotent');
    assert.strictEqual(jobOpIds(h).length, 1);
  }
});

test('C3c: a failed week-start job is re-queued by the Friday trigger; done/queued stay idempotent', () => {
  const run = (/** @type {string} */ status) => {
    const h = harness();
    seedJob(h, 'weekplan_2026-11-27', status);
    h.run(`Session.getScriptTimeZone = function () { return 'UTC'; }; Utilities.formatDate = function () { return '2026-11-27'; }; ApiJobs_processNext_ = function () { return {}; }; weekPlanTick_();`);
    return jobOpIds(h);
  };
  assert.deepStrictEqual(run('failed'), ['OP_weekplan_2026-11-27', 'OP_weekplan_2026-11-27-r2']);
  assert.deepStrictEqual(run('done'), ['OP_weekplan_2026-11-27']);
  assert.deepStrictEqual(run('queued'), ['OP_weekplan_2026-11-27']);
});

test('jobsTick_ and the Drive trigger emit Cloud Logging directly without AppLog writes', () => {
  const jobs = harness();
  jobs.run(`ApiJobs_processNext_ = function () {
    Api_log_('INFO', 'jobs_tick', 'first', {});
    Api_log_('INFO', 'jobs_tick', 'second', {});
    return {};
  }; jobsTick_();`);
  assert.strictEqual(jobs.logEntries.filter((/** @type {any} */ e) => e && e.fn === 'jobs_tick').length, 2);
  assert.strictEqual(jobs.sheets.AppLog.writes.length, 0);
  const drive = harness();
  drive.run(`ApiDriveImport_runImpl_ = function () {
    Api_log_('INFO', 'driveImport', 'first', {});
    Api_log_('INFO', 'driveImport', 'second', {});
    return { files: 0, folders: 0, ops: 0, results: [], skippedFolders: [] };
  }; ApiDriveImport_run_(2);`);
  assert.strictEqual(drive.logEntries.filter((/** @type {any} */ e) => e && e.fn === 'driveImport').length, 2);
  assert.strictEqual(drive.sheets.AppLog.writes.length, 0);
});

test('ApiLlm_fetch_ forwards timeoutS as timeout (ms) and omits invalid values', () => {
  const h = harness();
  h.run(`
    var __fetchCalls = [];
    UrlFetchApp = {
      fetch: function (url, opts) {
        __fetchCalls.push({ url: url, opts: opts });
        return { getResponseCode: function () { return 200; }, getAllHeaders: function () { return {}; }, getContentText: function () { return '{}'; } };
      }
    };
    ApiLlm_fetch_('https://example.test/v1', { headers: {}, payload: { a: 1 }, timeoutS: 45 });
    ApiLlm_fetch_('https://example.test/v1', { headers: {}, payload: { a: 1 }, timeoutS: 0 });
    ApiLlm_fetch_('https://example.test/v1', { headers: {}, payload: { a: 1 } });
  `);
  const calls = h.run('__fetchCalls');
  assert.strictEqual(calls.length, 3);
  assert.strictEqual(calls[0].opts.timeout, 45000);
  assert.strictEqual('timeout' in calls[1].opts, false);
  assert.strictEqual('timeout' in calls[2].opts, false);
});

test('ApiLlm_call_ logs latencyMs, model, and elapsed seconds on TIMEOUT (no status)', () => {
  const h = harness();
  h.run(`
    ApiLlm_config_ = function () { return { budgetEur: 30, warnPct: 80, usdEur: undefined, debug: false }; };
    ApiLlm_usageRows_ = function () { return []; };
    ApiLlm_run_ = function () {
      return {
        result: { ok: false, code: 'TIMEOUT', latencyMs: 30120 },
        usageRows: [{ Usage_ID: 'U1', Ts: new Date().toISOString(), Task_Key: 'AG-02', Model: 'gemini-test', Cost_EUR: 0, Cost_Source: 'price_table', Status: 'timeout' }]
      };
    };
    ApiLlm_call_({ task: 'AG-02', messages: [] });
  `);
  const entry = h.logEntries.find((/** @type {any} */ e) => e && e.fn === 'llm_AG-02');
  assert.ok(entry, 'llm_AG-02 log entry missing');
  assert.strictEqual(entry.message, 'call failed TIMEOUT (30 s)');
  assert.strictEqual(entry.context.latencyMs, 30120);
  assert.strictEqual(entry.context.model, 'gemini-test');
  assert.strictEqual(entry.context.rows, 1);
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
