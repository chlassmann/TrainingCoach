// @ts-check
'use strict';
/**
 * FN-13 Apps Script adapter round trip: the REAL Api.gs / Api_jobs.gs / Api_screens.gs / Api_proposals.gs run in a vm against in-memory sheets
 * (headers from schema/tabs.json). Stubbed: SpreadsheetApp/LockService/CacheService/PropertiesService, Rules.tableObjects, Api_log_. NOT proven here: real
 * Sheets semantics (getRangeList, number formats, quotas), real lock contention. -> docs/webapp/handoff/E-0-user-checks.md. Usage: node tests/api_proposals_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');
const ProposalCore = require('../server/proposal_core.js');
const ScreensCore = require('../server/screens_core.js');
const PlanCore = require('../server/plan_core.js');
const { volumeWeek, weekOf } = require('../rules/volumeWeek.js');
const { buildVolumeInput, isoDateCell } = require('../rules/volumeAdapter.js');
const { estimateMinutes } = require('../rules/estimateMinutes.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
/** @param {string} tab @returns {string[]} */
const headerOf = (tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet: just what Api.gs / Api_jobs.gs call. A1 notation is replaced by an encoded "r,c,nr,nc". @param {string[]} header */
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

/** @param {any[]=} proposals @param {any[]=} prefs @returns {any} */
function harness(proposals, prefs) {
  /** @type {Record<string, any>} */ const sheets = {};
  ['Proposals', 'Preferences', 'ChangeLog', 'MuscleGroups', 'RuleParams', 'Sets', 'ExerciseAlias', 'ExerciseMuscle', 'Exercises', 'WeekPlan', 'Gyms', 'GymEquipment', 'OutlookDays'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  /** @param {string} tab @param {any[]} rows */
  const seed = (tab, rows) => rows.forEach((r) => sheets[tab].data.push(headerOf(tab).map((h) => (r[h] === undefined ? '' : r[h]))));
  seed('Proposals', proposals || []); seed('Preferences', prefs || []);
  ['Back', 'Chest', 'Calves'].forEach((m) => seed('MuscleGroups', [{ Muscle: m, Name_DE: m }]));
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'UTC' };
  const state = { bumps: 0, locks: 0, busy: false };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, ApiCore, ProposalCore, PlanCore, SCHEMA_V: 1, BUILD_ID: 'b',
    Session: { getScriptTimeZone: () => 'UTC', getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    Utilities: { formatDate: (/** @type {any} */ d, /** @type {string} */ _tz, /** @type {string} */ _f) => new Date(d.getTime ? d.getTime() : d).toISOString().slice(0, 10) },
    ScreensCore, JobsCore: require("../server/jobs_core.js"), LearningCore: require("../server/learning_core.js"), volumeWeek, weekOf, buildVolumeInput,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'me@x' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => { state.bumps++; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (state.busy) return false; state.locks++; return true; }, releaseLock() {} }) },
    Rules: { tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any[]} */ r) => Object.fromEntries(t.header.map((/** @type {string} */ h, /** @type {number} */ i) => [h, r[i]]))), buildVolumeInput, weekOf, volumeWeek, isoDateCell, estimateMinutes, RULES_HASH: 'test' }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_jobs.gs', 'Api_screens.gs', 'Api_proposals.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, { Api_ss_: () => ss, Api_log_() {}, Api_bumpVersion_: () => { state.bumps++; } });
  /** @param {string} id @param {string} decision @param {any} rev @returns {any} */
  const call = (id, decision, rev) => vm.runInContext('api_decideProposal("op-12345678","' + id + '","' + decision + '",' + JSON.stringify(rev) + ')', c);
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(headerOf(tab).map((h, i) => [h, r[i]])));
  return { call, rows, state, sheets, c };
}

const PREF_PAYLOAD = { rule: { Priority: 'soft', Scope_Type: 'exercise', Scope_Value: 'Seitheben', Rule_Type: 'note', Rule_Json: { x: 1 }, Text_DE: 'Test' } };
/** @param {string} id @param {any} payload @param {any=} over @returns {any} */
const prop = (id, payload, over) => Object.assign({ Proposal_ID: id, Kind: 'preference', Status: 'pending', Payload_Json: JSON.stringify(payload), Validation_Json: '{"passed":true}', Summary_DE: 'x', Rev: '1' }, over || {});

test('batched upserts treat prototype-like ids as ordinary keys', () => {
  const h = harness([]);
  const first = { Alias_Norm: '__proto__', Exercise_ID: 'EX_1' };
  const appended = h.c.ApiProp_upsertMany_(h.c.Api_ss_(), [{ tab: 'ExerciseAlias', row: first }], 600);
  assert.strictEqual(appended.appended, 1);
  const updated = h.c.ApiProp_upsertMany_(h.c.Api_ss_(), [{ tab: 'ExerciseAlias', row: { Alias_Norm: '__proto__', Exercise_ID: 'EX_2' } }], 600);
  assert.strictEqual(updated.existing, 1); assert.strictEqual(updated.updated, 1);
  assert.strictEqual(h.rows('ExerciseAlias').length, 1); assert.strictEqual(h.rows('ExerciseAlias')[0].Exercise_ID, 'EX_2');
  assert.strictEqual((/** @type {any} */ ({})).Exercise_ID, undefined);
});

test('accept a preference: Preferences row, ChangeLog row, Proposals row last (accepted, Rev+1), bootstrap bumped, one lock', () => {
  const h = harness([prop('PR_X1', PREF_PAYLOAD)]);
  const env = h.call('PR_X1', 'accept', 1);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(h.rows('Preferences').length, 1);
  assert.deepStrictEqual([h.rows('Preferences')[0].Source, h.rows('Preferences')[0].Active], ['proposal', 'TRUE']);
  assert.strictEqual(h.rows('ChangeLog').length, 1);
  assert.deepStrictEqual([h.rows('Proposals')[0].Status, h.rows('Proposals')[0].Rev], ['accepted', '2']);
  assert.strictEqual(h.state.bumps, 1); assert.strictEqual(h.state.locks, 1);
});

test('a stored proposal with a long Proposal_ID (> 64 chars, as old rec/alias rows have) can still be decided', () => {
  const id = 'PR_JOB_' + 'a'.repeat(50) + '_rec_RPT-VOL-HARDSET';
  assert.ok(id.length > 64 && id.length <= 128);
  const h = harness([prop(id, PREF_PAYLOAD)]);
  const env = h.call(id, 'accept', 1);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(h.rows('Proposals')[0].Status, 'accepted');
});

test('P7-4: ApiProp_decideLocked_ (the proposal_decide queue op body) writes like the endpoint but takes no lock and defers bump/follow-up to ApiProp_afterDecide_', () => {
  const h = harness([prop('PR_X1', PREF_PAYLOAD)]);
  const out = h.c.ApiProp_decideLocked_(h.c.Api_ss_(), 'PR_X1', 'accept', 1);
  assert.strictEqual(out.data.status, 'accepted');
  assert.strictEqual(h.state.locks, 0, 'caller holds the lock'); assert.strictEqual(h.state.bumps, 0, 'bump is the caller\'s job, after the lock');
  assert.deepStrictEqual([h.rows('Preferences').length, h.rows('ChangeLog').length, h.rows('Proposals')[0].Status], [1, 1, 'accepted']);
  h.c.ApiProp_afterDecide_(out);
  assert.strictEqual(h.state.bumps, 1);
  const again = h.c.ApiProp_decideLocked_(h.c.Api_ss_(), 'PR_X1', 'accept', 1);
  assert.strictEqual(again.data.duplicate, true);
  const stale = h.c.ApiProp_decideLocked_(h.c.Api_ss_(), 'PR_X1', 'decline', 1);
  assert.strictEqual(stale.err.code, 'CONFLICT');
});

test('replay of the same decision: duplicate ack, nothing written twice, no second bump', () => {
  const h = harness([prop('PR_X1', PREF_PAYLOAD)]);
  h.call('PR_X1', 'accept', 1);
  const again = h.call('PR_X1', 'accept', 1);
  assert.strictEqual(again.ok, true); assert.strictEqual(again.data.duplicate, true);
  assert.deepStrictEqual([h.rows('Preferences').length, h.rows('ChangeLog').length, h.state.bumps], [1, 1, 1]);
});

test('crash between apply and status (Proposals still pending): the repeat upserts the same ids, no duplicate Preferences/ChangeLog rows', () => {
  const h = harness([prop('PR_X1', PREF_PAYLOAD)]);
  h.call('PR_X1', 'accept', 1);
  h.sheets.Proposals.data[1][headerOf('Proposals').indexOf('Status')] = 'pending'; h.sheets.Proposals.data[1][headerOf('Proposals').indexOf('Rev')] = '1'; // simulate the lost last write
  assert.strictEqual(h.call('PR_X1', 'accept', 1).ok, true);
  assert.deepStrictEqual([h.rows('Preferences').length, h.rows('ChangeLog').length], [1, 1]);
});

test('daily proposal persists and crash replays one WeekPlan row under lock', () => {
  const payload = { sessions: [{ date: '2026-11-27', gym: 'G', rows: [{ exercise_id: 'EX_1', sets: 2, reps: '8' }] }] };
  const h = harness([prop('PR_DAY', payload, { Kind: 'daily_plan' })]);
  const seed = (/** @type {string} */ tab, /** @type {any} */ row) => h.sheets[tab].data.push(headerOf(tab).map((name) => row[name] === undefined ? '' : row[name]));
  seed('Exercises', { Exercise_ID: 'EX_1', Name_Canonical: 'EX_1', Name_DE: 'Test', Mapping_Status: 'mapped', Equipment_Type: 'machine' });
  seed('Gyms', { Gym_ID: 'G', Name: 'Gym', Equipment_Class: 'full', Has_Rack: 'TRUE', Active: 'TRUE', Rev: 1 });
  seed('OutlookDays', { Date: '2026-11-27', Training: 'yes', Gym_ID: 'G', Time_Budget_Min: 45 });
  [
    ['time.cap.weekday', 45], ['time.cap.weekend', 60], ['est.multi.min', 10],
    ['est.iso.min', 10], ['est.superset_round.min', 1], ['est.overhead.min', 5]
  ].forEach(([Param_ID, Value]) => seed('RuleParams', { Param_ID, Scope: 'global', Value, Status: 'active' }));
  assert.strictEqual(h.call('PR_DAY', 'accept', 1).ok, true);
  assert.strictEqual(h.rows('WeekPlan').length, 1);
  const first = h.rows('WeekPlan')[0];
  const savedPlan = JSON.parse(first.Plan_Json);
  assert.strictEqual(savedPlan.planWeek.days[0].exercises[0].exerciseId, 'EX_1');
  assert.deepStrictEqual(savedPlan.weekPlan[0], { date: '2026-11-27', gymId: 'G', minutes: 45 }, 'accepted day stays aligned with its validated schedule');
  h.sheets.Proposals.data[1][headerOf('Proposals').indexOf('Status')] = 'pending';
  h.sheets.Proposals.data[1][headerOf('Proposals').indexOf('Rev')] = '1';
  assert.strictEqual(h.call('PR_DAY', 'accept', 1).ok, true);
  assert.strictEqual(h.rows('WeekPlan').length, 1);
  assert.strictEqual(h.rows('WeekPlan')[0].Rev, first.Rev);
  assert.strictEqual(h.rows('ChangeLog').length, 1);
});

test('daily proposal acceptance rejects an exercise unavailable at the scheduled gym', () => {
  const payload = { sessions: [{ date: '2026-11-27', gym: 'G', rows: [{ exercise_id: 'EX_1', sets: 2 }] }] };
  const h = harness([prop('PR_DAY', payload, { Kind: 'daily_plan' })]);
  const seed = (/** @type {string} */ tab, /** @type {any} */ row) => h.sheets[tab].data.push(headerOf(tab).map((name) => row[name] === undefined ? '' : row[name]));
  seed('Exercises', { Exercise_ID: 'EX_1', Name_Canonical: 'EX_1', Name_DE: 'Test', Mapping_Status: 'mapped', Equipment_Type: 'machine' });
  seed('Gyms', { Gym_ID: 'G', Name: 'Gym', Equipment_Class: 'full', Active: 'TRUE', Rev: 1 });
  seed('GymEquipment', { Gym_Item_ID: 'GE1', Gym_ID: 'G', Generic_Name: 'EX_1', Present: 'no', Rev: 1 });
  seed('OutlookDays', { Date: '2026-11-27', Training: 'yes', Gym_ID: 'G', Time_Budget_Min: 45 });
  [['time.cap.weekday', 45], ['time.cap.weekend', 60], ['est.multi.min', 10],
    ['est.iso.min', 10], ['est.superset_round.min', 1], ['est.overhead.min', 5]]
    .forEach(([Param_ID, Value]) => seed('RuleParams', { Param_ID, Scope: 'global', Value, Status: 'active' }));
  const result = h.call('PR_DAY', 'accept', 1);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.err.code, 'VALIDATION');
  assert.match(result.err.msg, /nicht vorhanden/);
  assert.strictEqual(h.rows('WeekPlan').length, 0);
});

test('daily proposal acceptance rejects sessions over the scheduled time budget', () => {
  const payload = { sessions: [{ date: '2026-11-27', gym: 'G', rows: [{ exercise_id: 'EX_1', sets: 8 }] }] };
  const h = harness([prop('PR_DAY', payload, { Kind: 'daily_plan' })]);
  const seed = (/** @type {string} */ tab, /** @type {any} */ row) => h.sheets[tab].data.push(headerOf(tab).map((name) => row[name] === undefined ? '' : row[name]));
  seed('Exercises', { Exercise_ID: 'EX_1', Name_Canonical: 'EX_1', Name_DE: 'Test', Mapping_Status: 'mapped', Equipment_Type: 'machine' });
  seed('Gyms', { Gym_ID: 'G', Name: 'Gym', Equipment_Class: 'full', Active: 'TRUE', Rev: 1 });
  seed('OutlookDays', { Date: '2026-11-27', Training: 'yes', Gym_ID: 'G', Time_Budget_Min: 20 });
  [['time.cap.weekday', 60], ['time.cap.weekend', 75], ['est.multi.min', 10],
    ['est.iso.min', 10], ['est.superset_round.min', 1], ['est.overhead.min', 5]]
    .forEach(([Param_ID, Value]) => seed('RuleParams', { Param_ID, Scope: 'global', Value, Status: 'active' }));
  const result = h.call('PR_DAY', 'accept', 1);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.err.code, 'VALIDATION');
  assert.match(result.err.msg, /überschreiten das Zeitbudget/);
  assert.strictEqual(h.rows('WeekPlan').length, 0);
});

test('daily proposal accepts an exercise already logged on another day via a typed alias', () => {
  const payload = { sessions: [{ date: '2026-11-28', gym: 'G', rows: [{ exercise_id: 'EX_1', sets: 2 }] }] };
  const h = harness([prop('PR_DAY', payload, { Kind: 'daily_plan' })]);
  /** @param {string} tab @param {any} row */
  const seed = (tab, row) => h.sheets[tab].data.push(headerOf(tab).map((name) => row[name] || ''));
  seed('Exercises', { Exercise_ID: 'EX_1', Name_Canonical: 'EX_1', Name_DE: 'Bench', Mapping_Status: 'mapped', Equipment_Type: 'barbell' });
  seed('ExerciseAlias', { Alias_Norm: 'bench', Exercise_ID: 'EX_1' });
  seed('Gyms', { Gym_ID: 'G', Name: 'Gym', Equipment_Class: 'full', Has_Rack: 'TRUE', Active: 'TRUE', Rev: 1 });
  seed('OutlookDays', { Date: '2026-11-28', Training: 'yes', Gym_ID: 'G', Time_Budget_Min: 60 });
  [['time.cap.weekday', 60], ['time.cap.weekend', 75], ['est.multi.min', 3.75],
    ['est.iso.min', 2], ['est.superset_round.min', 3.75], ['est.overhead.min', 8]]
    .forEach(([Param_ID, Value]) => seed('RuleParams', { Param_ID, Scope: 'global', Value, Status: 'active' }));
  seed('Sets', { Set_ID: 'S1', Date: '2026-11-27', Exercise_Typed: 'Bench', Status: 'done' });
  const result = h.call('PR_DAY', 'accept', 1);
  assert.strictEqual(result.ok, true, JSON.stringify(result.err));
  assert.strictEqual(h.rows('WeekPlan').length, 1);
});

test('stale Rev: STALE_REV envelope, nothing written; unknown id NOT_FOUND; busy lock is retryable', () => {
  const h = harness([prop('PR_X1', PREF_PAYLOAD, { Rev: '4' })]);
  const env = h.call('PR_X1', 'accept', 1);
  assert.deepStrictEqual([env.ok, env.err.code], [false, 'STALE_REV']);
  assert.deepStrictEqual([h.rows('Preferences').length, h.rows('ChangeLog').length, h.rows('Proposals')[0].Status], [0, 0, 'pending']);
  assert.strictEqual(h.call('NOPE_1', 'accept', 1).err.code, 'NOT_FOUND');
  h.state.busy = true;
  const busy = h.call('PR_X1', 'decline', 4);
  assert.deepStrictEqual([busy.ok, busy.err.code, busy.retryable], [false, 'LOCK_BUSY', true]);
});

test('empty Rev cell (rows created by the agent jobs) = Rev 0: the Rev the inbox shows is accepted; decline and defer work, then accept after defer', () => {
  const h = harness([prop('PR_E1', PREF_PAYLOAD, { Rev: '' }), prop('PR_E2', PREF_PAYLOAD, { Rev: '' })]);
  assert.strictEqual(h.call('PR_E1', 'decline', 0).ok, true);
  assert.strictEqual(h.call('PR_E2', 'defer', 0).ok, true);
  const rev = Number(h.rows('Proposals')[1].Rev);
  assert.strictEqual(h.call('PR_E2', 'accept', rev).ok, true);
});

test('D206 legacy horizon proposal with changes (HorizonTargets tab removed): accept is APPLY_UNAVAILABLE, nothing written; decline still works', () => {
  const h = harness([prop('PR_H1', { changes: [{ weekStart: '2026-11-20', sessionType: 'Pull', muscle: 'Back', target: 10 }] }, { Kind: 'horizon' })]);
  const env = h.call('PR_H1', 'accept', 1);
  assert.strictEqual(env.err && env.err.code, 'APPLY_UNAVAILABLE', JSON.stringify(env));
  assert.strictEqual(h.rows('ChangeLog').length, 0, 'nothing applied');
  assert.strictEqual(h.rows('Proposals')[0].Status, 'pending');
  assert.strictEqual(h.call('PR_H1', 'decline', 1).ok, true);
  assert.strictEqual(h.rows('Proposals')[0].Status, 'declined');
});

test('public endpoint validates input before any sheet access', () => {
  const h = harness([prop('PR_X1', PREF_PAYLOAD)]);
  assert.strictEqual(h.call('PR_X1', 'explode', 1).err.code, 'VALIDATION');
  assert.strictEqual(h.call('PR_X1', 'accept', 'abc').err.code, 'VALIDATION');
  assert.strictEqual(h.rows('Proposals')[0].Status, 'pending');
});

test('session_edit: a direct accept is refused server-side (no full server apply path in step 0), nothing written; decline works', () => {
  const h = harness([prop('PR_S1', { op: 'swap' }, { Kind: 'session_edit' })]);
  const env = h.call('PR_S1', 'accept', 1);
  assert.strictEqual(env.err && env.err.code, 'APPLY_UNAVAILABLE');
  assert.deepStrictEqual([h.rows('Proposals')[0].Status, h.rows('ChangeLog').length, h.rows('Preferences').length], ['pending', 0, 0]);
  assert.strictEqual(h.call('PR_S1', 'decline', 1).ok, true);
});

test('reviewer reject stored in Validation_Json: a direct api_decideProposal accept is refused server-side, nothing is written', () => {
  const h = harness([prop('PR_R1', PREF_PAYLOAD, { Validation_Json: '{"passed":true,"review":{"state":"done","verdict":"reject","offered":false}}' })]);
  const env = h.call('PR_R1', 'accept', 1);
  assert.strictEqual(env.err && env.err.code, 'VALIDATION');
  assert.deepStrictEqual([h.rows('Preferences').length, h.rows('ChangeLog').length, h.rows('Proposals')[0].Status], [0, 0, 'pending']);
  assert.strictEqual(h.call('PR_R1', 'decline', 1).ok, true, 'decline still works');
});

test('api_createExercise with aliasFor: new mapped exercise + ExerciseMuscle row + the unmapped row gets mapped to it (regression: ctx.exercises must see the new row before applyExerciseAlias re-validates)', () => {
  const h = harness([]);
  h.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h.sheets['ExerciseAlias'] = fakeSheet(headerOf('ExerciseAlias'));
  h.sheets['ExerciseMuscle'] = fakeSheet(headerOf('ExerciseMuscle'));
  /** @param {string} tab @param {any[]} rs */
  const seed2 = (tab, rs) => rs.forEach((r) => h.sheets[tab].data.push(headerOf(tab).map((hh) => (r[hh] === undefined ? '' : r[hh]))));
  seed2('Exercises', [
    { Exercise_ID: 'EX_cat', Name_DE: 'Katalogübung', Mapping_Status: 'mapped' },
    { Exercise_ID: 'EX_unm', Typed_As: 'Seitheben Maschine', Mapping_Status: 'unmapped', Mapping_Candidate: 'EX_cat', Rev: '1' }
  ]);
  const env = vm.runInContext('api_createExercise("op-12345678","Kabel-Seitheben stehend","Back","EX_unm")', h.c);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  const exId = env.data.exerciseId;
  assert.ok(/^EX/.test(exId), 'new id from the factory');
  const exs = h.rows('Exercises');
  assert.strictEqual(exs.length, 3, 'catalogue + unmapped + new');
  const created = exs.find((/** @type {any} */ r) => r.Exercise_ID === exId);
  assert.deepStrictEqual([created.Mapping_Status, created.Created_By, created.Name_DE], ['mapped', 'user', 'Kabel-Seitheben stehend']);
  assert.strictEqual(h.rows('ExerciseMuscle').length, 1);
  assert.strictEqual(h.rows('ExerciseMuscle')[0].Muscle, 'Back');
  const mapped = exs.find((/** @type {any} */ r) => r.Exercise_ID === 'EX_unm');
  assert.strictEqual(mapped.Mapping_Status, 'mapped', 'unmapped row is mapped to the new exercise');
  assert.strictEqual(mapped.Mapping_Candidate, exId);
  assert.strictEqual(h.rows('ExerciseAlias').length, 1, 'alias row appended');
  assert.strictEqual(env.data.aliased, 'EX_unm');
});

test('api_assignExercise: plan-side unmapped id is mapped onto the unmapped Exercises row (regression e8299b5)', () => {
  const h = harness([]);
  h.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h.sheets['ExerciseAlias'] = fakeSheet(headerOf('ExerciseAlias'));
  /** @param {string} tab @param {any[]} rs */
  const seed2 = (tab, rs) => rs.forEach((r) => h.sheets[tab].data.push(headerOf(tab).map((hh) => (r[hh] === undefined ? '' : r[hh]))));
  seed2('Exercises', [
    { Exercise_ID: 'EX_cat', Name_DE: 'Katalogübung', Mapping_Status: 'mapped' },
    { Exercise_ID: 'EX_unm', Typed_As: 'EX_plan_side_id', Mapping_Status: 'unmapped', Mapping_Candidate: 'EX_cat', Rev: '1' }
  ]);
  const env = vm.runInContext('api_assignExercise("op-12345678","EX_plan_side_id","EX_cat")', h.c);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  const mapped = h.rows('Exercises').find((/** @type {any} */ r) => r.Exercise_ID === 'EX_unm');
  assert.strictEqual(mapped.Mapping_Status, 'mapped');
  assert.strictEqual(mapped.Mapping_Candidate, 'EX_cat');
});

test('api_assignExercise: umlaut exercise id (EX_...körper) passes validation and maps by row id; formula chars still rejected', () => {
  const h = harness([]);
  h.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h.sheets['ExerciseAlias'] = fakeSheet(headerOf('ExerciseAlias'));
  /** @param {string} tab @param {any[]} rs */
  const seed2 = (tab, rs) => rs.forEach((r) => h.sheets[tab].data.push(headerOf(tab).map((hh) => (r[hh] === undefined ? '' : r[hh]))));
  const UML = 'EX_kurzhantel_seitheben_hinter_dem_körper';
  seed2('Exercises', [
    { Exercise_ID: 'EX_cat', Name_DE: 'Kabel-Seitheben', Mapping_Status: 'mapped' },
    { Exercise_ID: UML, Typed_As: 'Kurzhantel Seitheben hinter dem Körper', Mapping_Status: 'unmapped', Rev: '1' }
  ]);
  const ok = vm.runInContext('api_assignExercise("op-12345678",' + JSON.stringify(UML) + ',"EX_cat")', h.c);
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  const mapped = h.rows('Exercises').find((/** @type {any} */ r) => r.Exercise_ID === UML);
  assert.strictEqual(mapped.Mapping_Status, 'mapped', 'umlaut row mapped');
  assert.strictEqual(mapped.Mapping_Candidate, 'EX_cat');
  assert.strictEqual(ok.data.exerciseId, UML, 'full id echoed, not truncated');
  const bad = vm.runInContext('api_assignExercise("op-12345678","=EVIL()","EX_cat")', h.c);
  assert.strictEqual(bad.err && bad.err.code, 'VALIDATION', 'formula chars still rejected');
  const bad2 = vm.runInContext('api_assignExercise("op-12345678",' + JSON.stringify(UML) + ',"=EVIL()")', h.c);
  assert.strictEqual(bad2.err && bad2.err.code, 'VALIDATION', 'formula candidate still rejected');
  // api_createExercise aliasFor with an umlaut id (fresh harness: the row above is already mapped)
  const h2 = harness([]);
  h2.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h2.sheets['ExerciseAlias'] = fakeSheet(headerOf('ExerciseAlias'));
  h2.sheets['ExerciseMuscle'] = fakeSheet(headerOf('ExerciseMuscle'));
  /** @param {string} tab @param {any[]} rs */
  const seed3 = (tab, rs) => rs.forEach((r) => h2.sheets[tab].data.push(headerOf(tab).map((hh) => (r[hh] === undefined ? '' : r[hh]))));
  seed3('Exercises', [{ Exercise_ID: UML, Typed_As: 'Kurzhantel Seitheben hinter dem Körper', Mapping_Status: 'unmapped', Rev: '1' }]);
  const env = vm.runInContext('api_createExercise("op-87654321","Seitheben stehend","Back",' + JSON.stringify(UML) + ')', h2.c);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.aliased, UML, 'aliasFor umlaut id accepted');
});

test('api_exerciseOptions: only mapped exercises, plus muscle groups', () => {
  const h = harness([]);
  h.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h.sheets['Exercises'].data.push(headerOf('Exercises').map((hh) => ({ Exercise_ID: 'EX_cat', Name_DE: 'Katalogübung', Mapping_Status: 'mapped' }[hh] === undefined ? '' : { Exercise_ID: 'EX_cat', Name_DE: 'Katalogübung', Mapping_Status: 'mapped' }[hh])));
  h.sheets['Exercises'].data.push(headerOf('Exercises').map((hh) => ({ Exercise_ID: 'EX_unm', Mapping_Status: 'unmapped' }[hh] === undefined ? '' : { Exercise_ID: 'EX_unm', Mapping_Status: 'unmapped' }[hh])));
  const env = vm.runInContext('api_exerciseOptions()', h.c);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.deepStrictEqual(env.data.options.map((/** @type {any} */ o) => o.id), ['EX_cat'], 'unmapped rows are not assignable');
  assert.deepStrictEqual(env.data.muscles.map((/** @type {any} */ m) => m.id), ['Back', 'Chest', 'Calves']);
});


test('api_createExercise with muscleRoles (D171): one ExerciseMuscle row per muscle, Role is the schema enum direct|indirect', () => {
  const h = harness([]);
  h.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h.sheets['ExerciseAlias'] = fakeSheet(headerOf('ExerciseAlias'));
  h.sheets['ExerciseMuscle'] = fakeSheet(headerOf('ExerciseMuscle'));
  /** @param {string} tab @param {any[]} rs */
  const seed2 = (tab, rs) => rs.forEach((r) => h.sheets[tab].data.push(headerOf(tab).map((hh) => (r[hh] === undefined ? '' : r[hh]))));
  seed2('MuscleGroups', [{ Muscle: 'Biceps', Name_DE: 'Bizeps' }]);
  const env = vm.runInContext('api_createExercise("op-12345678","Latzug Maschine","Back","",[{"muscle":"Biceps","role":"indirect"}],"LifeFitness Pulldown")', h.c);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  const mus = h.rows('ExerciseMuscle');
  assert.deepStrictEqual(mus.map((/** @type {any} */ m) => m.Muscle + '/' + m.Role).sort(), ['Back/direct', 'Biceps/indirect']);
  assert.strictEqual(mus.filter((/** @type {any} */ m) => String(m.Role) === 'primary').length, 0, 'Role must stay in the schema enum: "primary" is not counted by the volume map');
  assert.strictEqual(mus[0].Exercise_ID, env.data.exerciseId, 'both rows belong to the new exercise');
  assert.strictEqual(h.rows('ExerciseAlias')[0].Alias_Norm, 'lifefitness pulldown', 'the typed name becomes the alias, normalised');
  assert.strictEqual(h.rows('ExerciseAlias')[0].Exercise_ID, env.data.exerciseId, 'the alias points at the new exercise');
  assert.strictEqual(env.data.aliasedName, 'lifefitness pulldown');
});

test('api_createExercise muscleRoles: unknown group and a foreign role are refused, a repeated muscle is deduped (nothing half-written)', () => {
  const h = harness([]);
  h.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h.sheets['ExerciseAlias'] = fakeSheet(headerOf('ExerciseAlias'));
  h.sheets['ExerciseMuscle'] = fakeSheet(headerOf('ExerciseMuscle'));
  const badGroup = vm.runInContext('api_createExercise("op-12345678","X","Back","",[{"muscle":"Beine","role":"direct"}])', h.c);
  assert.strictEqual(badGroup.err && badGroup.err.code, 'VALIDATION', JSON.stringify(badGroup));
  assert.match(String(badGroup.err.msg), /Muskelgruppe unbekannt: Beine/, 'the refused group is named');
  const badRole = vm.runInContext('api_createExercise("op-12345678","X","Back","",[{"muscle":"Back","role":"primary"}])', h.c);
  assert.strictEqual(badRole.err && badRole.err.code, 'VALIDATION', JSON.stringify(badRole));
  assert.match(String(badRole.err.msg), /direct oder indirect/);
  const tooMany = vm.runInContext('api_createExercise("op-12345678","X","Back","",' + JSON.stringify(Array.from({ length: 9 }, () => ({ muscle: 'Back', role: 'direct' }))) + ')', h.c);
  assert.strictEqual(tooMany.err && tooMany.err.code, 'VALIDATION');
  assert.deepStrictEqual([h.rows('Exercises').length, h.rows('ExerciseMuscle').length, h.rows('ChangeLog').length], [0, 0, 0], 'refusals write nothing');
  const dup = vm.runInContext('api_createExercise("op-12345678","X","Back","",[{"muscle":"Back","role":"indirect"}])', h.c);
  assert.strictEqual(dup.ok, true, JSON.stringify(dup));
  const mus = h.rows('ExerciseMuscle');
  assert.strictEqual(mus.length, 1, 'ExerciseMuscle is keyed by Exercise_ID+Muscle: one row per group');
  assert.strictEqual(mus[0].Role, 'direct', 'the direct pick wins over a repeated indirect entry');
});


test('api_aliasExercise (D171): a logged free-text name becomes one ExerciseAlias row, logged rows keep their typed text', () => {
  const h = harness([]);
  h.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h.sheets['ExerciseAlias'] = fakeSheet(headerOf('ExerciseAlias'));
  h.sheets['ExerciseMuscle'] = fakeSheet(headerOf('ExerciseMuscle'));
  /** @param {string} tab @param {any[]} rs */
  const seed2 = (tab, rs) => rs.forEach((r) => h.sheets[tab].data.push(headerOf(tab).map((hh) => (r[hh] === undefined ? '' : r[hh]))));
  seed2('Exercises', [
    { Exercise_ID: 'EX_lat_pulldown', Name_DE: 'Latzug', Mapping_Status: 'mapped' },
    { Exercise_ID: 'EX_cat', Name_DE: 'Andere', Mapping_Status: 'mapped' },
    { Exercise_ID: 'EX_unm', Name_DE: 'Unmapped', Mapping_Status: 'unmapped' }
  ]);
  const ok = vm.runInContext('api_aliasExercise("op-12345678","LifeFitness Pulldown","EX_lat_pulldown")', h.c);
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(ok.data.created, true);
  const al = h.rows('ExerciseAlias');
  assert.strictEqual(al.length, 1, 'exactly one alias row, no Exercises row is invented');
  assert.deepStrictEqual([al[0].Alias_Norm, al[0].Exercise_ID, al[0].Source], ['lifefitness pulldown', 'EX_lat_pulldown', 'user']);
  assert.strictEqual(h.rows('Exercises').length, 3, 'the catalogue is untouched');
  assert.strictEqual(h.rows('ChangeLog').length, 1, 'ChangeLog row for the mapping');
  assert.strictEqual(h.state.bumps, 1, 'bootstrap bumped: the next payload must not serve the old alias map');
  // idempotent on replay (same name, same target) and refused for a different target
  const again = vm.runInContext('api_aliasExercise("op-12345678","LifeFitness   PULLDOWN","EX_lat_pulldown")', h.c);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(again.data.created, false, 'replay writes nothing');
  assert.strictEqual(h.rows('ExerciseAlias').length, 1);
  const other = vm.runInContext('api_aliasExercise("op-87654321","LifeFitness Pulldown","EX_cat")', h.c);
  assert.strictEqual(other.err && other.err.code, 'VALIDATION', 'a name is not silently re-pointed: ' + JSON.stringify(other));
  assert.match(String(other.err.msg), /schon EX_lat_pulldown/);
});

test('api_aliasExercise: unknown/unmapped target and a formula-leading name are refused, nothing is written', () => {
  const h = harness([]);
  h.sheets['Exercises'] = fakeSheet(headerOf('Exercises'));
  h.sheets['ExerciseAlias'] = fakeSheet(headerOf('ExerciseAlias'));
  /** @param {string} tab @param {any[]} rs */
  const seed2 = (tab, rs) => rs.forEach((r) => h.sheets[tab].data.push(headerOf(tab).map((hh) => (r[hh] === undefined ? '' : r[hh]))));
  seed2('Exercises', [
    { Exercise_ID: 'EX_lat_pulldown', Name_DE: 'Latzug', Mapping_Status: 'mapped' },
    { Exercise_ID: 'EX_unm', Name_DE: 'Unmapped', Mapping_Status: 'unmapped' }
  ]);
  const unknown = vm.runInContext('api_aliasExercise("op-12345678","LifeFitness Pulldown","EX_gibtsnicht")', h.c);
  assert.strictEqual(unknown.err && unknown.err.code, 'VALIDATION', JSON.stringify(unknown));
  const unmapped = vm.runInContext('api_aliasExercise("op-12345678","LifeFitness Pulldown","EX_unm")', h.c);
  assert.strictEqual(unmapped.err && unmapped.err.code, 'VALIDATION', 'an unmapped target cannot be assigned');
  const formula = vm.runInContext('api_aliasExercise("op-12345678","=EVIL()","EX_lat_pulldown")', h.c);
  assert.strictEqual(formula.ok, true, 'a formula-leading name is accepted but neutralised, never written raw: ' + JSON.stringify(formula));
  assert.ok(!/^[=+@-]/.test(String(h.rows('ExerciseAlias').slice(-1)[0].Alias_Norm)), 'P21: the stored Alias_Norm carries the safeText prefix');
  const empty = vm.runInContext('api_aliasExercise("op-12345678","   ","EX_lat_pulldown")', h.c);
  assert.strictEqual(empty.err && empty.err.code, 'VALIDATION');
  assert.deepStrictEqual([h.rows('ExerciseAlias').length, h.rows('ChangeLog').length], [1, 1], 'only the neutralised alias was written; the refusals wrote nothing');
});

test('api_weekVolume: empty MuscleGroups sheet -> CONFIG_MISSING; filled sheet -> the group names come from the sheet (no code fallback)', () => {
  const h = harness([]);
  const callWeek = () => vm.runInContext('api_weekVolume("2026-11-10")', h.c);
  // empty MuscleGroups tab (header only) -> CONFIG_MISSING instead of a weekVolumeView with a built-in fallback
  h.sheets.MuscleGroups.data.length = 1;
  const empty = callWeek();
  assert.strictEqual(empty.ok, false, JSON.stringify(empty));
  assert.strictEqual(empty.err && empty.err.code, 'CONFIG_MISSING');
  assert.match(String(empty.err && empty.err.msg), /MuscleGroups/);
  // filled MuscleGroups tab -> the view uses the sheet's Name_DE values
  const seed2 = (/** @type {any[]} */ rs) => rs.forEach((r) => h.sheets.MuscleGroups.data.push(headerOf('MuscleGroups').map((hh) => (r[hh] === undefined ? '' : r[hh]))));
  seed2([{ Muscle: 'Chest', Name_DE: 'Brust', Core: 'TRUE', Display_Order: 1 }, { Muscle: 'Back', Name_DE: 'Rücken', Core: 'TRUE', Display_Order: 2 }]);
  const filled = callWeek();
  assert.strictEqual(filled.ok, true, JSON.stringify(filled));
  assert.deepStrictEqual(filled.data.groups.map((/** @type {any} */ g) => [g.group, g.name]), [['Chest', 'Brust'], ['Back', 'Rücken']]);
});

test('api_decideProposal opId uses the shared idOk: 1-64 chars, no leading "-" (was {8,64} and allowed "-")', () => {
  const h = harness([prop('PR_ID1', PREF_PAYLOAD)]);
  const callOp = (/** @type {string} */ op) => /** @type {any} */ (vm.runInContext('api_decideProposal(' + JSON.stringify(op) + ',"PR_ID1","defer",1)', h.c));
  const code = (/** @type {string} */ op) => { const e = callOp(op); return e.err ? e.err.code : 'ok'; };
  assert.strictEqual(code('-abcdefgh'), 'VALIDATION', 'leading dash refused');
  assert.strictEqual(code('a'.repeat(65)), 'VALIDATION', '65 chars refused');
  assert.notStrictEqual(code('a'.repeat(64)), 'VALIDATION', '64 chars accepted');
  assert.notStrictEqual(code('a'), 'VALIDATION', '1 char accepted');
});

test('api_createExercise / api_assignExercise / api_aliasExercise opId use the shared idOk (one rule per ID): 1-64 chars, no leading "-"', () => {
  const h = harness([]);
  const bad = 'opId fehlt oder ist ungültig.';
  /** @type {Array<[string, string]>} */
  const calls = [
    ['api_createExercise', ',"Kabel-Seitheben stehend","Back"'],
    ['api_assignExercise', ',"EX_plan_side_id","EX_cat"'],
    ['api_aliasExercise', ',"LifeFitness Pulldown","EX_lat_pulldown"']
  ];
  calls.forEach(([fn, rest]) => {
    const msg = (/** @type {string} */ op) => { const e = /** @type {any} */ (vm.runInContext(fn + '(' + JSON.stringify(op) + rest + ')', h.c)); return e.err ? e.err.msg : ''; };
    assert.strictEqual(msg('-abcdefgh'), bad, fn + ': leading dash refused');
    assert.strictEqual(msg('a'.repeat(65)), bad, fn + ': 65 chars refused');
    assert.notStrictEqual(msg('a'.repeat(64)), bad, fn + ': 64 chars accepted');
    assert.notStrictEqual(msg('a'), bad, fn + ': 1 char accepted');
  });
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('api_proposals tests passed');
