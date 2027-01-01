// @ts-check
'use strict';
/**
 * Parameter editors adapter (Api_params.gs): the REAL Api.gs / Api_config.gs / Api_jobs.gs / Api_settings.gs / Api_params.gs run in a vm against
 * in-memory sheets. Covers the write doctrine: ChangeLog row BEFORE the upsert, baseRev conflicts, opId replay, principle versioning, bootstrap
 * cache bump. NOT proven: real Sheets semantics / lock contention. Usage: node tests/api_params_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');
const SettingsCore = require('../server/settings_core.js');
const ParamCore = require('../server/param_core.js');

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

/** @param {Record<string, any[]>} seedRows @returns {any} */
function harness(seedRows) {
  /** @type {Record<string, any>} */ const sheets = {};
  ['Config', 'ChangeLog', 'RuleParams', 'Principles'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  Object.keys(seedRows || {}).forEach((tab) => seedRows[tab].forEach((r) => sheets[tab].data.push(headerOf(tab).map((/** @type {string} */ h) => (r[h] === undefined ? '' : r[h])))));
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null };
  const state = { bumps: 0, busy: false, log: /** @type {string[]} */ ([]) };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, ApiCore, SettingsCore, ParamCore, LearningCore: require('../server/learning_core.js'), SCHEMA_V: 1, BUILD_ID: 'b',
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'me@x' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !state.busy, releaseLock() {} }) },
    Rules: { tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any[]} */ r) => Object.fromEntries(t.header.map((/** @type {string} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_config.gs', 'Api_jobs.gs', 'Api_settings.gs', 'Api_params.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, { Api_ss_: () => ss, Api_log_() {}, Api_bumpVersion_: () => { state.bumps++; } });
  /** @param {string} fn @param {any[]} args @returns {any} */
  const call = (fn, args) => vm.runInContext(fn + '.apply(null, ' + JSON.stringify(args) + ')', c);
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(headerOf(tab).map((h, i) => [h, r[i]])));
  return { call, rows, state, sheets };
}

const CFG = [{ Key: 'nl_budget_ms', Value: '6000', Type: 'int', Description: 'd', Updated_At: '', Rev: '2' }, { Key: 'research_enabled', Value: 'FALSE', Type: 'bool', Description: '', Updated_At: '', Rev: '1' }];

test('listConfig: every sheet key plus unseeded known keys, with bounds and the advanced flag', () => {
  const h = harness({ Config: CFG });
  const env = h.call('api_listConfig', []);
  assert.strictEqual(env.ok, true);
  const by = (/** @type {string} */ k) => env.data.items.find((/** @type {any} */ e) => e.key === k);
  assert.strictEqual(by('nl_budget_ms').rev, 2); assert.strictEqual(by('nl_budget_ms').advanced, true); assert.strictEqual(by('nl_budget_ms').max, 30000);
  assert.strictEqual(by('research_enabled').advanced, false);
  assert.strictEqual(by('usd_eur').inSheet, false);
});

test('saveConfigEntry: non-trigger key is writable; value clamped; ChangeLog row written BEFORE the Config row; cache bumped', () => {
  const h = harness({ Config: CFG });
  const env = h.call('api_saveConfigEntry', ['OP_a1', 'nl_budget_ms', '99999', 2]);
  assert.strictEqual(env.ok, true); assert.strictEqual(env.data.value, '30000'); assert.strictEqual(env.data.clamped, true); assert.strictEqual(env.data.rev, 3);
  assert.strictEqual(h.rows('Config')[0].Value, '30000');
  const cl = h.rows('ChangeLog'); assert.strictEqual(cl.length, 1); assert.strictEqual(cl[0].Entity, 'config'); assert.strictEqual(cl[0].Change_ID, 'CHG_OP_a1');
  assert.strictEqual(JSON.parse(cl[0].Before_Json).Value, '6000'); assert.strictEqual(JSON.parse(cl[0].After_Json).Value, '30000');
  assert.ok(h.state.bumps >= 1);
});

test('saveConfigEntry: stale baseRev, bad type and bad opId write nothing', () => {
  const h = harness({ Config: CFG });
  const st = h.call('api_saveConfigEntry', ['OP_a2', 'nl_budget_ms', '5000', 1]);
  assert.strictEqual(st.ok, false); assert.strictEqual(st.err.code, 'STALE_REV');
  assert.strictEqual(h.call('api_saveConfigEntry', ['OP_a3', 'nl_budget_ms', 'abc', 2]).ok, false);
  assert.strictEqual(h.call('api_saveConfigEntry', ['', 'nl_budget_ms', '5000', 2]).ok, false);
  assert.strictEqual(h.rows('ChangeLog').length, 0); assert.strictEqual(h.rows('Config')[0].Value, '6000'); assert.strictEqual(h.state.bumps, 0);
});

test('saveConfigEntry: new free key is appended with its Type; date-like numeric values never reach the sheet', () => {
  const h = harness({ Config: CFG });
  assert.strictEqual(h.call('api_saveConfigEntry', ['OP_b1', 'my_new_cap', '1.2', 0, 'int']).ok, false);
  const ok = h.call('api_saveConfigEntry', ['OP_b2', 'my_new_cap', '12', 0, 'int']);
  assert.strictEqual(ok.ok, true);
  const r = h.rows('Config').find((/** @type {any} */ x) => x.Key === 'my_new_cap');
  assert.ok(r && r.Value === '12' && r.Type === 'int' && String(r.Rev) === '1');
});

test('saveConfigEntry: same opId twice = idempotent (second call duplicate, one ChangeLog row, same value)', () => {
  const h = harness({ Config: CFG });
  h.call('api_saveConfigEntry', ['OP_c1', 'nl_budget_ms', '7000', 2]);
  const again = h.call('api_saveConfigEntry', ['OP_c1', 'nl_budget_ms', '7000', 2]);
  assert.strictEqual(again.ok, true); assert.strictEqual(again.data.duplicate, true);
  assert.strictEqual(h.rows('ChangeLog').length, 1); assert.strictEqual(h.rows('Config')[0].Value, '7000'); assert.strictEqual(String(h.rows('Config')[0].Rev), '3');
});

test('saveConfigEntry: lock busy -> LOCK_BUSY retryable, nothing written', () => {
  const h = harness({ Config: CFG }); h.state.busy = true;
  const env = h.call('api_saveConfigEntry', ['OP_d1', 'nl_budget_ms', '7000', 2]);
  assert.strictEqual(env.ok, false); assert.strictEqual(env.err.code, 'LOCK_BUSY');
  assert.strictEqual(h.rows('ChangeLog').length, 0);
});

const RP = [{ Param_ID: 'corridor.target.min', Scope: 'global', Value: '10', Unit: 'sets', Principle_ID: 'P1', Valid_From: '2026-01-01', Status: 'active', Rev: '2' }];
const PR = [
  { Principle_ID: 'P1', Version: '1', Title: 'Alt', Text_DE: 'alt', Evidence_Refs: '', Valid_From: '2026-01-01', Status: 'superseded', Drive_File_ID: '', Rev: '2' },
  { Principle_ID: 'P1', Version: '2', Title: 'Titel', Text_DE: 'Text', Evidence_Refs: '', Valid_From: '2026-06-01', Status: 'current', Drive_File_ID: '', Rev: '1' }
];

test('saveRuleParam: update in place (Rev+1) and add; list returns rev and principle ids; Entity rule_param', () => {
  const h = harness({ RuleParams: RP, Principles: PR });
  const up = h.call('api_saveRuleParam', ['OP_e1', { paramId: 'corridor.target.min', scope: 'global', value: '12', unit: 'sets', principleId: 'P1' }, 2]);
  assert.strictEqual(up.ok, true); assert.strictEqual(up.data.rev, 3);
  assert.strictEqual(h.rows('RuleParams')[0].Value, 12);
  const add = h.call('api_saveRuleParam', ['OP_e2', { create: true, paramId: 'time.cap.weekday', scope: 'global', value: '45', unit: 'min', principleId: 'P1' }, 0]);
  assert.strictEqual(add.ok, true); assert.strictEqual(h.rows('RuleParams').length, 2);
  assert.strictEqual(h.rows('ChangeLog')[1].Action, 'create'); assert.strictEqual(h.rows('ChangeLog')[0].Entity, 'rule_param');
  const list = h.call('api_listRuleParams', []);
  assert.strictEqual(list.data.items.length, 2); assert.strictEqual(list.data.items[0].rev, 3); assert.strictEqual(JSON.stringify(list.data.principleIds), '["P1"]');
  assert.ok(list.data.knownParams && list.data.knownParams['time.util.min_ratio']);
  assert.ok(Array.isArray(list.data.missingParams) && list.data.missingParams.some((/** @type {any} */ m) => m.paramId === 'time.util.min_ratio'));
});

test('saveRuleParam: stale rev, date-like value and duplicate create are refused without writes', () => {
  const h = harness({ RuleParams: RP });
  assert.strictEqual(h.call('api_saveRuleParam', ['OP_f1', { paramId: 'corridor.target.min', scope: 'global', value: '12', unit: 'sets', principleId: 'P1' }, 1]).err.code, 'STALE_REV');
  assert.strictEqual(h.call('api_saveRuleParam', ['OP_f2', { paramId: 'corridor.target.min', scope: 'global', value: '31.12.2026', unit: 'sets', principleId: 'P1' }, 2]).ok, false);
  assert.strictEqual(h.call('api_saveRuleParam', ['OP_f3', { create: true, paramId: 'corridor.target.min', scope: 'global', value: '3', unit: 'sets', principleId: 'P1' }, 0]).ok, false);
  assert.strictEqual(h.rows('ChangeLog').length, 0); assert.strictEqual(h.rows('RuleParams')[0].Value, '10');
});

test('savePrinciple: edit appends Version 3 (current) and supersedes version 2; history stays; one ChangeLog row with before/after', () => {
  const h = harness({ Principles: PR });
  const env = h.call('api_savePrinciple', ['OP_g1', { principleId: 'P1', title: 'Neu', text: 'Neuer Text', evidenceRefs: ['Q1'] }, 1]);
  assert.strictEqual(env.ok, true); assert.strictEqual(env.data.version, 3);
  const rows = h.rows('Principles');
  assert.strictEqual(rows.length, 3);
  assert.strictEqual(JSON.stringify(rows.map((/** @type {any} */ r) => [String(r.Version), r.Status])), JSON.stringify([['1', 'superseded'], ['2', 'superseded'], ['3', 'current']]));
  assert.strictEqual(String(rows[1].Rev), '2'); assert.strictEqual(rows[2].Evidence_Refs, '["Q1"]'); assert.strictEqual(rows[2].Title, 'Neu');
  const cl = h.rows('ChangeLog'); assert.strictEqual(cl.length, 1); assert.strictEqual(cl[0].Entity, 'principle'); assert.strictEqual(cl[0].Entity_ID, 'P1@3');
  assert.strictEqual(JSON.parse(cl[0].Before_Json).Version, '2'); assert.strictEqual(JSON.parse(cl[0].After_Json).newRow.Version, 3);
});

test('savePrinciple: replay of the same opId changes nothing (no fourth version); a second edit on the stale rev is a conflict', () => {
  const h = harness({ Principles: PR });
  const p = { principleId: 'P1', title: 'Neu', text: 'Neuer Text' };
  h.call('api_savePrinciple', ['OP_h1', p, 1]);
  const again = h.call('api_savePrinciple', ['OP_h1', p, 1]);
  assert.strictEqual(again.ok, true); assert.strictEqual(again.data.duplicate, true); assert.strictEqual(h.rows('Principles').length, 3);
  const stale = h.call('api_savePrinciple', ['OP_h2', { ...p, text: 'andere' }, 1]);
  assert.strictEqual(stale.ok, false); assert.strictEqual(stale.err.code, 'STALE_REV'); assert.strictEqual(h.rows('Principles').length, 3);
});

test('savePrinciple: crash after the ChangeLog row (rows missing) is repaired by the replay', () => {
  const h = harness({ Principles: PR });
  const p = { principleId: 'P1', title: 'Neu', text: 'Neuer Text' };
  h.call('api_savePrinciple', ['OP_i1', p, 1]);
  // simulate the crash: drop the two Principles writes but keep the ChangeLog row
  h.sheets.Principles.data.length = 3; h.sheets.Principles.data[2] = headerOf('Principles').map((/** @type {string} */ k) => /** @type {any} */ (PR[1])[k] === undefined ? "" : /** @type {any} */ (PR[1])[k]);
  const rep = h.call('api_savePrinciple', ['OP_i1', p, 1]);
  assert.strictEqual(rep.ok, true);
  assert.strictEqual(JSON.stringify(h.rows('Principles').map((/** @type {any} */ r) => [String(r.Version), r.Status])), JSON.stringify([['1', 'superseded'], ['2', 'superseded'], ['3', 'current']]));
  assert.strictEqual(h.rows('ChangeLog').length, 1);
});

test('savePrinciple create: new id gets Version 1 current; listPrinciples returns numeric versions with rev', () => {
  const h = harness({ Principles: PR });
  assert.strictEqual(h.call('api_savePrinciple', ['OP_j1', { create: true, principleId: 'P7', title: 'Neu7', text: 'Text 7' }, 0]).ok, true);
  const list = h.call('api_listPrinciples', []);
  const p7 = list.data.items.find((/** @type {any} */ r) => r.Principle_ID === 'P7');
  assert.ok(p7 && p7.Version === 1 && p7.Status === 'current' && p7.rev === 1);
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('api_params_test: all passed');
