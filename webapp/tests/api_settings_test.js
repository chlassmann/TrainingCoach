// @ts-check
'use strict';
/**
 * E-8 part 1 (D146): Apps Script adapter round trip for Api_settings.gs — the REAL Api.gs / Api_jobs.gs / Api_settings.gs run in a vm
 * against in-memory sheets (headers from schema/tabs.json). Stubbed: SpreadsheetApp/LockService/CacheService/PropertiesService, Rules.tableObjects,
 * Api_log_. NOT proven here: real Sheets semantics, real lock contention. -> docs/webapp/handoff/E-8-user-checks.md. Usage: node tests/api_settings_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');
const SettingsCore = require('../server/settings_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
/** @param {string} tab @returns {string[]} */
const headerOf = (tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet: just what Api.gs / Api_jobs.gs / Api_settings.gs call. @param {string[]} header */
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

/** @param {any[]=} configRows @returns {any} */
function harness(configRows) {
  /** @type {Record<string, any>} */ const sheets = {};
  ['Config', 'ChangeLog', 'Sessions'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  const seed = (/** @type {string} */ tab, /** @type {any[]} */ rows) => rows.forEach((r) => sheets[tab].data.push(headerOf(tab).map((h) => (r[h] === undefined ? '' : r[h]))));
  seed('Config', configRows || []);
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null };
  const state = { bumps: 0, locks: 0, busy: false };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, ApiCore, SettingsCore, LearningCore: require('../server/learning_core.js'), SCHEMA_V: 1, BUILD_ID: 'b',
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'me@x' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => { state.bumps++; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (state.busy) return false; state.locks++; return true; }, releaseLock() {} }) },
    Rules: { tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any[]} */ r) => Object.fromEntries(t.header.map((/** @type {string} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_config.gs', 'Api_jobs.gs', 'Api_settings.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, { Api_ss_: () => ss, Api_log_() {}, Api_bumpVersion_: () => { state.bumps++; } });
  /** @param {string} code @returns {any} */
  const run = (code) => vm.runInContext(code, c);
  /** @param {string} op @param {string} key @param {any} value @param {any} rev @returns {any} */
  const save = (op, key, value, rev) => run('api_saveConfig(' + JSON.stringify(op) + ',' + JSON.stringify(key) + ',' + JSON.stringify(value) + ',' + JSON.stringify(rev) + ')');
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(headerOf(tab).map((h, i) => [h, r[i]])));
  return { run, save, rows, state, sheets, getSettings: () => run('api_getSettings()') };
}

const CFG = [
  { Key: 'research_enabled', Value: 'FALSE', Type: 'bool', Description: 'Recherche (monatlich)', Updated_At: '2026-11-20T10:00:00.000Z', Rev: '3' },
  { Key: 'llm_budget_eur', Value: '30', Type: 'num', Description: 'Budget', Updated_At: '', Rev: '1' } // not a trigger key: must not be returned/editable
];

test('api_getSettings returns exactly the trigger keys with value+rev (missing -> null), other Config keys stay private', () => {
  const h = harness(CFG);
  const env = h.getSettings();
  assert.strictEqual(env.ok, true);
  const cfg = env.data.config;
  assert.deepStrictEqual(Object.keys(cfg).sort(), ['addtype_backoff_reps', 'addtype_hyp_reps', 'addtype_hyp_rir', 'addtype_max_reps', 'addtype_std_reps', 'addtype_top_reps', 'learning_mode', 'llm_debug', 'loadcheck_llm', 'plan_check_scopes', 'post_review_enabled', 'post_review_notify', 'research_day', 'research_enabled', 'review_reminder', 'week_start_day']);
  assert.strictEqual(cfg.research_enabled.value, 'FALSE'); assert.strictEqual(cfg.research_enabled.rev, 3);
  assert.strictEqual(cfg.loadcheck_llm, null, 'missing key -> null');
  assert.strictEqual(cfg.learning_mode, null, 'missing learning mode -> null');
  assert.ok(!('llm_budget_eur' in cfg), 'non-trigger keys are not exposed');
});

test('api_getSettings returns the learning progress (x/24) from the Sessions tab; empty tab -> zero counts', () => {
  const h = harness(CFG);
  assert.deepStrictEqual(h.getSettings().data.learning, { required: 24, finished: 0, eligible: 0, largestScope: 0, scopes: 0, reasons: {} });
  const summary = JSON.stringify({ learning: { verified: true, baselineEstimatedMinutes: 60, planStructure: 'A' }, context: { provided: true } });
  const header = headerOf('Sessions');
  const row = { Session_ID: 'S1', Date: '2026-03-01', Week_Start: '2026-02-27', Session_Type: 'Pull', Gym_ID: 'G', Time_Budget_Min: '60', Status: 'finished', Session_Min: '66', Summary_Json: summary };
  h.sheets.Sessions.data.push(header.map((c) => /** @type {any} */ (row)[c] === undefined ? '' : /** @type {any} */ (row)[c]));
  const learning = h.getSettings().data.learning;
  assert.deepStrictEqual([learning.finished, learning.eligible, learning.largestScope], [1, 1, 1]);
});

test('api_saveConfig: existing key updated in place (row count unchanged, Rev+1), ChangeLog row keeps the old row (Before_Json) and carries CHG_<opId>, one lock, version bumped', () => {
  const h = harness(CFG);
  const env = h.save('op-abcdef12', 'research_enabled', true, 3);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.deepStrictEqual([env.data.value, env.data.rev, env.data.duplicate], ['TRUE', 4, false]);
  assert.strictEqual(h.rows('Config').length, 2, 'upsert in place, no new row');
  const r = h.rows('Config').find((/** @type {any} */ x) => x.Key === 'research_enabled');
  assert.deepStrictEqual([r.Value, r.Rev, r.Type], ['TRUE', '4', 'bool']);
  assert.strictEqual(h.rows('ChangeLog').length, 1);
  const ch = h.rows('ChangeLog')[0];
  assert.deepStrictEqual([ch.Change_ID, ch.Entity, ch.Source, ch.Action, ch.Entity_ID], ['CHG_op-abcdef12', 'config', 'user', 'update', 'research_enabled']);
  assert.ok(JSON.parse(ch.Before_Json).Value === 'FALSE' && JSON.parse(ch.After_Json).Value === 'TRUE', 'old row kept in Before_Json');
  assert.strictEqual(h.state.locks, 1); assert.strictEqual(h.state.bumps, 1);
});

test('api_saveConfig: new key -> appended row Rev 1, Action create, baseRev must be 0', () => {
  const h = harness(CFG);
  const env = h.save('op-12345678', 'loadcheck_llm', 'TRUE', 0);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(h.rows('Config').length, 3);
  const r = h.rows('Config').find((/** @type {any} */ x) => x.Key === 'loadcheck_llm');
  assert.deepStrictEqual([r.Value, r.Rev, r.Action === undefined ? r.Type : ''], ['TRUE', '1', 'bool']);
  assert.strictEqual(h.rows('ChangeLog')[0].Action, 'create');
  assert.strictEqual(h.save('op-87654321', 'loadcheck_llm', true, 5).err.code, 'STALE_REV', 'a missing row is Rev 0');
});

test('api_saveConfig: stale baseRev -> STALE_REV conflict message, nothing written; unknown key / bad opId -> VALIDATION; date-like number -> VALIDATION (date-coercion guard); busy lock -> LOCK_BUSY retryable', () => {
  const h = harness(CFG);
  const stale = h.save('op-aaaaaaaa', 'research_enabled', true, 2);
  assert.deepStrictEqual([stale.ok, stale.err.code], [false, 'STALE_REV']);
  assert.ok(/geändert/.test(stale.err.msg), 'conflict message is German');
  assert.deepStrictEqual([h.rows('Config').length, h.rows('ChangeLog').length], [2, 0], 'nothing written on conflict');
  assert.strictEqual(h.save('op-bbbbbbbb', 'llm_budget_eur', '5', 1).err.code, 'VALIDATION', 'non-trigger key refused');
  assert.strictEqual(h.save('-kurzkurz', 'research_enabled', true, 3).err.code, 'VALIDATION', 'opId leading dash (ApiCore.idOk)');
  const dateLike = h.save('op-cccccccc', 'research_day', '1.2', 0);
  assert.strictEqual(dateLike.err.code, 'VALIDATION', 'date-like string refused (would become a date serial in the de locale)');
  const dateObj = h.run('api_saveConfig("op-dddddddd","research_day",new Date("2026-01-31T23:00:00Z"),0)');
  assert.strictEqual(dateObj.err.code, 'VALIDATION', 'Date object refused');
  assert.deepStrictEqual([h.rows('Config').length, h.rows('ChangeLog').length], [2, 0]);
  h.state.busy = true;
  const busy = h.save('op-eeeeeeee', 'research_enabled', true, 3);
  assert.deepStrictEqual([busy.ok, busy.err.code, busy.retryable], [false, 'LOCK_BUSY', true]);
});

test('api_saveConfig is idempotent by opId: a repeat with the same opId (even with a stale baseRev now) re-applies the stored after-row, acks duplicate, writes no second ChangeLog row', () => {
  const h = harness(CFG);
  assert.strictEqual(h.save('op-f1f1f1f1', 'research_enabled', true, 3).ok, true);
  const again = h.save('op-f1f1f1f1', 'research_enabled', true, 3); // baseRev 3 is stale now (row is Rev 4), but the opId marks a replay
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(again.data.duplicate, true);
  assert.deepStrictEqual([again.data.value, again.data.rev], ['TRUE', 4], 'same after-state, Rev not bumped twice');
  assert.strictEqual(h.rows('ChangeLog').length, 1, 'no second ChangeLog row');
  const r = h.rows('Config').find((/** @type {any} */ x) => x.Key === 'research_enabled');
  assert.deepStrictEqual([r.Value, r.Rev], ['TRUE', '4']);
  // a DIFFERENT opId with the stale baseRev is a real conflict
  assert.strictEqual(h.save('op-22222222', 'research_enabled', false, 3).err.code, 'STALE_REV');
});

test('plan_check_scopes round trip through the endpoint: json list normalised, stored as one cell, readable again via api_getSettings', () => {
  const h = harness(CFG);
  const env = h.save('op-scopes01', 'plan_check_scopes', '["sense","consistency"]', 0);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.value, '["consistency","sense"]');
  const got = h.getSettings().data.config.plan_check_scopes;
  assert.strictEqual(got.value, '["consistency","sense"]'); assert.strictEqual(got.rev, 1);
  assert.strictEqual(h.save('op-scopes02', 'plan_check_scopes', '["hacking"]', 1).err.code, 'VALIDATION');
});

test('Api_settings.gs: every cell write is guarded — rewrite via ApiCore.safeText(ApiJobs_cell_(...)), appends via ApiJobs_appendRow_; only ApiSet_ helpers + the two public endpoints (shared global scope)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server', 'Api_settings.gs'), 'utf8');
  assert.ok(src.includes('ApiCore.safeText(ApiJobs_cell_('), 'Config rewrite must go through ApiCore.safeText');
  assert.ok((src.match(/^function (?!ApiSet_|api_getSettings|api_saveConfig)/gm) || []).length === 0, 'only ApiSet_ helpers + api_getSettings/api_saveConfig');
  const pub = src.slice(src.indexOf('function api_saveConfig'));
  assert.ok(/Api_guardCall_\(function/.test(pub) && /VALIDATION/.test(pub), 'public endpoint is guarded and validates input');
});

test('P3-2 ApiSet_seedDefaults_: appends ONLY missing default rows, never overwrites, idempotent', () => {
  const h = harness([{ Key: 'nl_budget_ms', Value: '30000', Type: 'int', Description: 'x', Updated_At: '', Rev: '2' }]);
  const before = h.rows('Config').length;
  const r1 = h.run('ApiSet_seedDefaults_(Api_ss_())');
  const expected = h.run('API_SET_DEFAULT_CONFIG.length') - 1; // derived from the table, not hard-coded (stale-count pitfall)
  assert.ok(expected >= 17, 'default table shrank unexpectedly');
  assert.strictEqual(r1.seeded.length, expected, 'every table row except the existing key');
  assert.strictEqual(r1.existing.join(','), 'nl_budget_ms', 'the existing key is reported, not touched');
  const kept = h.rows('Config').find((/** @type {any} */ r) => r.Key === 'nl_budget_ms');
  assert.strictEqual(kept.Value, '30000', 'an existing user value is never overwritten');
  assert.strictEqual(h.rows('Config').length, before + expected, 'appended after the existing rows');
  assert.ok(h.state.bumps >= 1, 'dataVersion bumped so clients refetch bootstrap');
  const r2 = h.run('ApiSet_seedDefaults_(Api_ss_())');
  assert.strictEqual(r2.seeded.length, 0, 'second run: nothing to do (idempotent)');
  assert.strictEqual(h.rows('Config').length, before + expected);
  const seeded = h.rows('Config').find((/** @type {any} */ r) => r.Key === 'ops_retention_days');
  assert.ok(seeded, 'ops_retention_days row exists after seeding'); assert.strictEqual(String(seeded.Value), '60'); assert.strictEqual(Number(seeded.Rev), 0);
  assert.strictEqual(String(h.rows('Config').find((/** @type {any} */ r) => r.Key === 'learning_mode').Value), 'shadow', 'D212: a missing learning_mode is seeded as shadow, never active');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('api_settings tests passed');
