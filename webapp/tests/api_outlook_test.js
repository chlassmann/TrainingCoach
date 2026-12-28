// @ts-check
'use strict';
/**
 * E-10 (D139/D140/D143): Apps Script adapter round trip for Api_outlook.gs — the REAL Api.gs / Api_jobs.gs / Api_outlook.gs run in a vm
 * against in-memory sheets (headers from schema/tabs.json). Stubbed: SpreadsheetApp/LockService/CacheService/PropertiesService/Utilities,
 * Rules.tableObjects, Api_log_. NOT proven here: real Sheets semantics, real lock contention, real script timezone. -> docs/webapp/handoff/E-10-user-checks.md.
 * Usage: node tests/api_outlook_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');
const OutlookCore = require('../server/outlook_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
/** @param {string} tab @returns {string[]} */
const headerOf = (tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet. @param {string[]} header */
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

/** @param {any} opts @returns {any} */
function harness(opts) {
  opts = opts || {};
  /** @type {Record<string, any>} */ const sheets = {};
  ['Config', 'ChangeLog', 'OutlookDays', 'RuleParams', 'Gyms'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  const seed = (/** @type {string} */ tab, /** @type {any[]} */ rows) => rows.forEach((r) => sheets[tab].data.push(headerOf(tab).map((h) => (r[h] === undefined ? '' : r[h]))));
  seed('Config', opts.config || [{ Key: 'outlook_enabled', Value: 'TRUE', Type: 'bool', Description: '', Updated_At: '', Rev: '1' }]); // strict read: every harness needs the key
  seed('RuleParams', opts.params || [
    { Param_ID: 'time.cap.weekday', Scope: 'global', Value: '60', Unit: 'minutes', Status: 'active', Rev: '1' },
    { Param_ID: 'time.cap.weekend', Scope: 'global', Value: '75', Unit: 'minutes', Status: 'active', Rev: '1' }
  ]);
  seed('Gyms', opts.gyms || [
    { Gym_ID: 'GYM_sheraton', Name: 'Sheraton', Active: 'TRUE' },
    { Gym_ID: 'GYM_gym100', Name: 'gym100', Active: 'TRUE' },
    { Gym_ID: 'GYM_old', Name: 'Old', Active: 'FALSE' }
  ]);
  seed('OutlookDays', opts.outlook || []);
  const ss = {
    getSheetByName: (/** @type {string} */ n) => sheets[n] || null,
    getSpreadsheetTimeZone: () => 'Europe/Berlin'
  };
  const state = { bumps: 0, locks: 0, busy: false };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, ApiCore, OutlookCore, SCHEMA_V: 1, BUILD_ID: 'b',
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }), getScriptTimeZone: () => 'Europe/Berlin' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'me@x' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => { state.bumps++; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (state.busy) return false; state.locks++; return true; }, releaseLock() {} }) },
    Utilities: { formatDate: (/** @type {Date} */ d) => d.toISOString().slice(0, 10) }, // harness: fixed "today" via the override below
    Rules: { tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any[]} */ r) => Object.fromEntries(t.header.map((/** @type {string} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_config.gs', 'Api_jobs.gs', 'Api_outlook.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, {
    Api_ss_: () => ss,
    Api_log_() {},
    Api_bumpVersion_: () => { state.bumps++; }
  });
  // fixed local "today" (2026-11-23, a Monday) regardless of wall clock
  vm.runInContext('ApiJobs_todayIso_ = function () { return "2026-11-23"; };', c);
  const run = (/** @type {string} */ code) => vm.runInContext(code, c);
  /** @param {string} from @param {string} to */
  const get = (from, to) => run('api_getOutlook(' + JSON.stringify(from) + ',' + JSON.stringify(to) + ')');
  /** @param {string} op @param {any} days @param {any} rev */
  const save = (op, days, rev) => run('api_saveOutlook(' + JSON.stringify(op) + ',' + JSON.stringify(days) + ',' + JSON.stringify(rev) + ')');
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(headerOf(tab).map((h, i) => [h, r[i]])));
  return { run, get, save, rows, state, sheets };
}

test('api_getOutlook returns only rows in range, sorted, plus baseRev/today/enabled; range validation', () => {
  const h = harness({
    outlook: [
      { Date: '2026-11-20', Training: 'yes', Gym_ID: 'GYM_sheraton', Time_Budget_Min: '60', Session_Type_Override: '', Note: '', Source: 'user', Updated_At: '2026-11-20T08:00:00.000Z', Rev: '1' },
      { Date: '2026-11-24', Training: 'auto', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '', Source: 'user', Updated_At: '2026-11-21T08:00:00.000Z', Rev: '2' }
    ]
  });
  const env = h.get('2026-11-21', '2026-11-30');
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.days.length, 1);
  assert.strictEqual(env.data.days[0].Date, '2026-11-24');
  assert.strictEqual(env.data.baseRev, 2);
  assert.strictEqual(env.data.today, '2026-11-23');
  assert.strictEqual(env.data.enabled, true);
  assert.ok(!h.get('2026-11-30', '2026-11-21').ok);
  assert.ok(!h.get('1.2', '2026-11-30').ok, 'date-like range rejected');
  assert.ok(!h.get('2026-01-01', '2026-12-31').ok, 'range > 62 days rejected');
});

test('api_saveOutlook: new day appended (Rev 1), existing day rewritten in place (Rev+1), ChangeLog CHG_<opId> first, one lock, version bumped, capacity diff returned', () => {
  const h = harness({ outlook: [{ Date: '2026-11-23', Training: 'auto', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '', Source: 'user', Updated_At: '2026-11-23T08:00:00.000Z', Rev: '2' }] });
  const env = h.save('opid-0001', [
    { Date: '2026-11-23', Training: 'yes', Gym_ID: 'GYM_gym100', Time_Budget_Min: 45 },
    { Date: '2026-11-24', Training: 'no', Note: 'Ruhetag' }
  ], 2);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.saved, 2);
  assert.strictEqual(env.data.duplicate, false);
  assert.strictEqual(env.data.replanOffered, true, 'D143: a no-day always offers re-plan');
  assert.strictEqual(env.data.capacity.changed, true);
  const rows = h.rows('OutlookDays');
  assert.strictEqual(rows.length, 2, 'one rewrite + one append, no duplicate row');
  const today = /** @type {any} */ (rows.find((/** @type {any} */ r) => r.Date === '2026-11-23'));
  assert.strictEqual(today.Training, 'yes');
  assert.strictEqual(today.Rev, '3');
  assert.strictEqual(/** @type {any} */ (rows.find((/** @type {any} */ r) => r.Date === '2026-11-24')).Rev, '1');
  const cl = h.rows('ChangeLog');
  assert.strictEqual(cl.length, 1);
  assert.strictEqual(cl[0].Change_ID, 'CHG_opid-0001');
  assert.strictEqual(cl[0].Entity, 'outlook');
  assert.strictEqual(cl[0].Source, 'user');
  assert.ok(JSON.parse(cl[0].After_Json).rows.length === 2);
  assert.strictEqual(h.state.locks, 1);
  assert.strictEqual(h.state.bumps, 1);
});

test('api_saveOutlook: crash replay by opId re-applies the stored after-state, no second ChangeLog row, duplicate=true', () => {
  const h = harness({});
  const days = [{ Date: '2026-11-25', Training: 'yes', Gym_ID: 'GYM_sheraton', Time_Budget_Min: 60 }];
  const first = h.save('opid-0002', days, 0);
  assert.strictEqual(first.ok, true, JSON.stringify(first));
  const again = h.save('opid-0002', days, 0);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(again.data.duplicate, true);
  assert.strictEqual(h.rows('OutlookDays').length, 1, 'replay must not append twice');
  assert.strictEqual(h.rows('ChangeLog').length, 1);
});

test('api_saveOutlook: stale baseRev -> STALE_REV, nothing written; validation errors write nothing', () => {
  const h = harness({ outlook: [{ Date: '2026-11-23', Training: 'auto', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '', Source: 'user', Updated_At: '', Rev: '5' }] });
  const stale = h.save('opid-0003', [{ Date: '2026-11-24', Training: 'yes' }], 4);
  assert.strictEqual(stale.err.code, 'STALE_REV');
  assert.strictEqual(h.rows('OutlookDays').length, 1);
  const overMax = h.save('opid-0004', [{ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 120 }], 5); // above the free 30-90 range
  assert.strictEqual(overMax.err.code, 'VALIDATION');
  assert.ok(/90/.test(overMax.err.msg));
  const belowMin = h.save('opid-0004b', [{ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 15 }], 5);
  assert.strictEqual(belowMin.err.code, 'VALIDATION');
  assert.ok(/30/.test(belowMin.err.msg));
  const history = h.save('opid-0005', [{ Date: '2026-11-22', Training: 'no' }], 5); // before today
  assert.strictEqual(history.err.code, 'READ_ONLY');
  const formula = h.save('opid-0006', [{ Date: '2026-11-24', Training: 'yes', Note: '=1+1' }], 5);
  assert.strictEqual(formula.err.code, 'VALIDATION');
  const unknownGym = h.save('opid-0007', [{ Date: '2026-11-24', Training: 'yes', Gym_ID: 'GYM_old' }], 5); // inactive gym
  assert.strictEqual(unknownGym.err.code, 'VALIDATION');
  const ok75 = h.save('opid-0004c', [{ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 75 }], 5); // Tue cap 60, but 30-90 freely selectable
  assert.strictEqual(ok75.ok, true, JSON.stringify(ok75));
  assert.strictEqual(ok75.data.saved, 1);
  assert.strictEqual(h.rows('OutlookDays').find((/** @type {any} */ r) => r.Date === '2026-11-24').Time_Budget_Min, '75');
  assert.strictEqual(h.rows('OutlookDays').length, 2, 'only the accepted 75-min save wrote a row; all rejected saves wrote nothing');
  assert.strictEqual(h.rows('ChangeLog').length, 1);
});

test('api_saveOutlook: outlook_enabled=FALSE in Config refuses saves; LOCK_BUSY is retryable', () => {
  const h = harness({ config: [{ Key: 'outlook_enabled', Value: 'FALSE', Type: 'bool', Description: '', Updated_At: '', Rev: '1' }] });
  const env = h.save('opid-0008', [{ Date: '2026-11-24', Training: 'yes' }], 0);
  assert.strictEqual(env.err.code, 'VALIDATION');
  assert.ok(/deaktiviert/.test(env.err.msg));
  const h2 = harness({});
  h2.state.busy = true;
  const busy = h2.save('opid-0009', [{ Date: '2026-11-24', Training: 'yes' }], 0);
  assert.strictEqual(busy.err.code, 'LOCK_BUSY');
  assert.strictEqual(busy.retryable, true);
});

test('api_getOutlook/api_saveOutlook: Config ohne outlook_enabled -> err.code CONFIG_MISSING (kein Default TRUE mehr)', () => {
  const h = harness({ config: [] }); // no outlook_enabled key at all
  const got = h.get('2026-11-21', '2026-11-30');
  assert.strictEqual(got.ok, false);
  assert.strictEqual(got.err.code, 'CONFIG_MISSING');
  assert.ok(/outlook_enabled/.test(got.err.msg));
  const saved = h.save('opid-0010', [{ Date: '2026-11-24', Training: 'yes' }], 0);
  assert.strictEqual(saved.ok, false);
  assert.strictEqual(saved.err.code, 'CONFIG_MISSING');
  assert.strictEqual(h.rows('OutlookDays').length, 0, 'nothing written');
});

test('api_getOutlook (D218): patterns from OutlookDays history + Sessions; missing Sessions tab -> empty list, call still ok', () => {
  const wed = ['2026-11-04', '2026-11-11', '2026-11-18'].map((d) => ({ Date: d, Training: 'yes', Source: 'user', Rev: '1' }));
  const h = harness({ outlook: wed });
  assert.strictEqual(JSON.stringify(h.get('2026-11-23', '2026-11-30').data.patterns), JSON.stringify([]));
  h.sheets.Sessions = fakeSheet(headerOf('Sessions'));
  h.sheets.Sessions.data.push(headerOf('Sessions').map((c) => (c === 'Date' ? '2026-11-11' : '')));
  assert.strictEqual(JSON.stringify(h.get('2026-11-23', '2026-11-30').data.patterns), JSON.stringify([{ dow: 3, planned: 3, missed: 2 }]));
});

if (failed) { console.log('api_outlook_test: ' + failed + ' FAILED'); process.exit(1); }
console.log('api_outlook_test: all ok');
