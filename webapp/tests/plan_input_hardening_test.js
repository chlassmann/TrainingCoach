// @ts-check
'use strict';
/**
 * P1-5 (corrected review B1): one unparseable date cell in Sets / Sessions / PlanSessions must skip its own row
 * (WARN log) instead of aborting the whole plan read. The REAL Api.gs + Api_plan.gs run in a vm against in-memory
 * sheets; Rules is assembled from the REAL rules/*.js like build.mjs does. NOT covered here: the real Apps Script
 * environment, PlanCore output quality.
 * Usage: node tests/plan_input_hardening_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const va = require('../rules/volumeAdapter.js');
const vw = require('../rules/volumeWeek.js');
const em = require('../rules/estimateMinutes.js');
const vp = require('../rules/validatePlan.js');
const ApiCore = require('../server/api_core.js');

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
/** @param {string} tab @returns {string[]} */
const headerOf = (tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet with the range API the real Api_readTail_/Api_header_/Api_append_ need. @param {string[]} header */
function fakeSheet(header) {
  /** @type {any[][]} */ const data = [header.slice()];
  const sh = {
    data, writes: /** @type {any[][]} */ ([]),
    get header() { return data[0].map((/** @type {any} */ h) => String(h).trim()); },
    get rows() { return data.slice(1); },
    getLastRow: () => data.length, getLastColumn: () => data[0].length, getMaxRows: () => 1e6, getMaxColumns: () => 1e3, insertRowsAfter() {}, insertColumnsAfter() {},
    getRange(/** @type {number} */ r, /** @type {number} */ c, /** @type {number=} */ nr, /** @type {number=} */ nc) {
      const n = nr || 1, m = nc || 1;
      return {
        getA1Notation: () => [r, c, n, m].join(','),
        getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => { const v = (data[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
        setValues(/** @type {any[][]} */ vals) { sh.writes.push(vals); vals.forEach((row, i) => row.forEach((v, j) => { (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = v; })); },
        setNumberFormat() {}
      };
    },
    getRangeList(/** @type {string[]} */ list) { return { getRanges: () => list.map((a) => { const [r, c, n, m] = a.split(',').map(Number); return sh.getRange(r, c, n, m); }), setNumberFormat() {} }; }
  };
  return sh;
}

/** @param {any=} opts @returns {any} */
function harness(opts) {
  opts = opts || {};
  /** @type {Record<string, any>} */ const sheets = {};
  ['PlanSessions', 'Sets', 'Sessions', 'RuleParams', 'Config', 'Exercises', 'ExerciseMuscle', 'GymEquipment', 'Gyms', 'EquipmentCatalog', 'Preferences', 'Readiness', 'HorizonTargets', 'OutlookDays', 'Cycle'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  const row = (/** @type {string} */ tab, /** @type {Record<string, any>} */ o) => sheets[tab].data.push(headerOf(tab).map((h) => (o[h] === undefined ? '' : o[h])));
  (opts.rows || []).forEach((/** @type {any} */ r) => row(r.tab, r.o));
  row('Config', { Key: 'plan.lower_muscles', Value: '["Quads","Hamstrings","Glutes","Calves"]' });
  ['time.cap.weekday:60', 'time.cap.weekend:75'].forEach((kv) => { const [k, v] = kv.split(':'); row('RuleParams', { Param_ID: k, Value: v, Status: 'active' }); });
  /** @type {{level:string, fn:string, msg:string, ctx:any}[]} */ const logs = [];
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'Europe/Berlin' };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, isNaN, encodeURIComponent, ApiCore,
    SCHEMA_V: 1, BUILD_ID: 'b',
    Rules: { RULES_HASH: 'h', tableObjects: va.tableObjects, isoDateCell: va.isoDateCell, buildVolumeInput: va.buildVolumeInput, weekOf: vw.weekOf, volumeWeek: vw.volumeWeek, estimateMinutes: em.estimateMinutes, validatePlan: vp.validatePlan },
    ReviewCore: { horizonDays: (/** @type {any} */ ws) => [{ date: ws, type: '', gymId: '', minutes: 0 }] },
    OutlookCore: { applyToDays: (/** @type {any} */ days) => ({ days: days }) },
    ApiScreens_muscleGroups_: () => [{ Muscle: 'Chest', Name_DE: 'Brust', Core: 'TRUE' }],
    ApiJobs_readTable_: (/** @type {any} */ sh) => ({ header: sh.header, rows: sh.rows }),
    Api_log_: (/** @type {string} */ level, /** @type {string} */ fn, /** @type {string} */ msg, /** @type {any=} */ ctx) => logs.push({ level: level, fn: fn, msg: msg, ctx: ctx }),
    Api_ss_: () => ss,
    SpreadsheetApp: { openById: () => ss, getActive: () => ss },
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, hasLock: () => false, releaseLock() {} }) },
    Utilities: { formatDate: (/** @type {Date} */ d) => d.toISOString().slice(0, 10) }
  };
  const c = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api.gs'), 'utf8'), c, { filename: 'Api.gs' });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api_config.gs'), 'utf8'), c, { filename: 'Api_config.gs' });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api_plan.gs'), 'utf8'), c, { filename: 'Api_plan.gs' });
  Object.assign(c, { Api_log_: (/** @type {string} */ level, /** @type {string} */ fn, /** @type {string} */ msg, /** @type {any} */ ctx) => { logs.push({ level: level, fn: fn, msg: msg, ctx: ctx }); } }); /* Api.gs ships its own console-based Api_log_ — replace it with the capture */
  const run = (/** @type {string} */ code) => vm.runInContext(code, c);
  return { run, sheets, logs };
}

test('P1-5: a Sets row with an unparseable Date is skipped (WARN) — ApiPlan_buildInput_ no longer aborts, good rows survive', () => {
  const h = harness({ rows: [
    { tab: 'Sets', o: { Set_ID: 'S1', Date: '2026-12-18', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active', RIR: 2 } },
    { tab: 'Sets', o: { Set_ID: 'S2', Date: 'kein-datum', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active', RIR: 2 } },
    { tab: 'Sets', o: { Set_ID: 'S3', Date: '2026-12-19', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active', RIR: 2 } },
    { tab: 'Sessions', o: { Session_ID: 'SE1', Date: '2026-12-18', Session_Type: 'upper', Gym_ID: 'GYM_a' } }
  ] });
  const b = h.run('ApiPlan_buildInput_(Api_ss_(), { date: "2026-12-19", accepted: [] })');
  assert.ok(b && b.input, 'buildInput_ must not throw: ' + JSON.stringify(b && Object.keys(b || {})));
  assert.ok(b.input.recentRows.some((/** @type {any} */ r) => r.Set_ID === 'S3'), 'the good row survives in recentRows');
  assert.ok(!b.input.recentRows.some((/** @type {any} */ r) => r.Set_ID === 'S2'), 'the bad row is dropped');
  assert.ok(!b.setDates.has('kein-datum'));
  assert.ok(h.logs.some((/** @type {any} */ l) => l.level === 'WARN' && /Sets/.test(l.msg) && /1/.test(l.msg)), 'the drop is logged: ' + JSON.stringify(h.logs));
});

test('P1-5: a Sets row with a garbage Week_Start (Date fine) is skipped too — buildVolumeInput would throw on it', () => {
  const h = harness({ rows: [
    { tab: 'Sets', o: { Set_ID: 'S1', Date: '2026-12-18', Week_Start: 'n/a', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active' } }
  ] });
  const b = h.run('ApiPlan_buildInput_(Api_ss_(), { date: "2026-12-19", accepted: [] })');
  assert.ok(b && b.input);
  assert.ok(!b.input.recentRows.some((/** @type {any} */ r) => r.Set_ID === 'S1'), 'the Week_Start-garbage row is dropped');
});

test('P1-5: a Sessions row with a bad date no longer aborts (gymToday/typeOf skip it)', () => {
  const h = harness({ rows: [
    { tab: 'Sets', o: { Set_ID: 'S1', Date: '2026-12-18', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active' } },
    { tab: 'Sessions', o: { Session_ID: 'SE1', Date: 'muell', Session_Type: 'upper', Gym_ID: 'GYM_a' } }
  ] });
  const b = h.run('ApiPlan_buildInput_(Api_ss_(), { date: "2026-12-19", accepted: [] })');
  assert.ok(b && b.input, 'must not throw');
});

test('P1-5: a PlanSessions template row with a bad date is skipped, never aborts readPlanInputs_', () => {
  const h = harness({ rows: [
    { tab: 'PlanSessions', o: { Plan_Item_ID: 'T1', Date: '2026-12-01', Exercise_ID: 'EX_bench_press', Plan_Kind: 'template', Status: 'active', Horizon_ID: 'H1' } },
    { tab: 'PlanSessions', o: { Plan_Item_ID: 'T2', Date: 'xx.xx.xxxx', Exercise_ID: 'EX_bench_press', Plan_Kind: 'template', Status: 'active', Horizon_ID: 'H1' } }
  ] });
  const pin = h.run('ApiPlan_readPlanInputs_(Api_ss_(), function (d) { return d.toISOString().slice(0, 10); }, ["templates"])');
  assert.deepStrictEqual(pin.templates.map((/** @type {any} */ r) => r.Plan_Item_ID), ['T1'], 'only the parseable template survives');
});

if (failed) { console.error(failed + ' test(s) failed'); process.exit(1); }
console.log('plan_input_hardening_test: ok');
