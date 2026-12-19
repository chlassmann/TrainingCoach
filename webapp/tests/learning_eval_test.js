// @ts-check
'use strict';

const assert = require('assert');
const E = require('../server/learning_eval_core.js');
const H = require('../server/learning_hash_core.js');

const pattern = [0, 1, 2, 3, 1, 0, 2, 1, 3, 0, 1, 2];
function fixture() {
  return pattern.map((error, index) => {
    const week = Math.floor(index / 2), part = index % 2;
    const actual = 60 + ((week + part) % 3);
    return {
      sessionId: 'S' + index,
      weekStart: new Date(Date.UTC(2026, 0, 2 + week * 7)).toISOString().slice(0, 10),
      actualMinutes: actual,
      baselinePredictedMinutes: 65,
      candidatePredictedMinutes: actual - error,
      planStructure: 'A',
      eligible: true
    };
  });
}
const input = { trainingSessionCount: 12, sessions: fixture(), evidenceRevision: 'e', baselineRevision: 'b' };
const result = E.evaluateDuration(input);
assert.strictEqual(result.activation, true);
assert.strictEqual(result.point_metrics.mae_improvement, 2.666666666667);
assert.strictEqual(result.intervals.mae_improvement_q10, 2.333333333333);
assert.strictEqual(result.artifact_digest, '1fb69b92ea0860e5d0e371f1b0a86b0a634b677ce944dac6eda0992b83c5e5e1');
assert.strictEqual(E.evaluateDuration(input).artifact_digest, result.artifact_digest);

const noEffect = E.evaluateDuration(Object.assign({}, input, {
  sessions: fixture().map((session) => Object.assign({}, session, { candidatePredictedMinutes: session.baselinePredictedMinutes }))
}));
assert.strictEqual(noEffect.activation, false);
assert.strictEqual(noEffect.point_metrics.mae_improvement, 0);
assert.ok(noEffect.rejection_reasons.length > 0);
assert.ok(noEffect.rejection_reasons.includes('degenerate_interval'));

const insufficient = E.evaluateDuration(Object.assign({}, input, { sessions: fixture().slice(0, 5) }));
assert.strictEqual(insufficient.activation, false);
assert.ok(insufficient.rejection_reasons.includes('insufficient_holdout_sessions'));
assert.ok(insufficient.rejection_reasons.includes('insufficient_holdout_weeks'));
const sixToEleven = E.evaluateDuration(Object.assign({}, input, { sessions: fixture().slice(0, 11) }));
assert.strictEqual(sixToEleven.activation, false);
assert.ok(sixToEleven.rejection_reasons.includes('insufficient_holdout_sessions'));
const twoWeeks = fixture().map((session, index) => Object.assign({}, session, { weekStart: index < 6 ? '2026-01-02' : '2026-01-09' }));
const twoWeekResult = E.evaluateDuration(Object.assign({}, input, { sessions: twoWeeks }));
assert.ok(twoWeekResult.rejection_reasons.includes('insufficient_holdout_weeks'), 'twelve sessions in two weeks never activate');
assert.strictEqual(twoWeekResult.intervals && Object.keys(twoWeekResult.intervals).length, 0, 'insufficient weeks do not run the bootstrap');
const changing = fixture();
changing[11].planStructure = 'B';
assert.ok(E.evaluateDuration(Object.assign({}, input, { sessions: changing })).rejection_reasons.includes('changing_plan_structure'));
const missingEligibility = fixture().map((session) => { const copy = /** @type {any} */ (Object.assign({}, session)); delete copy.eligible; return copy; });
assert.ok(E.evaluateDuration(Object.assign({}, input, { sessions: missingEligibility })).rejection_reasons.includes('ineligible_session'), 'missing context is unknown, not eligible');
const invalidWeek = fixture();
invalidWeek[0].weekStart = '2026-01-03';
assert.ok(E.evaluateDuration(Object.assign({}, input, { sessions: invalidWeek })).rejection_reasons.includes('invalid_week'));

const boundary = E.pointMetrics([
  { actualMinutes: 30, baselinePredictedMinutes: 0, candidatePredictedMinutes: 0 },
  { actualMinutes: 30, baselinePredictedMinutes: 0, candidatePredictedMinutes: 0 }
]);
assert.strictEqual(boundary.mae_baseline, 30);
const twoMinutes = E.pointMetrics(fixture().map((session) => Object.assign({}, session, { baselinePredictedMinutes: 30, candidatePredictedMinutes: 28, actualMinutes: 0 })));
assert.strictEqual(twoMinutes.mae_improvement, 2);
assert.ok(twoMinutes.mae_improvement_pct < 0.1);
const tenPercent = E.pointMetrics(fixture().map((session) => Object.assign({}, session, { baselinePredictedMinutes: 20, candidatePredictedMinutes: 18, actualMinutes: 0 })));
assert.strictEqual(tenPercent.mae_improvement, 2);
assert.strictEqual(tenPercent.mae_improvement_pct, 0.1);
const boundaryPairs = [[5, 35, 0, 4], [10, 30, 1, 3], [15, 25, 5, 0], [5, 35, 0, 1], [10, 30, 0, 1], [15, 25, 5, 4]];
const boundarySessions = fixture().map((session, index) => {
  const pair = boundaryPairs[Math.floor(index / 2)], part = index % 2, baseline = pair[part], improvement = pair[part + 2];
  return Object.assign({}, session, { actualMinutes: 0, baselinePredictedMinutes: baseline, candidatePredictedMinutes: baseline - improvement });
});
const tenPercentEvaluation = E.evaluateDuration(Object.assign({}, input, { sessions: boundarySessions }));
assert.strictEqual(tenPercentEvaluation.point_metrics.mae_improvement, 2);
assert.strictEqual(tenPercentEvaluation.point_metrics.mae_improvement_pct, 0.1);
assert.strictEqual(tenPercentEvaluation.activation, true, JSON.stringify(tenPercentEvaluation));
assert.strictEqual(E.evaluateDuration(Object.assign({}, input, { sessions: boundarySessions })).artifact_digest, tenPercentEvaluation.artifact_digest);
const belowPercentSessions = boundarySessions.map((session, index) => {
  const pair = boundaryPairs[Math.floor(index / 2)], improvement = pair[(index % 2) + 2];
  return Object.assign({}, session, { baselinePredictedMinutes: session.baselinePredictedMinutes * 1.5, candidatePredictedMinutes: session.baselinePredictedMinutes * 1.5 - improvement });
});
const belowPercentEvaluation = E.evaluateDuration(Object.assign({}, input, { sessions: belowPercentSessions }));
assert.strictEqual(belowPercentEvaluation.point_metrics.mae_improvement, 2);
assert.ok(belowPercentEvaluation.point_metrics.mae_improvement_pct < 0.1);
assert.strictEqual(belowPercentEvaluation.activation, false);
assert.ok(belowPercentEvaluation.rejection_reasons.includes('activation_gate_failed'));
assert.strictEqual(E.nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
assert.strictEqual(E.median([1, 2, 3, 4]), 2.5);

const baseArtifact = /** @type {any} */ ({ spec_version: 'clboot.v1', activation: true, rejection_reasons: [], evidence_revision: 'e', baseline_revision: 'b' });
baseArtifact.artifact_digest = H.hashCanonical(JSON.stringify(baseArtifact));
const baseRow = {
  Experiment_ID: 'X1', Rule_ID: 'CL-03', Rule_Version: 1, Scope_Key: 'global', Status: 'active', Rev: 1,
  Evidence_Revision: 'e', Baseline_Revision: 'b', Plan_Revision: 'p', Activated_At: '2026-01-01T00:00:00Z',
  Evaluate_After: '2026-01-01T00:00:00Z', Evaluate_Until: '2026-01-08T00:00:00Z', Change_Json: JSON.stringify({ type: 'duration_calibration', minutes: 2 }),
  Outcome_Json: JSON.stringify({ duration_evaluation: baseArtifact })
};
const context = { nowIso: '2026-01-02T00:00:00Z', evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p' };
assert.strictEqual(E.gateExperiments([baseRow], context).overrides.length, 1);
assert.strictEqual(E.gateExperiments([baseRow], Object.assign({}, context, { nowIso: '2026-01-08T00:00:00Z' })).overrides.length, 0);
assert.strictEqual(E.gateExperiments([baseRow], Object.assign({}, context, { evidenceRevision: 'changed' })).overrides.length, 0);
assert.strictEqual(E.gateExperiments([baseRow], Object.assign({}, context, { globalActive: false })).overrides.length, 0);
assert.strictEqual(E.gateExperiments([baseRow], Object.assign({}, context, { globalActive: false })).rejected[0].reason, 'safety_stop');
const falseArtifact = Object.assign({}, baseArtifact, { activation: false, rejection_reasons: ['activation_gate_failed'] });
delete falseArtifact.artifact_digest;
falseArtifact.artifact_digest = H.hashCanonical(JSON.stringify(falseArtifact));
const falseArtifactRow = Object.assign({}, baseRow, { Outcome_Json: JSON.stringify({ duration_evaluation: falseArtifact }) });
assert.strictEqual(E.gateExperiments([falseArtifactRow], context).overrides.length, 0, 'runtime rejects a sealed activation:false artifact');
assert.strictEqual(E.gateExperiments([falseArtifactRow], context).rejected[0].reason, 'duration_activation');
const wrongRuleRow = Object.assign({}, baseRow, { Rule_ID: 'CL-02' });
assert.strictEqual(E.gateExperiments([wrongRuleRow], context).rejected[0].reason, 'rule_change_mismatch');
assert.strictEqual(E.gateExperiments([Object.assign({}, baseRow, { __currentBaselineRevision: 'b' })], Object.assign({}, context, { baselineRevision: 'new-global-baseline' })).overrides.length, 1, 'new outcomes outside the frozen source manifest do not stale the experiment');
assert.strictEqual(E.gateExperiments([Object.assign({}, baseRow, { __currentBaselineRevision: 'corrected' })], context).overrides.length, 0, 'a correction inside the frozen source manifest stales immediately');
assert.strictEqual(E.invalidationSuccessors([baseRow], Object.assign({}, context, { nowIso: '2026-01-08T00:00:00Z' }))[0].Status, 'expired');
assert.strictEqual(E.invalidationSuccessors([baseRow], Object.assign({}, context, { evidenceRevision: 'changed' }))[0].Status, 'invalidated');
const second = Object.assign({}, baseRow, { Experiment_ID: 'X2', Activated_At: '2026-01-03T00:00:00Z', Rev: 1 });
assert.strictEqual(E.gateExperiments([baseRow, second], context).overrides.length, 1);
assert.strictEqual(E.gateExperiments([baseRow, second], context).rejected[0].reason, 'scheduler_conflict');
assert.strictEqual(E.checkAcceptance({ scopeKey: 'global', evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p' }, Object.assign({}, context, { rows: [baseRow] })).reason, 'scheduler_conflict');
assert.strictEqual(E.checkAcceptance({ scopeKey: 'global', evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p' }, Object.assign({}, context, { rows: [baseRow], nowIso: '2026-01-09T00:00:00Z' })).reason, 'washout');
const washoutCandidate = { scopeKey: 'global', evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p', cleanExposuresRequired: 1 };
const washoutContext = Object.assign({}, context, { rows: [baseRow], cleanSessions: [{ date: '2026-01-10' }] });
assert.strictEqual(E.checkAcceptance(washoutCandidate, Object.assign({}, washoutContext, { nowIso: '2026-01-14T23:59:59.999Z' })).reason, 'washout');
assert.strictEqual(E.checkAcceptance(washoutCandidate, Object.assign({}, washoutContext, { nowIso: '2026-01-15T00:00:00.000Z' })).ok, true, 'exactly seven days is allowed with one clean exposure');
assert.strictEqual(E.checkAcceptance({ scopeKey: 'global', evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p', direction: 'up' }, Object.assign({}, context, { rows: [Object.assign({}, baseRow, { Status: 'expired', Change_Json: JSON.stringify({ direction: 'down' }) })], nowIso: '2026-02-01T00:00:00Z', cleanSessions: [{ date: '2026-01-20' }] })).reason, 'oscillation_stop');
assert.strictEqual(E.checkAcceptance({ scopeKey: 'global', evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p', direction: 'up' }, Object.assign({}, context, { rows: [Object.assign({}, baseRow, { Status: 'expired', Change_Json: JSON.stringify({ type: 'duration_calibration', minutes: -2 }) })], nowIso: '2026-02-01T00:00:00Z', cleanSessions: [{ date: '2026-01-20' }] })).reason, 'oscillation_stop', 'direction is derived from the stored change, not an optional duplicate field');

const runtime = E.applyRuntimeOverrides({
  horizon: [{ Week_Start: '2026-01-02', Session_Type: 'Pull', Muscle: 'Back', Target_Sets: 10 }],
  templates: [{ Date: '2026-01-03', Session_Type: 'Pull', Exercise_ID: 'A' }]
}, {}, [
  { change: { type: 'duration_calibration', minutes: 3 } },
  { change: { type: 'volume_adjust', weekStart: '2026-01-02', sessionType: 'Pull', muscle: 'Back', delta: -1 } },
  { change: { type: 'substitution_preference', plannedExerciseId: 'A', alternativeExerciseId: 'B', sessionType: 'Pull', validated: true } }
], '2026-01-03');
assert.strictEqual(runtime.params['learning.runtime.calibration.min'], 3);
assert.strictEqual(runtime.input.horizon[0].Target_Sets, 9);
assert.strictEqual(runtime.input.templates[0].Exercise_ID, 'B');
console.log('learning_eval_test: ok');
