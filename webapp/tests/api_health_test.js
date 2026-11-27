// @ts-check
'use strict';
/**
 * Health Connect doPost endpoint (Api_health.gs): the REAL Api.gs / Api_jobs.gs / Api_health.gs run in a vm against in-memory
 * sheets (headers from schema/tabs.json). Stubbed: SpreadsheetApp/LockService/CacheService/PropertiesService/ContentService,
 * Session, Api_log_. Proves: fail-closed without HEALTH_SYNC_SECRET, FORBIDDEN on a wrong secret, a readiness op written through
 * Api_batchWriteImpl_ with the standard envelope, and replay dedup by opId. NOT proven here: real Sheets semantics, TLS, header
 * handling (Apps Script does not expose request headers — the secret travels in the body/query, see Api_health.gs).
 * Usage: node tests/api_health_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ApiCore = require('../server/api_core.js');
const { isoDateCell, tableObjects } = require('../rules/volumeAdapter.js');
const { weekOf } = require('../rules/volumeWeek.js');
const { applyReadiness } = require('../rules/applyReadiness.js');
const { parseWeight } = require('../rules/parseWeight.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
/** @param {string} tab @returns {string[]} */
const headerOf = (tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet (same surface as tests/api_devices_test.js). @param {string[]} header */
function fakeSheet(header) {
  /** @type {any[][]} */ const data = [header.slice()];
  const sh = {
    data,
    getLastRow: () => data.length, getLastColumn: () => header.length, getMaxRows: () => 1e6, getMaxColumns: () => 1e3, insertRowsAfter() {}, insertColumnsAfter() {},
    getRange(/** @type {number} */ r, /** @type {number} */ c, /** @type {number=} */ nr, /** @type {number=} */ nc) {
      const n = nr || 1, m = nc || 1;
      return {
        getA1Notation: () => [r, c, n, m].join(','),
        getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => { const v = (data[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
        setValues(/** @type {any[][]} */ vals) { vals.forEach((row, i) => row.forEach((v, j) => { (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = v; })); },
        setNumberFormat() {}
      };
    },
    getRangeList(/** @type {string[]} */ list) { return { getRanges: () => list.map((a) => { const [r, c, n, m] = a.split(',').map(Number); return sh.getRange(r, c, n, m); }), setNumberFormat() {} }; }
  };
  return sh;
}

/**
 * @param {{secret?:string|null, owner?:string}} cfg
 * @returns {{post:(body:any)=>any, rows:(tab:string)=>any[], ctx:any}}
 */
function harness(cfg) {
  /** @type {Record<string, any>} */ const sheets = {};
  ['Sets', 'Sessions', 'Readiness', 'OpsDedup', 'BodyMetrics', 'RuleParams', 'Exercises', 'AppLog', 'Jobs'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'Europe/Berlin' };
  const props = { OWNER_EMAIL: cfg.owner === undefined ? 'me@x' : cfg.owner, HEALTH_SYNC_SECRET: cfg.secret === undefined ? 's3cret' : cfg.secret, TEST_SS_ID: 'ss1' };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, Promise, Set, Map,
    ApiCore, SCHEMA_V: 1, MIN_CLIENT_SCHEMA_V: 1, BUILD_ID: 'b',
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    SpreadsheetApp: { flush() {}, openById: () => ss, getActive: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k in props ? props[/** @type {keyof typeof props} */ (k)] : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {}, putAll: () => {}, getAll: () => ({}) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: { formatDate: (/** @type {any} */ d) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: (/** @type {string} */ s) => ({ setMimeType() { return this; }, getContent: () => s }) },
    Rules: { tableObjects, isoDateCell, weekOf, applyReadiness, parseWeight },
    ScreensCore: { planBodyWeek: () => ({ ok: false, err: { code: 'VALIDATION', msg: 'not in this test' } }) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_jobs.gs', 'Api_health.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, { Api_ss_: () => ss, Api_log_() {}, Api_bumpVersion_() {}, ApiJobs_afterFinish_() {} });
  /** @param {string} code @returns {any} */
  const run = (code) => vm.runInContext(code, c);
  /** @param {any} body @returns {any} */
  const post = (body) => JSON.parse(run('doPost(' + JSON.stringify({ parameter: {}, postData: { contents: JSON.stringify(body) } }) + ')').getContent());
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(headerOf(tab).map((h, i) => [h, r[i]])));
  return { post, rows, ctx: c };
}

const READINESS_OP = { opId: 'hc-2026-11-20-r1', type: 'readiness', payload: { sleep: 'B', energy: 2, flag: false, date: '2026-11-20' } };

test('doPost fails closed when HEALTH_SYNC_SECRET is not set', () => {
  const h = harness({ secret: null });
  const env = h.post({ secret: 's3cret', ops: [READINESS_OP] });
  assert.strictEqual(env.ok, false);
  assert.strictEqual(env.err.code, 'FORBIDDEN');
  assert.strictEqual(h.rows('Readiness').length, 0, 'nothing written');
});

test('doPost rejects a wrong or missing secret with FORBIDDEN and writes nothing', () => {
  const h = harness({});
  for (const env of [h.post({ secret: 'wrong', ops: [READINESS_OP] }), h.post({ ops: [READINESS_OP] })]) {
    assert.strictEqual(env.ok, false);
    assert.strictEqual(env.err.code, 'FORBIDDEN');
  }
  assert.strictEqual(h.rows('Readiness').length, 0);
  assert.strictEqual(h.rows('OpsDedup').length, 0);
});

test('doPost accepts the secret as query param fallback (Apps Script exposes no request headers)', () => {
  const h = harness({});
  const env = JSON.parse(h.ctx.doPost({ parameter: { secret: 's3cret' }, postData: { contents: JSON.stringify({ ops: [READINESS_OP] }) } }).getContent());
  assert.strictEqual(env.ok, true, JSON.stringify(env));
});

test('doPost with the correct secret runs the batch: readiness row + OpsDedup row, standard envelope', () => {
  const h = harness({});
  const env = h.post({ secret: 's3cret', ops: [READINESS_OP] });
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.results.length, 1);
  assert.strictEqual(env.data.results[0].status, 'acked');
  assert.ok(env.data.dataVersion && env.data.serverBuildId);
  const rd = h.rows('Readiness');
  assert.strictEqual(rd.length, 1);
  assert.deepStrictEqual([rd[0].Sleep, rd[0].Energy, rd[0].Flag, rd[0].Date, rd[0].Op_ID], ['B', 2, false, '2026-11-20', 'hc-2026-11-20-r1']);
  assert.strictEqual(h.rows('OpsDedup').length, 1);
});

test('doPost replay of the same opId is a duplicate: no second Readiness row', () => {
  const h = harness({});
  h.post({ secret: 's3cret', ops: [READINESS_OP] });
  const env = h.post({ secret: 's3cret', ops: [READINESS_OP] });
  assert.strictEqual(env.ok, true);
  assert.strictEqual(env.data.results[0].status, 'duplicate');
  assert.strictEqual(h.rows('Readiness').length, 1);
});

test('doPost with a malformed body returns VALIDATION, not an exception (secret via query param: auth runs before body parsing)', () => {
  const h = harness({});
  const env = JSON.parse(h.ctx.doPost({ parameter: { secret: 's3cret' }, postData: { contents: '{"ops":[' } }).getContent());
  assert.strictEqual(env.ok, false);
  assert.strictEqual(env.err.code, 'VALIDATION');
});

test('doPost healthSync readiness op: sleep letter only, Energy empty, Code letter-only (neutral), row written', () => {
  const h = harness({});
  const op = { opId: 'hc-r-2026-11-20-a1b2c3d4e5', type: 'readiness', payload: { date: '2026-11-20', sleep: 'B', flag: false, healthSync: true } };
  const env = h.post({ secret: 's3cret', ops: [op] });
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.results[0].status, 'acked');
  const rd = h.rows('Readiness');
  assert.strictEqual(rd.length, 1);
  assert.deepStrictEqual([rd[0].Sleep, rd[0].Energy, rd[0].Code, rd[0].Flag], ['B', '', 'B', false]);
});

test('readiness op without energy and without healthSync is still rejected (manual flow stays strict)', () => {
  const h = harness({});
  const env = h.post({ secret: 's3cret', ops: [{ opId: 'hc-r-x1', type: 'readiness', payload: { date: '2026-11-20', sleep: 'B' } }] });
  assert.strictEqual(env.ok, true, 'batch envelope ok (op-level rejection)');
  assert.strictEqual(env.data.results[0].status, 'rejected');
  assert.strictEqual(h.rows('Readiness').length, 0);
});

test('Rules.applyReadiness accepts a letter-only code as neutral (energy defaults to 2)', () => {
  const r = applyReadiness({ code: 'B', plan: { exercises: [] } }, {});
  assert.deepStrictEqual(r.modifier, { noTopSetIncrease: false, dropSetPerExercise: false });
  const c = applyReadiness({ code: 'C', plan: { exercises: [] } }, {});
  assert.deepStrictEqual(c.modifier, { noTopSetIncrease: true, dropSetPerExercise: false }); // C alone still lowers the top set
});

if (failed) { console.error(failed + ' test(s) failed'); process.exit(1); }
console.log('all api_health tests passed');
