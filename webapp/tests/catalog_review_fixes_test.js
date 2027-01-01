// @ts-check
'use strict';
/**
 * Fixes for the catalogue week planner integration review (reports/cat-integration-review.md, findings 1-10).
 * Usage: node tests/catalog_review_fixes_test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHarness } = require('./week_adapter_harness.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

// ---- finding 1: source files are valid UTF-8 ----
test('F1 every server/client source file is valid UTF-8', () => {
  const bad = [];
  for (const dir of ['server', 'client', 'rules', 'tests']) {
    const full = path.join(__dirname, '..', dir);
    for (const f of fs.readdirSync(full)) {
      if (!/\.(js|gs|html|css)$/.test(f)) continue;
      try { new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(path.join(full, f))); } catch { bad.push(dir + '/' + f); }
    }
  }
  assert.deepEqual(bad, []);
});

const WEEK = '2026-12-25'; // Friday
/** Friday-Thursday week with three outlook days. @param {string} today @param {number} [n] catalogue size @param {{sheetTz?:string, scriptTz?:string}} [tz] @returns {any} */
function seeded(today, n = 12, tz) {
  const h = createHarness(Object.assign({ today }, tz || {}));
  h.seedCatalogue(n);
  h.outlook('2026-12-25'); h.outlook('2026-12-28'); h.outlook('2026-12-30');
  return h;
}
/** @param {any} planWeek @param {string} date @returns {any} */
const dayOf = (planWeek, date) => planWeek.days.find((/** @type {any} */ d) => d.date === date);
/** @param {any} day @returns {string[]} */
const idsOfDay = (day) => (day.exercises || []).map((/** @type {any} */ e) => e.exerciseId);
/** Catalogue ids no day of the stored week uses. @param {any} h @returns {string[]} */
function unusedIds(h) {
  const used = new Set(Object.values(h.idsByDate(h.stored(WEEK).plan.planWeek)).flat());
  return Array.from({ length: 12 }, (_, i) => 'EX_chest_' + (i + 1)).filter((id) => !used.has(id));
}

// ---- finding 2: ensure on a historical week without a stored row ----
test('F2 ensure treats a finished, never-stored week as skipped, not PLAN_FAILED', () => {
  const h = seeded('2027-01-12'); // the week of 2026-12-25 is over
  const res = h.ev("ApiWeekPlan_ensure_(Api_ss_(), '2026-12-28', '2026-12-28')");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.weeks[0].skipped, true);
  assert.equal(h.weekPlanRows().length, 0, 'nothing is written for a finished week');
  assert.doesNotThrow(() => h.ev("ApiWeekPlan_ensureOrThrow_(Api_ss_(), '2026-12-28', '2026-12-28')"));
});

// ---- finding 3: an approved revision respects the once-per-week rule and keeps kind/superset ----
/** @param {any} h @param {string} date @param {any[]} exercises @returns {any} */
function persist(h, date, exercises) {
  const res = { source: 'llm_revision', gymId: 'GYM_A', timeBudgetMin: 45, revision: { state: 'approved' }, plan: { exercises } };
  return h.ev('ApiPlan_persistRevision_(Api_ss_(), ' + JSON.stringify({ date }) + ', ' + JSON.stringify(res) + ', ApiPlan_buildInput_(Api_ss_(), {date:' + JSON.stringify(date) + ', accepted:[], weekView:true}))'); // b = the request build, as ApiPlan_run_ passes it
}
/** @param {string} id @param {number} n @returns {any} */
const single = (id, n) => ({ kind: 'single', exerciseId: id, sets: Array.from({ length: n }, () => ({})) });

test('F3 a revision with an exercise already performed earlier this week is saved (cross-day repeat allowed)', () => {
  const h = seeded('2026-12-30');
  h.week('2026-12-30');
  const free = unusedIds(h);
  h.log('2026-12-28', free[0], 2); // performed on Monday
  assert.equal(persist(h, '2026-12-30', [single(free[0], 3), single(free[1], 3)]), true);
  assert.equal(dayOf(h.stored(WEEK).plan.planWeek, '2026-12-30').fixed, true, 'revision day was saved');
});

test('F3 a saved revision keeps superset groups and multi/iso kinds', () => {
  const h = seeded('2026-12-30');
  h.week('2026-12-30');
  const [a, b, c] = unusedIds(h);
  h.add('ExerciseMuscle', { Exercise_ID: c, Muscle: 'Triceps', Role: 'indirect' });
  const sup = { kind: 'superset', parts: [{ exerciseId: a }, { exerciseId: b }], rounds: [{ parts: [{}, {}] }, { parts: [{}, {}] }, { parts: [{}, {}] }] };
  assert.equal(persist(h, '2026-12-30', [sup, single(c, 3)]), true);
  const d = dayOf(h.stored(WEEK).plan.planWeek, '2026-12-30');
  const by = Object.fromEntries(d.exercises.map((/** @type {any} */ e) => [e.exerciseId, e]));
  assert.equal(by[a].supersetGroup, [a, b].sort().join('+'));
  assert.equal(by[b].supersetGroup, [a, b].sort().join('+'));
  assert.equal(by[c].kind, 'multi');
  assert.equal(by[a].kind, 'iso');
  assert.equal(by[c].supersetGroup, '');
});

// ---- finding 4: one "today" helper, sheet time zone ----
test('F4 today is the sheet date everywhere (script zone differs, late evening UTC)', () => {
  const h = createHarness({ today: '2026-12-30', sheetTz: 'UTC', scriptTz: 'Pacific/Auckland' });
  h.seedCatalogue(6); h.outlook('2026-12-25'); h.outlook('2026-12-28'); h.outlook('2026-12-30');
  h.setNow('2026-12-30T23:30:00Z'); // sheet: 12-30, script zone: 12-31
  assert.equal(h.ev('ApiPlan_today_(Api_ss_())'), '2026-12-30');
  const env = h.ev('api_weekPlan({})');
  const day = (env.data || env).days.find((/** @type {any} */ d) => d.date === '2026-12-30');
  assert.ok(day, JSON.stringify(env).slice(0, 300));
  assert.equal(!!day.past, false, '12-30 is still today in the sheet zone');
});

test('F4 no script-zone "today" is left in the planner sources', () => {
  for (const f of ['Api_plan.gs', 'Api_jobs.gs', 'Api_proposals.gs']) {
    const src = fs.readFileSync(path.join(__dirname, '../server', f), 'utf8');
    assert.ok(!/getScriptTimeZone/.test(src), f + ' still uses Session.getScriptTimeZone()');
  }
});

// ---- finding 5: freezeSave_ ----
test('F5a an accept that lands between load and save of a re-plan is never overwritten', () => {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  const pick = unusedIds(h).slice(0, 2);
  h.outlook('2026-12-31'); // forces a recompute on the next fetch
  let injected = false;
  h.sandbox.ApiJobs_withLock_ = (/** @type {() => any} */ fn) => { if (!injected) { injected = true; assert.ok(h.accept('2026-12-28', pick).row); } return fn(); };
  h.week('2026-12-25');
  assert.ok(injected);
  const plan = h.stored(WEEK).plan.planWeek;
  assert.deepEqual(idsOfDay(dayOf(plan, '2026-12-28')), pick, 'the accepted day survived the re-plan');
  assert.equal(dayOf(plan, '2026-12-28').fixed, true);
  const all = Object.values(h.idsByDate(plan)).flat();
  assert.equal(new Set(all).size, all.length, 'no duplicate ids');
});

test('F5b a busy lock falls back to the stored week when one exists (ensure is ok, stale)', () => {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  const stored = JSON.stringify(h.weekPlanRows());
  h.outlook('2026-12-31');
  h.sandbox.ApiJobs_withLock_ = () => ({ busy: true });
  const res = h.ev("ApiWeekPlan_ensure_(Api_ss_(), '2026-12-25', '2026-12-25')");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.weeks[0].stale, true);
  assert.equal(JSON.stringify(h.weekPlanRows()), stored);
});

test('F5b a busy lock without any stored week still fails (nothing to fall back to)', () => {
  const h = seeded('2026-12-25');
  h.sandbox.ApiJobs_withLock_ = () => ({ busy: true });
  const res = h.ev("ApiWeekPlan_ensure_(Api_ss_(), '2026-12-25', '2026-12-25')");
  assert.equal(res.ok, false);
  assert.equal(res.weeks[0].code, 'unsaved');
});

test('F5c a day with logged sets of an unresolved exercise is not marked missed', () => {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  h.add('Sessions', { Session_ID: 'S_u', Date: '2026-12-25', Gym_ID: 'GYM_A', Status: 'finished', Session_Min: 20 });
  h.add('Sets', { Set_ID: 'set_u1', Session_ID: 'S_u', Date: '2026-12-25', Exercise_ID: '', Exercise_Typed: 'Mystery press', Set_No: 1, Role: 'work', Status: 'done', RIR: 2, Reps: 10, Weight_Kg: 50 });
  h.setToday('2026-12-30');
  h.outlook('2026-12-31'); // forces a re-plan
  h.week('2026-12-30');
  const d = dayOf(h.stored(WEEK).plan.planWeek, '2026-12-25');
  assert.notEqual(d.missed, true, 'the day was trained');
});

test('F5d a fixed id already performed earlier this week is kept without fixed_day_performed conflict', () => {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  const [a, b] = unusedIds(h);
  assert.ok(h.accept('2026-12-30', [a, b]).row);
  h.log('2026-12-28', a, 2); // performed on Monday, after the accept
  h.setToday('2026-12-30');
  h.week('2026-12-30');
  const st = h.stored(WEEK).plan.planWeek;
  const d = dayOf(st, '2026-12-30');
  assert.ok(!(d.conflict || []).includes('Übung'), JSON.stringify(d.conflict));
  assert.ok(!st.warnings.some((/** @type {any} */ w) => w.code === 'fixed_day_performed'), JSON.stringify(st.warnings));
  assert.deepEqual(idsOfDay(d), [a, b], 'the day itself stays unchanged');
});

// ---- finding 6: the reason of an accepted-day row survives the first plan ----
test('F6 the first plan over an accepted-day row keeps Reason accepted_day', () => {
  const h = seeded('2026-12-28');
  assert.ok(h.accept('2026-12-30', ['EX_chest_11', 'EX_chest_12']).row);
  assert.equal(h.stored(WEEK).Reason, 'accepted_day');
  h.week('2026-12-28');
  assert.equal(h.stored(WEEK).Reason, 'accepted_day');
});

// ---- finding 7: build input returns the merged schedule ----
test('F7 a fixed day missing from the live outlook is part of the returned weekPlan and weekDay', () => {
  const h = seeded('2026-12-28');
  assert.ok(h.accept('2026-12-30', ['EX_chest_11', 'EX_chest_12']).row);
  const od = h.sheets.OutlookDays.data; od[3][od[0].indexOf('Training')] = 'no'; // 12-30 no longer a training day
  const b = h.ev("ApiPlan_buildInput_(Api_ss_(), {date:'2026-12-30', accepted:[], weekView:true})");
  assert.ok(b.weekPlan.some((/** @type {any} */ d) => d.date === '2026-12-30'), 'weekPlan carries the fixed day');
  assert.ok(b.weekDay && b.weekDay.date === '2026-12-30', 'weekDay resolves');
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('catalog_review_fixes_test: ok');
