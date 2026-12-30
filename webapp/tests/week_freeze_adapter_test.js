// @ts-check
'use strict';
/**
 * B1-B3 (catalogue week planner): freeze / today / accepted-day persistence of the REAL Api_plan.gs adapter against in-memory sheets.
 * Usage: node tests/week_freeze_adapter_test.js
 */
const assert = require('node:assert/strict');
const { createHarness } = require('./week_adapter_harness.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const WEEK = '2026-12-25'; // Friday
/** Friday-Thursday week, three outlook days, six chest exercises. @param {string} today */
function seeded(today) {
  const h = createHarness({ today });
  h.seedCatalogue(6);
  h.outlook('2026-12-25'); h.outlook('2026-12-28'); h.outlook('2026-12-30');
  return h;
}

// ---- B1 ----
test('B1 logging a set does not change the frozen week: same exercises, same Rev, no config_changed', () => {
  const h = seeded('2026-12-25');
  const rp = h.sheets.RuleParams.data; const pi = rp[0].indexOf('Param_ID'), vi = rp[0].indexOf('Value');
  rp.forEach((/** @type {any[]} */ r) => { if (r[pi] === 'week.replan.load_sets' || r[pi] === 'week.replan.time_min') r[vi] = 999; });
  const first = h.week('2026-12-25');
  const before = h.stored(WEEK);
  assert.ok(before, 'week frozen on first call');
  const idsBefore = h.idsByDate(before.plan.planWeek);
  const dayId = idsBefore['2026-12-25'][0];
  // a log within the deviation tolerance must not touch the freeze (a larger deviation replans via weekDeviation, tested separately)
  h.log('2026-12-25', dayId, 1);
  h.setToday('2026-12-28');
  h.week('2026-12-28');
  const after = h.stored(WEEK);
  assert.equal(after.Reason, before.Reason, 'reason must not become config_changed');
  assert.equal(Number(after.Rev), Number(before.Rev), 'Rev unchanged by a logged set');
  assert.deepEqual(h.idsByDate(after.plan.planWeek), idsBefore);
  assert.ok(first.days.length >= 3);
});

test('B1 a gym change on an outlook day still re-plans the week (outlook input stays in the fingerprint)', () => {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  const rev = Number(h.stored(WEEK).Rev);
  h.sheets.OutlookDays.data[3][h.sheets.OutlookDays.data[0].indexOf('Gym_ID')] = 'GYM_B';
  h.week('2026-12-25');
  assert.ok(Number(h.stored(WEEK).Rev) > rev);
});

test('B1 catalogue change (new exercise) still re-plans the week', () => {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  const rev = Number(h.stored(WEEK).Rev);
  h.add('Exercises', { Exercise_ID: 'EX_chest_7', Name_Canonical: 'Chest 7', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' });
  h.add('ExerciseMuscle', { Exercise_ID: 'EX_chest_7', Muscle: 'Chest', Role: 'direct' });
  h.week('2026-12-25');
  assert.ok(Number(h.stored(WEEK).Rev) > rev);
});

test('B1 a historical week is never rewritten, even when its inputs changed afterwards', () => {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  const snapshot = JSON.stringify(h.weekPlanRows());
  h.setToday('2027-01-05'); // the week is over
  h.add('Gyms', { Gym_ID: 'GYM_C', Name: 'C', Equipment_Class: 'full', Has_Rack: true }); // planner config changes
  h.sheets.OutlookDays.data[2][h.sheets.OutlookDays.data[0].indexOf('Time_Budget_Min')] = 30; // outlook of the old week edited
  h.week('2026-12-25');
  h.day('2026-12-28');
  assert.equal(JSON.stringify(h.weekPlanRows()), snapshot);
});

// ---- B2 ----
/** @param {any} planWeek @returns {string[]} every exercise id of the week, flattened */
const allIds = (planWeek) => Object.values(/** @type {Record<string,string[]>} */ (idsOf(planWeek))).flat();
/** @param {any} planWeek @returns {Record<string,string[]>} */
function idsOf(planWeek) { const o = /** @type {Record<string,string[]>} */ ({}); (planWeek.days || []).forEach((/** @type {any} */ d) => { o[String(d.date)] = (d.exercises || []).map((/** @type {any} */ e) => e.exerciseId); }); return o; }

test('B2 first plan on a Wednesday starts today: past outlook days get no exercises, no duplicate ids', () => {
  const h = seeded('2026-12-30');
  h.week('2026-12-30');
  const ids = idsOf(h.stored(WEEK).plan.planWeek);
  assert.deepEqual(ids['2026-12-25'] || [], [], 'Friday is past: nothing planned');
  assert.deepEqual(ids['2026-12-28'] || [], [], 'Monday is past: nothing planned');
  assert.ok((ids['2026-12-30'] || []).length > 0, 'today is planned');
  const all = allIds(h.stored(WEEK).plan.planWeek);
  assert.equal(new Set(all).size, all.length, 'no duplicate exercise ids');
});

test('B2 "today" is the script date, not the request date', () => {
  const h = seeded('2026-12-30');
  h.week('2026-12-25'); // client asks for the Friday while the script clock says Wednesday
  const ids = idsOf(h.stored(WEEK).plan.planWeek);
  assert.deepEqual(ids['2026-12-25'] || [], []);
  assert.ok((ids['2026-12-30'] || []).length > 0);
});

test('B2 a missed day stays empty and marked after a re-plan; logged day keeps only what was done', () => {
  const h = seeded('2026-12-25');
  h.week('2026-12-25');
  const ids0 = idsOf(h.stored(WEEK).plan.planWeek);
  const done = ids0['2026-12-25'][0];
  h.log('2026-12-25', done, 3);
  h.setToday('2026-12-30'); // Monday was skipped
  h.outlook('2026-12-31'); // outlook change forces a re-plan
  h.week('2026-12-30');
  const plan = h.stored(WEEK).plan.planWeek;
  const days = Object.fromEntries(plan.days.map((/** @type {any} */ d) => [d.date, d]));
  assert.deepEqual(days['2026-12-25'].exercises.map((/** @type {any} */ e) => e.exerciseId), [done], 'logged day keeps the performed exercise only');
  assert.deepEqual(days['2026-12-28'].exercises, [], 'missed day is empty');
  assert.equal(days['2026-12-28'].missed, true, 'missed day is marked');
  const all = allIds(plan);
  assert.equal(new Set(all).size, all.length, 'no duplicate exercise ids');
});

// ---- B3 ----
/** Exercise ids of the catalogue that no day of the stored week uses. @param {any} h @param {string} weekStart @returns {string[]} */
function unusedIds(h, weekStart) {
  const used = new Set(Object.values(h.idsByDate(h.stored(weekStart).plan.planWeek)).flat());
  return Array.from({ length: 12 }, (_, i) => 'EX_chest_' + (i + 1)).filter((id) => !used.has(id));
}
/** @param {string} today @returns {any} */
function seededBig(today) {
  const h = createHarness({ today });
  h.seedCatalogue(12);
  h.outlook('2026-12-25'); h.outlook('2026-12-28'); h.outlook('2026-12-30');
  return h;
}
/** @param {any} planWeek @param {string} date @returns {any} */
const dayOf = (planWeek, date) => planWeek.days.find((/** @type {any} */ d) => d.date === date);

test('B3 an accepted day survives a logged set and the deviation re-plan that follows', () => {
  const h = seededBig('2026-12-25');
  h.week('2026-12-25');
  const pick = unusedIds(h, WEEK).slice(0, 2);
  assert.equal(pick.length, 2, 'test needs two free catalogue ids');
  assert.ok(h.accept('2026-12-28', pick).row, 'accept works');
  const planned = h.idsByDate(h.stored(WEEK).plan.planWeek);
  h.log('2026-12-25', planned['2026-12-25'][0], 1); // far below plan: forces a deviation re-plan on the next fetch
  h.setToday('2026-12-28');
  h.week('2026-12-28');
  const st = h.stored(WEEK);
  assert.match(String(st.Reason), /^deviation_/, 're-plan actually happened');
  assert.deepEqual(dayOf(st.plan.planWeek, '2026-12-28').exercises.map((/** @type {any} */ e) => e.exerciseId), pick, 'accepted exercises survive');
  assert.equal(dayOf(st.plan.planWeek, '2026-12-28').fixed, true);
});

test('B3 the ids of an accepted day are reserved for the other days of a re-plan', () => {
  const h = seededBig('2026-12-25');
  h.week('2026-12-25');
  const pick = unusedIds(h, WEEK).slice(0, 2);
  h.accept('2026-12-30', pick);
  h.outlook('2026-12-31'); // outlook change forces a recompute
  h.week('2026-12-25');
  const plan = h.stored(WEEK).plan.planWeek;
  const all = Object.values(h.idsByDate(plan)).flat();
  assert.equal(new Set(all).size, all.length, 'no duplicate ids');
  assert.deepEqual(dayOf(plan, '2026-12-30').exercises.map((/** @type {any} */ e) => e.exerciseId), pick);
});

test('B3 accept without an existing week row leaves a valid hashed state and the next plan keeps the day', () => {
  const h = seededBig('2026-12-28');
  const pick = ['EX_chest_11', 'EX_chest_12'];
  assert.ok(h.accept('2026-12-30', pick).row);
  assert.equal(h.weekPlanRows().length, 1);
  h.week('2026-12-28');
  const st = h.stored(WEEK);
  assert.match(String(st.Outlook_Hash), /^[0-9a-f]+\.[0-9a-f]+/i, 'row carries a real outlook.config hash after the next plan');
  const plan = st.plan.planWeek;
  assert.deepEqual(dayOf(plan, '2026-12-30').exercises.map((/** @type {any} */ e) => e.exerciseId), pick);
  const all = Object.values(h.idsByDate(plan)).flat();
  assert.equal(new Set(all).size, all.length, 'no duplicate ids');
  const rev = Number(st.Rev);
  h.week('2026-12-28');
  assert.equal(Number(h.stored(WEEK).Rev), rev, 'the hashed state is stable: no re-plan on the next fetch');
});

test('B3 changing gym, budget or training of an accepted day reports a conflict and keeps the day', () => {
  const od = (/** @type {any} */ h) => ({ rows: h.sheets.OutlookDays.data, col: (/** @type {string} */ n) => h.sheets.OutlookDays.data[0].indexOf(n) });
  /** @type {Array<[string, string, any, string]>} */
  const cases = [['Gym_ID', 'gym', 'GYM_B', 'Gym'], ['Time_Budget_Min', 'budget', 90, 'Zeitbudget'], ['Training', 'training', 'no', 'Training']];
  cases.forEach(([col, label, value, kind]) => {
    const h = seededBig('2026-12-25');
    h.week('2026-12-25');
    const pick = unusedIds(h, WEEK).slice(0, 2);
    h.accept('2026-12-30', pick);
    const o = od(h); o.rows[3][o.col(col)] = value; // the 12-30 outlook row
    h.week('2026-12-25');
    const plan = h.stored(WEEK).plan.planWeek;
    const d = dayOf(plan, '2026-12-30');
    assert.deepEqual(d.exercises.map((/** @type {any} */ e) => e.exerciseId), pick, label + ': accepted day kept');
    assert.ok(h.stored(WEEK).plan.weekPlan.some((/** @type {any} */ x) => x.date === '2026-12-30'), label + ': accepted day stays in the stored schedule');
    assert.ok((d.conflict || []).includes(kind), label + ': day flagged ' + kind + ' (' + JSON.stringify(d.conflict) + ')');
    assert.ok((plan.warnings || []).some((/** @type {any} */ w) => String(w.code || w).includes('fixed_day_conflict')), label + ': warning reported');
  });
});

// ---- B3: an approved LLM revision is saved at once (user decision), as a fixed day ----
/** @param {any} h @param {string} date @param {string[]} ids @param {string} [state] @returns {any} */
function persistRevision(h, date, ids, state = 'approved') {
  const res = { source: 'llm_revision', gymId: 'GYM_A', timeBudgetMin: 45, revision: { state },
    plan: { exercises: ids.map((id) => ({ exerciseId: id, kind: 'iso', sets: [{}, {}, {}] })) } };
  return h.ev('ApiPlan_persistRevision_(Api_ss_(), ' + JSON.stringify({ date }) + ', ' + JSON.stringify(res) + ', ApiPlan_buildInput_(Api_ss_(), {date:' + JSON.stringify(date) + ', accepted:[], weekView:true}))'); // b = the request build, as ApiPlan_run_ passes it
}

test('B3 an approved revision for today is saved at once as a fixed day and survives a re-plan', () => {
  const h = seededBig('2026-12-30');
  h.week('2026-12-30');
  const pick = unusedIds(h, WEEK).slice(0, 2);
  persistRevision(h, '2026-12-30', pick);
  let d = dayOf(h.stored(WEEK).plan.planWeek, '2026-12-30');
  assert.deepEqual(d.exercises.map((/** @type {any} */ e) => e.exerciseId), pick);
  assert.equal(d.fixed, true); assert.equal(d.fixedBy, 'revision');
  h.outlook('2026-12-31'); // forces a re-plan
  h.week('2026-12-30');
  d = dayOf(h.stored(WEEK).plan.planWeek, '2026-12-30');
  assert.deepEqual(d.exercises.map((/** @type {any} */ e) => e.exerciseId), pick, 'revision survives the re-plan');
});

test('B3 a revision that is not approved, or is for a past day, is not saved', () => {
  const h = seededBig('2026-12-30');
  h.week('2026-12-30');
  const before = JSON.stringify(h.weekPlanRows());
  const pick = unusedIds(h, WEEK).slice(0, 2);
  persistRevision(h, '2026-12-30', pick, 'rejected');
  persistRevision(h, '2026-12-28', pick);
  assert.equal(JSON.stringify(h.weekPlanRows()), before);
});

test('B3 a revision that would duplicate an exercise of another day is not saved (day view stays valid)', () => {
  const h = seededBig('2026-12-30');
  h.week('2026-12-30');
  const ids = h.idsByDate(h.stored(WEEK).plan.planWeek);
  const other = Object.keys(ids).find((k) => k !== '2026-12-30' && ids[k].length);
  const before = JSON.stringify(h.weekPlanRows());
  if (other) persistRevision(h, '2026-12-30', [ids[other][0]]);
  assert.equal(JSON.stringify(h.weekPlanRows()), before);
});

if (failed) { console.log('\n' + failed + ' failed'); process.exit(1); }
console.log('\nweek_freeze_adapter_test: all passed');
