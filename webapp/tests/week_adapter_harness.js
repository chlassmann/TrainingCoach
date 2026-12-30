// @ts-check
'use strict';
/**
 * In-memory harness around the REAL Apps Script plan adapters (Api.gs, Api_config.gs, Api_plan.gs): sheet I/O is replaced by arrays,
 * the clock is fake. Shared by week_freeze_adapter_test.js. Not a test itself (name does not end in _test.js).
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const OutlookCore = require('../server/outlook_core.js');
const PlanCore = require('../server/plan_core.js');
const ReviewCore = require('../server/review_core.js');
const ProposalCore = require('../server/proposal_core.js');
const ApiCore = require('../server/api_core.js');
const volumeAdapter = require('../rules/volumeAdapter.js');
const volumeWeek = require('../rules/volumeWeek.js');
const { estimateMinutes } = require('../rules/estimateMinutes.js');
const { validatePlan } = require('../rules/validatePlan.js');

const tabs = require('../schema/tabs.json').tabs;
/** @param {string} name @returns {string[]} */
function header(name) {
  const tab = tabs.find((/** @type {any} */ t) => t.tab === name);
  if (!tab) throw new Error('missing schema tab: ' + name);
  return tab.columns.map((/** @type {any} */ c) => c.name);
}

/** @param {string} tab @returns {any} */
function sheet(tab) {
  const columns = header(tab);
  /** @type {any[][]} */ const data = [columns];
  const sh = {
    data,
    getLastRow: () => data.length,
    getLastColumn: () => columns.length,
    getRange(/** @type {number} */ r, /** @type {number} */ c, /** @type {number} */ nr, /** @type {number} */ nc) {
      return {
        getA1Notation: () => [r, c, nr, nc].join(','),
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (data[r - 1 + i] || [])[c - 1 + j] ?? ''))
      };
    },
    getRangeList(/** @type {string[]} */ list) {
      return { getRanges: () => list.map((a) => { const [r, c, nr, nc] = a.split(',').map(Number); return sh.getRange(r, c, nr, nc); }) };
    }
  };
  return sh;
}

/**
 * @param {{today?:string, sheetTz?:string, scriptTz?:string}} [opts] script-today (UTC date, noon) of the fake clock; time zones of the sheet and of the script (default UTC)
 * @returns {any}
 */
function createHarness(opts) {
  const clock = { now: Date.parse((opts && opts.today || '2026-12-30') + 'T12:00:00Z') };
  /** @type {Record<string, any>} */ const sheets = {};
  ['Cycle', 'Config', 'OutlookDays', 'PlanSessions', 'Sets', 'Sessions', 'RuleParams', 'Exercises', 'ExerciseMuscle', 'GymEquipment',
    'Gyms', 'EquipmentCatalog', 'Preferences', 'Readiness', 'WeekPlan'].forEach((name) => { sheets[name] = sheet(name); });
  /** @param {string} tab @param {Record<string, any>} row */
  function add(tab, row) { sheets[tab].data.push(header(tab).map((key) => row[key] ?? '')); }
  const sheetTz = (opts && opts.sheetTz) || 'UTC', scriptTz = (opts && opts.scriptTz) || 'UTC';
  /** @param {Date} d @param {string} tz @returns {string} yyyy-mm-dd of the instant in that zone */
  const dayIn = (d, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const ss = { getSheetByName: (/** @type {string} */ name) => sheets[name] || null, getSpreadsheetTimeZone: () => sheetTz };
  class FakeDate extends Date {
    /** @param {any[]} a */
    constructor(...a) { if (a.length === 0) super(clock.now); else super(.../** @type {[any]} */ (a)); }
    static now() { return clock.now; }
  }
  const sandbox = vm.createContext({
    console, Date: FakeDate, String, Math, JSON, Number, Object, Array, Error, Set, isFinite, isNaN, encodeURIComponent,
    SCHEMA_V: 1, BUILD_ID: 'test', ApiCore, PlanCore, ReviewCore, OutlookCore, ProposalCore,
    Rules: { tableObjects: volumeAdapter.tableObjects, isoDateCell: volumeAdapter.isoDateCell, buildVolumeInput: volumeAdapter.buildVolumeInput,
      weekOf: volumeWeek.weekOf, volumeWeek: volumeWeek.volumeWeek, estimateMinutes, validatePlan },
    SpreadsheetApp: { openById: () => ss, getActive: () => ss },
    Session: { getActiveUser: () => ({ getEmail: () => 'owner@example.test' }), getScriptTimeZone: () => scriptTz },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'owner@example.test' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    Utilities: { formatDate: (/** @type {Date} */ d, /** @type {string} */ tz) => dayIn(d, tz || 'UTC') }
  });
  for (const name of ['Api.gs', 'Api_config.gs', 'Api_plan.gs', 'Api_weekplan.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', name), 'utf8'), sandbox, { filename: name });
  }
  Object.assign(sandbox, {
    Api_ss_: () => ss,
    Api_log_: () => {},
    ApiScreens_muscleGroups_: () => [{ Muscle: 'Chest', Name_DE: 'Brust', Core: true }],
    ApiJobs_withLock_: (/** @type {() => any} */ fn) => fn(),
    ApiJobs_cell_: (/** @type {any} */ v) => (v === undefined || v === null ? '' : String(v)),
    ApiJobs_appendRows_: (/** @type {any} */ _ss, /** @type {string} */ tab, /** @type {any[]} */ rows) => { rows.forEach((r) => add(tab, r)); },
    Api_writeRowValues_: (/** @type {any} */ sh, /** @type {string} */ _tab, /** @type {string[]} */ _header, /** @type {number} */ rowIndex, /** @type {any[]} */ values) => { sh.data[rowIndex - 1] = values.slice(); },
    ApiJobs_readTable_: (/** @type {any} */ sh) => ({
      header: sh.data[0], firstRow: 2, rows: sh.data.slice(1).map((/** @type {any[]} */ row) => Object.fromEntries(sh.data[0].map((/** @type {string} */ key, /** @type {number} */ i) => [key, row[i]])))
    })
  });
  /** @param {string} expr @returns {any} */
  const ev = (expr) => vm.runInContext(expr, sandbox);
  const h = {
    sheets, add, ev, sandbox,
    /** @param {string} date yyyy-mm-dd, noon UTC */
    setToday(date) { clock.now = Date.parse(date + 'T12:00:00Z'); },
    /** @param {string} iso full UTC instant */
    setNow(iso) { clock.now = Date.parse(iso); },
    seedCatalogue(/** @type {number} */ n) {
      add('Config', { Key: 'plan.lower_muscles', Value: '["Quads"]' });
      add('RuleParams', { Param_ID: 'time.cap.weekday', Value: 60, Status: 'active' });
      add('RuleParams', { Param_ID: 'time.cap.weekend', Value: 75, Status: 'active' });
      /** @type {Record<string, number>} */
      const values = { 'corridor.target.min': 8, 'corridor.target.max': 12, 'corridor.ok.min': 8, 'corridor.ok.max': 12, 'indirect.weight': 0.5,
        'hard_set.max_rir': 4, 'session.group_cap': 8, 'est.multi.min': 3.75, 'est.iso.min': 2, 'est.superset_round.min': 3.75, 'est.overhead.min': 8,
        'week.replan.load_sets': 2, 'week.replan.time_min': 15 };
      Object.entries(values).forEach(([key, value]) => add('RuleParams', { Param_ID: key, Value: value, Status: 'active' }));
      add('Gyms', { Gym_ID: 'GYM_A', Name: 'A', Equipment_Class: 'full', Has_Rack: true });
      add('Gyms', { Gym_ID: 'GYM_B', Name: 'B', Equipment_Class: 'full', Has_Rack: true });
      for (let i = 1; i <= n; i++) {
        add('Exercises', { Exercise_ID: 'EX_chest_' + i, Name_Canonical: 'Chest ' + i, Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' });
        add('ExerciseMuscle', { Exercise_ID: 'EX_chest_' + i, Muscle: 'Chest', Role: 'direct' });
      }
    },
    /** @param {string} date @param {string} [training] @param {number} [min] @param {string} [gym] */
    outlook(date, training, min, gym) { add('OutlookDays', { Date: date, Training: training || 'yes', Gym_ID: gym || 'GYM_A', Time_Budget_Min: min || 45 }); },
    /** Log done work sets of one exercise on a date (also creates the session row). @param {string} date @param {string} exerciseId @param {number} sets */
    log(date, exerciseId, sets) {
      const sid = 'S_' + date;
      if (!sheets.Sessions.data.some((/** @type {any[]} */ r) => r[0] === sid)) add('Sessions', { Session_ID: sid, Date: date, Gym_ID: 'GYM_A', Status: 'finished', Session_Min: 18 });
      for (let i = 1; i <= sets; i++) add('Sets', { Set_ID: 'set_' + date + exerciseId + i, Session_ID: sid, Date: date, Exercise_ID: exerciseId, Set_No: i, Role: 'work', Status: 'done', RIR: 2, Reps: 10, Weight_Kg: 50 });
    },
    /** @param {string} date @param {Record<string, any>} [extra] */
    day(date, extra) { return ev('ApiPlan_run_(Api_ss_(), ' + JSON.stringify(Object.assign({ date, accepted: [] }, extra || {})) + ')'); },
    /** @param {string} date */
    week(date) { return ev('ApiPlan_weekPlan_(Api_ss_(), ' + JSON.stringify(date) + ')'); },
    /** @param {string} date */
    build(date) { return ev('ApiPlan_buildInput_(Api_ss_(), {date:' + JSON.stringify(date) + ', accepted:[]})'); },
    /** The stored WeekPlan row of a week, Plan_Json parsed. @param {string} weekStart @returns {any} */
    stored(weekStart) {
      const hd = sheets.WeekPlan.data[0];
      const row = sheets.WeekPlan.data.slice(1).find((/** @type {any[]} */ r) => String(r[0]).slice(0, 10) === weekStart);
      if (!row) return null;
      const o = Object.fromEntries(hd.map((/** @type {string} */ k, /** @type {number} */ i) => [k, row[i]]));
      return Object.assign(o, { plan: JSON.parse(o.Plan_Json) });
    },
    /**
     * Accept one daily plan the way Api_proposals does: ProposalCore.weekWrite over the stored row, then upsert the WeekPlan row.
     * @param {string} date @param {string[]} ids @param {number} [sets] @returns {any} the weekWrite result (error object or write)
     */
    accept(date, ids, sets = 3) {
      const ProposalCore = require('../server/proposal_core.js');
      const hd = sheets.WeekPlan.data[0];
      const toObj = (/** @type {any[]} */ r) => Object.fromEntries(hd.map((/** @type {string} */ k, /** @type {number} */ i) => [k, r[i]]));
      const ws = ProposalCore.planWeekStart(date);
      const idx = sheets.WeekPlan.data.findIndex((/** @type {any[]} */ r, /** @type {number} */ i) => i > 0 && String(r[0]).slice(0, 10) === ws);
      const stored = idx > 0 ? toObj(sheets.WeekPlan.data[idx]) : null;
      const od = sheets.OutlookDays; const oh = od.data[0];
      const orow = od.data.slice(1).find((/** @type {any[]} */ r) => String(r[oh.indexOf('Date')]).slice(0, 10) === date);
      const ctx = {
        weekPlanRow: stored, validateDailyPlan: () => null,
        dailyPlanSchedule: orow ? { date, gymId: String(orow[oh.indexOf('Gym_ID')] || ''), minutes: Number(orow[oh.indexOf('Time_Budget_Min')]) || 0 } : null,
        exerciseMuscle: sheets.ExerciseMuscle.data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(sheets.ExerciseMuscle.data[0].map((/** @type {string} */ k, /** @type {number} */ i) => [k, r[i]]))),
        ruleParams: [], weekExerciseDates: {}
      };
      const res = ProposalCore.weekWrite({ date, gym: '', minutes: 0, exercises: ids.map((id) => ({ exerciseId: id, sets, kind: 'iso' })) }, ctx, { nowIso: new Date(clock.now).toISOString() }, false);
      if (!res || !res.row) return res;
      const row = hd.map((/** @type {string} */ k) => res.row[k] ?? '');
      if (idx > 0) sheets.WeekPlan.data[idx] = row; else sheets.WeekPlan.data.push(row);
      return res;
    },
    /** @returns {any[][]} raw WeekPlan data rows */
    weekPlanRows() { return sheets.WeekPlan.data.slice(1); },
    /** exercise ids per date of a stored/frozen week @param {any} planWeek @returns {Record<string, string[]>} */
    idsByDate(planWeek) {
      /** @type {Record<string, string[]>} */ const out = {};
      (planWeek.days || []).forEach((/** @type {any} */ d) => { out[d.date] = (d.exercises || []).map((/** @type {any} */ e) => e.exerciseId); });
      return out;
    }
  };
  return h;
}

module.exports = { createHarness, header };
