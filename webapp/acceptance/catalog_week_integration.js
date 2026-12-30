// @ts-check
'use strict';
/**
 * Red-phase integration and retrofit contracts. Real pure modules and Apps Script
 * adapters run against in-memory sheet data; no real Apps Script deployment is exercised.
 * Run explicitly: node acceptance/catalog_week_integration.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const OutlookCore = require('../server/outlook_core.js');
const PlanCore = require('../server/plan_core.js');
const ReviewCore = require('../server/review_core.js');
const PlanRevisionCore = require('../server/plan_revision_core.js');
const ProposalCore = require('../server/proposal_core.js');
const FormCore = require('../server/form_core.js');
const Picker = require('../client/picker.js');
const ReviewFactsCore = require('../server/review_facts_core.js');
const volumeAdapter = require('../rules/volumeAdapter.js');
const volumeWeek = require('../rules/volumeWeek.js');
const { estimateMinutes } = require('../rules/estimateMinutes.js');
const { validatePlan } = require('../rules/validatePlan.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { applyReadiness } = require('../rules/applyReadiness.js');
const ApiCore = require('../server/api_core.js');

let failures = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures++; console.error('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); }
}

const tabs = require('../schema/tabs.json').tabs;
/** @param {string} name */
function header(name) {
  const tab = tabs.find((t) => t.tab === name);
  assert.ok(tab, 'missing schema tab: ' + name);
  return tab.columns.map((c) => c.name);
}

/** @param {string} tab */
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
        getValues: () => Array.from({ length: nr }, (_, i) =>
          Array.from({ length: nc }, (_, j) => (data[r - 1 + i] || [])[c - 1 + j] ?? ''))
      };
    },
    getRangeList(/** @type {string[]} */ list) {
      return { getRanges: () => list.map((a) => {
        const [r, c, nr, nc] = a.split(',').map(Number);
        return sh.getRange(r, c, nr, nc);
      }) };
    }
  };
  return sh;
}

/** Real plan input adapter, with sheet I/O replaced by in-memory tables. */
function harness() {
  /** @type {Record<string, any>} */ const sheets = {};
  ['Cycle', 'Config', 'OutlookDays', 'PlanSessions', 'Sets', 'Sessions', 'RuleParams',
    'Exercises', 'ExerciseMuscle', 'GymEquipment', 'Gyms', 'EquipmentCatalog', 'Preferences', 'Readiness']
    .forEach((name) => { sheets[name] = sheet(name); });
  /** @param {string} tab @param {Record<string, any>} row */
  function add(tab, row) {
    sheets[tab].data.push(header(tab).map((key) => row[key] ?? ''));
  }
  add('Config', { Key: 'plan.lower_muscles', Value: '["Quads"]' });
  add('RuleParams', { Param_ID: 'time.cap.weekday', Value: 60, Status: 'active' });
  add('RuleParams', { Param_ID: 'time.cap.weekend', Value: 75, Status: 'active' });
  add('Cycle', { Key: 'split_json', Value: '{"Tue":"Pull"}' });
  const ss = { getSheetByName: (/** @type {string} */ name) => sheets[name] || null, getSpreadsheetTimeZone: () => 'UTC' };
  const sandbox = vm.createContext({
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, isNaN, encodeURIComponent,
    SCHEMA_V: 1, BUILD_ID: 'test', ApiCore, PlanCore, ReviewCore, OutlookCore,
    Rules: { tableObjects: volumeAdapter.tableObjects, isoDateCell: volumeAdapter.isoDateCell,
      buildVolumeInput: volumeAdapter.buildVolumeInput, weekOf: volumeWeek.weekOf, volumeWeek: volumeWeek.volumeWeek,
      estimateMinutes, validatePlan },
    SpreadsheetApp: { openById: () => ss, getActive: () => ss },
    Session: { getActiveUser: () => ({ getEmail: () => 'owner@example.test' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    Utilities: { formatDate: (/** @type {Date} */ d) => d.toISOString().slice(0, 10) }
  });
  for (const name of ['Api.gs', 'Api_config.gs', 'Api_plan.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', name), 'utf8'), sandbox, { filename: name });
  }
  Object.assign(sandbox, {
    Api_ss_: () => ss,
    Api_log_: () => {},
    ApiScreens_muscleGroups_: () => [{ Muscle: 'Chest', Name_DE: 'Brust', Core: true }],
    ApiJobs_readTable_: (/** @type {any} */ sh) => ({
      header: sh.data[0], rows: sh.data.slice(1).map((/** @type {any[]} */ row) =>
        Object.fromEntries(sh.data[0].map((/** @type {string} */ key, /** @type {number} */ i) => [key, row[i]])))
    })
  });
  return {
    add,
    build: (/** @type {string} */ date) => vm.runInContext(
      'ApiPlan_buildInput_(Api_ss_(), {date:' + JSON.stringify(date) + ', accepted:[]})', sandbox),
    week: (/** @type {string} */ date) => vm.runInContext(
      'ApiPlan_weekPlan_(Api_ss_(), ' + JSON.stringify(date) + ')', sandbox),
    day: (/** @type {string} */ date) => vm.runInContext(
      'ApiPlan_run_(Api_ss_(), {date:' + JSON.stringify(date) + ', accepted:[]})', sandbox)
  };
}

test('B01 real adapter plans explicit Monday, not legacy Tuesday', () => {
  const h = harness();
  h.add('OutlookDays', { Date: '2026-12-28', Training: 'yes', Gym_ID: 'GYM_A', Time_Budget_Min: 45 });
  h.add('OutlookDays', { Date: '2026-12-29', Training: 'no' });
  h.add('OutlookDays', { Date: '2026-12-30', Training: 'auto' });
  const built = h.build('2026-12-28');
  assert.ok(built.input, JSON.stringify(built));
  assert.deepEqual(Array.from(built.weekPlan, (/** @type {any} */ d) => d.date), ['2026-12-28']);
  assert.equal(built.weekPlan[0].gymId, 'GYM_A');
  assert.equal(built.weekPlan[0].minutes, 45);
});

test('B02 yes without gym or time budget is rejected or explicitly diagnosed', () => {
  const h = harness();
  h.add('OutlookDays', { Date: '2026-12-28', Training: 'yes' });
  let built;
  try { built = h.build('2026-12-28'); }
  catch (e) {
    const message = String(e && /** @type {Error} */ (e).message);
    assert.match(message, /gym|budget|minute|zeit/i, message);
    return;
  }
  const messages = JSON.stringify([built.err, built.warnings, built.input && built.input.splitWarnings]);
  assert.match(messages, /gym|budget|minute|zeit/i, messages);
});

test('B07 a no-training today does not erase the future week from the weekly view', () => {
  const h = harness();
  h.add('OutlookDays', { Date: '2026-12-28', Training: 'no' });
  h.add('OutlookDays', { Date: '2026-12-30', Training: 'yes', Gym_ID: 'GYM_A', Time_Budget_Min: 45 });
  const week = h.week('2026-12-28');
  assert.ok(week.days.some((/** @type {any} */ day) => day.date === '2026-12-30'), JSON.stringify(week));
});

test('B08 week view and day start use the same exercise IDs and sets', () => {
  const h = harness();
  const ruleValues = {
    'corridor.target.min': 4, 'corridor.target.max': 8, 'corridor.ok.min': 4, 'corridor.ok.max': 8,
    'indirect.weight': 0.5, 'hard_set.max_rir': 4, 'session.group_cap': 8,
    'est.multi.min': 3.75, 'est.iso.min': 2, 'est.superset_round.min': 3.75, 'est.overhead.min': 8
  };
  Object.entries(ruleValues).forEach(([key, value]) => h.add('RuleParams', { Param_ID: key, Value: value, Status: 'active' }));
  h.add('Gyms', { Gym_ID: 'GYM_A', Name: 'A', Equipment_Class: 'full', Has_Rack: true });
  h.add('Exercises', { Exercise_ID: 'EX_chest_a', Name_Canonical: 'Chest A', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' });
  h.add('ExerciseMuscle', { Exercise_ID: 'EX_chest_a', Muscle: 'Chest', Role: 'direct' });
  h.add('OutlookDays', { Date: '2026-12-28', Training: 'yes', Gym_ID: 'GYM_A', Time_Budget_Min: 45 });
  const week = h.week('2026-12-28');
  const entry = week.days.find((/** @type {any} */ day) => day.date === '2026-12-28');
  assert.ok(entry && entry.exercises && entry.exercises.length, JSON.stringify(week));
  const day = h.day('2026-12-28');
  assert.ok(day.plan && day.plan.exercises && day.plan.exercises.length, JSON.stringify(day));
  const fromDay = day.plan.exercises.flatMap((/** @type {any} */ e) => e.kind === 'superset'
    ? e.parts.map((/** @type {any} */ p, /** @type {number} */ i) => ({ exerciseId: p.exerciseId,
      sets: e.rounds.filter((/** @type {any} */ r) => r.parts[i]).length }))
    : [{ exerciseId: e.exerciseId, sets: e.sets.length }]);
  const fromWeek = entry.exercises.map((/** @type {any} */ e) => ({ exerciseId: e.exerciseId, sets: e.sets }));
  assert.deepEqual(JSON.parse(JSON.stringify(fromWeek)), JSON.parse(JSON.stringify(fromDay)));
});

test('B09 AI revision cannot introduce an exercise performed on another day', () => {
  const current = { plan: { date: '2026-12-28', sessionType: 'Other', gymId: 'GYM_A', timeBudgetMin: 45 } };
  const draft = { sessions: [{ date: '2026-12-28', type: 'Other', gym: 'GYM_A',
    rows: [{ exercise_id: 'EX_chest_a', sets: 2, reps: '8' }] }] };
  const out = PlanRevisionCore.inputFromDraft(draft, { templates: [], weekExerciseDates: { EX_chest_a: ['2026-12-25'] } }, current);
  assert.equal(out.ok, false, 'revision must not bypass the weekly uniqueness validator');
});

test('B09 accepted daily proposal does not write another PlanSessions template', () => {
  const payload = { scope: 'daily', schemaV: 1, sessions: [{ date: '2026-12-28', type: 'Other', gym: 'GYM_A',
    rows: [{ exercise_id: 'EX_chest_a', sets: 2, reps: '8' }] }] };
  const proposal = { Proposal_ID: 'P1', Kind: 'daily_plan', Status: 'pending', Payload_Json: JSON.stringify(payload),
    Validation_Json: '{"passed":true}', Rev: 1 };
  const out = ProposalCore.decide(proposal, { decision: 'accept', baseRev: 1, nowIso: '2026-12-25T10:00:00Z' }, {
    exercises: [{ Exercise_ID: 'EX_chest_a', Name_DE: 'Brust', Mapping_Status: 'mapped' }],
    preferences: [], aliases: [], changeLog: [], dailyPlanSchedule: { date: '2026-12-28', gymId: 'GYM_A', minutes: 45 },
    validateDailyPlan: () => null, newId: (/** @type {string} */ p) => p + '_1'
  });
  assert.ok(out.ok, JSON.stringify(out));
  assert.ok(!out.writes.some((/** @type {any} */ w) => w.tab === 'PlanSessions'), JSON.stringify(out.writes));
  assert.ok(out.writes.some((/** @type {any} */ w) => w.tab === 'WeekPlan'), 'accepted plan updates the common week');
});

test('B09 catalogue picker is not filtered by legacy template session types', () => {
  const catalogue = FormCore.formCatalog({
    exercises: [
      { Exercise_ID: 'EX_chest_a', Name_Canonical: 'Chest', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' },
      { Exercise_ID: 'EX_back_a', Name_Canonical: 'Back', Equipment_Type: 'dumbbell', Mapping_Status: 'mapped' }
    ],
    exerciseMuscle: [{ Exercise_ID: 'EX_chest_a', Muscle: 'Chest', Role: 'direct' },
      { Exercise_ID: 'EX_back_a', Muscle: 'Back', Role: 'direct' }],
    gyms: [{ Gym_ID: 'GYM_A', Name: 'A', Equipment_Class: 'full', Has_Rack: true }], gymEquipment: [],
    templates: [{ Session_Type: 'Push', Exercise_ID: 'EX_chest_a', Date: '2026-12-01', Pos: 1 }],
    weekdaySplit: { 5: 'Push' }
  });
  const ids = Picker.filterExercises(catalogue, { type: 'Push', gym: 'GYM_A' }).map((e) => e.exerciseId);
  assert.ok(ids.includes('EX_back_a'), 'all suitable catalogue exercises remain selectable without template filtering');
});

test('B09/B7 manual exercise addition of an already trained exercise is stored with a warning, never rejected', () => {
  const columns = Object.fromEntries(tabs.map((tab) => [tab.tab, tab.columns.map((c) => c.name)]));
  const schema = { params: { 'hard_set.max_rir': 4 },
    rules: { parseWeight, applyReadiness, weekOf: volumeWeek.weekOf }, assistedIds: {} };
  const op = { opId: 'ADD_1', type: 'exercise_add', createdAt: '2026-12-28T10:00:00Z',
    payload: { sessionId: 'SES1', slotId: 'SL1', exerciseId: 'EX_chest_a', sets: 2 } };
  const state = { opIds: {}, naturalKeys: [], changeLog: [], exerciseAlias: {},
    sessionDates: { SES1: '2026-12-28' }, weekExerciseDates: { EX_chest_a: ['2026-12-25'] } };
  const plan = ApiCore.planBatch([op], state, { columns, schema, nowIso: op.createdAt });
  assert.equal(plan.results[0].status, 'acked', 'a performed repeat is a fact: stored, not rejected (B7)');
  assert.equal((plan.appends.ChangeLog || []).length, 1);
  assert.ok(plan.results[0].stored.warnings.some((/** @type {any} */ w) => w.code === 'week_repeat'));
});

test('B13 legacy auto and override do not create a training day during retrofit', () => {
  const h = harness();
  h.add('OutlookDays', { Date: '2026-12-29', Training: 'auto', Gym_ID: 'GYM_A', Time_Budget_Min: 45, Session_Type_Override: 'Push' });
  const built = h.build('2026-12-29');
  assert.ok(!built.weekPlan.some((/** @type {any} */ day) => day.date === '2026-12-29'), JSON.stringify(built.weekPlan));
});

test('B13 replay of an old accepted plan neither disappears nor creates a new template', () => {
  const prior = [{ Proposal_ID: 'P1', Source: 'proposal', Entity: 'plan', Action: 'create', After_Json: JSON.stringify({
    date: '2026-12-28', type: 'Pull', rows: [{ Plan_Item_ID: 'PI_old', Date: '2026-12-28',
      Session_Type: 'Pull', Exercise_ID: 'EX_chest_a', Sets: 2 }]
  }) }];
  const proposal = { Proposal_ID: 'P1', Kind: 'daily_plan', Status: 'pending', Payload_Json: '{}',
    Validation_Json: '{"passed":true}', Rev: 1 };
  const replay = ProposalCore.decide(proposal, { decision: 'accept', baseRev: 1, nowIso: '2026-12-25T10:00:00Z' },
    { changeLog: prior });
  assert.ok(replay.ok, JSON.stringify(replay));
  assert.ok(replay.writes.length > 0, 'replay must not silently lose the accepted plan');
  assert.ok(replay.writes.every((/** @type {any} */ w) => w.tab !== 'PlanSessions'), JSON.stringify(replay.writes));
});

test('B14 legacy cached weekday mapping cannot dictate a training type', () => {
  try {
    Picker.reset({ weekdaySplit: { 1: 'push' }, sessionTypes: [{ key: 'push', label: 'Push' }] });
    assert.equal(Picker.weekdayType('2026-12-28'), '', 'old offline cache must not restore a weekday split');
  } finally { Picker.reset(null); }
});

test('B15 post-review compares the session start snapshot, not an updated week plan', () => {
  const session = { Session_ID: 'S1', Date: '2026-12-28', Gym_ID: 'GYM_A', Status: 'finished', Session_Min: 40, Time_Budget_Min: 45 };
  const result = ReviewFactsCore.collectFacts({
    session,
    sets: [{ Session_ID: 'S1', Exercise_ID: 'EX_back_a', Status: 'done', Set_No: 1, RIR: 2 }],
    planItems: [],
    planSnapshot: { date: '2026-12-28', exercises: [{ exerciseId: 'EX_chest_a', sets: 2, targetRir: '2' }] },
    params: {}, safetyKeywords: [], weekVolume: { total: 0, min: 0, max: 100 }
  });
  assert.ok(result.unplanned.some((/** @type {any} */ r) => r.exerciseId === 'EX_back_a'), JSON.stringify(result));
});

test('B06 volume history excludes warmups, skips and superseded rows', () => {
  const rows = [
    { Set_ID: 's1', Date: '2026-12-25', Exercise_ID: 'EX_chest_a', Status: 'done', Role: 'work', RIR: 2 },
    { Set_ID: 's2', Date: '2026-12-25', Exercise_ID: 'EX_chest_a', Status: 'done', Role: 'warmup', RIR: 2 },
    { Set_ID: 's3', Date: '2026-12-25', Exercise_ID: 'EX_chest_a', Status: 'skipped', Role: 'work', RIR: 2 },
    { Set_ID: 's4', Date: '2026-12-25', Exercise_ID: 'EX_chest_a', Status: 'done', Role: 'work', RIR: 2, Supersedes_ID: 's1' }
  ];
  const result = volumeWeek.volumeWeek({ rows, aliasMap: {},
    exerciseMap: { EX_chest_a: { direct: ['Chest'], indirect: [] } }, weekStart: '2026-12-25' },
  { 'hard_set.max_rir': 4, 'indirect.weight': 0.5, 'session.group_cap': 8 });
  assert.equal(result.byGroup.Chest, 1);
});

test('B03 weekly volume retains direct and weighted indirect counting', () => {
  const rows = [
    { Date: '2026-12-25', Exercise_ID: 'EX_press', Status: 'done', Role: 'work', RIR: 2 },
    { Date: '2026-12-25', Exercise_ID: 'EX_press', Status: 'done', Role: 'work', RIR: 2 }
  ];
  const result = volumeWeek.volumeWeek({ rows, aliasMap: {},
    exerciseMap: { EX_press: { direct: ['Chest'], indirect: ['Triceps'] } }, weekStart: '2026-12-25' },
  { 'hard_set.max_rir': 4, 'indirect.weight': 0.5, 'session.group_cap': 8 });
  assert.deepEqual(result.byGroup, { Chest: 2, Triceps: 1 });
});

test('B10 existing session cap is enforced by the shared validator', () => {
  const result = validatePlan({
    plan: { sessions: [{ date: '2026-12-28', weekday: 'Mon',
      exercises: [{ exerciseId: 'EX_chest_a', kind: 'iso', sets: 9 }] }] },
    ctx: { exerciseMap: { EX_chest_a: { direct: ['Chest'], indirect: [], Mapping_Status: 'mapped', Category: 'strength' } },
      coreGroups: ['Chest'], weekVolume: {}, preferences: [], dayBudgetMin: { Mon: 60 } }
  }, { 'hard_set.max_rir': 4, 'indirect.weight': 0.5, 'session.group_cap': 8,
    'time.cap.weekday': 60, 'time.cap.weekend': 60, 'est.multi.min': 3.75, 'est.iso.min': 2,
    'est.superset_round.min': 3.75, 'est.overhead.min': 8, 'corridor.ok.min': 4, 'corridor.ok.max': 20 });
  assert.ok(result.issues.some((i) => i.code === 'group_over_session_cap'), JSON.stringify(result));
});

test('B06 typed historical exercise resolves through existing aliases', () => {
  const result = volumeWeek.volumeWeek({
    rows: [{ Date: '2026-12-25', Exercise_Typed: '  Brust Übung ', Status: 'done', Role: 'work', RIR: 2 }],
    aliasMap: { 'brust übung': 'EX_chest_a' },
    exerciseMap: { EX_chest_a: { direct: ['Chest'], indirect: [] } }, weekStart: '2026-12-25'
  }, { 'hard_set.max_rir': 4, 'indirect.weight': 0.5, 'session.group_cap': 8 });
  assert.equal(result.byGroup.Chest, 1);
  assert.deepEqual(result.unmapped, []);
});

test('B16 follow-up uses the next explicit outlook day, skipping no and auto', () => {
  const outlook = [
    { Date: '2026-12-26', Training: 'no' },
    { Date: '2026-12-27', Training: 'auto' },
    { Date: '2026-12-28', Training: 'yes', Gym_ID: 'GYM_A', Time_Budget_Min: 45 }
  ];
  assert.equal(ReviewCore.nextTrainingDay('2026-12-25', /** @type {any} */ (outlook)), '2026-12-28');
});

test('B16 follow-up without an explicit future training day invents no date', () => {
  const outlook = [{ Date: '2026-12-26', Training: 'no' }];
  assert.equal(ReviewCore.nextTrainingDay('2026-12-25', /** @type {any} */ (outlook)), null);
});

test('B12 older target-only frozen data is not accepted as a concrete plan', () => {
  const hash = PlanCore.weekInputHash('2026-12-25', [], null, null);
  const stored = { Week_Start: '2026-12-25', Outlook_Hash: hash, Rev: 2,
    Plan_Json: JSON.stringify({ weekPlan: [{ date: '2026-12-28', type: 'Pull' }],
      planWeek: { ok: true, days: [{ date: '2026-12-28', targets: { Chest: 4 } }] } }) };
  assert.equal(PlanCore.freezeDecision({ weekStart: '2026-12-25', hash, stored }).action, 'recompute');
});

if (failures) { console.error('\n' + failures + ' integration contract(s) failed'); process.exitCode = 1; }
else console.log('\ncatalog_week_integration: all integration contracts passed');
