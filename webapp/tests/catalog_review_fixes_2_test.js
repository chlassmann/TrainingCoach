// @ts-check
'use strict';
/**
 * Fixes for the second review of the catalogue week planner integration (reports/cat-integration-review-2.md, findings 1-8):
 * busy-lock paths of freezeApply, persistRevision_ without the request input, sheet-zone "today", the day flags of settled past days,
 * and harness tests that simulate a concurrent write between read and save.
 * Usage: node tests/catalog_review_fixes_2_test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHarness } = require('./week_adapter_harness.js');
const PlanCore = require('../server/plan_core.js');
const ProposalCore = require('../server/proposal_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const WEEK = '2026-12-25'; // Friday
/** Friday-Thursday week with three outlook days. @param {string} today @returns {any} */
function seeded(today) {
  const h = createHarness({ today });
  h.seedCatalogue(12);
  h.outlook('2026-12-25'); h.outlook('2026-12-28'); h.outlook('2026-12-30');
  return h;
}
/** @param {any} planWeek @param {string} date @returns {any} */
const dayOf = (planWeek, date) => planWeek.days.find((/** @type {any} */ d) => d.date === date);
/** @param {any} h @returns {string[]} catalogue ids no day of the stored week uses */
function unusedIds(h) {
  const used = new Set(Object.values(h.idsByDate(h.stored(WEEK).plan.planWeek)).flat());
  return Array.from({ length: 12 }, (_, i) => 'EX_chest_' + (i + 1)).filter((id) => !used.has(id));
}
/** @param {any} planWeek @param {string} code @returns {boolean} */
const hasWarning = (planWeek, code) => (planWeek.warnings || []).some((/** @type {any} */ w) => w.code === code);
/**
 * A frozen week with an accepted (fixed) day 12-31 that the live outlook does not list, then a gym deviation (session of 12-25 in GYM_B) and
 * script-today 12-28, so the next request re-plans the rest of the week.
 * @returns {any}
 */
function deviating() {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  const [a, b] = unusedIds(h);
  assert.ok(h.accept('2026-12-31', [a, b]).row);
  h.week('2026-12-25');
  h.add('Sessions', { Session_ID: 'S_dev', Date: '2026-12-25', Gym_ID: 'GYM_B', Status: 'finished', Session_Min: 40 });
  h.setToday('2026-12-28');
  return h;
}

// ---- finding 1: busy lock in the deviation branch still returns the schedule ----
test('F1 deviation re-plan with a busy lock serves the stored week and keeps the fixed day in the returned weekPlan', () => {
  const h = deviating();
  h.sandbox.ApiJobs_withLock_ = () => ({ busy: true });
  const b = h.build('2026-12-28');
  assert.ok(hasWarning(b.input.frozenWeek, 'week_freeze_stale'), JSON.stringify(b.input.frozenWeek.warnings));
  assert.ok(b.weekPlan.some((/** @type {any} */ d) => d.date === '2026-12-31'), 'the fixed day is in the returned weekPlan');
  assert.ok(b.weekDay && b.weekDay.date === '2026-12-28', 'weekDay resolves');
  assert.equal(b.weekDay.gymId, 'GYM_A');
});

// ---- finding 7/8: concurrent write between read and save ----
test('F7 deviation re-plan: a concurrent write makes the first save stale, the retry succeeds and keeps the other write', () => {
  const h = deviating();
  const [c, d] = unusedIds(h);
  let locks = 0;
  h.sandbox.ApiJobs_withLock_ = (/** @type {() => any} */ fn) => { if (locks++ === 0) assert.ok(h.accept('2026-12-30', [c, d]).row); return fn(); };
  const b = h.build('2026-12-28');
  assert.ok(locks >= 2, 'the save was retried');
  assert.ok(!hasWarning(b.input.frozenWeek, 'week_freeze_unsaved'), JSON.stringify(b.input.frozenWeek.warnings));
  const plan = h.stored(WEEK).plan.planWeek;
  assert.deepEqual(dayOf(plan, '2026-12-30').exercises.map((/** @type {any} */ e) => e.exerciseId), [c, d], 'the concurrently accepted day survived');
  assert.equal(dayOf(plan, '2026-12-30').fixed, true);
});

test('F7 deviation re-plan: stale twice ends as week_freeze_unsaved and never overwrites the concurrent rows', () => {
  const h = deviating();
  const [c, d, e, f] = unusedIds(h);
  let locks = 0;
  h.sandbox.ApiJobs_withLock_ = (/** @type {() => any} */ fn) => {
    if (locks === 0) assert.ok(h.accept('2026-12-30', [c, d]).row);
    if (locks === 1) assert.ok(h.accept('2026-12-28', [e, f]).row);
    locks++;
    return fn();
  };
  const b = h.build('2026-12-28');
  assert.equal(locks, 2, 'one retry only');
  assert.ok(hasWarning(b.input.frozenWeek, 'week_freeze_unsaved'), JSON.stringify(b.input.frozenWeek.warnings));
  const plan = h.stored(WEEK).plan.planWeek;
  assert.equal(dayOf(plan, '2026-12-30').fixed, true);
  assert.equal(dayOf(plan, '2026-12-28').fixed, true, 'the last concurrent write is intact');
});

test('F7 fresh week: stale once then success; stale twice then week_freeze_unsaved (ensure reports unsaved)', () => {
  const once = seeded('2026-12-25');
  let n = 0;
  once.sandbox.ApiJobs_withLock_ = (/** @type {() => any} */ fn) => { if (n++ === 0) assert.ok(once.accept('2026-12-28', ['EX_chest_11', 'EX_chest_12']).row); return fn(); };
  const b1 = once.build('2026-12-25');
  assert.ok(!hasWarning(b1.input.frozenWeek, 'week_freeze_unsaved'));
  assert.equal(dayOf(once.stored(WEEK).plan.planWeek, '2026-12-28').fixed, true);

  const twice = seeded('2026-12-25');
  let m = 0;
  twice.sandbox.ApiJobs_withLock_ = (/** @type {() => any} */ fn) => {
    if (m === 0) assert.ok(twice.accept('2026-12-28', ['EX_chest_11', 'EX_chest_12']).row);
    if (m === 1) assert.ok(twice.accept('2026-12-30', ['EX_chest_9', 'EX_chest_10']).row);
    m++;
    return fn();
  };
  const b2 = twice.build('2026-12-25');
  assert.ok(hasWarning(b2.input.frozenWeek, 'week_freeze_unsaved'), JSON.stringify(b2.input.frozenWeek.warnings));
  const st = twice.stored(WEEK).plan.planWeek;
  assert.equal(dayOf(st, '2026-12-28').fixed, true);
  assert.equal(dayOf(st, '2026-12-30').fixed, true);
});

test('F7 busy lock on a deviation re-plan: ensure is ok and stale, the stored row is untouched', () => {
  const h = deviating();
  const before = JSON.stringify(h.weekPlanRows());
  h.sandbox.ApiJobs_withLock_ = () => ({ busy: true });
  const res = h.ev("ApiWeekPlan_ensure_(Api_ss_(), '2026-12-28', '2026-12-28')");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.weeks[0].stale, true);
  assert.equal(JSON.stringify(h.weekPlanRows()), before);
});

// ---- finding 4: persistRevision_ never builds the full input outside the lock ----
test('F4 persistRevision_ without the request input is refused and builds nothing', () => {
  const h = seeded('2026-12-30');
  h.week('2026-12-30');
  const [a] = unusedIds(h);
  let builds = 0;
  const real = h.sandbox.ApiPlan_buildInput_;
  h.sandbox.ApiPlan_buildInput_ = (/** @type {any[]} */ ...args) => { builds++; return real(...args); };
  const res = { source: 'llm_revision', gymId: 'GYM_A', timeBudgetMin: 45, revision: { state: 'approved' }, plan: { exercises: [{ kind: 'single', exerciseId: a, sets: [{}, {}, {}] }] } };
  const before = JSON.stringify(h.weekPlanRows());
  assert.equal(h.ev('ApiPlan_persistRevision_(Api_ss_(), {date:"2026-12-30"}, ' + JSON.stringify(res) + ')'), false);
  assert.equal(builds, 0);
  assert.equal(JSON.stringify(h.weekPlanRows()), before);
});

// ---- finding 5: one sheet-zone "today" helper everywhere ----
test('F5 no Session.getScriptTimeZone() is left in the server sources', () => {
  const dir = path.join(__dirname, '../server');
  const offenders = fs.readdirSync(dir).filter((f) => /\.gs$/.test(f) && /getScriptTimeZone/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(offenders, []);
});

test('F5 the week-plan trigger comment documents that the trigger hour runs on the script clock', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8');
  assert.ok(/script clock/i.test(src.slice(src.indexOf('function weekPlanTick_') - 900, src.indexOf('function weekPlanTick_'))), 'weekPlanTick_ comment names the script clock');
});

// ---- finding 6: day flags of settled past days ----
test('F6 an accepted plan on a day flagged unresolved/missed drops the stale flag', () => {
  for (const flag of ['unresolved', 'missed']) {
    const h = seeded('2026-12-30');
    h.week('2026-12-30');
    const row = h.stored(WEEK);
    row.plan.planWeek.days.find((/** @type {any} */ d) => d.date === '2026-12-28')[flag] = true;
    const hd = h.sheets.WeekPlan.data[0];
    h.sheets.WeekPlan.data[1][hd.indexOf('Plan_Json')] = JSON.stringify(row.plan);
    const res = h.accept('2026-12-28', ['EX_chest_11', 'EX_chest_12']);
    assert.ok(res.row, JSON.stringify(res));
    const d = dayOf(h.stored(WEEK).plan.planWeek, '2026-12-28');
    assert.equal(d.fixed, true);
    assert.equal(d[flag], undefined, flag + ' flag must not survive on a day that now has exercises');
  }
});

test('F6 planDay on a settled past day says so instead of "no available exercises"', () => {
  const h = seeded('2026-12-30');
  h.week('2026-12-30');
  const plan = h.stored(WEEK).plan.planWeek;
  /** @param {string} flag @returns {any} */
  const run = (flag) => {
    const days = plan.days.map((/** @type {any} */ d) => (d.date === '2026-12-28' ? Object.assign({}, d, { exercises: [], [flag]: true }) : d));
    const b = h.build('2026-12-28');
    return PlanCore.planDay(Object.assign({}, b.input, { frozenWeek: Object.assign({}, plan, { days }) }), b.params);
  };
  for (const flag of ['unresolved', 'missed']) {
    const r = run(flag);
    assert.equal(r.ok, false);
    assert.ok(!/Keine verfügbaren Übungen/.test(String(r.err)), flag + ': ' + r.err);
    assert.ok(/vergangen|trainiert/.test(String(r.err)), flag + ': ' + r.err);
  }
});

void ProposalCore;
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('catalog_review_fixes_2_test: ok');
