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
const RealPlanCore = require('../server/plan_core.js');
const OutlookCore = require('../server/outlook_core.js');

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
  ['PlanSessions', 'Sets', 'Sessions', 'RuleParams', 'Config', 'Exercises', 'ExerciseMuscle', 'GymEquipment', 'Gyms', 'EquipmentCatalog', 'Preferences', 'Readiness', 'OutlookDays', 'Cycle'].concat(opts.weekPlanTab ? ['WeekPlan'] : []).forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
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
    PlanCore: opts.planCore || RealPlanCore,
    ReviewCore: { horizonDays: (/** @type {any} */ ws) => [{ date: ws, type: '', gymId: '', minutes: 0 }] },
    OutlookCore,
    ApiScreens_muscleGroups_: () => [{ Muscle: 'Chest', Name_DE: 'Brust', Core: 'TRUE' }],
    ApiJobs_readTable_: (/** @type {any} */ sh) => ({ header: sh.header, rows: sh.rows.map((/** @type {any[]} */ r) => Object.fromEntries(sh.header.map((/** @type {string} */ k, /** @type {number} */ i) => [k, r[i]]))) }),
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
  if (opts.weekPlanTab) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8'), c, { filename: 'Api_jobs.gs' }); // D209: the REAL lock/read/append helpers (replace the ApiJobs_readTable_ stub)
  Object.assign(c, { Api_log_: (/** @type {string} */ level, /** @type {string} */ fn, /** @type {string} */ msg, /** @type {any} */ ctx) => { logs.push({ level: level, fn: fn, msg: msg, ctx: ctx }); }, Api_todayIso_: () => '2026-12-25' }); /* Api.gs ships its own console-based Api_log_ and clock-based Api_todayIso_ — pin both for deterministic tests */
  const run = (/** @type {string} */ code) => vm.runInContext(code, c);
  return { run, sheets, logs };
}

/** @param {any} h @param {string} date */
function addTrainingDay(h, date) {
  h.sheets.OutlookDays.data.push(headerOf('OutlookDays').map((n) => ({ Date: date, Training: 'yes', Gym_ID: 'GYM_a', Time_Budget_Min: 60 }[n] || '')));
}
test('P1-5: a Sets row with an unparseable Date is skipped (WARN) — ApiPlan_buildInput_ no longer aborts, good rows survive', () => {
  const h = harness({ rows: [
    { tab: 'Sets', o: { Set_ID: 'S1', Date: '2026-12-18', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active', RIR: 2 } },
    { tab: 'Sets', o: { Set_ID: 'S2', Date: 'kein-datum', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active', RIR: 2 } },
    { tab: 'Sets', o: { Set_ID: 'S3', Date: '2026-12-19', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active', RIR: 2 } },
    { tab: 'Sessions', o: { Session_ID: 'SE1', Date: '2026-12-18', Session_Type: 'upper', Gym_ID: 'GYM_a' } }
  ] });
  addTrainingDay(h, '2026-12-19');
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
  addTrainingDay(h, '2026-12-19');
  const b = h.run('ApiPlan_buildInput_(Api_ss_(), { date: "2026-12-19", accepted: [] })');
  assert.ok(b && b.input);
  assert.ok(!b.input.recentRows.some((/** @type {any} */ r) => r.Set_ID === 'S1'), 'the Week_Start-garbage row is dropped');
});

test('P1-5: a Sessions row with a bad date no longer aborts (gymToday/typeOf skip it)', () => {
  const h = harness({ rows: [
    { tab: 'Sets', o: { Set_ID: 'S1', Date: '2026-12-18', Exercise_ID: 'EX_bench_press', Session_ID: 'SE1', Granularity: 'per_set', Role: 'direct', Status: 'active' } },
    { tab: 'Sessions', o: { Session_ID: 'SE1', Date: 'muell', Session_Type: 'upper', Gym_ID: 'GYM_a' } }
  ] });
  addTrainingDay(h, '2026-12-19');
  const b = h.run('ApiPlan_buildInput_(Api_ss_(), { date: "2026-12-19", accepted: [] })');
  assert.ok(b && b.input, 'must not throw');
});


// ---- D209: frozen week plan through the real Api_plan.gs adapter (PlanCore.planWeek stubbed to count calls; the freeze rules are the real ones) ----
/** @returns {{planCore:any, calls:{n:number}}} */
function countingPlanCore() {
  const calls = { n: 0 };
  /** @type {any} */ let planCoreRef = null;
  const out = { calls, planCore: { weekInputHash: RealPlanCore.weekInputHash, freezeDecision: RealPlanCore.freezeDecision,
    planWeek: (/** @type {any} */ input) => { calls.n++; return { ok: true, weekStart: '2026-12-25', days: input.weekPlan.map((/** @type {any} */ d) => ({ ...d, estMin: 10, exercises: [{ exerciseId: 'EX_chest_press', sets: 1 }], targets: { Chest: calls.n } })), warnings: [] }; },
    replanFrom: (/** @type {any} */ input, /** @type {any} */ params) => /** @type {any} */ (planCoreRef).planWeek(input, params) } };
  planCoreRef = out.planCore;
  return out;
}
const build = (/** @type {any} */ h, /** @type {string} */ date) => h.run('ApiPlan_buildInput_(Api_ss_(), { date: "' + date + '", accepted: [] })');

test('D209: first call freezes (planWeek once, row Rev 1 new_week); second call reuses (no planWeek, row untouched, stored plan in the input)', () => {
  const pc = countingPlanCore();
  const h = harness({ weekPlanTab: true, planCore: pc.planCore });
  addTrainingDay(h, '2026-12-26');
  const b1 = build(h, '2026-12-26');
  assert.strictEqual(pc.calls.n, 1);
  assert.strictEqual(h.sheets.WeekPlan.rows.length, 1);
  const hdr = h.sheets.WeekPlan.header, cell = (/** @type {string} */ n) => h.sheets.WeekPlan.rows[0][hdr.indexOf(n)];
  assert.strictEqual(cell('Week_Start'), '2026-12-25'); assert.strictEqual(String(cell('Rev')), '1'); assert.strictEqual(cell('Reason'), 'new_week');
  assert.strictEqual(b1.input.frozenWeek.days[0].targets.Chest, 1);
  const before = JSON.stringify(h.sheets.WeekPlan.data);
  const b2 = build(h, '2026-12-27');
  assert.strictEqual(pc.calls.n, 1, 'reuse: planWeek not called again');
  assert.strictEqual(b1.input.frozenWeek.days[0].date, '2026-12-26', 'frozen days match the OutlookDays training date');
  assert.strictEqual(JSON.stringify(h.sheets.WeekPlan.data), before, 'reuse: sheet untouched');
  assert.strictEqual(b2.input.frozenWeek.days[0].targets.Chest, 1, 'the stored plan, not a fresh one');
});

test('D209: an outlook change of the week recomputes in place (Rev 2 outlook_changed, still one row); a new week adds a second row', () => {
  const pc = countingPlanCore();
  const h = harness({ weekPlanTab: true, planCore: pc.planCore });
  addTrainingDay(h, '2026-12-26');
  build(h, '2026-12-26');
  const hdr = h.sheets.WeekPlan.header, cell = (/** @type {number} */ r, /** @type {string} */ n) => h.sheets.WeekPlan.rows[r][hdr.indexOf(n)];
  const created = cell(0, 'Created_At');
  h.sheets.OutlookDays.data.push(headerOf('OutlookDays').map((n) => ({ Date: '2026-12-28', Training: 'no', Source: 'user' }[/** @type {'Date'} */ (n)] || '')));
  build(h, '2026-12-26');
  assert.strictEqual(pc.calls.n, 2);
  assert.strictEqual(h.sheets.WeekPlan.rows.length, 1);
  assert.strictEqual(String(cell(0, 'Rev')), '2'); assert.strictEqual(cell(0, 'Reason'), 'outlook_changed'); assert.strictEqual(cell(0, 'Created_At'), created);
  addTrainingDay(h, '2027-01-02');
  build(h, '2027-01-02'); // Saturday of the next Fri-Thu week
  assert.strictEqual(pc.calls.n, 3);
  assert.strictEqual(h.sheets.WeekPlan.rows.length, 2);
  assert.strictEqual(cell(1, 'Week_Start'), '2027-01-01'); assert.strictEqual(String(cell(1, 'Rev')), '1');
});

test('D209: changing planner catalogue or RuleParams recomputes the frozen week', () => {
  const pc = countingPlanCore();
  const h = harness({ weekPlanTab: true, planCore: pc.planCore });
  addTrainingDay(h, '2026-12-26');
  build(h, '2026-12-26');
  const hdr = h.sheets.WeekPlan.header, cell = (/** @type {string} */ name) => h.sheets.WeekPlan.rows[0][hdr.indexOf(name)];
  h.sheets.Exercises.data.push(headerOf('Exercises').map((n) => ({ Exercise_ID: 'EX_new', Name_Canonical: 'New', Mapping_Status: 'mapped' }[n] || '')));
  build(h, '2026-12-26');
  assert.strictEqual(pc.calls.n, 2, 'catalogue changes invalidate the freeze');
  assert.strictEqual(cell('Reason'), 'config_changed');
  h.sheets.RuleParams.data.push(headerOf('RuleParams').map((n) => ({ Param_ID: 'indirect.weight', Value: 0.4, Status: 'active' }[n] || '')));
  build(h, '2026-12-26');
  assert.strictEqual(pc.calls.n, 3, 'RuleParams changes invalidate the freeze');
  assert.strictEqual(h.sheets.WeekPlan.rows.length, 1, 'replanning still upserts by week key');
});

test('D209: simultaneous first saves with a stale empty-row lookup upsert one WeekPlan row', () => {
  const h = harness({ weekPlanTab: true });
  const first = h.run('ApiPlan_freezeSave_(Api_ss_(), {created:"",rowIndex:0}, "2026-12-25", JSON.stringify({version:2}), "h1", 1, "new_week")');
  const second = h.run('ApiPlan_freezeSave_(Api_ss_(), {created:"",rowIndex:0}, "2026-12-25", JSON.stringify({version:2}), "h2", 1, "new_week")');
  assert.strictEqual(first, '');
  assert.strictEqual(second, '');
  assert.strictEqual(h.sheets.WeekPlan.rows.length, 1);
  assert.strictEqual(h.sheets.WeekPlan.rows[0][h.sheets.WeekPlan.header.indexOf('Outlook_Hash')], 'h2');
});

test('D209: no WeekPlan tab -> no throw, no freeze, warning week_freeze_off reaches the planner input', () => {
  const pc = countingPlanCore();
  const h = harness({ planCore: pc.planCore });
  addTrainingDay(h, '2026-12-26');
  const b = build(h, '2026-12-26');
  assert.ok(b.input.frozenWeek && b.input.frozenWeek.days[0].exercises.length, 'live week planning works without persistence');
  assert.ok(b.input.splitWarnings.some((/** @type {any} */ w) => w.code === 'week_freeze_off'));
  assert.strictEqual(pc.calls.n, 1);
});

test('D209: a busy script lock keeps the fresh plan for this call only (warning week_freeze_unsaved, nothing written)', () => {
  const pc = countingPlanCore();
  const h = harness({ weekPlanTab: true, planCore: pc.planCore });
  addTrainingDay(h, '2026-12-26');
  h.run('LockService.getScriptLock = function () { return { tryLock: function () { return false; }, hasLock: function () { return false; }, releaseLock: function () {} }; };');
  const b = build(h, '2026-12-26');
  assert.strictEqual(h.sheets.WeekPlan.rows.length, 0);
  assert.ok(b.input.frozenWeek.warnings.some((/** @type {any} */ w) => w.code === 'week_freeze_unsaved'));
});

if (failed) { console.error(failed + ' test(s) failed'); process.exit(1); }
console.log('plan_input_hardening_test: ok');
