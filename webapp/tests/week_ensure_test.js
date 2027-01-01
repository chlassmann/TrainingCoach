// @ts-check
'use strict';
/**
 * B4: ONE shared, idempotent "make sure the week plans exist" function (server/Api_weekplan.gs) used by the Friday trigger (weekPlanTick_),
 * the manual re-plan (api_enqueueJob horizon_update) and the job loaders (daily_plan / horizon_update / deload). Sheet access is stubbed:
 * `store` plays the WeekPlan tab, ApiPlan_buildInput_ plays the D209 freeze (reuse when stored, else plan + save).
 * Usage: node tests/week_ensure_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { weekOf } = require('../rules/volumeWeek.js');
const JobsCore = require('../server/jobs_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** vm arrays have a foreign prototype: compare by JSON. @param {any} a @param {any} b */
const same = (a, b) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b));

/** @param {string} iso @param {number} n @returns {string} */
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

/**
 * @param {{trainingDays?: string[], busy?: number}=} opt busy = number of writes that fail with a busy lock before saving works
 * @returns {any}
 */
function world(opt) {
  const o = opt || {};
  /** @type {Record<string, any>} */ const store = {};
  const w = { store, writes: 0, builds: /** @type {any[]} */ ([]), busy: o.busy || 0, enqueued: /** @type {any[]} */ ([]), order: /** @type {string[]} */ ([]), trainingDays: o.trainingDays || [], ctx: /** @type {any} */ (null) };
  const ctx = {
    console, Rules: { weekOf }, JobsCore,
    Utilities: { formatDate: () => '2026-12-25' }, Session: { getScriptTimeZone: () => 'UTC' }, Api_todayIso_: () => '2026-12-25', // F4: the shared sheet-zone "today" of Api.gs
    Api_log_: () => {}, Api_flushErrorLog_: () => {}, Api_ss_: () => ({}),
    ApiPlan_buildInput_: (/** @type {any} */ ss, /** @type {any} */ p) => {
      w.builds.push(p.date);
      const weekStart = weekOf(p.date);
      const days = w.trainingDays.filter((/** @type {string} */ d) => weekOf(d) === weekStart);
      if (!days.length) return { weekStart, weekPlan: [], input: { date: p.date } };
      if (w.store[weekStart]) return { weekStart, weekPlan: days, input: { date: p.date, frozenWeek: w.store[weekStart] } };
      const planWeek = { ok: true, weekStart, days: days.map((/** @type {string} */ d) => ({ date: d, gymId: 'GYM_a', minutes: 60, exercises: [{ exerciseId: 'EX_x', sets: 3 }] })), warnings: /** @type {any[]} */ ([]) };
      if (w.busy > 0) { w.busy--; planWeek.warnings = [{ code: 'week_freeze_unsaved', msg: 'Sperre belegt' }]; return { weekStart, weekPlan: days, input: { date: p.date, frozenWeek: planWeek } }; }
      w.store[weekStart] = planWeek; w.writes++;
      return { weekStart, weekPlan: days, input: { date: p.date, frozenWeek: planWeek } };
    },
    API_JOBS_BACKGROUND_LOCK_WAIT_MS: 1
  };
  vm.createContext(ctx);
  for (const f of ['Api_weekplan.gs', 'Api_jobs.gs']) {
    const file = path.join(__dirname, '../server', f);
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: f });
  }
  Object.assign(ctx, {
    ApiJobs_enqueue_: (/** @type {string} */ type, /** @type {any} */ params, /** @type {string} */ opId) => { w.order.push('enqueue'); w.enqueued.push({ type, params, opId }); return { ok: true, jobId: 'J', created: true, status: 'queued' }; },
    ApiJobs_processNext_: () => { w.order.push('tick'); return { ran: false }; }
  }); // after the load: Api_jobs.gs defines the real ones
  w.ctx = ctx;
  return w;
}

const FRI = '2026-12-25'; // Friday, week 12-25..12-31
const ALL_DAYS = ['2026-12-26', '2026-12-28', '2026-12-30', '2027-01-01', '2027-01-03', '2027-01-05', '2027-01-08', '2027-01-10'];

test('Friday trigger with an empty WeekPlan: all weeks of the 14-day horizon are created BEFORE the job is enqueued', () => {
  const w = world({ trainingDays: ALL_DAYS });
  w.ctx.Utilities.formatDate = () => FRI;
  w.ctx.weekPlanTick_();
  same(Object.keys(w.store).sort(), ['2026-12-25', '2027-01-01', '2027-01-08']);
  same(w.order, ['enqueue', 'tick']);
  assert.ok(w.builds.length >= 3);
  assert.strictEqual(w.enqueued[0].type, 'horizon_update');
  assert.strictEqual(w.enqueued[0].opId, 'weekplan_' + FRI);
});

test('Friday trigger fired twice (idempotent): no second write, same job key', () => {
  const w = world({ trainingDays: ALL_DAYS });
  w.ctx.Utilities.formatDate = () => FRI;
  w.ctx.weekPlanTick_(); const writes = w.writes;
  w.ctx.weekPlanTick_();
  assert.strictEqual(w.writes, writes, 'stored weeks are reused, never rewritten');
  assert.strictEqual(w.enqueued[0].opId, w.enqueued[1].opId);
});

test('ensure: horizon across the week boundary creates both weeks; weeks without training days need no plan', () => {
  const w = world({ trainingDays: ['2026-12-30', '2027-01-02'] });
  const res = w.ctx.ApiWeekPlan_ensure_({}, '2026-12-30', '2027-01-13');
  assert.strictEqual(res.ok, true);
  same(Object.keys(w.store).sort(), ['2026-12-25', '2027-01-01']);
  same(res.weeks.map((/** @type {any} */ x) => x.weekStart), ['2026-12-25', '2027-01-01', '2027-01-08']);
  assert.strictEqual(res.weeks[2].empty, true);
});

test('Friday trigger logs a week that was served stale (busy lock) so a postponed deviation re-plan is not silent', () => {
  const w = world({ trainingDays: ALL_DAYS });
  w.ctx.Utilities.formatDate = () => FRI;
  /** @type {any[]} */ const logs = [];
  w.ctx.Api_log_ = (/** @type {string} */ level, /** @type {string} */ code, /** @type {string} */ msg) => { logs.push({ level, code, msg }); };
  w.ctx.ApiWeekPlan_ensure_ = () => ({ ok: true, weeks: [{ weekStart: FRI, ok: true, stale: true, code: 'stale' }] });
  w.ctx.weekPlanTick_();
  assert.ok(logs.some((l) => l.code === 'weekplan_tick' && /stale|gespeicherten|stored/i.test(l.msg) && l.msg.indexOf(FRI) >= 0), JSON.stringify(logs));
  same(w.order, ['enqueue', 'tick']);
});

test('ensure: second call is a no-op (idempotent)', () => {
  const w = world({ trainingDays: ALL_DAYS });
  w.ctx.ApiWeekPlan_ensure_({}, FRI, addDays(FRI, 14));
  const writes = w.writes;
  const again = w.ctx.ApiWeekPlan_ensure_({}, FRI, addDays(FRI, 14));
  assert.strictEqual(again.ok, true);
  assert.strictEqual(w.writes, writes);
});

test('ensure: a busy lock is retried; a lock that stays busy is reported as failed week (no silent success)', () => {
  const w = world({ trainingDays: ALL_DAYS, busy: 1 });
  assert.strictEqual(w.ctx.ApiWeekPlan_ensure_({}, FRI, FRI).ok, true, 'one busy attempt, then saved');
  const w2 = world({ trainingDays: ALL_DAYS, busy: 99 });
  const res = w2.ctx.ApiWeekPlan_ensure_({}, FRI, FRI);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.weeks[0].code, 'unsaved');
  assert.throws(() => w2.ctx.ApiWeekPlan_ensureOrThrow_({}, FRI, FRI), /2026-12-25/);
});

test('ensure: an exception while planning one week is reported per week and does not stop the others', () => {
  const w = world({ trainingDays: ALL_DAYS });
  const real = w.ctx.ApiPlan_buildInput_;
  w.ctx.ApiPlan_buildInput_ = (/** @type {any} */ ss, /** @type {any} */ p) => { if (weekOf(p.date) === '2027-01-01') throw new Error('Config fehlt'); return real(ss, p); };
  const res = w.ctx.ApiWeekPlan_ensure_({}, FRI, addDays(FRI, 14));
  assert.strictEqual(res.ok, false);
  same(res.weeks.map((/** @type {any} */ x) => x.ok), [true, false, true]);
  assert.ok(String(res.weeks[1].msg).includes('Config fehlt'));
});

test('ensure: WeekPlan tab missing (week_freeze_off) is a failure, not a silent success; a non-busy save error is not retried', () => {
  const w = world({ trainingDays: ALL_DAYS });
  const real = w.ctx.ApiPlan_buildInput_;
  w.ctx.ApiPlan_buildInput_ = (/** @type {any} */ ss, /** @type {any} */ p) => { const b = real(ss, p); b.input.splitWarnings = [{ code: 'week_freeze_off', msg: 'x' }]; delete w.store[b.weekStart]; return b; };
  const res = w.ctx.ApiWeekPlan_ensure_({}, FRI, FRI);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.weeks[0].code, 'freeze_off');
  const w2 = world({ trainingDays: ALL_DAYS });
  let n = 0;
  w2.ctx.ApiPlan_buildInput_ = (/** @type {any} */ ss, /** @type {any} */ p) => { n++; return { weekStart: weekOf(p.date), weekPlan: [{ date: p.date }], input: { frozenWeek: { ok: true, days: [], warnings: [{ code: 'week_freeze_unsaved', msg: 'zu gross' }] } } }; };
  assert.strictEqual(w2.ctx.ApiWeekPlan_ensure_({}, FRI, FRI).ok, false);
  assert.strictEqual(n, 1, 'no retry for a deterministic failure');
});

/** Loader stubs: ApiJobs_loadRaw_ refuses (like the real one) when the stored week of the planned day is missing. */
function loaderWorld() {
  const w = world({ trainingDays: ALL_DAYS });
  const c = w.ctx;
  c.ApiJobs_loadRaw_ = (/** @type {any} */ ss, /** @type {any} */ p) => {
    if (!w.store[weekOf(p.date)]) throw new Error('Konkreter Wochenplan für den Ausblick fehlt oder ist veraltet.');
    return { raw: { date: p.date, frozenWeek: { days: [].concat(...Object.values(w.store).map((/** @type {any} */ x) => x.days)) }, params: {}, gymId: 'GYM_a', timeBudgetMin: 60 }, objs: () => [], opt: () => ({}) };
  };
  c.ApiJobs_learningRaw_ = (/** @type {any} */ ss, /** @type {any} */ raw) => raw;
  c.ApiJobs_outlookRows_ = () => [];
  c.ReviewCore = { horizonDays: (/** @type {string} */ from, /** @type {number} */ n) => Array.from({ length: n }, (_, i) => addDays(from, i)).filter((d) => ALL_DAYS.includes(d)).map((date) => ({ date, gymId: 'GYM_a', minutes: 60 })) };
  c.AgentsCore = { assembleDailyInput: (/** @type {any} */ r) => ({ kind: 'daily', r }), assembleHorizonInput: (/** @type {any} */ r) => ({ kind: 'horizon', r, days: r.days, rowsByType: {}, exerciseMap: {} }) };
  c.OutlookCore = { applyToDays: () => ({ days: [] }) };
  return w;
}

test('day-plan job Thursday -> Friday: the next week is created by the loader, the job no longer fails', () => {
  const w = loaderWorld();
  w.ctx.ApiJobs_loadInput_({}, { date: '2027-01-01' }, 'daily_plan'); // Friday: new week, nothing stored yet
  assert.ok(w.store['2027-01-01']);
  const t = loaderWorld();
  t.ctx.ApiWeekPlan_ensure_({}, '2026-12-31', '2026-12-31'); // Thursday's run stores only Thursday's week
  assert.ok(!t.store['2027-01-01']);
  t.ctx.ApiJobs_loadInput_({}, { date: '2027-01-01' }, 'daily_plan');
  assert.ok(t.store['2027-01-01']);
});

test('horizon_update loader ensures every week of the 14 days; a week that cannot be planned fails with the week named', () => {
  const w = loaderWorld();
  w.ctx.ApiJobs_loadInput_({}, { date: FRI }, 'horizon_update');
  same(Object.keys(w.store).sort(), ['2026-12-25', '2027-01-01', '2027-01-08']);
  const bad = loaderWorld(); bad.busy = 99;
  assert.throws(() => bad.ctx.ApiJobs_loadInput_({}, { date: FRI }, 'horizon_update'), /Wochenplan.*2026-12-25/);
});

test('deload across two weeks: both weeks are ensured before the stored plan is read', () => {
  const w = loaderWorld();
  w.ctx.ApiJobs_loadRaw_ = (/** @type {any} */ ss, /** @type {any} */ p) => {
    ['2026-12-25', '2027-01-01'].forEach((wk) => { if (!w.store[wk]) throw new Error('Gespeicherter Wochenplan fehlt ' + wk); });
    return { raw: { date: p.date, params: {}, gate: {} }, objs: () => [], opt: () => ({}) };
  };
  w.ctx.ApiJobs_readTable_ = () => ({ rows: [] });
  try { w.ctx.ApiJobs_loadDeloadInput_({}, { date: '2026-12-30', deload: true }); } catch (e) { assert.ok(!/Gespeicherter Wochenplan fehlt/.test(String(/** @type {Error} */ (e).message)), 'weeks must exist before the stored plan is read'); }
  same(Object.keys(w.store).sort(), ['2026-12-25', '2027-01-01']);
});

test('manual re-plan (api_enqueueJob horizon_update): weeks are ensured before the job is enqueued; a failure is returned, no job is queued', () => {
  /** @param {any} w */
  const wire = (w) => {
    w.ctx.Api_guardCall_ = (/** @type {any} */ fn) => fn();
    w.ctx.ReviewCore.sanitizeEnqueue = (/** @type {string} */ type, /** @type {any} */ params) => ({ ok: true, type, params });
    w.ctx.ReviewCore.fl08Key = () => '';
  };
  const w = loaderWorld(); wire(w);
  const ok = w.ctx.api_enqueueJob('horizon_update', { date: FRI }, 'manual_replan_abcdefgh');
  assert.ok(ok.data, JSON.stringify(ok));
  same(Object.keys(w.store).sort(), ['2026-12-25', '2027-01-01', '2027-01-08']);
  const bad = loaderWorld(); bad.busy = 99; wire(bad);
  const res = bad.ctx.api_enqueueJob('horizon_update', { date: FRI }, 'manual_replan_abcdefgh');
  assert.ok(res.err && res.err.code === 'PLAN_FAILED', JSON.stringify(res));
  assert.strictEqual(bad.enqueued.length, 0);
});

test('horizon_update fills standard gym/time defaults when outlook fields are missing and bounds horizon lookup to 14 days', () => {
  const OutlookCore = require('../server/outlook_core.js');
  const PlanRevisionCore = require('../server/plan_revision_core.js');
  const AgentsCore = require('../server/agents_core.js');

  const r = world();
  const rc = r.ctx;
  Object.assign(rc, {
    OutlookCore, PlanRevisionCore, AgentsCore,
    API_SETS_WINDOW_ROWS: 100,
    Api_readTail_: () => ({ header: [], rows: [] }),
    Api_params_: () => ({ 'time.cap.weekday': 60, 'time.cap.weekend': 75 }),
    ApiScreens_muscleGroups_: () => [],
    ApiPlan_readPlanInputs_: () => ({ exercises: [], exerciseMuscle: [], gyms: [{ Gym_ID: 'GYM_std', Active: 'TRUE', Equipment_Class: 'full' }] }),
    ApiJobs_planningContext_: () => ({ frozenWeek: { days: [] }, weekExerciseDates: {} })
  });
  rc.Rules.buildVolumeInput = () => ({ params: {}, rows: [], aliasMap: {}, exerciseMap: {} });
  rc.Rules.volumeWeek = () => ({ byGroup: {} });
  rc.Rules.tableObjects = () => [];
  const fakeSs = { getSpreadsheetTimeZone: () => 'UTC', getSheetByName: () => null };

  // Missing Gym_ID & Time_Budget_Min on Saturday 2027-01-02 -> uses standard gym (GYM_std) & weekend cap (75)
  rc.ApiJobs_outlookRows_ = () => [{ Date: '2027-01-02', Training: 'yes', Gym_ID: '', Time_Budget_Min: '' }];
  const loaded = rc.ApiJobs_loadRaw_(fakeSs, { date: '2027-01-01' }, true);
  assert.strictEqual(loaded.raw.gymId, 'GYM_std');
  assert.strictEqual(loaded.raw.timeBudgetMin, 75);

  // When literally no active gym exists at all -> still reports OUTLOOK_INCOMPLETE with exact date & field
  rc.ApiPlan_readPlanInputs_ = () => ({ exercises: [], exerciseMuscle: [], gyms: [] });
  assert.throws(
    () => rc.ApiJobs_loadRaw_(fakeSs, { date: '2027-01-01' }, true),
    (/** @type {any} */ e) => e && e.code === 'OUTLOOK_INCOMPLETE' && /2027-01-02/.test(e.message) && /Gym/.test(e.message) && !/Zeitbudget/.test(e.message)
  );

  // Row outside 14-day window -> ignored (no confirmed training day in horizon; distinct from OUTLOOK_INCOMPLETE)
  rc.ApiPlan_readPlanInputs_ = () => ({ exercises: [], exerciseMuscle: [], gyms: [{ Gym_ID: 'GYM_std', Active: 'TRUE' }] });
  rc.ApiJobs_outlookRows_ = () => [{ Date: '2027-01-25', Training: 'yes', Gym_ID: '', Time_Budget_Min: '' }];
  assert.throws(
    () => rc.ApiJobs_loadRaw_(fakeSs, { date: '2027-01-01' }, true),
    (/** @type {any} */ e) => e && e.code === 'OUTLOOK_NO_TRAINING_DAY' && /Kein bestätigter Trainingstag/.test(e.message)
  );

  // AgentsCore marks OUTLOOK_INCOMPLETE as permanent (no retries)
  const err = Object.assign(new Error('2027-01-02: Gym im Ausblick fehlt oder ist ungültig.'), { code: 'OUTLOOK_INCOMPLETE' });
  const jobRes = AgentsCore.executeJob(
    { Job_ID: 'JOB_weekplan_2027-01-01', Op_ID: 'OP_weekplan_2027-01-01', Type: 'horizon_update', Params_Json: JSON.stringify({ date: '2027-01-01' }) },
    { findProposalByJob: () => null, loadInput: () => { throw err; }, nowIso: () => '2027-01-01T08:00:00Z' }
  );
  assert.strictEqual(jobRes.ok, false);
  assert.strictEqual(jobRes.permanent, true);
  assert.ok(/^OUTLOOK_INCOMPLETE: /.test(String(jobRes.error)));
  assert.ok(/2027-01-02/.test(String(jobRes.error)) && /Gym/.test(String(jobRes.error)));
});

if (failed) { console.error(failed + ' week_ensure tests FAILED'); process.exit(1); }
console.log('all week_ensure tests passed');
