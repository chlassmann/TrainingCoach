// @ts-check
'use strict';
/**
 * P5: Apps Script adapter round trip for Api_model_catalog.gs — the REAL Api.gs / Api_jobs.gs / Api_llm.gs / Api_llm_routing.gs / Api_model_catalog.gs
 * run in a vm against in-memory sheets. Stubbed: SpreadsheetApp/LockService/CacheService/PropertiesService/UrlFetchApp, Rules.tableObjects.
 * Usage: node tests/api_model_catalog_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');
const SettingsCore = require('../server/settings_core.js');
const LlmCore = require('../server/llm_core.js');
const ReviewCore = require('../server/review_core.js');
const CatalogCore = require('../server/catalog_core.js');
const jobsCore = require('../server/jobs_core.js');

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

/** @param {string} name */ function payload(name) { return fs.readFileSync(path.join(__dirname, 'payloads', name + '.json'), 'utf8'); }

function harness(/** @type {any[]=} */ configRows = [], /** @type {Record<string,string>=} */ extraProps = {}) {
  /** @type {Record<string, string>} */ const cacheValues = {};
  /** @type {any[]} */ const logEntries = [];
  const capture = (/** @type {any} */ entry) => {
    if (typeof entry !== 'string') { logEntries.push(entry); return; }
    try { logEntries.push(JSON.parse(entry)); } catch { logEntries.push(entry); }
  };
  /** @type {Record<string, any>} */ const sheets = {};
  ['ModelRouting', 'ChangeLog', 'Jobs', 'Config', 'AppLog', 'LlmUsage', 'Cycle', 'DataQuality', 'ModelCatalog'].forEach((/** @type {string} */ t) => { sheets[t] = fakeSheet(headerOf(t)); });
  (configRows || []).forEach((/** @type {any} */ r) => sheets.Config.data.push(headerOf('Config').map((/** @type {string} */ h) => r[h] === undefined ? '' : r[h])));
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'Europe/Berlin' };
  /** @type {Record<string,string>} */ const props = { OWNER_EMAIL: 'me@x', LITELLM_BASE_URL: 'https://proxy.example.com/v1', LITELLM_KEY: 'sk-test1234567890', GEMINI_KEY: 'g-test1234567890', GEMINI_BASE_URL: 'https://gem.example.com/v1beta' };
  Object.assign(props, extraProps);
  /** @type {string[]} */ const fetched = [];
  /** @type {Record<string, string|number>} */ const respond = { 'proxy.example.com/v1/model/info': payload('litellm_model_info'), 'gem.example.com/v1beta/models': payload('gemini_models'), 'openrouter.ai/api/v1/models': payload('openrouter_models') };
  /** @type {any[]} */ const triggers = [];
  const lockState = { held: false, acquisitions: 0, releases: 0, waits: /** @type {number[]} */ ([]) };
  let openCount = 0;
  const sandbox = {
    console: { log: capture, info: capture, warn: capture, error: capture }, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, isNaN, encodeURIComponent, ApiCore, SettingsCore, LlmCore, ReviewCore,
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
    UrlFetchApp: { fetch: (/** @type {string} */ url) => { fetched.push(url); const k = Object.keys(respond).find((x) => url.indexOf(x) >= 0); return { getResponseCode: () => (k && respond[k] !== 'DOWN' ? 200 : 503), getContentText: () => (k ? String(respond[k]) : ''), getAllHeaders: () => ({}) }; } },
    ScriptApp: { newTrigger: (/** @type {string} */ fn) => { const t = { fn, month: 0 }; triggers.push(t); const b = { timeBased: () => b, onMonthDay: (/** @type {number} */ d) => { t.month = d; return b; }, atHour: () => b, create: () => t }; return b; }, getProjectTriggers: () => triggers.map((t) => ({ getHandlerFunction: () => t.fn, t })), deleteTrigger: (/** @type {any} */ x) => { const i = triggers.findIndex((t) => t === x.t); if (i >= 0) triggers.splice(i, 1); } },
    CatalogCore, JobsCore: jobsCore,
    Utilities: { sleep() {}, formatDate: () => '2026-12' },
    Rules: { RULES_HASH: 'x', tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any} */ r) => Object.fromEntries(t.header.map((/** @type {any} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_config.gs', 'Api_jobs.gs', 'Api_llm.gs', 'Api_llm_routing.gs', 'Api_drive_import.gs', 'Api_model_catalog.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  const apiSs = c.Api_ss_;
  Object.assign(c, { Api_ss_: () => ss, Api_bumpVersion_() {} });
  const run = (/** @type {string} */ code) => vm.runInContext(code, c);
  return { run, respond, fetched, triggers, sheets, props, apiSs, openCount: () => openCount, lockState, cacheValues, logEntries };
}

const EUR = [{ Key: 'usd_eur', Value: '0.9' }];
/** @param {any} h @param {string} model @param {string} pin @param {string} pout */
function addRouting(h, model, pin, pout) {
  h.sheets.ModelRouting.data.push(headerOf('ModelRouting').map((/** @type {string} */ c) => (/** @type {Record<string,string>} */ ({ Task_Key: 'AG-12', Order: '1', Alias: 'a', Model: model, Active: 'TRUE', Price_In_per_1M: pin, Price_Out_per_1M: pout, Provider: '', Rev: '1' }))[c] || ''));
}
const dqRows = (/** @type {any} */ h) => h.sheets.DataQuality.data.slice(1);
const catRows = (/** @type {any} */ h) => h.sheets.ModelCatalog.data.slice(1);
function catalogRow(/** @type {any} */ h, /** @type {string} */ prov, /** @type {string} */ model) {
  const hdr = h.sheets.ModelCatalog.data[0];
  return catRows(h).find((/** @type {any[]} */ r) => r[hdr.indexOf('Provider')] === prov && r[hdr.indexOf('Model')] === model);
}

test('api_modelMeta: litellm /model/info -> EUR per 1M (usd_eur applied), limits, source; second call is served from the cache', () => {
  const h = harness(EUR);
  const env = h.run('api_modelMeta("", "gpt-6.2-sol")');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  const d = env.data;
  assert.strictEqual(d.ok, true, JSON.stringify(d));
  assert.strictEqual(d.priceIn1M, 0.63);
  assert.strictEqual(d.priceOut1M, 5.4);
  assert.strictEqual(d.maxCompletion, 64000);
  assert.strictEqual(d.currency, 'EUR');
  assert.ok(/litellm/.test(d.source));
  const n = h.fetched.length;
  const again = h.run('api_modelMeta("litellm", "gpt-6.2-sol")').data;
  assert.strictEqual(again.cached, true);
  assert.strictEqual(h.fetched.length, n, 'no new network call on a cache hit');
  assert.ok(JSON.stringify(env).indexOf('sk-test') < 0, 'key never in the payload');
});

test('api_modelMeta: without usd_eur only limits come back (never a guessed rate), with an explanatory note', () => {
  const h = harness([]);
  const d = h.run('api_modelMeta("litellm", "gpt-6.2-sol")').data;
  assert.strictEqual(d.ok, true);
  assert.strictEqual(d.priceIn1M, undefined);
  assert.strictEqual(d.priceOut1M, undefined);
  assert.strictEqual(d.maxCompletion, 64000);
  assert.ok(/usd_eur/.test(d.note));
});

test('api_modelMeta: gemini = limits only; the prices of a gemini model come from OpenRouter', () => {
  const h = harness(EUR);
  const d = h.run('api_modelMeta("gemini", "gemini-flash-lite")').data;
  assert.strictEqual(d.ok, true, JSON.stringify(d));
  assert.strictEqual(d.maxCompletion, 65536);
  assert.ok(typeof d.priceIn1M === 'number' && d.priceIn1M > 0, 'price from openrouter');
  assert.ok(/gemini/.test(d.source) && /openrouter/.test(d.source), d.source);
});

test('api_modelMeta prefill: 4 fields, max tokens = min(task default, limit), timeout = clamp(maxTokens/50, 30, 120); the cache never keeps a stale prefill', () => {
  const h = harness(EUR);
  const p = h.run('api_modelMeta("litellm", "gpt-6.2-sol", 2000)').data.prefill;
  assert.deepStrictEqual(p, { priceIn: 0.63, priceOut: 5.4, maxTokens: 2000, timeoutS: 40 });
  const big = h.run('api_modelMeta("litellm", "gpt-6.2-sol", 90000)').data;
  assert.strictEqual(big.cached, true);
  assert.strictEqual(big.prefill.maxTokens, 64000, 'capped at the model limit');
  assert.strictEqual(big.prefill.timeoutS, 120, 'timeout clamped to 120');
  assert.strictEqual(h.run('api_modelMeta("litellm", "gpt-6.2-sol")').data.prefill.maxTokens, 64000, 'no task default -> the limit');
  const noRate = harness([]).run('api_modelMeta("litellm", "gpt-6.2-sol", 2000)').data.prefill;
  assert.strictEqual(noRate.priceIn, undefined, 'no usd_eur -> no price prefill');
  assert.strictEqual(noRate.priceOut, undefined);
  assert.strictEqual(noRate.maxTokens, 2000);
});

test('api_modelMeta: adding usd_eur after a limits-only lookup is not hidden by the cache (rate is part of the cache key)', () => {
  const h = harness([]);
  assert.strictEqual(h.run('api_modelMeta("litellm", "gpt-6.2-sol")').data.priceIn1M, undefined);
  h.sheets.Config.data.push(h.sheets.Config.data[0].map((/** @type {string} */ c) => (/** @type {Record<string,string>} */ ({ Key: 'usd_eur', Value: '0.9', Type: 'number' }))[c] || ''));
  const d = h.run('api_modelMeta("litellm", "gpt-6.2-sol")').data;
  assert.strictEqual(d.priceIn1M, 0.63, JSON.stringify(d));
});

test('catalog_sync: a failing OpenRouter source does not blank already stored prices; a model id starting with "=" is skipped', () => {
  const h = harness(EUR);
  h.run('ApiCat_sync_(Api_ss_())');
  const hdr = h.sheets.ModelCatalog.data[0];
  const before = catalogRow(h, 'gemini', 'gemini-flash-lite').slice();
  assert.ok(before[hdr.indexOf('Price_In_per_1M')] !== '', 'precondition: priced');
  h.respond['openrouter.ai/api/v1/models'] = 'DOWN';
  h.run('ApiCat_sync_(Api_ss_())');
  const after = catalogRow(h, 'gemini', 'gemini-flash-lite');
  assert.strictEqual(String(after[hdr.indexOf('Price_In_per_1M')]), String(before[hdr.indexOf('Price_In_per_1M')]));
  assert.strictEqual(String(after[hdr.indexOf('Currency')]), 'EUR');
  assert.ok(catRows(h).every((/** @type {any[]} */ r) => !/^'?[=+@-]/.test(String(r[hdr.indexOf('Model')]))));
});

test('api_modelMeta: sources down / unknown model / bad input -> {ok:false} data, never an error envelope', () => {
  const h = harness(EUR);
  assert.strictEqual(h.run('api_modelMeta("litellm", "no-such-model-zzz")').data.code, 'NOT_FOUND');
  h.respond['proxy.example.com/v1/model/info'] = 'DOWN'; h.respond['openrouter.ai/api/v1/models'] = 'DOWN';
  const down = h.run('api_modelMeta("litellm", "claude-haiku-5-5")');
  assert.strictEqual(down.ok, true, 'the call itself succeeds');
  assert.strictEqual(down.data.ok, false);
  assert.strictEqual(down.data.code, 'UPSTREAM');
  assert.strictEqual(h.run('api_modelMeta("bad name!", "x")').data.code, 'VALIDATION');
  assert.strictEqual(h.run('api_modelMeta("litellm", "")').data.code, 'VALIDATION');
});

test('catalog_sync: fills ModelCatalog; a second run the same day changes nothing (idempotent)', () => {
  const h = harness(EUR);
  const r1 = h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(r1.ok, true, JSON.stringify(r1));
  assert.ok(r1.inserted > 0);
  const snap = JSON.stringify(h.sheets.ModelCatalog.data);
  const r2 = h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.inserted, 0);
  assert.strictEqual(r2.updated, 0);
  assert.strictEqual(r2.unchanged, r1.inserted);
  assert.strictEqual(JSON.stringify(h.sheets.ModelCatalog.data), snap, 'sheet untouched on the rerun');
  const hdr = h.sheets.ModelCatalog.data[0];
  const row = catalogRow(h, 'litellm', 'gpt-6.2-sol');
  assert.strictEqual(String(row[hdr.indexOf('Price_In_per_1M')]), '0.63');
  assert.strictEqual(row[hdr.indexOf('Currency')], 'EUR');
  assert.strictEqual(String(row[hdr.indexOf('Rev')]), '1');
});

test('catalog_sync: a changed upstream price rewrites the row in place with Rev+1 (no duplicate row)', () => {
  const h = harness(EUR);
  h.run('ApiCat_sync_(Api_ss_())');
  const n = catRows(h).length;
  h.respond['proxy.example.com/v1/model/info'] = payload('litellm_model_info').replace('7e-7', '1.4e-6');
  const r = h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(r.updated, 1, JSON.stringify(r));
  assert.strictEqual(catRows(h).length, n);
  const hdr = h.sheets.ModelCatalog.data[0];
  const row = catalogRow(h, 'litellm', 'gpt-6.2-sol');
  assert.strictEqual(String(row[hdr.indexOf('Price_In_per_1M')]), '1.26');
  assert.strictEqual(String(row[hdr.indexOf('Rev')]), '2');
});

test('catalog_sync without usd_eur: USD rows, no drift comparison, no DataQuality row', () => {
  const h = harness([]);
  addRouting(h, 'gemini-flash-lite', '0.3', '2.5');
  const r = h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.currency, 'USD');
  assert.strictEqual(dqRows(h).length, 0);
});

test('drift: the 10x gemini-flash-lite routing price is flagged once in DataQuality (price_drift), reruns do not duplicate', () => {
  const h = harness(EUR);
  addRouting(h, 'gemini-flash-lite', '0.3', '2.5');
  const r = h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(r.drift.flagged, 2, JSON.stringify(r.drift));
  assert.strictEqual(dqRows(h).length, 2);
  const hdr = h.sheets.DataQuality.data[0];
  assert.ok(dqRows(h).every((/** @type {any[]} */ x) => x[hdr.indexOf('Type')] === 'price_drift' && x[hdr.indexOf('Status')] === 'open' && x[hdr.indexOf('Tab')] === 'ModelRouting'));
  h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(dqRows(h).length, 2, 'second run adds nothing');
});

test('P5-4 api_saveRouting: saving a 10x price flags it in DataQuality after the save; a failing drift check never fails the save', () => {
  const h = harness(EUR);
  addRouting(h, 'gemini-flash-lite', '0.027', '0.27'); /* gives the alias "a" and a correct price; sync first -> no drift */
  h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(dqRows(h).length, 0);
  const save = (/** @type {string} */ op, /** @type {string} */ pin, /** @type {string} */ pout) => h.run('api_saveRouting("' + op + '", "AG-12", [{order:1, alias:"a", model:"gemini-flash-lite", provider:"", active:true, priceIn:"' + pin + '", priceOut:"' + pout + '"}])');
  const env = save('op-drift-0001', '0,3', '2,5');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(dqRows(h).length, 2, 'in + out flagged');
  assert.ok(dqRows(h).every((/** @type {any[]} */ x) => x[h.sheets.DataQuality.data[0].indexOf('Type')] === 'price_drift'));
  assert.strictEqual(save('op-drift-0002', '0,3', '2,5').ok, true);
  assert.strictEqual(dqRows(h).length, 2, 'saving again does not duplicate');
  h.run('ApiCat_driftCheck_ = function () { throw new Error("boom"); }');
  const again = save('op-drift-0003', '0,027', '0,27');
  assert.strictEqual(again.ok, true, 'a throwing drift check must not fail the save: ' + JSON.stringify(again));
  assert.strictEqual(again.data.rows, 1);
});

test('P5-4 api_saveRouting: no ModelCatalog tab -> the save still succeeds', () => {
  const h = harness(EUR);
  addRouting(h, 'gemini-flash-lite', '1', '2');
  delete h.sheets.ModelCatalog;
  const env = h.run('api_saveRouting("op-drift-0004", "AG-12", [{order:1, alias:"a", model:"gemini-flash-lite", provider:"", active:true, priceIn:"1", priceOut:"2"}])');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
});

test('drift: a routing price within 20 % of the catalog is not flagged', () => {
  const h = harness(EUR);
  addRouting(h, 'gemini-flash-lite', '0.027', '0.27'); // catalog 0.027 / 0.27 EUR
  h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(dqRows(h).length, 0);
});

test('drift check never throws: missing ModelCatalog tab -> {ok:false}, sync reports a permanent SCHEMA failure', () => {
  const h = harness(EUR);
  delete h.sheets.ModelCatalog;
  assert.strictEqual(h.run('ApiCat_driftCheck_(Api_ss_())').ok, false);
  const r = h.run('ApiCat_sync_(Api_ss_())');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'SCHEMA');
  assert.strictEqual(r.permanent, true);
});

test('catalog_sync job: executor result shape (resultRef) and failure shape (error + permanent) for an unconfigured system', () => {
  const h = harness(EUR);
  const ok = h.run('ApiCat_runJob_(Api_ss_(), { Job_ID: "J1" })');
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(ok.resultRef, 'CATALOG_SYNC_J1');
  const bare = harness(EUR, { LITELLM_KEY: '', GEMINI_KEY: '' });
  const bad = bare.run('ApiCat_runJob_(Api_ss_(), { Job_ID: "J2" })');
  assert.strictEqual(bad.ok, false);
  assert.ok(/^NOT_CONFIGURED: /.test(bad.error));
  assert.strictEqual(bad.permanent, true);
});

test('AgentsCore.executeJob dispatches catalog_sync to env.catalogSync; JobsCore knows the type', () => {
  const AgentsCore = /** @type {any} */ (require('../server/agents_core.js'));
  /** @type {any} */ const env = { catalogSync: (/** @type {any} */ j) => ({ ok: true, resultRef: 'X_' + j.Job_ID }) };
  const res = AgentsCore.executeJob({ Job_ID: 'J9', Type: 'catalog_sync', Params_Json: '{}' }, env);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.resultRef, 'X_J9');
  assert.ok(jobsCore.TYPES.indexOf('catalog_sync') >= 0);
  const missing = AgentsCore.executeJob({ Job_ID: 'J9', Type: 'catalog_sync', Params_Json: '{}' }, {});
  assert.strictEqual(missing.ok, false);
});

// ---- error-only sheet log (24.12.2026, partial reversal of D203) ----
const appLogRows = (/** @type {any} */ h) => h.sheets.AppLog.data.slice(1);

test('ApiCore.errorLogRows: dedups identical fn+message, caps the rows, adds one summary row, guards formula characters', () => {
  const hdr = headerOf('AppLog');
  const mk = (/** @type {number} */ i, /** @type {string} */ msg = '') => ({ logId: 'L' + i, ts: '2026-12-24T10:00:00.000Z', level: 'error', origin: 'server', fn: 'f' + i, message: msg || 'boom ' + i, context: { a: i }, appVersion: 'b', schemaV: 1 });
  const same = [mk(1, '=cmd'), mk(1, '=cmd'), mk(1, '=cmd')];
  const r = ApiCore.errorLogRows(same, hdr);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0][hdr.indexOf('Message')], "'=cmd (x3)", 'collapsed with a count, formula-guarded');
  assert.strictEqual(r[0][hdr.indexOf('Level')], 'error');
  assert.strictEqual(r[0][hdr.indexOf('Context_Json')], '{"a":1}');
  const many = Array.from({ length: 30 }, (_, i) => mk(i));
  const capped = ApiCore.errorLogRows(many, hdr);
  assert.strictEqual(capped.length, ApiCore.ERRLOG_MAX_ROWS + 1, 'cap + one summary row');
  assert.ok(/10 weitere/.test(String(capped[capped.length - 1][hdr.indexOf('Message')])));
  assert.deepStrictEqual(ApiCore.errorLogRows([], hdr), []);
});

test('error-only sheet log: an ERROR (not info/warn) is written to AppLog once at the end of the call; the row has the AppLog columns', () => {
  const h = harness(EUR);
  h.run("Api_log_('INFO', 'x', 'just info', {}); Api_log_('WARN', 'x', 'just warn', {});");
  h.run('Api_flushErrorLog_()');
  assert.strictEqual(appLogRows(h).length, 0, 'info/warn stay in Cloud Logging only (D203)');
  h.run("Api_guard_(function () { throw new Error('kaputt'); }, 'api_boom')");
  const rows = appLogRows(h);
  assert.strictEqual(rows.length, 1, JSON.stringify(rows));
  const hdr = h.sheets.AppLog.data[0];
  assert.strictEqual(rows[0][hdr.indexOf('Level')], 'error');
  assert.strictEqual(rows[0][hdr.indexOf('Fn')], 'api_boom');
  assert.ok(/kaputt/.test(rows[0][hdr.indexOf('Message')]));
  assert.strictEqual(h.lockState.held, false, 'lock released');
  h.run('Api_flushErrorLog_()');
  assert.strictEqual(appLogRows(h).length, 1, 'the buffer is emptied by a flush: no duplicate on a second flush');
});

test('Api_guard_ keeps the concrete cause in the owner-facing INTERNAL response', () => {
  const h = harness(EUR);
  const env = h.run("Api_guard_(function () { throw new Error('konkrete Ursache'); }, 'api_boom')");
  assert.strictEqual(env.ok, false);
  assert.strictEqual(env.err.code, 'INTERNAL');
  assert.strictEqual(env.err.msg, 'konkrete Ursache');
  assert.strictEqual(env.retryable, true);
});

test('error-only sheet log: lock busy or missing AppLog tab never throws and never loses the Cloud Logging entry', () => {
  const h = harness(EUR);
  h.lockState.held = true; /* another run holds the lock; our context does not hold it either (hasLock mirrors held, so simulate "other holder") */
  h.run("globalThis.__hl = LockService.getScriptLock; LockService.getScriptLock = function () { var l = __hl(); return { hasLock: function () { return false; }, tryLock: function () { return false; }, releaseLock: function () {} }; };");
  h.run("Api_log_('ERROR', 'x', 'busy case', {}); Api_flushErrorLog_();");
  assert.strictEqual(appLogRows(h).length, 0, 'skipped quietly');
  assert.ok(h.logEntries.some((/** @type {any} */ e) => e && e.level === 'error' && e.message === 'busy case'), 'Cloud Logging has it');
  const h2 = harness(EUR);
  delete h2.sheets.AppLog;
  h2.run("Api_log_('ERROR', 'x', 'no tab', {}); Api_flushErrorLog_();");
  assert.strictEqual(h2.logEntries.some((/** @type {any} */ e) => e && e.level === 'error' && e.message === 'no tab'), true, 'missing tab: no throw, Cloud Logging still has it');
  const h3 = harness(EUR);
  h3.lockState.held = true; /* caller already holds the script lock: flush appends without tryLock and must not release it */
  h3.run("Api_log_('ERROR', 'x', 'held case', {}); Api_flushErrorLog_();");
  assert.strictEqual(appLogRows(h3).length, 1, 'caller holds the lock: appended');
  assert.strictEqual(h3.lockState.held, true, 'a lock the caller holds is not released by the flush');
});

test('error-only sheet log: a failed job logs ERROR with its Type and Error text; expected permanent codes (BUDGET) stay WARN and write no row', () => {
  const h = harness(EUR);
  h.run("AgentsCore = { tick: function () { return { results: [{ ran: true, jobId: 'J1', outcome: 'failed' }, { ran: true, jobId: 'J2', outcome: 'exhausted' }, { ran: true, jobId: 'J3', outcome: 'done' }] }; } }; ApiJobs_io_ = function () { return {}; }; ApiJobs_readJobs_ = function () { return [{ Job_ID: 'J1', Type: 'weekly_review', Error: 'REJECTED (HTTP 400: Invalid model name)' }, { Job_ID: 'J2', Type: 'daily_plan', Error: 'BUDGET: Tageslimit erreicht' }]; };");
  h.run('ApiJobs_processNext_(); Api_flushErrorLog_();');
  const rows = appLogRows(h);
  const hdr = h.sheets.AppLog.data[0];
  assert.strictEqual(rows.length, 1, JSON.stringify(rows));
  assert.strictEqual(rows[0][hdr.indexOf('Level')], 'error');
  assert.strictEqual(rows[0][hdr.indexOf('Fn')], 'jobs_tick');
  const msg = String(rows[0][hdr.indexOf('Message')]);
  assert.ok(/J1/.test(msg) && /weekly_review/.test(msg) && /HTTP 400: Invalid model name/.test(msg), msg);
});

test('catalog persistence: api_listModels and api_modelMeta persist to ModelCatalog and serve from DB after cache clear without refetching', () => {
  const h = harness(EUR);
  const first = h.run('api_listModels("gemini", false)');
  assert.strictEqual(first.ok, true, JSON.stringify(first));
  assert.strictEqual(first.data.persisted, true);
  assert.ok(catRows(h).length > 0, 'ModelCatalog persisted in DB');
  const fetchesAfterFirst = h.fetched.length;
  // Clear ScriptCache to prove subsequent reads come from persisted ModelCatalog (Firestore)
  Object.keys(h.cacheValues).forEach((k) => { delete h.cacheValues[k]; });
  const second = h.run('api_listModels("gemini", false)');
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.data.persisted, true);
  assert.strictEqual(h.fetched.length, fetchesAfterFirst, 'no outbound network call when served from ModelCatalog');
  // api_modelMeta also serves from persisted ModelCatalog after cache clear
  const meta = h.run('api_modelMeta("gemini", "gemini-flash-lite")').data;
  assert.strictEqual(meta.ok, true, JSON.stringify(meta));
  assert.strictEqual(meta.persisted, true);
  assert.strictEqual(h.fetched.length, fetchesAfterFirst, 'api_modelMeta served from persisted ModelCatalog');
});

test('ApiJobs_weekPlanRun_(true): reads Config.week_start_day and only triggers on the 1st day of the week', () => {
  const h = harness([{ Key: 'week_start_day', Value: 'mon', Type: 'text' }]);
  // Override today to Tuesday 2026-12-01 -> must NOT trigger
  h.run('ApiJobs_todayIso_ = function () { return "2026-12-01"; };');
  const skip = h.run('ApiJobs_weekPlanRun_(true)');
  assert.strictEqual(skip.triggered, false);
  assert.strictEqual(skip.reason, 'not_week_start');
  assert.strictEqual(h.sheets.Jobs.data.length - 1, 0);
  // Override today to Monday 2026-11-30 -> MUST trigger idempotently
  h.run('ApiJobs_todayIso_ = function () { return "2026-11-30"; };');
  const fire1 = h.run('ApiJobs_weekPlanRun_(true)');
  assert.strictEqual(fire1.triggered, true, JSON.stringify(fire1));
  assert.strictEqual(fire1.weekStart, '2026-11-30');
  assert.strictEqual(h.sheets.Jobs.data.length - 1, 1);
  const fire2 = h.run('ApiJobs_weekPlanRun_(true)');
  assert.strictEqual(fire2.alreadyQueued, true);
  assert.strictEqual(h.sheets.Jobs.data.length - 1, 1, 'idempotent: only one week_plan job per week');
});

test('ApiJobs_weekPlanRun_("catchup"): app start after a missed week-start day plans the week once, then stays quiet', () => {
  // Regression (31.12.2026): the app-start hook only fired ON the week-start day; opening the app a day later left the week unplanned.
  const h = harness([{ Key: 'week_start_day', Value: 'mon', Type: 'text' }]);
  h.run('var ensureCalls = 0; ApiWeekPlan_ensure_ = function () { ensureCalls++; return { ok: true, weeks: [] }; }; ApiWeekPlan_addDays_ = function () { return ""; };');
  h.run('ApiJobs_todayIso_ = function () { return "2026-12-02"; };'); // Wednesday, Monday 2026-11-30 was missed
  const first = h.run('ApiJobs_weekPlanRun_("catchup")');
  assert.strictEqual(first.triggered, true, JSON.stringify(first));
  assert.strictEqual(first.caughtUp, true);
  assert.strictEqual(first.weekStart, '2026-11-30');
  assert.strictEqual(h.sheets.Jobs.data.length - 1, 1);
  assert.strictEqual(h.run('ensureCalls'), 1);
  // Every later start of the same week: no re-plan, no ensure over 14 days, no new job.
  const again = h.run('ApiJobs_weekPlanRun_("catchup")');
  assert.strictEqual(again.triggered, false);
  assert.strictEqual(again.reason, 'already_planned');
  assert.strictEqual(h.run('ensureCalls'), 1, 'an existing job of this week skips ApiWeekPlan_ensure_');
  assert.strictEqual(h.sheets.Jobs.data.length - 1, 1);
  // A failed job of this week is not retried on every app start outside the week-start day (paid LLM calls).
  const hdr = h.sheets.Jobs.data[0];
  h.sheets.Jobs.data[1][hdr.indexOf('Status')] = 'failed';
  const failedRetry = h.run('ApiJobs_weekPlanRun_("catchup")');
  assert.strictEqual(failedRetry.triggered, false);
  assert.strictEqual(failedRetry.reason, 'already_planned');
  // Next week's start day behaves as before (true mode semantics): triggers the new week.
  h.run('ApiJobs_todayIso_ = function () { return "2026-12-07"; };');
  const nextWeek = h.run('ApiJobs_weekPlanRun_("catchup")');
  assert.strictEqual(nextWeek.triggered, true);
  assert.strictEqual(nextWeek.weekStart, '2026-12-07');
  assert.strictEqual(nextWeek.caughtUp, false);
  assert.strictEqual(h.sheets.Jobs.data.length - 1, 2);
});

test('ApiJobs_weekPlanRun_("catchup"): suppresses repeated -rN retries after OUTLOOK_INCOMPLETE until outlook is fixed', () => {
  const h = harness([{ Key: 'week_start_day', Value: 'fri', Type: 'text' }]);
  h.run('ApiJobs_todayIso_ = function () { return "2027-01-01"; };');
  h.run('ApiWeekPlan_ensure_ = function () { return { ok: true, weeks: [] }; }; ApiWeekPlan_addDays_ = function (d, n) { return "2027-01-15"; };');
  const hdr = h.sheets.Jobs.data[0];
  const makeRow = (/** @type {string} */ id, /** @type {string} */ op, /** @type {string} */ status, /** @type {string} */ err) => hdr.map((/** @type {string} */ col) => ({ Job_ID: id, Op_ID: op, Type: 'horizon_update', Status: status, Error: err }[col] || ''));
  h.sheets.Jobs.data.push(makeRow('JOB_weekplan_2027-01-01', 'OP_weekplan_2027-01-01', 'failed', 'ERROR: old'));
  h.sheets.Jobs.data.push(makeRow('JOB_weekplan_2027-01-01-r2', 'OP_weekplan_2027-01-01-r2', 'failed', 'OUTLOOK_INCOMPLETE: 2027-01-02: Gym fehlt.'));
  // Still incomplete -> no -r3 retry created
  h.run('OutlookCore = { applyToDays: function () { return { days: [{ date: "2027-01-02", gymId: "", minutes: 0 }] }; } }; ApiJobs_outlookRows_ = function () { return [{}]; };');
  const skip = h.run('ApiJobs_weekPlanRun_("catchup")');
  assert.strictEqual(skip.triggered, false, JSON.stringify(skip));
  assert.strictEqual(skip.reason, 'outlook_incomplete');
  assert.strictEqual(h.sheets.Jobs.data.length - 1, 2);
  // Once outlook is complete -> retries automatically
  h.run('OutlookCore = { applyToDays: function () { return { days: [{ date: "2027-01-02", gymId: "GYM_a", minutes: 60 }] }; } };');
  const resume = h.run('ApiJobs_weekPlanRun_("catchup")');
  assert.strictEqual(resume.triggered, true, JSON.stringify(resume));
  assert.strictEqual(h.sheets.Jobs.data.length - 1, 3);
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('all api_model_catalog tests passed');
