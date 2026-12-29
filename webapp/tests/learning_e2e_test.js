// @ts-check
'use strict';

/* Audit 2026-12 gap #1: the whole learning chain as one test, from logged history to a changed plan:
   Sessions/Sets -> LearningCore.review -> proposal -> ProposalCore.applyLearningExperiment (accept) -> LearningExperiments row
   -> LearningEvalCore.gateExperiments (what ApiLearning_readContext_ does) -> applyRuntimeOverrides -> PlanCore.planDay.
   Limit: the Apps Script adapters (ApiLearning_readContext_, sheet IO) are not run; acceptAndGate mirrors them in Node. */

const assert = require('assert');
const C = require('../server/learning_core.js');
const E = require('../server/learning_eval_core.js');
const P = require('../server/proposal_core.js');
const PlanCore = require('../server/plan_core.js');
const { estimateMinutes } = require('../rules/estimateMinutes.js');
const { volumeWeek, weekOf } = require('../rules/volumeWeek.js');
const { validatePlan } = require('../rules/validatePlan.js');

const NOW = '2026-04-01T12:00:00.000Z';
const PLAN_DATE = '2026-04-03';
/** @param {number} week @returns {string} */
const friday = (week) => new Date(Date.UTC(2026, 0, 2 + week * 7)).toISOString().slice(0, 10);
/** @param {string} iso @param {number} days @returns {string} */
const addDays = (iso, days) => new Date(Date.parse(iso + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

/** @param {number} index @param {number} actual @returns {any} */
function session(index, actual) {
  const weekStart = friday(Math.floor(index / 2)), date = addDays(weekStart, index % 2);
  return { Session_ID: 'S' + index, Date: date, Ended_At: date + 'T18:00:00.000Z', Week_Start: weekStart, Session_Type: 'Pull', Gym_ID: 'G', Time_Budget_Min: 60,
    Status: 'finished', Session_Min: actual, Session_RPE: 6,
    Summary_Json: JSON.stringify({ learning: { verified: true, baselineEstimatedMinutes: 60, estimatedMinutes: 60, planStructure: 'A', plannedSetCount: 3, planItems: [], experimentIds: [] }, context: { provided: true, interrupted: false, illness: false, unusualStress: false, travel: false } }) };
}
/** @param {any} s @param {any=} extra @returns {any} */
function setOf(s, extra) {
  return Object.assign({ Set_ID: 'SET_' + s.Session_ID, Session_ID: s.Session_ID, Date: s.Date, Week_Start: s.Week_Start, Status: 'done', Role: 'work', Exercise_ID: 'A', Weight_Kg: 50, Reps: 10, RIR: 2, Feedback_Source: 'user_manual', Substitution_Of: '', Substitution_Reason: '' }, extra || {});
}
const exercises = ['A', 'B'].map((id) => ({ Exercise_ID: id, Name_Canonical: id, Name_DE: id, Equipment_Type: 'cable', Gym_Bound: false, Mapping_Status: 'mapped', Movement_Pattern: 'vertical_pull', Is_Anchor: false }));
const exerciseMuscle = ['A', 'B'].map((id) => ({ Exercise_ID: id, Muscle: 'Back', Role: 'direct' }));

/** @param {any[]} sessions @param {any[]} sets @returns {any} */
function tablesOf(sessions, sets) {
  return { Sessions: sessions, Sets: sets, Proposals: [], EvidenceLog: [], LearningExperiments: [], Exercises: exercises, ExerciseMuscle: exerciseMuscle, Preferences: [], Readiness: [], SafetyEvents: [], PlanSessions: [], RuleParams: [], Principles: [], GymEquipment: [], ChangeLog: [] };
}
// 24 sessions that run about 6 minutes longer than the 60 minute baseline estimate (residual noise keeps the holdout interval non-degenerate)
const residuals = [5, 6, 6, 7, 6, 4, 8, 6, 6, 3, 9, 6, 6, 7, 5, 6, 8, 4, 6, 7, 5, 6, 3, 9];
const durationTables = (() => { const s = residuals.map((r, i) => session(i, 60 + r)); return tablesOf(s, s.map((x) => setOf(x))); })();
// 6 sessions, the last 4 swap A -> B as a confirmed preference (too few for CL-03, enough for CL-02)
const swapTables = (() => { const s = Array.from({ length: 6 }, (_, i) => session(i, 60)); return tablesOf(s, s.map((x, i) => i >= 2 ? setOf(x, { Exercise_ID: 'B', Substitution_Of: 'A', Substitution_Reason: 'preference' }) : setOf(x))); })();

/** Accept the proposal exactly like proposal_core does and gate it like ApiLearning_readContext_. @param {any} tables @param {any} proposal @param {string} mode @returns {any[]} */
function acceptAndGate(tables, proposal, mode) {
  const revisions = C.revisions(tables);
  const sc = JSON.parse(proposal.Payload_Json).suggested_change;
  const ctx = /** @type {any} */ ({ learningMode: 'active', learningSafetyActive: true, learningRevisions: revisions, tables: tables, learningExperiments: [], params: {}, changeLog: [], newId: (/** @type {string} */ p) => p + '_1' });
  const applied = /** @type {any} */ (P.applyLearningExperiment(sc, ctx, { nowIso: NOW }, proposal.Proposal_ID));
  assert.ok(applied.writes, JSON.stringify(applied.err || {}));
  const rows = applied.writes.map((/** @type {any} */ w) => Object.assign({}, w.row, { __currentBaselineRevision: C.currentBaselineRevision(w.row, tables) }));
  const gate = E.gateExperiments(rows, { nowIso: NOW, evidenceRevision: revisions.evidenceRevision, baselineRevision: revisions.baselineRevision, planRevision: revisions.planRevision, globalActive: mode === 'active' });
  return gate.overrides;
}

const planParams = { 'time.cap.weekday': 60, 'time.cap.weekend': 75, 'est.multi.min': 4, 'est.iso.min': 2, 'est.superset_round.min': 3.5, 'est.overhead.min': 8,
  'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 20, 'indirect.weight': 0.5, 'hard_set.max_rir': 4, 'session.group_cap': 11 };
const template = (/** @type {string} */ id) => ({ Plan_Item_ID: 'P1', Horizon_ID: 'H1', Plan_Kind: 'horizon', Date: PLAN_DATE, Session_Type: 'Pull', Pos: 1, Exercise_ID: id, Superset_Group: '', Sets: 3, Rep_Min: 8, Rep_Max: 12, Structure: 'straight', Target_RIR: '1-2', Rest_s: 120, Notes: '' });
const planInput = { date: PLAN_DATE, gymId: 'G', sessionType: 'Pull', timeBudgetMin: 60, templates: [template('A')], exercises: exercises, exerciseMuscle: exerciseMuscle, gymEquipment: [],
  gyms: [{ Gym_ID: 'G', Equipment_Class: 'full', Has_Rack: true, Quirks: '' }], prefs: [], weekRows: [], accepted: [], coreGroups: ['Back'], lowerMuscles: [], rules: { estimateMinutes, volumeWeek, validatePlan, weekOf } };
const baseline = PlanCore.planDay(planInput, planParams);
assert.ok(baseline.plan && baseline.validation.ok);

/** @param {any} tables @param {string} mode @returns {any} */
function chain(tables, mode) {
  const review = C.review({ mode: mode, nowIso: NOW, jobId: 'JOB', params: {}, tables: tables });
  if (!review.proposals.length) return { review: review, overrides: [], result: baseline };
  const overrides = acceptAndGate(tables, review.proposals[0], mode);
  const applied = E.applyRuntimeOverrides(planInput, planParams, overrides, PLAN_DATE);
  return { review: review, overrides: overrides, result: PlanCore.planDay(applied.input, applied.params) };
}

// CL-03: history -> +6 min calibration -> estMin rises by exactly the clamped median
const dur = chain(durationTables, 'active');
assert.strictEqual(dur.review.proposals.length, 1, JSON.stringify(dur.review.artifacts));
assert.strictEqual(dur.overrides.length, 1, 'accepted duration experiment passes the gate');
const minutes = dur.overrides[0].change.minutes;
assert.ok(minutes >= 5 && minutes <= 7, 'median residual about +6, got ' + minutes);
assert.strictEqual(dur.result.estMin, Math.round((baseline.estMin + Math.min(minutes, baseline.estMin * 0.2, 10)) * 100) / 100);
assert.ok(dur.result.estMin > baseline.estMin && dur.result.validation.ok, 'plan stays valid');

// CL-02: history -> swap A->B -> the template exercise is replaced
const swap = chain(swapTables, 'active');
assert.strictEqual(swap.review.proposals.length, 1, JSON.stringify(swap.review.artifacts));
assert.strictEqual(swap.overrides.length, 1);
assert.deepStrictEqual([swap.overrides[0].change.type, swap.overrides[0].change.plannedExerciseId, swap.overrides[0].change.alternativeExerciseId, swap.overrides[0].change.sessionType], ['substitution_preference', 'A', 'B', 'Pull']);
assert.strictEqual(swap.result.plan.exercises[0].exerciseId, 'B');
assert.ok(swap.result.validation.ok);

// control: shadow produces proposals but never reaches the plan; off produces nothing
for (const [tables, name] of /** @type {[any,string][]} */ ([[durationTables, 'duration'], [swapTables, 'swap']])) {
  const shadow = chain(tables, 'shadow');
  assert.strictEqual(shadow.review.proposals.length, 1, name + ': shadow still proposes');
  assert.strictEqual(shadow.overrides.length, 0, name + ': shadow gate yields no override');
  assert.deepStrictEqual(shadow.result.plan.exercises.map((/** @type {any} */ x) => x.exerciseId), baseline.plan.exercises.map((/** @type {any} */ x) => x.exerciseId));
  assert.strictEqual(shadow.result.estMin, baseline.estMin, name + ': shadow leaves the estimate unchanged');
  const off = chain(tables, 'off');
  assert.strictEqual(off.review.proposals.length, 0, name + ': off proposes nothing');
  assert.strictEqual(off.result.estMin, baseline.estMin);
}

console.log('learning_e2e_test: ok');
