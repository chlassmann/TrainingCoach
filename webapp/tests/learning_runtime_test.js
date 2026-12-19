// @ts-check
'use strict';

const assert = require('assert');
const { estimateMinutes } = require('../rules/estimateMinutes.js');
const E = require('../server/learning_eval_core.js');
const PlanCore = require('../server/plan_core.js');
const { volumeWeek, weekOf } = require('../rules/volumeWeek.js');
const { validatePlan } = require('../rules/validatePlan.js');
const { nextLoad } = require('../rules/nextLoad.js');

const params = {
  'time.cap.weekday': 60, 'time.cap.weekend': 75,
  'est.multi.min': 4, 'est.iso.min': 2, 'est.superset_round.min': 3.5, 'est.overhead.min': 8
};
/** @type {any} */
const input = { plan: { exercises: [{ exerciseId: 'EX_A', kind: 'multi', sets: 10 }] }, weekday: 'Mon' };
assert.strictEqual(estimateMinutes(input, params).minutes, 48);
assert.strictEqual(estimateMinutes(input, Object.assign({}, params, { 'learning.runtime.calibration.min': 3 })).minutes, 51);
assert.strictEqual(estimateMinutes(input, Object.assign({}, params, { 'learning.runtime.calibration.min': 99 })).minutes, 57.6, '20 percent clamp wins below 10 minutes');
assert.strictEqual(estimateMinutes(input, Object.assign({}, params, { 'learning.runtime.calibration.min': -99 })).minutes, 38.4);
assert.strictEqual(estimateMinutes(input, Object.assign({}, params, { 'learning.runtime.calibration.min': NaN })).minutes, 48, 'invalid values never reach the estimate');
/** @type {any} */
const longInput = { plan: { exercises: [{ exerciseId: 'EX_A', kind: 'multi', sets: 23 }] }, weekday: 'Mon' };
assert.strictEqual(estimateMinutes(longInput, params).minutes, 100);
assert.strictEqual(estimateMinutes(longInput, Object.assign({}, params, { 'learning.runtime.calibration.min': 99 })).minutes, 110, 'absolute 10 minute clamp');
const over = estimateMinutes(input, Object.assign({}, params, { 'learning.runtime.calibration.min': 20 }));
assert.strictEqual(over.minutes, 57.6);
assert.strictEqual(over.over, false);
const capped = estimateMinutes(input, Object.assign({}, params, { 'time.cap.weekday': 50, 'learning.runtime.calibration.min': 20 }));
assert.strictEqual(capped.over, true);
assert.ok(capped.suggestions.length > 0, 'suggestions use the calibrated duration');

const runtime = E.applyRuntimeOverrides({ horizon: [], templates: [{ Date: '2026-03-06', Session_Type: 'Pull', Exercise_ID: 'A' }] }, {}, [
  { change: { type: 'substitution_preference', plannedExerciseId: 'A', alternativeExerciseId: 'B', validated: false } }
], '2026-03-06');
assert.strictEqual(runtime.input.templates[0].Exercise_ID, 'A', 'unvalidated substitutions never reach PlanCore');

const planParams = Object.assign({}, params, { 'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 20, 'indirect.weight': 0.5, 'hard_set.max_rir': 4, 'session.group_cap': 11 });
const template = (/** @type {string} */ id) => ({ Plan_Item_ID: 'P1', Horizon_ID: 'H1', Plan_Kind: 'horizon', Date: '2026-11-06', Session_Type: 'Pull', Pos: 1, Exercise_ID: id, Superset_Group: '', Sets: 3, Rep_Min: 8, Rep_Max: 12, Structure: 'straight', Target_RIR: '1-2', Rest_s: 120, Notes: '' });
const planInput = { date: '2026-11-10', gymId: 'G', sessionType: 'Pull', timeBudgetMin: 60, templates: [template('A')],
  exercises: ['A', 'B'].map((id) => ({ Exercise_ID: id, Name_Canonical: id, Name_DE: id, Equipment_Type: 'cable', Gym_Bound: false, Mapping_Status: 'mapped', Movement_Pattern: 'vertical_pull' })),
  exerciseMuscle: ['A', 'B'].map((id) => ({ Exercise_ID: id, Muscle: 'Back', Role: 'direct' })), gymEquipment: [], gyms: [{ Gym_ID: 'G', Equipment_Class: 'full', Has_Rack: true, Quirks: '' }],
  prefs: [], weekRows: [], accepted: [], coreGroups: ['Back'], lowerMuscles: [], rules: { estimateMinutes, volumeWeek, validatePlan, weekOf } };
const baselinePlan = PlanCore.planDay(planInput, planParams);
const calibratedPlan = PlanCore.planDay(planInput, Object.assign({}, planParams, { 'learning.runtime.calibration.min': 3 }));
assert.ok(baselinePlan.plan && calibratedPlan.plan);
const expectedCalibration = Math.round((baselinePlan.estMin + Math.min(3, baselinePlan.estMin * 0.2, 10)) * 100) / 100;
assert.strictEqual(calibratedPlan.estMin, expectedCalibration, 'the accepted calibration changes the exact next plan estimate with the 20% clamp');
assert.strictEqual(calibratedPlan.baselineEstMin, baselinePlan.estMin);
assert.strictEqual(calibratedPlan.validation.ok, true, 'hard plan validation still wins after calibration');
const substitutedInput = E.applyRuntimeOverrides(planInput, planParams, [{ change: { type: 'substitution_preference', plannedExerciseId: 'A', alternativeExerciseId: 'B', validated: true } }], '2026-11-10').input;
const substitutedPlan = PlanCore.planDay(substitutedInput, planParams);
assert.strictEqual(substitutedPlan.plan.exercises[0].exerciseId, 'B', 'a validated substitution changes the exact next plan');
assert.strictEqual(substitutedPlan.validation.ok, true);

const loadInput = { lastSets: [{ Weight_Kg: 50, Weight_Parse: 'ok', Reps: 12, RIR: 2, Role: 'work', Feedback_Source: 'user_manual' }], repRange: { min: 8, max: 12 }, targetRir: { min: 1, max: 2 }, plateStep: 2.5 };
assert.strictEqual(nextLoad(loadInput, {}).weight, 52.5, 'upper reps at target RIR still drive one plate step');
const manualLoad = Object.assign({}, loadInput, { lastSets: [{ Weight_Kg: 55, Weight_Parse: 'ok', Reps: 10, RIR: 2, Role: 'work', Feedback_Source: 'user_manual' }] });
assert.strictEqual(nextLoad(manualLoad, {}).weight, 55, 'a deliberate manual weight becomes the newest baseline');
const automaticOnly = Object.assign({}, loadInput, { lastSets: [{ Weight_Kg: 60, Weight_Parse: 'ok', Reps: 12, RIR: 2, Role: 'work', Deviation: true, Feedback_Source: 'automatic_loadcheck' }] });
assert.strictEqual(nextLoad(automaticOnly, {}).weight, null, 'an automatic deviation alone never becomes a permanent progression baseline');

console.log('learning_runtime_test: ok');
