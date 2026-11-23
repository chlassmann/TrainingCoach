// @ts-check
'use strict';
/**
 * E-9 shared devices (D137/D138/D142): Apps Script adapter round trip for Api_devices.gs — the REAL Api.gs / Api_jobs.gs /
 * Api_devices.gs run in a vm against in-memory sheets (headers from schema/tabs.json). Stubbed: SpreadsheetApp/LockService/
 * CacheService/PropertiesService, Rules.tableObjects, Api_log_. NOT proven here: real Sheets semantics, real lock contention.
 * -> docs/webapp/handoff/E-9-user-checks.md. Usage: node tests/api_devices_test.js
 */
const assert = require('assert');

const fs = require('fs');

const path = require('path');

const vm = require('vm');

const ApiCore = require('../server/api_core.js');

const DevicesCore = require('../server/devices_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
/** @param {string} tab @returns {string[]} */
const headerOf = (tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet: just what Api.gs / Api_jobs.gs / Api_devices.gs call. @param {string[]} header */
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

const GYMS = [
  { Gym_ID: 'GYM_gym100', Name: 'Fitness First Limburg', Equipment_Class: 'full', Active: 'TRUE', Rev: '1' },
  { Gym_ID: 'GYM_elz', Name: 'Sportpark Elz', Equipment_Class: 'full', Active: 'TRUE', Rev: '2' },
];
const CATALOG = [
  { Equipment_ID: 'EQ_gym80_sygnum_3001', Manufacturer: 'gym80', Model: '3001 Beinstrecker', Equipment_Type: 'machine', Active: 'TRUE', Rev: '1' },
  { Equipment_ID: 'EQ_gym80_sygnum_3002', Manufacturer: 'gym80', Model: '3002 Beinbeuger', Equipment_Type: 'machine', Active: 'TRUE', Rev: '1' },
];
const LINKS = [
  { Gym_Item_ID: 'GI_ff_butterfly', Gym_ID: 'GYM_gym100', Equipment_ID: '', Generic_Name: 'Butterfly', Present: 'yes', Notes: 'Technogym', Source: 'user', Updated_At: '2026-11-09', Load_Share: 'own', Rev: '1' },
];

/** @param {any[]=} links @param {any[]=} changelog @returns {any} */
function harness(links, changelog) {
  /** @type {Record<string, any>} */ const sheets = {};
  ['Gyms', 'EquipmentCatalog', 'GymEquipment', 'ChangeLog'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  const seed = (/** @type {string} */ tab, /** @type {any[]} */ rows) => rows.forEach((r) => sheets[tab].data.push(headerOf(tab).map((h) => (r[h] === undefined ? '' : r[h]))));
  seed('Gyms', GYMS); seed('EquipmentCatalog', CATALOG); seed('GymEquipment', links || LINKS); seed('ChangeLog', changelog || []);
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null };
  const state = { bumps: 0, locks: 0, busy: false };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, ApiCore, DevicesCore, SCHEMA_V: 1, BUILD_ID: 'b',
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'me@x' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => { state.bumps++; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (state.busy) return false; state.locks++; return true; }, releaseLock() {} }) },
    Rules: { tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any[]} */ r) => Object.fromEntries(t.header.map((/** @type {string} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_jobs.gs', 'Api_devices.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, { Api_ss_: () => ss, Api_log_() {}, Api_bumpVersion_: () => { state.bumps++; } });
  /** @param {string} code @returns {any} */
  const run = (code) => vm.runInContext(code, c);
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(headerOf(tab).map((h, i) => [h, r[i]])));
  /** @param {string} g @param {string} e @param {string} p */
  const link = (g, e, p) => run('api_linkDevice(' + JSON.stringify(g) + ',' + JSON.stringify(e) + ',' + JSON.stringify(p) + ')');
  /** @param {string} g @param {string} e @param {string} s */
  const share = (g, e, s) => run('api_setLoadShare(' + JSON.stringify(g) + ',' + JSON.stringify(e) + ',' + JSON.stringify(s) + ')');
  return { run, rows, state, sheets, link, share };
}

test('api_linkDevice creates a device link: derived Gym_Item_ID, Load_Share=own (never inferred), Present, Source=user, Rev 1, ChangeLog Entity=gym written first, one lock, version bumped', () => {
  const h = harness();
  const env = h.link('GYM_elz', 'EQ_gym80_sygnum_3001', 'yes');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.deepStrictEqual([env.data.action, env.data.duplicate, env.data.loadShare, env.data.rev], ['create', false, 'own', 1]);
  assert.strictEqual(env.data.gymItemId, 'GI_elz_eq_gym80_sygnum_3001');
  const links = h.rows('GymEquipment');
  assert.strictEqual(links.length, 2, 'one new row appended');
  const r = links.find((/** @type {any} */ x) => x.Gym_ID === 'GYM_elz');
  assert.deepStrictEqual([r.Equipment_ID, r.Present, r.Load_Share, r.Source, r.Rev], ['EQ_gym80_sygnum_3001', 'yes', 'own', 'user', '1']);
  assert.strictEqual(r.Generic_Name, '', 'device link: no generic name');
  const ch = h.rows('ChangeLog');
  assert.strictEqual(ch.length, 1);
  assert.deepStrictEqual([ch[0].Change_ID, ch[0].Entity, ch[0].Action, ch[0].Entity_ID, ch[0].Source], ['CHG_link_GYM_elz_EQ_gym80_sygnum_3001_yes', 'gym', 'create', 'GYM_elz/EQ_gym80_sygnum_3001', 'user']);
  assert.ok(JSON.parse(ch[0].After_Json).Load_Share === 'own');
  assert.strictEqual(h.state.locks, 1); assert.strictEqual(h.state.bumps, 1);
});

test('api_linkDevice is idempotent by (Gym_ID, Equipment_ID): same call again -> duplicate, no new row, no second ChangeLog row', () => {
  const h = harness();
  h.link('GYM_elz', 'EQ_gym80_sygnum_3001', 'yes');
  const again = h.link('GYM_elz', 'EQ_gym80_sygnum_3001', 'yes');
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.data.duplicate, true);
  assert.strictEqual(h.rows('GymEquipment').length, 2);
  assert.strictEqual(h.rows('ChangeLog').length, 1);
});

test('api_linkDevice with a different Present updates in place: row count unchanged, Rev+1, Load_Share preserved, ChangeLog Action=update with Before/After', () => {
  const h = harness();
  h.link('GYM_elz', 'EQ_gym80_sygnum_3001', 'yes');
  h.share('GYM_elz', 'EQ_gym80_sygnum_3001', 'shared');
  const env = h.link('GYM_elz', 'EQ_gym80_sygnum_3001', 'no');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.deepStrictEqual([env.data.action, env.data.duplicate, env.data.rev], ['update', false, 3], 'Rev 1 -> shared bump -> 2, present update -> 3');
  assert.strictEqual(h.rows('GymEquipment').length, 2, 'rewritten in place');
  const r = h.rows('GymEquipment').find((/** @type {any} */ x) => x.Gym_ID === 'GYM_elz');
  assert.deepStrictEqual([r.Present, r.Load_Share, r.Rev], ['no', 'shared', '3'], 'Load_Share survives a Present update');
  const ch = h.rows('ChangeLog').filter((/** @type {any} */ x) => x.Change_ID === 'CHG_link_GYM_elz_EQ_gym80_sygnum_3001_no');
  assert.strictEqual(ch.length, 1);
  assert.strictEqual(ch[0].Action, 'update');
  assert.strictEqual(JSON.parse(ch[0].Before_Json).Present, 'yes');
  assert.strictEqual(JSON.parse(ch[0].After_Json).Present, 'no');
  assert.strictEqual(JSON.parse(ch[0].After_Json).Load_Share, 'shared', 'Load_Share preserved in the after-state');
});

test('api_linkDevice validation: unknown gym / unknown equipment / bad present / formula-char id -> VALIDATION, nothing written', () => {
  const h = harness();
  assert.strictEqual(h.link('GYM_xxx', 'EQ_gym80_sygnum_3001', 'yes').err.code, 'VALIDATION');
  assert.strictEqual(h.link('GYM_elz', 'EQ_unknown', 'yes').err.code, 'VALIDATION');
  assert.strictEqual(h.link('GYM_elz', 'EQ_gym80_sygnum_3001', 'vielleicht').err.code, 'VALIDATION');
  assert.strictEqual(h.link('GYM_elz', '-EQ_gym80_sygnum_3001', 'yes').err.code, 'VALIDATION', 'leading - refused (formula char, P21)');
  assert.strictEqual(h.link('', 'EQ_gym80_sygnum_3001', 'yes').err.code, 'VALIDATION');
  assert.deepStrictEqual([h.rows('GymEquipment').length, h.rows('ChangeLog').length], [1, 0]);
});

test('api_setLoadShare own->shared on a device link: Load_Share=shared, Rev+1, ChangeLog, duplicate on repeat', () => {
  const h = harness();
  h.link('GYM_elz', 'EQ_gym80_sygnum_3001', 'yes');
  const env = h.share('GYM_elz', 'EQ_gym80_sygnum_3001', 'shared');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.deepStrictEqual([env.data.duplicate, env.data.loadShare, env.data.rev], [false, 'shared', 2]);
  const r = h.rows('GymEquipment').find((/** @type {any} */ x) => x.Gym_ID === 'GYM_elz');
  assert.deepStrictEqual([r.Load_Share, r.Rev], ['shared', '2']);
  const ch = h.rows('ChangeLog');
  assert.strictEqual(ch.length, 2);
  assert.deepStrictEqual([ch[1].Change_ID, ch[1].Entity, ch[1].Action], ['CHG_share_GYM_elz_EQ_gym80_sygnum_3001_shared', 'gym', 'update']);
  const again = h.share('GYM_elz', 'EQ_gym80_sygnum_3001', 'shared');
  assert.strictEqual(again.data.duplicate, true);
  assert.strictEqual(h.rows('GymEquipment').length, 2);
  assert.strictEqual(h.rows('ChangeLog').length, 2);
  const back = h.share('GYM_elz', 'EQ_gym80_sygnum_3001', 'own');
  assert.strictEqual(back.ok, true, JSON.stringify(back));
  assert.strictEqual(h.rows('GymEquipment').find((/** @type {any} */ x) => x.Gym_ID === 'GYM_elz').Load_Share, 'own', 'user can switch back to own (D142)');
});

test('api_setLoadShare rejects shared for generic items (no Equipment_ID) and never infers; unknown pair / bad share -> VALIDATION', () => {
  const h = harness();
  const generic = h.share('GYM_gym100', '', 'shared');
  assert.strictEqual(generic.err.code, 'VALIDATION', 'empty Equipment_ID = generic item, rejected');
  assert.ok(/Equipment_ID/.test(generic.err.msg), 'German message names the reason');
  assert.strictEqual(h.share('GYM_gym100', 'GI_ff_butterfly', 'shared').err.code, 'VALIDATION', 'Gym_Item_ID is not an Equipment_ID');
  assert.strictEqual(h.share('GYM_elz', 'EQ_gym80_sygnum_3001', 'shared').err.code, 'VALIDATION', 'no link row yet for this pair');
  assert.strictEqual(h.share('GYM_gym100', 'EQ_gym80_sygnum_3001', 'gemeinsam').err.code, 'VALIDATION');
  assert.strictEqual(h.rows('ChangeLog').length, 0, 'nothing written');
  const r = h.rows('GymEquipment')[0];
  assert.strictEqual(r.Load_Share, 'own', 'generic row untouched');
});

test('crash replay: a ChangeLog row with the deterministic Change_ID exists -> the stored After_Json is re-applied, no second ChangeLog row', () => {
  const after = { Gym_Item_ID: 'GI_elz_eq_gym80_sygnum_3001', Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_gym80_sygnum_3001', Generic_Name: '', Present: 'yes', Notes: '', Source: 'user', Updated_At: '2026-11-24T10:00:00.000Z', Load_Share: 'shared', Rev: 2 };
  const chg = [{ Change_ID: 'CHG_share_GYM_elz_EQ_gym80_sygnum_3001_shared', Ts: '2026-11-24T10:00:00.000Z', Entity: 'gym', Entity_ID: 'GYM_elz/EQ_gym80_sygnum_3001', Action: 'update', Before_Json: '', After_Json: JSON.stringify(after), Source: 'user', Proposal_ID: '', Reason: 'Lasten teilen bestätigt' }];
  const h = harness(LINKS, chg); // GymEquipment still has only the generic row: the crashed first attempt never wrote it
  const env = h.share('GYM_elz', 'EQ_gym80_sygnum_3001', 'shared');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.duplicate, true);
  assert.strictEqual(h.rows('ChangeLog').length, 1, 'no second ChangeLog row');
  const r = h.rows('GymEquipment').find((/** @type {any} */ x) => x.Gym_ID === 'GYM_elz');
  assert.deepStrictEqual([r.Load_Share, r.Rev], ['shared', '2'], 'after-state re-applied (upsert by Gym_Item_ID)');
});

test('busy lock -> LOCK_BUSY retryable, nothing written', () => {
  const h = harness();
  h.state.busy = true;
  const env = h.link('GYM_elz', 'EQ_gym80_sygnum_3001', 'yes');
  assert.deepStrictEqual([env.ok, env.err.code, env.retryable], [false, 'LOCK_BUSY', true]);
  assert.deepStrictEqual([h.rows('GymEquipment').length, h.rows('ChangeLog').length], [1, 0]);
});

test('DevicesCore pure validators: gymItemId slug, idOk refuses formula chars, validateLoadShare needs an existing link with Equipment_ID', () => {
  assert.strictEqual(DevicesCore.gymItemId('GYM_gym100', 'EQ_gym80_sygnum_3001'), 'GI_gym100_eq_gym80_sygnum_3001');
  assert.strictEqual(DevicesCore.idOk('-EQ_x'), false);
  assert.strictEqual(DevicesCore.idOk('EQ_gym80_sygnum_3001'), true);
  const ctx = { knownGyms: ['GYM_gym100'], links: LINKS, nowIso: '2026-11-24T10:00:00.000Z' };
  assert.strictEqual(DevicesCore.validateLoadShare('GYM_gym100', '', 'shared', ctx).ok, false);
  assert.strictEqual(/** @type {{ok:boolean}} */ (DevicesCore.validateLoadShare('GYM_gym100', 'EQ_gym80_sygnum_3001', 'shared', ctx)).ok, false, 'no link row for the pair');
  const ctx2 = { knownGyms: ['GYM_gym100'], links: LINKS.concat([/** @type {any} */ ({ Gym_Item_ID: 'GI_gym100_eq_x', Gym_ID: 'GYM_gym100', Equipment_ID: 'EQ_gym80_sygnum_3001', Present: 'yes', Load_Share: 'own', Rev: '1' })]), nowIso: '2026-11-24T10:00:00.000Z' };
  const v = /** @type {{ok:boolean, row?:any}} */ (DevicesCore.validateLoadShare('GYM_gym100', 'EQ_gym80_sygnum_3001', 'shared', ctx2));
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.row.Load_Share, 'shared');
  assert.strictEqual(v.row.Rev, 2);
});

if (failed) { console.error(failed + ' test(s) failed'); process.exit(1); }
console.log('api_devices_test: ok');
