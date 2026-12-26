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
const LoadScaleCore = require('../server/load_scale_core.js');
const { applyLoadScale } = require('../rules/loadScale.js');

const { isoDateCell } = require('../rules/volumeAdapter.js');

const { lastLoad } = require('../rules/lastLoad.js');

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
/** @type {any[]} */
const CATALOG = [
  { Equipment_ID: 'EQ_gym80_sygnum_3001', Manufacturer: 'gym80', Model: '3001 Beinstrecker', Equipment_Type: 'machine', Active: 'TRUE', Rev: '1' },
  { Equipment_ID: 'EQ_gym80_sygnum_3002', Manufacturer: 'gym80', Model: '3002 Beinbeuger', Equipment_Type: 'machine', Active: 'TRUE', Rev: '1' },
];
/** @type {any[]} */
const LINKS = [
  { Gym_Item_ID: 'GI_ff_butterfly', Gym_ID: 'GYM_gym100', Equipment_ID: '', Generic_Name: 'Butterfly', Present: 'yes', Notes: 'Technogym', Source: 'user', Updated_At: '2026-11-09', Load_Share: 'own', Rev: '1' },
];
const CATALOG_FULL = CATALOG.concat([
  { Equipment_ID: 'EQ_technogym_chest_press', Manufacturer: 'Technogym', Product_Line: 'Pure Strength', Model: 'Chest Press', Equipment_Type: 'machine', Loading: 'selectorised', Primary_Muscles: 'chest (unverified)', Movement: 'chest press (unverified)', Muscles_Verified: 'FALSE', Active: 'TRUE', Rev: '1' },
  { Equipment_ID: 'EQ_matrix_vs_s01', Manufacturer: 'Matrix', Product_Line: 'Versa', Model: 'VS-S01 Leg Extension', Equipment_Type: 'machine', Loading: 'selectorised', Primary_Muscles: 'quads (unverified)', Movement: 'leg extension (unverified)', Muscles_Verified: 'FALSE', Active: 'TRUE', Rev: '1' },
  { Equipment_ID: 'EQ_gym80_retired', Manufacturer: 'gym80', Model: '0000 Altgerät', Equipment_Type: 'machine', Active: 'FALSE', Rev: '1' },
]);
const EXERCISES = [
  { Exercise_ID: 'EX_beinstrecker', Name_DE: 'Beinstrecker', Equipment_Type: 'machine', Gym_Bound: 'TRUE', Is_Anchor: 'TRUE', Rev: '1' },
  { Exercise_ID: 'EX_chest_press', Name_DE: 'Chest Press', Equipment_Type: 'machine', Gym_Bound: 'TRUE', Is_Anchor: '', Rev: '1' },
  { Exercise_ID: 'EX_db_press', Name_DE: 'KH Drücken', Equipment_Type: 'dumbbell', Gym_Bound: 'FALSE', Is_Anchor: '', Rev: '1' },
];
const SESSIONS = [
  { Session_ID: 'SES_a', Date: '2026-11-20', Gym_ID: 'GYM_gym100', Status: 'done' },
  { Session_ID: 'SES_b', Date: '2026-11-23', Gym_ID: 'GYM_elz', Status: 'done' },
];
const SETS = [
  { Set_ID: 'S1', Session_ID: 'SES_a', Granularity: 'set', Date: '2026-11-20', Exercise_ID: 'EX_beinstrecker', Set_No: '1', Role: 'work', Status: 'done', Weight_Kg: '60', Reps: '10', RIR: '2', New_Device: 'FALSE', Equipment_ID: 'EQ_gym80_sygnum_3001' },
  { Set_ID: 'S2', Session_ID: 'SES_b', Granularity: 'set', Date: '2026-11-23', Exercise_ID: 'EX_beinstrecker', Set_No: '1', Role: 'work', Status: 'done', Weight_Kg: '52.5', Reps: '12', RIR: '1', New_Device: 'FALSE', Equipment_ID: 'EQ_gym80_sygnum_3001' },
  { Set_ID: 'S3', Session_ID: 'SES_b', Granularity: 'set', Date: '2026-11-23', Exercise_ID: 'EX_beinstrecker', Set_No: '2', Role: 'work', Status: 'skipped', Weight_Kg: '', Reps: '', RIR: '', Equipment_ID: 'EQ_other' },
];

/** @param {any[]=} links @param {any[]=} changelog @param {{catalog?:any[], sets?:any[], sessions?:any[], exercises?:any[]}=} extra @returns {any} */
function harness(links, changelog, extra) {
  const ex = extra || {};
  /** @type {Record<string, any>} */ const sheets = {};
  ['Gyms', 'EquipmentCatalog', 'GymEquipment', 'ChangeLog', 'Exercises', 'Sets', 'Sessions', 'RuleParams'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  const seed = (/** @type {string} */ tab, /** @type {any[]} */ rows) => rows.forEach((r) => sheets[tab].data.push(headerOf(tab).map((h) => (r[h] === undefined ? '' : r[h]))));
  seed('Gyms', GYMS); seed('EquipmentCatalog', ex.catalog || CATALOG_FULL); seed('GymEquipment', links || LINKS); seed('ChangeLog', changelog || []);
  seed('RuleParams', [{ Param_ID: 'e1rm.max_reps_rir', Value: '12', Status: 'active' }]);
  seed('Exercises', ex.exercises || EXERCISES); seed('Sets', ex.sets || SETS); seed('Sessions', ex.sessions || SESSIONS);
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'Europe/Berlin' };
  const state = { bumps: 0, locks: 0, busy: false };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, ApiCore, DevicesCore, LoadScaleCore, SCHEMA_V: 1, BUILD_ID: 'b',
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'me@x' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => { state.bumps++; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (state.busy) return false; state.locks++; return true; }, releaseLock() {} }) },
    Utilities: { formatDate: (/** @type {any} */ d) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) },
    Rules: {
      tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any[]} */ r) => Object.fromEntries(t.header.map((/** @type {string} */ h, /** @type {number} */ i) => [h, r[i]]))),
      isoDateCell, lastLoad, applyLoadScale, e1rm: require('../rules/e1rm.js').e1rm
    }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_jobs.gs', 'Api_devices.gs', 'Api_loadscale.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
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

test('long catalog Equipment_IDs (gym80 Pure Kraft slugs up to 89 chars) pass eqIdOk and link end-to-end, single and batch', () => {
  const LONG_EQ = 'EQ_gym80_pure_kraft_plate_loaded_4023_pure_kraft_45_grad_beinpresse'; // 67 chars, > the 64-char idOk cap
  assert.strictEqual(LONG_EQ.length, 67);
  assert.strictEqual(DevicesCore.idOk(LONG_EQ), false, 'idOk cap is 64 — the reported "Equipment_ID ungültig" came from here');
  assert.strictEqual(DevicesCore.eqIdOk(LONG_EQ), true);
  assert.strictEqual(DevicesCore.eqIdOk('-EQ_x'), false, 'leading - still refused (formula char, P21)');
  assert.strictEqual(DevicesCore.eqIdOk('EQ_' + 'a'.repeat(125)), true, '128 chars: at the limit');
  assert.strictEqual(DevicesCore.eqIdOk('EQ_' + 'a'.repeat(126)), false, '129 chars: over the limit');
  const h = harness(undefined, undefined, { catalog: CATALOG_FULL.concat([{ Equipment_ID: LONG_EQ, Manufacturer: 'gym80', Product_Line: 'Pure Kraft (Plate Loaded)', Model: '4023 Pure Kraft 45 Grad Beinpresse', Equipment_Type: 'machine', Loading: 'plate-loaded', Active: 'TRUE', Rev: '1' }]) });
  const env = h.link('GYM_elz', LONG_EQ, 'yes');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.present, 'yes');
  const batch = h.run('api_linkDevices(' + JSON.stringify('GYM_gym100') + ',' + JSON.stringify([LONG_EQ, 'EQ_gym80_sygnum_3001']) + ')');
  assert.strictEqual(batch.err, null, JSON.stringify(batch));
  assert.strictEqual(batch.data.saved, 2);
  assert.strictEqual(batch.data.results.every((/** @type {any} */ r) => r.ok), true);
  assert.strictEqual(h.run('api_linkDevices(' + JSON.stringify('GYM_elz') + ',' + JSON.stringify([LONG_EQ + 'x'.repeat(100)]) + ')').err.code, 'VALIDATION', 'over-cap id still rejected');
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

// ---------- Wave 2 read path: pure helpers + read endpoints (gym device pages, picker, runner hint) ----------

test('DevicesCore read helpers: linkView defaults (legacy row without the new columns -> unknown/own), catalogView bool flags', () => {
  const lv = DevicesCore.linkView({ Gym_Item_ID: 'GI_x', Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_a', Present: 'vielleicht', Load_Share: '', Rev: '3' });
  assert.deepStrictEqual([lv.present, lv.loadShare, lv.rev, lv.equipmentId], ['unknown', 'own', 3, 'EQ_a']);
  const cv = DevicesCore.catalogView({ Equipment_ID: 'EQ_a', Manufacturer: 'gym80', Model: '3001 Beinstrecker', Muscles_Verified: 'FALSE', Active: 'TRUE' });
  assert.strictEqual(cv.musclesVerified, false); assert.strictEqual(cv.active, true); assert.strictEqual(cv.model, '3001 Beinstrecker');
});

test('DevicesCore.catalogFilter: active only, manufacturer chip, multi-token q over model+movement+muscles; manufacturersOf distinct+sorted', () => {
  const mans = DevicesCore.manufacturersOf(CATALOG_FULL);
  assert.deepStrictEqual(mans, ['gym80', 'Matrix', 'Technogym']);
  assert.strictEqual(DevicesCore.catalogFilter(CATALOG_FULL, '', '').length, 4, 'the retired row (Active=FALSE) is excluded');
  assert.deepStrictEqual(DevicesCore.catalogFilter(CATALOG_FULL, '', 'gym80').map((d) => d.equipmentId), ['EQ_gym80_sygnum_3001', 'EQ_gym80_sygnum_3002']);
  assert.deepStrictEqual(DevicesCore.catalogFilter(CATALOG_FULL, 'beinstrecker', '').map((d) => d.equipmentId), ['EQ_gym80_sygnum_3001'], 'q hits the model');
  assert.deepStrictEqual(DevicesCore.catalogFilter(CATALOG_FULL, 'leg extension', '').map((d) => d.equipmentId), ['EQ_matrix_vs_s01'], 'two tokens both in the movement');
  assert.deepStrictEqual(DevicesCore.catalogFilter(CATALOG_FULL, 'quads', 'matrix').map((d) => d.equipmentId), ['EQ_matrix_vs_s01'], 'q hits the muscles AND the manufacturer matches');
  assert.deepStrictEqual(DevicesCore.catalogFilter(CATALOG_FULL, 'quads', 'technogym'), [], 'muscles hit but other manufacturer');
});

test('DevicesCore.exerciseDevicesFromSets: newest row per exercise wins, skipped never wins, no Equipment_ID -> absent; deviceExercises prefers the anchor', () => {
  const m = DevicesCore.exerciseDevicesFromSets(SETS);
  assert.strictEqual(m['EX_beinstrecker'], 'EQ_gym80_sygnum_3001', 'S2 (newest) wins over S1; the skipped S3 with EQ_other never counts');
  assert.strictEqual(m['EX_db_press'], undefined);
  const de = DevicesCore.deviceExercises({ EX_beinstrecker: 'EQ_a', EX_chest_press: 'EQ_a', EX_db_press: 'EQ_b' }, { EX_beinstrecker: { Is_Anchor: 'TRUE' }, EX_chest_press: { Is_Anchor: '' } });
  assert.strictEqual(de['EQ_a'], 'EX_beinstrecker', 'anchor wins');
  assert.strictEqual(de['EQ_b'], 'EX_db_press');
});

test('DevicesCore.exerciseDevicesAtGym: unique present link whose catalogue Equipment_Type matches the exercise wins; ambiguous/absent -> empty (no guessing)', () => {
  const exMap = {
    EX_cable: { Equipment_Type: 'cable', Gym_Bound: true },
    EX_db: { Equipment_Type: 'dumbbell', Gym_Bound: false },
    EX_unknown_type: { Equipment_Type: '', Gym_Bound: true },
  };
  const catalog = [
    { equipmentId: 'EQ_cable1', equipmentType: 'cable' },
    { equipmentId: 'EQ_db1', equipmentType: 'dumbbell' },
    { equipmentId: 'EQ_cable2', equipmentType: 'cable' },
    { equipmentId: 'EQ_off', equipmentType: 'cable' },
  ];
  const links = [
    DevicesCore.linkView({ Gym_Item_ID: 'GI_1', Gym_ID: 'GYM_a', Equipment_ID: 'EQ_cable1', Present: 'yes', Load_Share: 'own' }),
    DevicesCore.linkView({ Gym_Item_ID: 'GI_2', Gym_ID: 'GYM_a', Equipment_ID: 'EQ_db1', Present: 'yes', Load_Share: 'shared' }),
    DevicesCore.linkView({ Gym_Item_ID: 'GI_3', Gym_ID: 'GYM_a', Equipment_ID: 'EQ_cable2', Present: 'no', Load_Share: 'own' }), // not present -> ignored
    DevicesCore.linkView({ Gym_Item_ID: 'GI_4', Gym_ID: 'GYM_b', Equipment_ID: 'EQ_cable1', Present: 'yes', Load_Share: 'shared' }), // other gym -> ignored here
  ];
  const m = DevicesCore.exerciseDevicesAtGym(exMap, links, catalog, 'GYM_a');
  assert.strictEqual(m['EX_cable'], 'EQ_cable1', 'exactly one present cable at GYM_a (EQ_cable2 is Present=no)');
  assert.strictEqual(m['EX_db'], 'EQ_db1', 'dumbbell link matches too (id is written, sharing stays always-shared in lastLoad)');
  assert.strictEqual(m['EX_unknown_type'], undefined, 'exercise without Equipment_Type never gets a device');
  assert.deepStrictEqual(DevicesCore.exerciseDevicesAtGym(exMap, links, catalog, 'GYM_c'), {}, 'gym without links -> empty map');
  // ambiguous: two present cables -> no guess
  const links2 = links.concat([DevicesCore.linkView({ Gym_Item_ID: 'GI_5', Gym_ID: 'GYM_a', Equipment_ID: 'EQ_cable2', Present: 'yes', Load_Share: 'own' })]);
  assert.strictEqual(DevicesCore.exerciseDevicesAtGym(exMap, links2, catalog, 'GYM_a')['EX_cable'], undefined, 'two present cables -> ambiguous -> no entry');
  // link to a catalogue row that is missing -> ignored
  const links3 = [DevicesCore.linkView({ Gym_Item_ID: 'GI_6', Gym_ID: 'GYM_a', Equipment_ID: 'EQ_missing', Present: 'yes', Load_Share: 'own' })];
  assert.strictEqual(DevicesCore.exerciseDevicesAtGym(exMap, links3, catalog, 'GYM_a')['EX_cable'], undefined, 'unknown catalogue entry -> no guess');
});

test('DevicesCore.linkedGyms + sharedLinkInfo: present=yes distinct gyms; sharedHere only when the current gym is shared; otherSharedGyms excludes own', () => {
  const links = [
    DevicesCore.linkView({ Gym_Item_ID: 'GI_a', Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_a', Present: 'yes', Load_Share: 'shared' }),
    DevicesCore.linkView({ Gym_Item_ID: 'GI_b', Gym_ID: 'GYM_gym100', Equipment_ID: 'EQ_a', Present: 'yes', Load_Share: 'shared' }),
    DevicesCore.linkView({ Gym_Item_ID: 'GI_c', Gym_ID: 'GYM_ff', Equipment_ID: 'EQ_a', Present: 'yes', Load_Share: 'own' }),
    DevicesCore.linkView({ Gym_Item_ID: 'GI_d', Gym_ID: 'GYM_ff2', Equipment_ID: 'EQ_a', Present: 'no', Load_Share: 'shared' }),
  ];
  assert.deepStrictEqual(DevicesCore.linkedGyms(links, 'EQ_a').sort(), ['GYM_elz', 'GYM_ff', 'GYM_gym100'], 'present=no does not count as linked');
  const info = DevicesCore.sharedLinkInfo(links, 'GYM_elz', 'EQ_a');
  assert.strictEqual(info.sharedHere, true);
  assert.deepStrictEqual(info.otherSharedGyms.sort(), ['GYM_ff2', 'GYM_gym100'], 'Load_Share=shared counts regardless of Present (same rule as lastLoad); the own GYM_ff row is not shared');
  assert.strictEqual(DevicesCore.sharedLinkInfo(links, 'GYM_ff', 'EQ_a').sharedHere, false, 'own link at the current gym -> not shared here');
});

test('api_listGymDevices: all gyms + link views (empty arg = all gyms), gymId filter, unknown gym / bad id -> VALIDATION, read-only (no ChangeLog, no lock)', () => {
  const h = harness(LINKS.concat([{ Gym_Item_ID: 'GI_elz_eq', Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_gym80_sygnum_3001', Present: 'yes', Source: 'user', Updated_At: '2026-11-24', Load_Share: '', Rev: '1' }]));
  const all = h.run('api_listGymDevices("")');
  assert.strictEqual(all.ok, true, JSON.stringify(all));
  assert.strictEqual(all.data.gyms.length, 2);
  assert.strictEqual(all.data.links.length, 2);
  const elz = all.data.links.find((/** @type {any} */ l) => l.gymId === 'GYM_elz');
  assert.deepStrictEqual([elz.equipmentId, elz.present, elz.loadShare], ['EQ_gym80_sygnum_3001', 'yes', 'own'], 'empty Load_Share cell reads as own (legacy row)');
  const one = h.run('api_listGymDevices("GYM_elz")');
  assert.strictEqual(one.ok, true); assert.strictEqual(one.data.links.length, 1); assert.strictEqual(one.data.links[0].gymId, 'GYM_elz');
  assert.strictEqual(h.run('api_listGymDevices("GYM_xxx")').err.code, 'VALIDATION');
  assert.strictEqual(h.run('api_listGymDevices("-GYM_elz")').err.code, 'VALIDATION', 'formula char refused (P21)');
  assert.deepStrictEqual([h.rows('ChangeLog').length, h.state.locks], [0, 0], 'pure read: nothing written, no lock');
});

test('api_catalogSearch: manufacturers + active devices, q and manufacturer filters, Muscles_Verified FALSE surfaced, validation', () => {
  const h = harness();
  const env = h.run('api_catalogSearch("", "")');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.deepStrictEqual(env.data.manufacturers, ['gym80', 'Matrix', 'Technogym']);
  assert.strictEqual(env.data.devices.length, 4, 'retired row excluded');
  const tg = env.data.devices.find((/** @type {any} */ d) => d.equipmentId === 'EQ_technogym_chest_press');
  assert.strictEqual(tg.musclesVerified, false, 'Muscles_Verified=FALSE reaches the client (the picker shows "(ungeprüft)")');
  const q = h.run('api_catalogSearch("leg extension", "matrix")');
  assert.deepStrictEqual(q.data.devices.map((/** @type {any} */ d) => d.equipmentId), ['EQ_matrix_vs_s01']);
  assert.strictEqual(h.run('api_catalogSearch("", "bogus!")').err.code, 'VALIDATION', 'manufacturer is whitelisted by pattern');
  assert.strictEqual(h.run('api_catalogSearch("=1+1", "")').err.code, 'VALIDATION', 'formula-leading q refused');
  assert.strictEqual(h.run('api_catalogSearch("' + 'x'.repeat(200) + '", "")').ok, true, 'long q is capped, not an error');
});

test('api_deviceContext: links + catalog + exerciseDevices from Sets history + deviceLast via the lastLoad device key (shared -> other gym row, crossGym) + deviceGymLoads for the confirmation', () => {
  const links = LINKS.concat([
    { Gym_Item_ID: 'GI_elz_eq', Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_gym80_sygnum_3001', Present: 'yes', Source: 'user', Updated_At: '2026-11-24', Load_Share: 'shared', Rev: '1' },
    { Gym_Item_ID: 'GI_gym100_eq', Gym_ID: 'GYM_gym100', Equipment_ID: 'EQ_gym80_sygnum_3001', Present: 'yes', Source: 'user', Updated_At: '2026-11-24', Load_Share: 'shared', Rev: '1' },
  ]);
  const h = harness(links);
  /** vm-realm data needs a JSON round trip before deepStrictEqual (prototype check) */
  const j = (/** @type {any} */ x) => JSON.parse(JSON.stringify(x));
  const env = j(h.run('api_deviceContext("GYM_gym100")'));
  assert.strictEqual(env.ok, true);
  assert.strictEqual(env.data.gymId, 'GYM_gym100');
  assert.strictEqual(env.data.links.length, 3);
  assert.strictEqual(env.data.catalog.length, 4, 'active catalogue views for the labels');
  assert.strictEqual(env.data.exerciseDevices['EX_beinstrecker'], 'EQ_gym80_sygnum_3001', 'from the newest Sets row with Equipment_ID');
  assert.strictEqual(env.data.deviceExercises['EQ_gym80_sygnum_3001'], 'EX_beinstrecker', 'anchor exercise is the key exercise');
  const dl = env.data.deviceLast['EX_beinstrecker'];
  assert.strictEqual(dl.equipmentId, 'EQ_gym80_sygnum_3001');
  assert.strictEqual(dl.found, true); assert.strictEqual(dl.crossGym, true, 'both links shared -> the Elz set is the last load at gym100');
  assert.deepStrictEqual(dl.rows.map((/** @type {any} */ r) => r.setId), ['S2']);
  assert.deepStrictEqual(dl.sharedGyms.slice().sort(), ['GYM_elz', 'GYM_gym100']);
  const gl = env.data.deviceGymLoads['EQ_gym80_sygnum_3001'];
  assert.strictEqual(gl.exerciseId, 'EX_beinstrecker');
  assert.deepStrictEqual(Object.keys(gl.perGym).sort(), ['GYM_elz', 'GYM_gym100'], 'per-gym last loads for the sanity check on the confirmation');
  assert.strictEqual(gl.perGym['GYM_elz'].rows[0].weightKg, 52.5);
  assert.strictEqual(gl.perGym['GYM_gym100'].rows[0].weightKg, 60);
  assert.strictEqual(h.run('api_deviceContext("GYM_xxx")').err.code, 'VALIDATION');
  assert.strictEqual(h.run('api_deviceContext("")').err.code, 'VALIDATION');
});

test('api_deviceContext: own link at the session gym -> deviceLast is gym-only (no cross-gym leak, D138)', () => {
  const links = LINKS.concat([
    { Gym_Item_ID: 'GI_elz_eq', Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_gym80_sygnum_3001', Present: 'yes', Source: 'user', Updated_At: '2026-11-24', Load_Share: 'shared', Rev: '1' },
    { Gym_Item_ID: 'GI_gym100_eq', Gym_ID: 'GYM_gym100', Equipment_ID: 'EQ_gym80_sygnum_3001', Present: 'yes', Source: 'user', Updated_At: '2026-11-24', Load_Share: 'own', Rev: '1' },
  ]);
  const h = harness(links);
  const env = JSON.parse(JSON.stringify(h.run('api_deviceContext("GYM_gym100")')));
  assert.strictEqual(env.ok, true);
  const dl = env.data.deviceLast['EX_beinstrecker'];
  assert.strictEqual(dl.crossGym, false, 'current gym own -> gym-only');
  assert.deepStrictEqual(dl.rows.map((/** @type {any} */ r) => r.setId), ['S1']);
  assert.deepStrictEqual(dl.sharedGyms, [], 'no shared gyms reported');
});


test('api_linkDevices (batch): links several devices to one gym in ONE lock; per-device results, ChangeLog per device, idempotent re-run', () => {
  const h = harness();
  const env = h.run('api_linkDevices("GYM_elz", ["EQ_gym80_sygnum_3001", "EQ_gym80_sygnum_3002", "EQ_technogym_chest_press"])');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.deepStrictEqual([env.data.requested, env.data.saved], [3, 3]);
  assert.strictEqual(env.data.results.length, 3);
  assert.ok(env.data.results.every((/** @type {any} */ r) => r.ok && r.loadShare === 'own' && r.present === 'yes'));
  const links = h.rows('GymEquipment');
  assert.strictEqual(links.length, 4, '3 new rows + the seeded generic row');
  assert.strictEqual(h.rows('ChangeLog').length, 3, 'one ChangeLog row per device');
  assert.strictEqual(h.state.locks, 1, 'ONE lock section for the whole batch');
  assert.strictEqual(h.state.bumps, 1);
  // idempotent: same batch again -> duplicates, no new rows, no new ChangeLog rows
  const again = h.run('api_linkDevices("GYM_elz", ["EQ_gym80_sygnum_3001", "EQ_gym80_sygnum_3002", "EQ_technogym_chest_press"])');
  assert.strictEqual(again.ok, true);
  assert.ok(again.data.results.every((/** @type {any} */ r) => r.duplicate === true));
  assert.strictEqual(again.data.saved, 0);
  assert.strictEqual(h.rows('GymEquipment').length, 4);
  assert.strictEqual(h.rows('ChangeLog').length, 3);
});

test('api_linkDevices (batch): validation — bad gym id, empty list, >50 devices, unknown equipment in the list -> VALIDATION/ per-device error, nothing written', () => {
  const h = harness();
  assert.strictEqual(h.run('api_linkDevices("", ["EQ_gym80_sygnum_3001"])').err.code, 'VALIDATION');
  assert.strictEqual(h.run('api_linkDevices("GYM_elz", [])').err.code, 'VALIDATION');
  assert.strictEqual(h.run('api_linkDevices("GYM_elz", new Array(51).fill("EQ_gym80_sygnum_3001"))').err.code, 'VALIDATION');
  assert.strictEqual(h.run('api_linkDevices("GYM_elz", ["-formula"])').err.code, 'VALIDATION');
  const mixed = h.run('api_linkDevices("GYM_elz", ["EQ_gym80_sygnum_3001", "EQ_unknown"])');
  assert.strictEqual(mixed.ok, true, JSON.stringify(mixed));
  assert.strictEqual(mixed.data.saved, 1, 'valid device saved');
  assert.strictEqual(mixed.data.results[1].ok, false);
  assert.strictEqual(mixed.data.results[1].err.code, 'VALIDATION');
  assert.strictEqual(h.rows('GymEquipment').length, 2, 'only the valid device written');
  assert.strictEqual(h.rows('ChangeLog').length, 1);
});

/** @param {string} d @param {string} w */
const press = (d, w) => ({ Set_ID: 'P' + d, Session_ID: 'SES_a', Granularity: 'set', Date: d, Exercise_ID: 'EX_db_press', Set_No: '1', Role: 'work', Status: 'done', Weight_Kg: w, Reps: '5', RIR: '0' });

test('P8 api_maxLoad: preview writes nothing; confirm appends ONE ChangeLog row; the next read sees the scaled load; same day twice = DUPLICATE', () => {
  const h = harness(undefined, undefined, { sets: [press('2026-12-10', '100')] });
  const today = '2026-12-25';
  const pv = h.run("api_maxLoad('EX_db_press', 110, 5, 0, '" + today + "', false)");
  assert.strictEqual(pv.ok, true, JSON.stringify(pv));
  assert.deepStrictEqual([pv.data.factor, pv.data.saved], [1.1, false]);
  assert.strictEqual(h.rows('ChangeLog').length, 0, 'preview is read-only');
  const ok = h.run("api_maxLoad('EX_db_press', 110, 5, 0, '" + today + "', true)");
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(ok.data.saved, true);
  const ch = h.rows('ChangeLog');
  assert.strictEqual(ch.length, 1);
  assert.deepStrictEqual([ch[0].Entity, ch[0].Entity_ID, ch[0].Source], ['exercise', 'EX_db_press', 'user']);
  assert.strictEqual(JSON.parse(ch[0].After_Json).kind, 'load_scale');
  assert.ok(h.state.bumps >= 1, 'data version bumped so the next bootstrap re-reads');
  const scales = h.run("ApiScale_load_(Api_ss_())");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(scales)), [{ exerciseId: 'EX_db_press', date: today, factor: 1.1 }]);
  const dup = h.run("api_maxLoad('EX_db_press', 110, 5, 0, '" + today + "', true)");
  assert.strictEqual(dup.ok, false); assert.strictEqual(dup.err.code, 'DUPLICATE');
  assert.strictEqual(h.rows('ChangeLog').length, 1, 'no second row');
});

test('P8 api_maxLoad: bad reps / unknown exercise / absurd factor are refused with no write; busy lock is retryable', () => {
  const h = harness(undefined, undefined, { sets: [press('2026-12-10', '100')] });
  assert.strictEqual(h.run("api_maxLoad('EX_db_press', 110, 9, 0, '2026-12-25', true)").err.code, 'VALIDATION');
  assert.strictEqual(h.run("api_maxLoad('EX_unknown', 110, 5, 0, '2026-12-25', true)").ok, false);
  assert.strictEqual(h.run("api_maxLoad('EX_db_press', 900, 5, 0, '2026-12-25', true)").ok, false);
  assert.strictEqual(h.rows('ChangeLog').length, 0);
  h.state.busy = true;
  const busy = h.run("api_maxLoad('EX_db_press', 110, 5, 0, '2026-12-25', true)");
  assert.strictEqual(busy.err.code, 'LOCK_BUSY');
});

/** @param {string} ex @param {string} d @param {number} f */
const scaleRow = (ex, d, f) => LoadScaleCore.changeRow({ ok: true, oldE1rm: 100, newE1rm: 100 * f, factor: f }, { exerciseId: ex, weightKg: 110, reps: 5, rir: 0, today: d, nowIso: 'n', opId: 'maxload_' + ex + '_' + d });
/** @param {number} n */
const filler = (n) => /** @type {any[]} */ (Array.from({ length: n }, (_, i) => ({ Change_ID: 'CHG_x' + i, Ts: 'n', Entity: 'gym', Entity_ID: 'GYM_x', Action: 'update', After_Json: '{}', Source: 'user' })));
test('C4 full scan: a scale older than 2000 ChangeLog rows still applies, and the same-day duplicate check still sees it', () => {
  const h = harness(undefined, /** @type {any[]} */ ([scaleRow('EX_db_press', '2026-12-25', 1.1)]).concat(filler(2600)), { sets: [press('2026-12-10', '100')] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(h.run('ApiScale_load_(Api_ss_())'))), [{ exerciseId: 'EX_db_press', date: '2026-12-25', factor: 1.1 }]);
  const dup = h.run("api_maxLoad('EX_db_press', 110, 5, 0, '2026-12-25', true)");
  assert.strictEqual(dup.ok, false); assert.strictEqual(dup.err.code, 'DUPLICATE');
});
test('C4 undo: preview names the latest active scale; confirm appends ONE cancelling row; scales are gone; a repeat is idempotent; unknown id refused', () => {
  const h = harness(undefined, undefined, { sets: [press('2026-12-10', '100')] });
  assert.strictEqual(h.run("api_maxLoadUndo('EX_db_press', '', false)").err.code, 'NOT_FOUND', 'nothing to undo yet');
  h.run("api_maxLoad('EX_db_press', 110, 5, 0, '2026-12-25', true)");
  const pv = h.run("api_maxLoadUndo('EX_db_press', '', false)");
  assert.strictEqual(pv.ok, true, JSON.stringify(pv));
  assert.deepStrictEqual([pv.data.date, pv.data.factor, pv.data.saved, pv.data.changeId], ['2026-12-25', 1.1, false, 'CHG_ls_maxload_EX_db_press_2026-12-25']);
  assert.strictEqual(h.rows('ChangeLog').length, 1, 'preview writes nothing');
  assert.strictEqual(h.run("api_maxLoadUndo('EX_db_press', 'CHG_ls_nope', true)").err.code, 'NOT_FOUND');
  const ok = h.run("api_maxLoadUndo('EX_db_press', '" + pv.data.changeId + "', true)");
  assert.strictEqual(ok.ok, true, JSON.stringify(ok)); assert.strictEqual(ok.data.saved, true);
  const ch = h.rows('ChangeLog');
  assert.strictEqual(ch.length, 2);
  assert.strictEqual(JSON.parse(ch[1].After_Json).kind, 'load_scale_undo');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(h.run('ApiScale_load_(Api_ss_())'))), []);
  const again = h.run("api_maxLoadUndo('EX_db_press', '" + pv.data.changeId + "', true)");
  assert.strictEqual(again.ok, true); assert.strictEqual(again.data.saved, false); assert.strictEqual(again.data.already, true);
  assert.strictEqual(h.rows('ChangeLog').length, 2, 'no second cancel row');
  assert.ok(h.state.bumps >= 2, 'data version bumped');
});
test('C4 undo then re-measure on the same day: allowed (fresh opId -r2), the new scale is the active one', () => {
  const h = harness(undefined, undefined, { sets: [press('2026-12-10', '100')] });
  h.run("api_maxLoad('EX_db_press', 110, 5, 0, '2026-12-25', true)");
  h.run("api_maxLoadUndo('EX_db_press', 'CHG_ls_maxload_EX_db_press_2026-12-25', true)");
  const r = h.run("api_maxLoad('EX_db_press', 105, 5, 0, '2026-12-25', true)");
  assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.strictEqual(r.data.factor, 1.05);
  const scales = JSON.parse(JSON.stringify(h.run('ApiScale_load_(Api_ss_())')));
  assert.deepStrictEqual(scales, [{ exerciseId: 'EX_db_press', date: '2026-12-25', factor: 1.05 }]);
  assert.ok(h.rows('ChangeLog').some((/** @type {any} */ c) => c.Change_ID === 'CHG_ls_maxload_EX_db_press_2026-12-25-r2'));
  assert.strictEqual(h.run("api_maxLoad('EX_db_press', 105, 5, 0, '2026-12-25', true)").err.code, 'DUPLICATE');
});
test('C4-2 ApiScale_applyLoose_: string weights and Date cells are scaled and written back in the original type; other exercises, later days and unparseable dates stay', () => {
  const h = harness(undefined, [scaleRow('EX_db_press', '2026-12-25', 1.1)]);
  const rows = [
    { Set_ID: 'a', Date: '2026-12-10', Exercise_ID: 'EX_db_press', Weight_Kg: '100', Weight_Raw: '100' },
    { Set_ID: 'b', Date: new Date('2026-12-11T00:00:00Z'), Exercise_ID: 'EX_db_press', Weight_Kg: 50 },
    { Set_ID: 'c', Date: '2026-12-26', Exercise_ID: 'EX_db_press', Weight_Kg: '120' },
    { Set_ID: 'd', Date: '2026-12-10', Exercise_ID: 'EX_other', Weight_Kg: '100' },
    { Set_ID: 'e', Date: 'garbage', Exercise_ID: 'EX_db_press', Weight_Kg: '100' },
    { Set_ID: 'f', Date: '2026-12-10', Exercise_ID: 'EX_db_press', Weight_Kg: '' },
  ];
  const out = JSON.parse(JSON.stringify(h.run('ApiScale_applyLoose_(Api_ss_(), ' + JSON.stringify(rows.map((r) => (r.Date instanceof Date ? Object.assign({}, r, { Date: '__D__' }) : r))).replace('"__D__"', 'new Date("2026-12-11T00:00:00Z")') + ')')));
  assert.deepStrictEqual(out.map((/** @type {any} */ r) => r.Weight_Kg), ['110', 55, '120', '100', '100', '']);
  assert.strictEqual(out[0].Weight_Raw, '110');
  const none = harness();
  assert.strictEqual(none.run('ApiScale_applyLoose_(Api_ss_(), [{ Date: "2026-12-10", Exercise_ID: "EX_db_press", Weight_Kg: "100" }])')[0].Weight_Kg, '100', 'no scales: untouched');
});
test('C4 undo: a pinned older scale cannot be cancelled once a newer scale exists (STALE, nothing written)', () => {
  const h = harness(undefined, [scaleRow('EX_db_press', '2026-12-20', 1.1), scaleRow('EX_db_press', '2026-12-25', 1.05)], { sets: [press('2026-12-10', '100')] });
  const old = h.run("api_maxLoadUndo('EX_db_press', 'CHG_ls_maxload_EX_db_press_2026-12-20', true)");
  assert.strictEqual(old.ok, false, JSON.stringify(old)); assert.strictEqual(old.err.code, 'STALE');
  assert.strictEqual(h.rows('ChangeLog').length, 2, 'nothing written');
  const newest = h.run("api_maxLoadUndo('EX_db_press', 'CHG_ls_maxload_EX_db_press_2026-12-25', true)");
  assert.strictEqual(newest.ok, true, JSON.stringify(newest));
});
test('C4 undo: busy lock is retryable, bad exercise id refused, nothing written', () => {
  const h = harness(undefined, [scaleRow('EX_db_press', '2026-12-25', 1.1)], { sets: [press('2026-12-10', '100')] });
  h.state.busy = true;
  assert.strictEqual(h.run("api_maxLoadUndo('EX_db_press', 'CHG_ls_maxload_EX_db_press_2026-12-25', true)").err.code, 'LOCK_BUSY');
  assert.strictEqual(h.run("api_maxLoadUndo('', '', false)").err.code, 'VALIDATION');
  assert.strictEqual(h.rows('ChangeLog').length, 1);
});
test('P8 ApiScale_load_ never throws: no ChangeLog tab -> no scales', () => {
  const h = harness();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(h.run("ApiScale_load_({ getSheetByName: function () { return null; } })"))), []);
});

if (failed) { console.error(failed + ' test(s) failed'); process.exit(1); }
console.log('api_devices_test: ok');
