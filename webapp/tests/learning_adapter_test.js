// @ts-check
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');
const LearningCore = require('../server/learning_core.js');
const LearningEvalCore = require('../server/learning_eval_core.js');
const LearningHashCore = require('../server/learning_hash_core.js');
const ProposalCore = require('../server/proposal_core.js');
const { planContent } = require('../rules/planContent.js');

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
const NOW = '2026-03-01T12:00:00.000Z';

/** @param {string} tab @returns {string[]} */
function headerOf(tab) {
  const found = TABS.find((/** @type {any} */ entry) => entry.tab === tab);
  if (!found) throw new Error('Missing schema tab ' + tab);
  return found.columns.map((/** @type {any} */ column) => column.name);
}

/** @param {string[]} header @returns {any} */
function fakeSheet(header) {
  /** @type {any[][]} */
  const data = [header.slice()];
  return {
    data,
    getLastRow: () => data.length,
    getLastColumn: () => header.length,
    getRange(/** @type {number} */ row, /** @type {number} */ column, /** @type {number=} */ rowCount, /** @type {number=} */ columnCount) {
      const nr = rowCount || 1, nc = columnCount || 1;
      return {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
          const value = (data[row - 1 + i] || [])[column - 1 + j];
          return value === undefined ? '' : value;
        })),
        setValues(/** @type {any[][]} */ values) {
          values.forEach((valuesRow, i) => valuesRow.forEach((value, j) => {
            (data[row - 1 + i] = data[row - 1 + i] || [])[column - 1 + j] = value;
          }));
        },
        setNumberFormat() {}
      };
    }
  };
}

/** @param {string=} mode @returns {any} */
function harness(mode) {
  /** @type {Record<string,any>} */
  const sheets = {};
  TABS.forEach((/** @type {any} */ tab) => { sheets[tab.tab] = fakeSheet(headerOf(tab.tab)); });
  const ss = { getSheetByName: (/** @type {string} */ name) => sheets[name] || null };
  const state = { busy: false, locks: 0, lockCalls: 0, lockWaits: /** @type {any[]} */ ([]), bumps: 0, reads: 0, version: 1, logs: /** @type {any[]} */ ([]), failTabs: /** @type {Record<string,boolean>} */ ({}) };

  /** @param {string} tab @param {any[]} rows */
  const seed = (tab, rows) => rows.forEach((row) => sheets[tab].data.push(headerOf(tab).map((column) => row[column] === undefined ? '' : row[column])));
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ row) => Object.fromEntries(headerOf(tab).map((column, index) => [column, row[index] === undefined ? '' : row[index]])));
  /** @param {string} tab @param {string} key @param {string} id @param {any} patch */
  const update = (tab, key, id, patch) => {
    const row = rows(tab).find((/** @type {any} */ candidate) => String(candidate[key]) === id);
    assert.ok(row, tab + ' ' + id);
    const index = sheets[tab].data.findIndex((/** @type {any[]} */ candidate) => String(candidate[headerOf(tab).indexOf(key)]) === id);
    Object.assign(row, patch);
    sheets[tab].data[index] = headerOf(tab).map((column) => row[column] === undefined ? '' : row[column]);
  };

  seed('Config', [{ Key: 'learning_mode', Value: mode || 'active', Type: 'text', Rev: 1 }]);
  seed('Sessions', [{ Session_ID: 'S1', Date: '2026-02-27', Week_Start: '2026-02-27', Session_Type: 'Pull', Gym_ID: 'G1', Status: 'finished', Session_Min: 63, Time_Budget_Min: 60, Rev: 1 }]);
  seed('Sets', [{ Set_ID: 'SET1', Session_ID: 'S1', Date: '2026-02-27', Week_Start: '2026-02-27', Exercise_ID: 'EX_A', Status: 'done', Role: 'work', Weight_Kg: 50, Reps: 10, RIR: 2, Feedback_Source: 'user_manual', Rev: 1 }]);
  seed('MuscleGroups', [{ Muscle: 'Back', Name_DE: 'Rücken', Core: true, Rev: 1 }, { Muscle: 'Upper Back', Name_DE: 'Oberer Rücken', Core: true, Rev: 1 }]);
  seed('RuleParams', [
    { Param_ID: 'session.group_cap', Scope: 'global', Value: 11, Status: 'active', Rev: 1 },
    { Param_ID: 'corridor.ok.max', Scope: 'global', Value: 20, Status: 'active', Rev: 1 },
    { Param_ID: 'cap.week.upper_back', Scope: 'global', Value: 8, Status: 'active', Rev: 1 }
  ]);

  const appendRow = (/** @type {any} */ spreadsheet, /** @type {string} */ tab, /** @type {any} */ row) => {
    if (state.failTabs[tab]) throw new Error('simulated ' + tab + ' write failure');
    seed(tab, [Object.fromEntries(headerOf(tab).map((/** @type {string} */ column) => [column, ApiCore.safeText(row[column] === undefined ? '' : String(row[column]), 50000)]))]);
  };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, Map, Set, isFinite, isNaN, parseInt,
    ApiCore, LearningCore, LearningEvalCore, LearningHashCore, ProposalCore, ss,
    Api_sheet_: (/** @type {any} */ spreadsheet, /** @type {string} */ name) => sheets[name],
    ApiJobs_cell_: (/** @type {any} */ value) => value instanceof Date ? value.toISOString() : value === undefined || value === null ? '' : String(value),
    ApiJobs_readTable_: (/** @type {any} */ sheet, /** @type {number} */ maxRows) => {
      state.reads++;
      const header = sheet.data[0] || [], first = Math.max(1, sheet.data.length - Math.max(maxRows - 1, 0));
      const tableRows = sheet.data.slice(first).map((/** @type {any[]} */ row) => Object.fromEntries(header.map((/** @type {string} */ column, /** @type {number} */ index) => [column, row[index] === undefined ? '' : row[index]])));
      return { header, rows: tableRows, firstRow: first + 1 };
    },
    ApiConfig_read_: (/** @type {any} */ _spreadsheet) => {
      /** @type {Record<string, string>} */ const m = {};
      rows('Config').forEach((/** @type {any} */ candidate) => { if (candidate.Key) m[String(candidate.Key)] = String(candidate.Value); });
      return m;
    },
    ApiConfig_str_: (/** @type {any} */ m, /** @type {string} */ key) => (m && m[key] !== undefined ? String(m[key]).trim() : ''), /* P3-1: the parser's str getter, stubbed like read (Api_config.gs is not loaded here) */
    ApiJobs_withLock_: (/** @type {() => any} */ fn, /** @type {number=} */ waitMs) => {
      state.lockWaits.push(waitMs);
      if (state.busy) return { busy: true };
      state.locks++;
      state.lockCalls++;
      try { return fn(); } finally { state.locks--; }
    },
    ApiJobs_appendRow_: appendRow,
    ApiJobs_appendRows_: (/** @type {any} */ spreadsheet, /** @type {string} */ tab, /** @type {any[]} */ rows) => rows.forEach((/** @type {any} */ row) => appendRow(spreadsheet, tab, row)),
    ApiJobs_getProposal_: (/** @type {any} */ spreadsheet, /** @type {string} */ id) => rows('Proposals').filter((/** @type {any} */ row) => row.Proposal_ID === id).pop() || null,
    ApiPlan_dedupCached_: (/** @type {any} */ spreadsheet, /** @type {string} */ id, /** @type {string} */ type) => {
      const row = rows('OpsDedup').filter((/** @type {any} */ candidate) => candidate.Op_ID === id && candidate.Op_Type === type).pop();
      if (!row) return null;
      try { return JSON.parse(row.Result_Json); } catch { return null; }
    },
    ApiScale_applyLoose_: (/** @type {any} */ spreadsheet, /** @type {any[]} */ list) => list, /* C4-2: max-load scaling of the Sets table (own tests: api_devices_test / load_scale_test), identity here */
    ApiScreens_muscleGroups_: () => rows('MuscleGroups'),
    Api_isTrue_: (/** @type {any} */ value) => value === true || /^(true|yes|ja|1)$/i.test(String(value)),
    Api_log_: (/** @type {string} */ level, /** @type {string} */ code, /** @type {string} */ message, /** @type {any} */ details) => state.logs.push({ level, code, message, details }),
    Api_bumpVersion_: () => { state.bumps++; state.version++; },
    Api_dataVersion_: () => String(state.version),
    Rules: { weekOf: (/** @type {string} */ iso) => {
      const date = new Date(Date.parse(iso.slice(0, 10) + 'T00:00:00Z'));
      date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() - 5 + 7) % 7));
      return date.toISOString().slice(0, 10);
    } }
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api_learning.gs'), 'utf8'), context, { filename: 'Api_learning.gs' });
  return {
    c: context, ss, sheets, state, seed, rows, update,
    bump: () => { state.version++; },
    call: (/** @type {string} */ expression) => vm.runInContext(expression, context)
  };
}

/** @param {any} h @param {any=} change @param {any=} overrides @returns {any} */
function experiment(h, change, overrides) {
  const tables = h.call('ApiLearning_readTables_(ss)');
  const revisions = h.call('ApiLearning_revisions_(ApiLearning_readTables_(ss))');
  const sourceRows = { Sessions: ['S1'], Sets: ['SET1'] };
  const baseline = { sourceRows, baselineEstimatedMinutes: [60] };
  const baselineRevision = LearningCore.revisionOfManifest(sourceRows, tables);
  const changeValue = change || { type: 'duration_calibration', minutes: 3 };
  const ruleId = changeValue.type === 'substitution_preference' ? 'CL-02' : 'CL-03';
  const artifact = /** @type {any} */ ({ spec_version: 'clboot.v1', activation: true, rejection_reasons: [], evidence_revision: revisions.evidenceRevision, baseline_revision: baselineRevision });
  artifact.artifact_digest = LearningHashCore.hashCanonical(JSON.stringify(artifact));
  return Object.assign({
    Experiment_ID: 'LE1', Rule_ID: ruleId, Rule_Version: 1, Scope_Key: 'duration|test', Proposal_ID: 'PR_LE1', Status: 'active',
    Baseline_Json: JSON.stringify(baseline), Baseline_Revision: baselineRevision,
    Evidence_Revision: revisions.evidenceRevision, Plan_Revision: revisions.planRevision, Hash_Version: 'clhash.v1',
    Change_Json: JSON.stringify(changeValue),
    Activated_At: '2026-01-01T00:00:00.000Z', Evaluate_After: '2026-01-01T00:00:00.000Z', Evaluate_Until: '2026-04-01T00:00:00.000Z',
    Min_Outcomes: 3, Outcome_Json: ruleId === 'CL-03' ? JSON.stringify({ duration_evaluation: artifact }) : '', Invalidated_At: '', Invalidation_Reason: '', Supersedes_ID: '', Created_At: '2026-01-01T00:00:00.000Z', Rev: 1
  }, overrides || {});
}

/** @param {any} h @returns {any} */
function snapshotFixture(h) {
  const previous = h.call('ApiLearning_context_(ss, new Date().toISOString())');
  const built = { input: { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, exerciseMuscle: [], templates: [] }, gymId: 'G1', budget: 60, learningApplied: previous.overrides };
  const result = { plan: { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, exercises: [] }, source: 'template', gymId: 'G1', timeBudgetMin: 60, estMin: 63, baselineEstMin: 60, proposals: [], warnings: [] };
  h.c.TEST_BUILT = built;
  h.c.TEST_PARAMS = { 'est.overhead.min': 8 };
  h.c.TEST_RESULT = result;
  h.c.TEST_PREVIOUS = { mode: previous.mode, key: previous.key };
  return { previous, built, result };
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h)]);
  const context = h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(context.overrides.length, 1);
  assert.strictEqual(context.invalidations.length, 0);
  h.seed('Sessions', [{ Session_ID: 'S2', Date: '2026-02-28', Week_Start: '2026-02-27', Status: 'finished', Session_Min: 60, Rev: 1 }]);
  const withOutcome = h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(withOutcome.overrides.length, 1, 'a new outcome does not invalidate the scoped baseline');
  assert.strictEqual(withOutcome.invalidations.length, 0);
  h.update('Sessions', 'Session_ID', 'S1', { Session_Min: 99 });
  const corrected = h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(corrected.overrides.length, 0, 'a source correction stops the override before status I/O');
  assert.strictEqual(corrected.invalidations.length, 1);
  assert.strictEqual(h.rows('LearningExperiments').length, 2);
  assert.strictEqual(h.rows('LearningExperiments')[1].Status, 'invalidated');
  h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(h.rows('LearningExperiments').length, 2, 'invalidation retry is idempotent');
  assert.strictEqual(h.rows('ChangeLog').length, 1);
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h, null, { Evaluate_Until: NOW })]);
  const context = h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(context.overrides.length, 0, 'expiry is exclusive at the exact timestamp');
  assert.strictEqual(h.rows('LearningExperiments')[1].Status, 'expired');
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h)]);
  h.seed('SafetyEvents', [{ Event_ID: 'SE1', Type: 'event', Date: '2026-02-28', Session_ID: 'S1' }]);
  const context = h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(context.safetyActive, true, 'P4-6: an unresolved manual SafetyEvents row no longer blocks the gate - only Cycle.Gate_State does');
  assert.ok(context.overrides.length > 0, 'learning proceeds');
  assert.strictEqual((context.rejected || []).length, 0);
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h, null, { Min_Outcomes: 3, Scope_Key: 'duration|Pull|G1|A|60' })]);
  h.seed('Sessions', [0, 1, 2].map((index) => ({
    Session_ID: 'OUT' + index, Date: '2026-02-2' + index, Ended_At: '2026-02-2' + index + 'T18:00:00.000Z', Week_Start: '2026-02-20',
    Session_Type: 'Pull', Gym_ID: 'G1', Time_Budget_Min: 60, Status: 'finished', Session_Min: 60, Session_RPE: 6, Rev: 1,
    Summary_Json: JSON.stringify({ learning: { verified: true, baselineEstimatedMinutes: 60, estimatedMinutes: 63, planStructure: 'A', plannedSetCount: 1, planItems: [], experimentIds: ['LE1'] }, context: { provided: true, interrupted: false, illness: false, unusualStress: false, travel: false } })
  })));
  h.state.failTabs.LearningExperiments = true;
  const context = h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(context.outcomeSuccessors[0].Status, 'rolled_back');
  assert.strictEqual(context.overrides.length, 0, 'a derived rollback stops the override even when its status write fails');
  assert.strictEqual(h.rows('LearningExperiments').length, 1);
  h.state.failTabs.LearningExperiments = false;
  h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(h.rows('LearningExperiments').length, 2);
  assert.strictEqual(h.rows('LearningExperiments')[1].Status, 'rolled_back');
}

{
  for (const mode of ['shadow', 'off']) {
    const h = harness(mode);
    h.seed('LearningExperiments', [experiment(h)]);
    const context = h.call('ApiLearning_context_(ss, "' + NOW + '")');
    assert.strictEqual(context.overrides.length, 0, mode + ' never activates an override');
  }
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h)]);
  h.update('Sessions', 'Session_ID', 'S1', { Session_Min: 99 });
  h.state.failTabs.LearningExperiments = true;
  const failed = h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(failed.overrides.length, 0, 'derived gate fails closed when the status write fails');
  assert.strictEqual(h.rows('LearningExperiments').length, 1);
  h.state.failTabs.LearningExperiments = false;
  h.state.failTabs.ChangeLog = true;
  h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(h.rows('LearningExperiments').length, 2);
  assert.strictEqual(h.rows('ChangeLog').length, 0);
  h.state.failTabs.ChangeLog = false;
  h.call('ApiLearning_context_(ss, "' + NOW + '")');
  h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(h.rows('LearningExperiments').length, 2, 'experiment append is retried without duplication');
  assert.strictEqual(h.rows('ChangeLog').length, 1, 'missing ChangeLog is retried exactly once');
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h, null, { Evaluate_Until: '2099-01-01T00:00:00.000Z' })]);
  const first = h.call('ApiLearning_cacheKey_(ss)');
  assert.strictEqual(h.call('ApiLearning_cacheKey_(ss)'), first);
  h.seed('Sessions', [{ Session_ID: 'S2', Date: '2026-02-28', Week_Start: '2026-02-27', Status: 'finished', Session_Min: 60, Rev: 1 }]);
  assert.notStrictEqual(h.call('ApiLearning_cacheKey_(ss)'), first);
  // P2-1: a busy script lock no longer degrades the key — the read is lock-free, only the flush would wait
  h.state.busy = true;
  const busyKey = h.call('ApiLearning_cacheKey_(ss)');
  assert.ok(busyKey && busyKey !== 'off' && !String(busyKey).startsWith('busy-'), 'a busy lock still yields the real context key');
  h.state.busy = false;
  const off = harness('off');
  assert.strictEqual(off.call('ApiLearning_cacheKey_(ss)'), 'off');
  assert.strictEqual(off.state.lockCalls, 0);
}

{
  // P2-1: the context key is cached per data version — a hit reads nothing, a bump or a mode change invalidates it
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h, null, { Evaluate_Until: '2099-01-01T00:00:00.000Z' })]);
  /** @type {Record<string,string>} */ const cacheStore = {};
  h.c.CacheService = { getScriptCache: () => ({ get: (/** @type {string} */ k) => (cacheStore[k] === undefined ? null : cacheStore[k]), put: (/** @type {string} */ k, /** @type {string} */ v) => { cacheStore[k] = String(v); }, remove: (/** @type {string} */ k) => { delete cacheStore[k]; } }) };
  const key1 = h.call('ApiLearning_cacheKey_(ss)');
  const reads1 = h.state.reads;
  assert.strictEqual(h.call('ApiLearning_cacheKey_(ss)'), key1);
  assert.strictEqual(h.state.reads, reads1, 'a cached key reads nothing');
  h.seed('Sessions', [{ Session_ID: 'S2', Date: '2026-02-28', Week_Start: '2026-02-27', Status: 'finished', Session_Min: 60, Rev: 1 }]);
  h.bump();
  assert.notStrictEqual(h.call('ApiLearning_cacheKey_(ss)'), key1, 'a data version bump invalidates the key cache');
  h.update('Config', 'Key', 'learning_mode', { Value: 'shadow' });
  const shadowKey = h.call('ApiLearning_cacheKey_(ss)');
  assert.notStrictEqual(shadowKey, key1, 'a mode change invalidates the cached key even under one data version');
  const snap = h.call('ApiLearning_snapshotContext_(ss, "' + NOW + '")');
  const reads2 = h.state.reads;
  assert.strictEqual(h.call('ApiLearning_snapshotContext_(ss, "' + NOW + '")').key, snap.key);
  assert.strictEqual(h.state.reads, reads2, 'snapshot context serves the cached key');
}

{
  const off = harness('off');
  assert.strictEqual(off.call('ApiLearning_cacheValid_({ learningContextKey: "off" }, { mode: "off", key: "off" })'), true);
  assert.strictEqual(off.call('ApiLearning_cacheValid_({ learningContextKey: "active" }, { mode: "off", key: "off" })'), false, 'off never accepts an active cached plan');
  assert.strictEqual(off.call('ApiLearning_cacheValid_({}, { mode: "off", key: "off" })'), false, 'unknown cache provenance fails closed');
  assert.strictEqual(off.call('ApiLearning_snapshotContext_(ss, "' + NOW + '")').key, 'off');
  const active = harness('active');
  const before = active.call('ApiLearning_snapshotContext_(ss, "' + NOW + '")');
  assert.strictEqual(active.call('ApiLearning_cacheValid_({ learningContextKey: "' + before.key + '" }, { mode: "active", key: "' + before.key + '" })'), true);
  active.seed('SafetyEvents', [{ Event_ID: 'SE_CACHE', Type: 'event', Date: '2026-02-28', Session_ID: 'S1' }]);
  assert.strictEqual(active.call('ApiLearning_snapshotContext_(ss, "' + NOW + '")').key, before.key, 'P4-6: SafetyEvents no longer feeds the gate, so the context key stays put');
  active.seed('Cycle', [{ Key: 'Gate_State', Value: JSON.stringify({ mode: 'pain_mode', since: '2026-03-01' }) }]);
  const after = active.call('ApiLearning_snapshotContext_(ss, "' + NOW + '")');
  assert.notStrictEqual(after.key, before.key, 'a Gate_State change invalidates the key');
  assert.strictEqual(active.call('ApiLearning_cacheValid_({ learningContextKey: "' + before.key + '" }, { mode: "active", key: "' + after.key + '" })'), false);
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h, null, { Evaluate_After: '2020-01-01T00:00:00.000Z', Evaluate_Until: '2099-01-01T00:00:00.000Z' })]);
  h.c.TEST_INPUT = { templates: [] };
  h.c.TEST_PARAMS = { 'est.overhead.min': 8 };
  const result = h.call('ApiLearning_runtime_(ss, TEST_INPUT, TEST_PARAMS, "2026-03-06")');
  assert.strictEqual(result.params['learning.runtime.calibration.min'], 3);
  assert.strictEqual(result.applied.length, 1);
  assert.strictEqual(h.c.TEST_PARAMS['learning.runtime.calibration.min'], undefined, 'runtime does not mutate the base params');
}

{
  const h = harness('active');
  h.update('Sessions', 'Session_ID', 'S1', { Summary_Json: 'x'.repeat(5000) });
  h.c.TEST_INPUT = { templates: [] };
  h.c.TEST_PARAMS = {};
  const result = h.call('ApiLearning_runtime_(ss, TEST_INPUT, TEST_PARAMS, "2026-03-06")');
  assert.strictEqual(result.context.mode, 'active');
  assert.strictEqual(result.applied.length, 0);
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h, null, { Evaluate_After: '2020-01-01T00:00:00.000Z', Evaluate_Until: '2099-01-01T00:00:00.000Z' })]);
  const previous = h.call('ApiLearning_context_(ss, new Date().toISOString())');
  const built = { input: { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, exerciseMuscle: [], templates: [] }, gymId: 'G1', budget: 60, learningApplied: previous.overrides };
  const result = { plan: { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, exercises: [] }, source: 'template', gymId: 'G1', timeBudgetMin: 60, estMin: 63, baselineEstMin: 60, proposals: [], warnings: [] };
  let fallbackParams = /** @type {any} */ (null);
  h.c.TEST_BUILT = built;
  h.c.TEST_PARAMS = { 'learning.runtime.calibration.min': 3, 'est.overhead.min': 8 };
  h.c.TEST_RESULT = result;
  h.c.TEST_PREVIOUS = { mode: 'active', key: previous.key };
  h.c.PlanCore = { planDay: (/** @type {any} */ _input, /** @type {any} */ params) => {
    fallbackParams = params;
    return { plan: result.plan, source: 'template', estMin: 60, baselineEstMin: 60, proposals: [], warnings: [], validation: { ok: true } };
  } };
  const fallback = h.call('ApiLearning_rememberPlan_(ss, TEST_BUILT, TEST_PARAMS, TEST_RESULT, TEST_PREVIOUS)');
  assert.strictEqual(fallback.estMin, 60);
  assert.strictEqual(fallbackParams['learning.runtime.calibration.min'], undefined, 'a scope mismatch rebuilds without the learned calibration');
  assert.ok(fallback.warnings.some((/** @type {any} */ warning) => warning.code === 'learning_scope_mismatch'));
  assert.deepStrictEqual(Array.from(fallback.learningExperimentIds), [], 'the skipped duration experiment is not attached to the fallback snapshot');
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h, null, { Evaluate_After: '2020-01-01T00:00:00.000Z', Evaluate_Until: '2099-01-01T00:00:00.000Z' })]);
  const previous = h.call('ApiLearning_context_(ss, new Date().toISOString())');
  const built = { input: { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, exerciseMuscle: [], templates: [] }, gymId: 'G1', budget: 60, learningApplied: previous.overrides };
  const result = { plan: { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, exercises: [] }, source: 'template', gymId: 'G1', timeBudgetMin: 60, estMin: 63, baselineEstMin: 60, proposals: [], warnings: [] };
  let rebuilds = 0;
  h.c.TEST_BUILT = built;
  h.c.TEST_PARAMS = { 'learning.runtime.calibration.min': 3, 'est.overhead.min': 8 };
  h.c.TEST_RESULT = result;
  h.c.TEST_PREVIOUS = { mode: 'active', key: previous.key };
  h.c.PlanCore = { planDay: () => { rebuilds += 1; return null; } };
  const locked = h.call('ApiLearning_rememberPlan_(ss, TEST_BUILT, TEST_PARAMS, TEST_RESULT, TEST_PREVIOUS)');
  assert.strictEqual(rebuilds, 1, 'the scope mismatch is rebuilt once');
  assert.strictEqual(locked.plan.learningScopeMismatch, true, 'D202: without a safe fallback the plan is locked under its own flag');
  assert.strictEqual(locked.plan.learningStale, undefined, 'the lock must not reuse the snapshot flag that no longer blocks a start');
  assert.ok(locked.warnings.some((/** @type {any} */ warning) => warning.code === 'learning_scope_mismatch' && /gesperrt/.test(String(warning.msg))), 'the warning still says the plan is locked');
}

{
  const h = harness('active');
  snapshotFixture(h);
  const first = h.call('ApiLearning_rememberPlan_(ss, TEST_BUILT, TEST_PARAMS, TEST_RESULT, TEST_PREVIOUS)');
  assert.strictEqual(first.learningVerified, true);
  const stored = h.rows('OpsDedup')[0];
  const tampered = JSON.parse(stored.Result_Json);
  tampered.verified = false;
  h.update('OpsDedup', 'Op_ID', first.learningSnapshotId, { Result_Json: JSON.stringify(tampered) });
  const conflict = h.call('ApiLearning_rememberPlan_(ss, TEST_BUILT, TEST_PARAMS, TEST_RESULT, TEST_PREVIOUS)');
  assert.strictEqual(conflict.learningVerified, false);
  assert.strictEqual(conflict.learningSnapshotId, '');
  assert.strictEqual(conflict.plan.learningStale, true);
  assert.ok(conflict.warnings.some((/** @type {any} */ warning) => warning.code === 'learning_snapshot_conflict'));
  assert.strictEqual(h.rows('OpsDedup').length, 1, 'a conflicting cache row is never overwritten or reused');
}

{
  const h = harness('active');
  const fixture = snapshotFixture(h);
  const first = h.call('ApiLearning_rememberPlan_(ss, TEST_BUILT, TEST_PARAMS, TEST_RESULT, TEST_PREVIOUS)');
  const firstId = first.learningSnapshotId;
  const firstStored = JSON.parse(h.rows('OpsDedup')[0].Result_Json);
  const start = { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, planContent: planContent(first.plan) };
  assert.strictEqual(LearningCore.verifySnapshot(firstStored, start, fixture.previous).ok, true);
  h.seed('Cycle', [{ Key: 'Gate_State', Value: JSON.stringify({ mode: 'pain_mode', since: '2026-03-06' }) }]); /* P4-6: the context key follows Cycle.Gate_State, not SafetyEvents */
  const current = h.call('ApiLearning_snapshotContext_(ss, "' + NOW + '")');
  assert.strictEqual(LearningCore.verifySnapshot(firstStored, start, current).reason, 'stale_context', 'an old verified cache row cannot survive a context change');
  const second = h.call('ApiLearning_rememberPlan_(ss, TEST_BUILT, TEST_PARAMS, TEST_RESULT, TEST_PREVIOUS)');
  assert.strictEqual(second.learningVerified, false);
  assert.notStrictEqual(second.learningSnapshotId, firstId);
  assert.strictEqual(second.plan.learningStale, true);
  assert.strictEqual(h.rows('OpsDedup').length, 2);
  const secondStored = JSON.parse(h.rows('OpsDedup')[1].Result_Json);
  assert.strictEqual(LearningCore.verifySnapshot(secondStored, start, current).reason, 'unverified_snapshot');
}

{
  const h = harness('active');
  h.seed('LearningExperiments', [experiment(h, { type: 'volume_adjust', weekStart: '2026-03-06', sessionType: 'Pull', muscle: 'Upper Back', delta: 1 }, { Evaluate_After: '2020-01-01T00:00:00.000Z', Evaluate_Until: '2099-01-01T00:00:00.000Z' })]);
  h.c.TEST_INPUT = { templates: [] };
  const blocked = h.call('ApiLearning_runtime_(ss, TEST_INPUT, {}, "2026-03-06")');
  assert.strictEqual(blocked.applied.length, 0, 'D206: a legacy CL-04 volume_adjust experiment is never applied at runtime');
}

{
  const h = harness('active');
  const row = experiment(h, null, { Evaluate_After: '2020-01-01T00:00:00.000Z', Evaluate_Until: '2099-01-01T00:00:00.000Z' });
  h.seed('LearningExperiments', [row]);
  const successor = Object.assign({}, row, { Status: 'evaluating', Rev: 2, Outcome_Json: '{"ok":true}' });
  const proposal = { Proposal_ID: 'PR_LE_JOB', Kind: 'review_finding', Status: 'pending', Payload_Json: '{}', Validation_Json: '{"passed":true}', Summary_DE: 'Test', Job_ID: 'JOB1', Rev: 1 };
  h.c.TEST_REVIEW = { mode: 'active', proposals: [proposal], artifacts: [], questions: [], collisions: [], outcomeSuccessors: [successor] };
  h.call('LearningCore = Object.assign({}, LearningCore, { review: function () { return TEST_REVIEW; } })');
  h.state.failTabs.OpsDedup = true;
  assert.throws(() => h.call('ApiLearning_runJob_(ss, { Job_ID: "JOB1" })'), /simulated OpsDedup/);
  assert.deepStrictEqual([h.rows('Proposals').length, h.rows('LearningExperiments').length, h.rows('ChangeLog').length, h.rows('OpsDedup').length], [1, 2, 1, 0]);
  h.state.failTabs.OpsDedup = false;
  const retried = h.call('ApiLearning_runJob_(ss, { Job_ID: "JOB1" })');
  assert.strictEqual(retried.ok, true, JSON.stringify(retried));
  assert.deepStrictEqual([h.rows('Proposals').length, h.rows('LearningExperiments').length, h.rows('ChangeLog').length, h.rows('OpsDedup').length], [1, 2, 1, 1], 'job retry fills only the missing dedup row');
  const duplicate = h.call('ApiLearning_runJob_(ss, { Job_ID: "JOB1" })');
  assert.strictEqual(duplicate.ok, true);
  assert.strictEqual(h.rows('OpsDedup').length, 1);
}

{
  // issue #124 Q2: a normal plan -> start flow must stay verified. runtime context (lock-free, plan time) -> rememberPlan (locked, flush) -> snapshotContext at session_start.
  for (const scenario of ['quiet', 'pending_successor']) {
    const h = harness('active');
    const row = experiment(h, null, { Min_Outcomes: 3, Scope_Key: 'duration|Pull|G1|A|60', Evaluate_After: '2020-01-01T00:00:00.000Z', Evaluate_Until: '2099-01-01T00:00:00.000Z' });
    h.seed('LearningExperiments', [row]);
    if (scenario === 'pending_successor') {
      h.seed('Sessions', [0, 1, 2].map((index) => ({
        Session_ID: 'OUT' + index, Date: '2026-02-2' + index, Ended_At: '2026-02-2' + index + 'T18:00:00.000Z', Week_Start: '2026-02-20',
        Session_Type: 'Pull', Gym_ID: 'G1', Time_Budget_Min: 60, Status: 'finished', Session_Min: 60, Session_RPE: 6, Rev: 1,
        Summary_Json: JSON.stringify({ learning: { verified: true, baselineEstimatedMinutes: 60, estimatedMinutes: 63, planStructure: 'A', plannedSetCount: 1, planItems: [], experimentIds: ['LE1'] }, context: { provided: true, interrupted: false, illness: false, unusualStress: false, travel: false } })
      })));
    }
    h.c.TEST_INPUT = { templates: [], exerciseMuscle: [], date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60 };
    h.c.TEST_PARAMS = { 'est.overhead.min': 8 };
    const runtime = h.call('ApiLearning_runtime_(ss, TEST_INPUT, TEST_PARAMS, "2026-03-06")');
    h.c.TEST_BUILT = { input: h.c.TEST_INPUT, gymId: 'G1', budget: 60, learningApplied: runtime.applied };
    h.c.TEST_RESULT = { plan: { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, exercises: [] }, source: 'template', gymId: 'G1', timeBudgetMin: 60, estMin: 63, baselineEstMin: 60, proposals: [], warnings: [] };
    h.c.TEST_PREVIOUS = runtime.context;
    h.c.PlanCore = { planDay: () => h.c.TEST_RESULT };
    const remembered = h.call('ApiLearning_rememberPlan_(ss, TEST_BUILT, TEST_PARAMS, TEST_RESULT, TEST_PREVIOUS)');
    assert.strictEqual(remembered.learningVerified, true, scenario + ': plan-time context equals the locked context');
    assert.ok(h.state.lockWaits.length && h.state.lockWaits.every((/** @type {any} */ w) => typeof w === 'number' && w >= 2000), scenario + ': the snapshot lock waits long enough to survive a concurrent bootstrap/preload (issue #124 Q2, was 250 ms): ' + JSON.stringify(h.state.lockWaits));
    const stored = JSON.parse(h.rows('OpsDedup')[0].Result_Json);
    const current = h.call('ApiLearning_snapshotContext_(ss, new Date().toISOString())');
    const start = { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, planContent: planContent(remembered.plan) };
    assert.strictEqual(LearningCore.verifySnapshot(stored, start, current).ok, true, scenario + ': the start-time context equals the snapshot context (' + JSON.stringify(LearningCore.verifySnapshot(stored, start, current)) + ')');
  }
}

// F10 (review 2, finding 3): the legacy planRevision re-baseline is gated like outcomes/invalidations (mode off / safety active write nothing)
{
  /** @param {string} mode @param {boolean} [pain] @returns {any} */
  const read = (mode, pain) => {
    const h = harness(mode);
    if (pain) h.seed('Cycle', [{ Key: 'Gate_State', Value: JSON.stringify({ mode: 'pain_mode', since: '2026-03-06' }) }]);
    h.seed('LearningExperiments', [experiment(h, null, { Plan_Revision: '1a2b3c4d' })]);
    const context = h.call('ApiLearning_readContext_(ss, "' + NOW + '")');
    return { context, h };
  };
  assert.strictEqual(read('active').context.rebaselines.length, 1, 'active: legacy fingerprint is re-baselined once');
  assert.strictEqual(read('off').context.rebaselines.length, 0, 'mode off: no re-baseline');
  assert.strictEqual(read('off').context.pendingWrites, 0, 'mode off: nothing to write');
  assert.strictEqual(read('active', true).context.rebaselines.length, 0, 'safety gate active: no re-baseline');
  const off = read('off');
  off.h.call('ApiLearning_context_(ss, "' + NOW + '")');
  assert.strictEqual(off.h.rows('LearningExperiments').length, 1, 'mode off: a status read appends no LearningExperiments row');
  assert.strictEqual(off.h.rows('ChangeLog').length, 0, 'mode off: a status read appends no ChangeLog row');
}

console.log('learning_adapter_test: ok');
