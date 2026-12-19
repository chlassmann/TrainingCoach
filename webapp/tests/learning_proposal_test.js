// @ts-check
'use strict';

const assert = require('assert');
const C = require('../server/learning_core.js');
const H = require('../server/learning_hash_core.js');
const P = require('../server/proposal_core.js');

const NOW = '2026-03-01T12:00:00.000Z';
const tables = {
  Sessions: [{ Session_ID: 'S1', Date: '2026-02-27', Week_Start: '2026-02-27', Session_Min: 63, Status: 'finished', Summary_Json: '{}' }],
  Sets: [{ Set_ID: 'SET1', Session_ID: 'S1', Status: 'done', Role: 'work', Exercise_ID: 'EX_A', Weight_Kg: 50, Reps: 10, RIR: 2 }],
  Readiness: [], Proposals: [], EvidenceLog: [], LearningExperiments: [], SafetyEvents: [], PlanSessions: [], HorizonTargets: [], Preferences: [], RuleParams: [], Principles: [], Exercises: [], ExerciseMuscle: [], GymEquipment: [], ChangeLog: []
};
const sourceRows = { Sessions: ['S1'], Sets: ['SET1'] };
const revisions = Object.assign(C.revisions(tables), { baselineRevision: C.revisionOfManifest(sourceRows, tables) });
const artifact = /** @type {any} */ ({ spec_version: 'clboot.v1', activation: true, rejection_reasons: [], evidence_revision: revisions.evidenceRevision, baseline_revision: revisions.baselineRevision });
artifact.artifact_digest = H.hashCanonical(JSON.stringify(artifact));
const envelope = C.decimalStrings({ spec_version: 'clhash.v1', rule_id: 'CL-03', rule_version: 1, scope_key: 'duration|test', evidence_revision: revisions.evidenceRevision,
  baseline_revision: revisions.baselineRevision, signal: { change: { type: 'duration_calibration', minutes: 3 }, planRevision: revisions.planRevision, holdoutArtifactDigest: artifact.artifact_digest } });
const candidateId = H.candidateId(envelope);
const experiment = { ruleId: 'CL-03', ruleVersion: 1, scopeKey: 'duration|test', candidateId: candidateId, candidateEnvelope: envelope,
  baselineRevision: revisions.baselineRevision, evidenceRevision: revisions.evidenceRevision, planRevision: revisions.planRevision,
  baseline: { sourceRows: sourceRows, baselineEstimatedMinutes: [60] }, change: { type: 'duration_calibration', minutes: 3 }, direction: 'up', initialOutcome: { duration_evaluation: artifact },
  evaluateAfter: NOW, evaluateUntil: '2026-04-01T12:00:00.000Z', minOutcomes: 12, cleanExposuresRequired: 1 };

function context() {
  let seq = 0;
  return /** @type {any} */ ({ learningMode: 'active', learningSafetyActive: true, learningRevisions: revisions, tables: JSON.parse(JSON.stringify(tables)), learningExperiments: [],
    horizonTargets: [], validMuscles: [], params: {}, caps: {}, changeLog: [], newId: (/** @type {string} */ prefix) => prefix + '_PR1_' + (++seq) });
}
const sc = { kind: 'learning_experiment', type: 'learning_experiment', experiment: experiment };

/** @param {any} candidateSc @returns {any} */
function resealDuration(candidateSc) {
  const evaluation = candidateSc.experiment.initialOutcome.duration_evaluation;
  delete evaluation.artifact_digest;
  evaluation.artifact_digest = H.hashCanonical(JSON.stringify(evaluation));
  candidateSc.experiment.candidateEnvelope.signal.holdoutArtifactDigest = evaluation.artifact_digest;
  candidateSc.experiment.candidateId = H.candidateId(candidateSc.experiment.candidateEnvelope);
  return candidateSc;
}

const applied = /** @type {any} */ (P.applyLearningExperiment(sc, context(), { nowIso: NOW }, 'PR1'));
assert.ok(applied.writes, JSON.stringify(applied.err || {}));
assert.strictEqual(applied.writes.length, 1);
assert.strictEqual(applied.writes[0].tab, 'LearningExperiments');
assert.strictEqual(applied.writes[0].row.Status, 'active');
assert.strictEqual(applied.writes[0].row.Change_Json, '{"type":"duration_calibration","minutes":3}');
assert.strictEqual(JSON.parse(applied.writes[0].row.Outcome_Json).duration_evaluation.artifact_digest, artifact.artifact_digest);
assert.strictEqual(applied.changes[0].Entity, 'learning_experiment');
assert.ok(!applied.writes.some((/** @type {any} */ write) => write.tab === 'RuleParams' || write.tab === 'Preferences' || write.tab === 'HorizonTargets'));

const off = context(); off.learningMode = 'shadow';
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(sc, off, { nowIso: NOW }, 'PR1')).err.code, 'LEARNING_MODE');
const tamperedSc = JSON.parse(JSON.stringify(sc));
tamperedSc.experiment.initialOutcome.duration_evaluation.activation = false;
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(tamperedSc, context(), { nowIso: NOW }, 'PR1')).err.code, 'VALIDATION', 'a tampered evaluation artifact is rejected');
const rejectedButSealed = resealDuration(JSON.parse(JSON.stringify(sc)));
rejectedButSealed.experiment.initialOutcome.duration_evaluation.activation = false;
rejectedButSealed.experiment.initialOutcome.duration_evaluation.rejection_reasons = ['activation_gate_failed'];
resealDuration(rejectedButSealed);
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(rejectedButSealed, context(), { nowIso: NOW }, 'PR1')).err.code, 'VALIDATION', 'a consistently hashed activation:false artifact is still rejected');
const wrongArtifactRevision = resealDuration(JSON.parse(JSON.stringify(sc)));
wrongArtifactRevision.experiment.initialOutcome.duration_evaluation.evidence_revision = 'another-evidence';
resealDuration(wrongArtifactRevision);
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(wrongArtifactRevision, context(), { nowIso: NOW }, 'PR1')).err.code, 'VALIDATION', 'artifact revisions must match the candidate envelope');
for (const field of ['evidenceRevision', 'baselineRevision', 'planRevision']) {
  const unbound = JSON.parse(JSON.stringify(sc));
  unbound.experiment[field] = 'unbound-' + field;
  unbound.experiment.candidateId = H.candidateId(unbound.experiment.candidateEnvelope);
  assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(unbound, context(), { nowIso: NOW }, 'PR1')).err.code, 'VALIDATION', field + ' must be bound to the envelope');
}
const staleEnvelope = JSON.parse(JSON.stringify(sc));
staleEnvelope.experiment.candidateEnvelope.evidence_revision = 'stale-evidence';
staleEnvelope.experiment.evidenceRevision = 'stale-evidence';
staleEnvelope.experiment.candidateId = H.candidateId(staleEnvelope.experiment.candidateEnvelope);
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(staleEnvelope, context(), { nowIso: NOW }, 'PR1')).err.code, 'STALE_REV', 'matching outer and envelope revisions must still equal the current revision');
const wrongRule = JSON.parse(JSON.stringify(sc));
wrongRule.experiment.ruleId = 'CL-02';
wrongRule.experiment.candidateEnvelope.rule_id = 'CL-02';
wrongRule.experiment.initialOutcome = {};
wrongRule.experiment.candidateId = H.candidateId(wrongRule.experiment.candidateEnvelope);
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(wrongRule, context(), { nowIso: NOW }, 'PR1')).err.code, 'VALIDATION', 'a different rule id cannot bypass the duration activation artifact');
const tamperedChange = JSON.parse(JSON.stringify(sc));
tamperedChange.experiment.change.minutes = -3;
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(tamperedChange, context(), { nowIso: NOW }, 'PR1')).err.code, 'VALIDATION', 'the applied change must equal the hashed candidate signal');
const corrected = context(); corrected.tables.Sessions[0].Session_Min = 99;
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(sc, corrected, { nowIso: NOW }, 'PR1')).err.code, 'STALE_REV');
const conflicting = context(); conflicting.learningExperiments = [Object.assign({}, applied.writes[0].row, { Proposal_ID: 'OTHER' })];
assert.strictEqual(/** @type {any} */ (P.applyLearningExperiment(sc, conflicting, { nowIso: NOW }, 'PR1')).err.code, 'LEARNING_SCHEDULER');
const retry = context(); retry.learningExperiments = [applied.writes[0].row];
const retried = /** @type {any} */ (P.applyLearningExperiment(sc, retry, { nowIso: NOW }, 'PR1'));
assert.ok(retried.writes, JSON.stringify(retried.err || {}));
assert.strictEqual(retried.writes[0].row.Experiment_ID, applied.writes[0].row.Experiment_ID, 'own crash retry is idempotent, not a scheduler conflict');

assert.strictEqual(P.validateLearningChange({ change: { type: 'duration_calibration', minutes: 11 }, baseline: { baselineEstimatedMinutes: [60] } }, {}).reason, 'duration_clamp');
assert.strictEqual(P.validateLearningChange({ change: { type: 'duration_calibration', minutes: 13 }, baseline: { baselineEstimatedMinutes: [60] } }, {}).reason, 'duration_clamp');
assert.strictEqual(P.validateLearningChange({ change: { type: 'volume_adjust', weekStart: '2026-03-06', sessionType: 'Pull', muscle: 'Back', delta: -1 }, baseline: {} }, {
  horizonTargets: [{ Week_Start: '2026-03-06', Session_Type: 'Pull', Muscle: 'Back', Target_Sets: 10 }], validMuscles: ['Back'], params: { session_cap: 11, week_max: 20 }, caps: {}
}).ok, true);
assert.strictEqual(P.validateLearningChange({ change: { type: 'volume_adjust', weekStart: '2026-03-06', sessionType: 'Pull', muscle: 'Back', delta: 1 }, baseline: {} }, {
  horizonTargets: [{ Week_Start: '2026-03-06', Session_Type: 'Pull', Muscle: 'Back', Target_Sets: 11 }], validMuscles: ['Back'], params: { session_cap: 11, week_max: 20 }, caps: {}
}).reason, 'volume_cap');

const proposalRow = { Proposal_ID: 'PR1', Kind: 'review_finding', Status: 'pending', Payload_Json: JSON.stringify({ suggested_change: sc }), Validation_Json: '{"passed":true}', Summary_DE: 'Test', Rev: 1, Applied_Change_ID: '' };
const decided = /** @type {any} */ (P.decide(proposalRow, { decision: 'accept', baseRev: 1, nowIso: NOW }, context()));
assert.ok(decided.ok, JSON.stringify(decided.err || {}));
assert.strictEqual(decided.next.Status, 'accepted');
assert.strictEqual(decided.writes[0].tab, 'LearningExperiments');
const crashCtx = context();
crashCtx.changeLog = decided.changes;
crashCtx.learningExperiments = decided.writes.map((/** @type {any} */ write) => write.row);
crashCtx.tables.LearningExperiments = decided.writes.map((/** @type {any} */ write) => write.row);
const crashRetry = /** @type {any} */ (P.decide(proposalRow, { decision: 'accept', baseRev: 1, nowIso: NOW }, crashCtx));
assert.ok(crashRetry.ok, JSON.stringify(crashRetry.err || {}));
assert.strictEqual(crashRetry.writes[0].row.Experiment_ID, decided.writes[0].row.Experiment_ID);
assert.strictEqual(crashRetry.changes[0].Change_ID, decided.changes[0].Change_ID);

console.log('learning_proposal_test: ok');
