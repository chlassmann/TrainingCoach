// @ts-check
'use strict';

const assert = require('assert');
const C = require('../server/learning_core.js');
const { planContent } = require('../rules/planContent.js');

const planRevision = C.revisions({ WeekPlan: [{ Week_Start: '2026-11-06', Plan_Json: 'first' }], PlanSessions: [{ Plan_Item_ID: 'old', Sets: 1 }] }).planRevision;
assert.strictEqual(C.revisions({ WeekPlan: [{ Week_Start: '2026-11-06', Plan_Json: 'first' }], PlanSessions: [{ Plan_Item_ID: 'old', Sets: 9 }] }).planRevision, planRevision);
assert.strictEqual(C.revisions({ WeekPlan: [{ Week_Start: '2026-11-06', Plan_Json: 'changed' }] }).planRevision, planRevision, 'B6: mutable week plans do not enter the fingerprint (see learning_plan_revision_test)');

const NOW = '2026-03-01T12:00:00.000Z';
const holdoutPattern = [3, 4, 4, 6, 6, 3, 3, 6, 2, 3, 0, 5];
const trainingPattern = [0, 2, 3, 3, 3, 3, 3, 3, 4, 5, 6, 6];
/** @param {number} week @returns {string} */
const friday = (week) => new Date(Date.UTC(2026, 0, 2 + week * 7)).toISOString().slice(0, 10);
/** @param {string} iso @param {number} days @returns {string} */
const addDays = (iso, days) => new Date(Date.parse(iso + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

/** @param {number} index @param {number} actual @param {any=} overrides @returns {any} */
function session(index, actual, overrides) {
  const week = Math.floor(index / 2), weekStart = friday(week), date = addDays(weekStart, index % 2);
  return Object.assign({
    Session_ID: 'S' + index, Date: date, Ended_At: date + 'T18:00:00.000Z', Week_Start: weekStart, Session_Type: 'Pull', Gym_ID: 'G1', Time_Budget_Min: 60,
    Status: 'finished', Session_Min: actual, Session_RPE: 6,
    Summary_Json: JSON.stringify({ learning: { verified: true, baselineEstimatedMinutes: 60, estimatedMinutes: 60, planStructure: 'A', plannedSetCount: 3, planItems: [], experimentIds: [] }, context: { provided: true, interrupted: false, illness: false, unusualStress: false, travel: false } })
  }, overrides || {});
}
/** @param {number} index @param {any=} overrides @returns {any} */
function set(index, overrides) {
  return Object.assign({ Set_ID: 'SET' + index, Session_ID: 'S' + index, Date: friday(Math.floor(index / 2)), Status: 'done', Role: 'work', Exercise_ID: 'EX_A', Weight_Kg: 50, Reps: 10, RIR: 2, Feedback_Source: 'user_manual', Substitution_Of: '', Substitution_Reason: '' }, overrides || {});
}
/** @returns {any} */
function durationInput() {
  const sessions = trainingPattern.concat(holdoutPattern).map((error, index) => session(index, 60 + error));
  const sets = sessions.map((row, index) => set(index, { Session_ID: row.Session_ID, Date: row.Date, Week_Start: row.Week_Start }));
  return { mode: 'shadow', nowIso: NOW, jobId: 'JOB_LEARN', params: {}, tables: { Sessions: sessions, Sets: sets, Proposals: [], EvidenceLog: [], LearningExperiments: [], Exercises: [], ExerciseMuscle: [], Preferences: [], Readiness: [], SafetyEvents: [] } };
}

const durationInputValue = durationInput();
const durationResult = C.duration(durationInputValue);
assert.strictEqual(durationResult.artifact.activation, true, JSON.stringify(durationResult.artifact));
assert.ok(durationResult.candidate, 'duration candidate');
assert.strictEqual(durationResult.candidate.experiment.change.minutes, 3);
assert.strictEqual(durationResult.candidate.experiment.candidateEnvelope.signal.planRevision, durationResult.candidate.experiment.planRevision);
assert.strictEqual(durationResult.candidate.proposal.Kind, 'review_finding');
assert.strictEqual(JSON.parse(durationResult.candidate.proposal.Payload_Json).suggested_change.kind, 'learning_experiment');

/* P1-6: long free text (real data) no longer kills the hash entry points of the nightly learning review */
{
  const longPayload = { note: 'y'.repeat(5000), plan: { exercises: [{ name: 'Bankdrücken', cue: 'z'.repeat(5000) }] } };
  let snapId = '';
  assert.doesNotThrow(() => { snapId = C.snapshotId(longPayload); }, 'snapshotId must survive >4096-byte strings');
  assert.ok(/^PS_[0-9a-f]{48}$/.test(snapId), 'snapshotId shape intact');
  assert.strictEqual(C.snapshotId(longPayload), snapId, 'deterministic despite truncation');
  let cj = '';
  assert.doesNotThrow(() => { cj = C.canonicalJson(longPayload); }, 'canonicalJson must survive >4096-byte strings');
  assert.strictEqual(C.canonicalJson(longPayload), cj, 'canonicalJson deterministic');
  assert.strictEqual(C.snapshotId({ note: 'kurz' }), C.snapshotId({ note: 'kurz' }), 'short payloads unchanged');
}

const experimentRow = {
  Experiment_ID: 'LE1', Baseline_Revision: durationResult.candidate.experiment.baselineRevision,
  Baseline_Json: JSON.stringify(durationResult.candidate.experiment.baseline)
};
const tablesBefore = durationInputValue.tables;
const baselineBefore = C.currentBaselineRevision(experimentRow, tablesBefore);
const withNewOutcome = Object.assign({}, tablesBefore, { Sessions: tablesBefore.Sessions.concat([session(99, 63, { Session_ID: 'NEW' })]) });
assert.strictEqual(C.currentBaselineRevision(experimentRow, withNewOutcome), baselineBefore, 'a new outcome does not invalidate the frozen training baseline');
const corrected = Object.assign({}, tablesBefore, { Sessions: tablesBefore.Sessions.map((/** @type {any} */ row) => row.Session_ID === 'S0' ? Object.assign({}, row, { Session_Min: 99 }) : row) });
assert.notStrictEqual(C.currentBaselineRevision(experimentRow, corrected), baselineBefore, 'an in-place correction invalidates');
const superseding = Object.assign({}, tablesBefore, { Sets: tablesBefore.Sets.concat([set(100, { Set_ID: 'SET_NEW', Supersedes_ID: 'SET0' })]) });
assert.notStrictEqual(C.currentBaselineRevision(experimentRow, superseding), baselineBefore, 'a superseding correction invalidates');

const legacyRevisionRows = [{ Session_ID: 'S1', Session_Min: 60 }, { Set_ID: 'T1', Weight_Kg: 50 }];
const legacyRevision = C.revisionOfRows(legacyRevisionRows);
assert.strictEqual(legacyRevision, '445dd40b0e78d4969e174c593f76369242be530d6e5702c85e0715b5ff58913c');
assert.strictEqual(C.revisionOfRows(legacyRevisionRows.slice().reverse()), legacyRevision);
const largePrefix = 'x'.repeat(5000);
const largeRow = { Session_ID: 'S-LARGE', Summary_Json: largePrefix + 'A' + '😀'.repeat(40000) };
const largeRevision = C.revisionOfRows([largeRow]);
assert.match(largeRevision, /^[0-9a-f]{64}$/);
assert.strictEqual(C.revisionOfRows([largeRow]), largeRevision);
assert.notStrictEqual(C.revisionOfRows([Object.assign({}, largeRow, { Summary_Json: largePrefix + 'B' + '😀'.repeat(40000) })]), largeRevision, 'content beyond the first chunk changes the revision');
assert.strictEqual(C.revisionOfRows(Array.from({ length: 1100 }, (_, index) => ({ Set_ID: 'SET' + index }))).length, 64);

// P2-1: a manifest id outside the (bounded) read window must not flip the revision — it would permanently invalidate healthy experiments
const manifestTables = { Sessions: [session(0, 60)], Sets: [set(0)] };
const manifest = { Sessions: ['S0', 'GHOST_SESSION'], Sets: ['SET0', 'GHOST_SET'] };
assert.strictEqual(C.revisionOfManifest(manifest, manifestTables), C.revisionOfManifest({ Sessions: ['S0'], Sets: ['SET0'] }, manifestTables), 'an absent manifest row does not change the revision');
assert.notStrictEqual(C.revisionOfManifest({ Sessions: ['S0'] }, Object.assign({}, manifestTables, { Sessions: [Object.assign({}, session(0, 60), { Session_Min: 99 })] })), C.revisionOfManifest({ Sessions: ['S0'] }, manifestTables), 'a present row still flips on content change');
assert.strictEqual(C.currentBaselineRevision(experimentRow, manifestTables), C.currentBaselineRevision(experimentRow, Object.assign({}, manifestTables, { Sets: [] })), 'a manifest row aged out of the window keeps the revision stable');

const snapPlan = { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', exercises: [{ exerciseId: 'EX_A', sets: [{ weightKg: 50, reps: 10 }] }] };
const snapInput = { plan: snapPlan, date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60,
  estimatedMinutes: 63, baselineEstimatedMinutes: 60, params: { 'est.overhead.min': 8 }, planStructure: 'A', plannedSetCount: 3, planItems: [], experimentIds: ['LE1'],
  revisions: { evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p' }, learningContextKey: 'ctx-active', verified: true };
const snap = C.planSnapshot(snapInput);
const snapStart = { date: '2026-03-06', sessionType: 'Pull', gymId: 'G1', timeBudgetMin: 60, planContent: planContent(snapPlan) };
const snapContext = { mode: 'active', key: 'ctx-active' };
assert.strictEqual(C.verifySnapshot(snap, snapStart, snapContext).ok, true, JSON.stringify(C.verifySnapshot(snap, snapStart, snapContext)));
assert.strictEqual(C.verifySnapshot(snap, Object.assign({}, snapStart, { gymId: 'G2' }), snapContext).reason, 'snapshot_mismatch');
const changedContent = JSON.parse(JSON.stringify(snapStart));
changedContent.planContent.exercises[0].sets[0].reps = 99;
assert.strictEqual(C.verifySnapshot(snap, changedContent, snapContext).reason, 'plan_content_mismatch');
assert.strictEqual(C.verifySnapshot(snap, Object.assign({}, snapStart, { planContent: null }), snapContext).reason, 'missing_plan_content');
assert.strictEqual(C.verifySnapshot(snap, snapStart, { mode: 'active', key: 'ctx-new' }).reason, 'stale_context');
assert.strictEqual(C.verifySnapshot(snap, snapStart, { mode: 'off', key: 'off' }).reason, 'learning_mode_off');
// issue #124 Q4: the reason a plan is left out of the calibration is named
assert.strictEqual(C.unverifiedReason({ plan: { learningVerified: true } }, snapContext), '');
assert.strictEqual(C.unverifiedReason({ plan: { learningVerified: false, learningSnapshotUnverified: true } }, { mode: 'off', key: 'off' }), 'mode_off', 'learning mode off: no snapshot can ever verify');
assert.strictEqual(C.unverifiedReason({ plan: { learningVerified: false, learningStale: true }, warnings: [{ code: 'learning_snapshot_stale' }] }, snapContext), 'stale_context');
assert.strictEqual(C.unverifiedReason({ plan: { learningVerified: false, learningScopeMismatch: true } }, snapContext), 'scope_mismatch');
assert.strictEqual(C.unverifiedReason({ plan: { learningVerified: false }, warnings: [{ code: 'learning_snapshot_conflict' }] }, snapContext), 'snapshot_conflict');
const outerUnverified = JSON.parse(JSON.stringify(snap)); outerUnverified.verified = false;
assert.strictEqual(C.verifySnapshot(outerUnverified, snapStart, snapContext).reason, 'unverified_snapshot');
const innerUnverified = JSON.parse(JSON.stringify(snap)); innerUnverified.snapshot.verified = false;
assert.strictEqual(C.verifySnapshot(innerUnverified, snapStart, snapContext).reason, 'unverified_snapshot');
const withLearningMetadata = Object.assign({}, snapPlan, { learningSnapshotId: 'PS_OTHER', learningVerified: false });
assert.strictEqual(C.planSnapshot(Object.assign({}, snapInput, { plan: withLearningMetadata })).id, snap.id, 'learning transport metadata is not plan content');
assert.strictEqual(C.planSnapshot(Object.assign({}, snapInput)).id, snap.id);
assert.notStrictEqual(C.planSnapshot(Object.assign({}, snapInput, { learningContextKey: 'ctx-new' })).id, snap.id, 'context changes produce a new snapshot id');

/** @param {string} reason @returns {any} */
function substitutionInput(reason) {
  const sessions = [], sets = [];
  for (let i = 0; i < 5; i++) {
    const weekStart = friday(8 + Math.floor(i / 2));
    sessions.push({ Session_ID: 'T' + i, Date: addDays(weekStart, i % 2), Week_Start: weekStart, Session_Type: 'Pull', Gym_ID: 'G1', Status: 'finished' });
    const swap = i < 3;
    sets.push({ Set_ID: 'SW' + i, Session_ID: 'T' + i, Date: sessions[i].Date, Week_Start: weekStart, Status: 'done', Role: 'work', Exercise_ID: swap ? 'EX_B' : 'EX_A', Substitution_Of: swap ? 'EX_A' : '', Substitution_Reason: swap ? reason : '', Feedback_Source: 'user_manual', Weight_Kg: 50, Reps: 10, RIR: 2 });
  }
  return { mode: 'shadow', nowIso: NOW, params: {}, availableExerciseIds: ['EX_A', 'EX_B'], tables: { Sessions: sessions, Sets: sets, Proposals: [], EvidenceLog: [], LearningExperiments: [],
    Exercises: [{ Exercise_ID: 'EX_A', Mapping_Status: 'mapped', Movement_Pattern: 'vertical_pull', Gym_Bound: false }, { Exercise_ID: 'EX_B', Mapping_Status: 'mapped', Movement_Pattern: 'vertical_pull', Gym_Bound: false, Name_DE: 'B' }],
    ExerciseMuscle: [{ Exercise_ID: 'EX_A', Muscle: 'Back', Role: 'direct' }, { Exercise_ID: 'EX_B', Muscle: 'Back', Role: 'direct' }], Preferences: [], Readiness: [], SafetyEvents: [] } };
}
assert.strictEqual(C.substitutions(substitutionInput('availability')).candidates.length, 0, 'availability is never preference evidence');
assert.strictEqual(C.substitutions(substitutionInput('other')).candidates.length, 0);
assert.strictEqual(C.substitutions(substitutionInput('other')).questions.length, 1, 'repeated observed swaps create a question');
const preferenceSwaps = C.substitutions(substitutionInput('preference'));
assert.strictEqual(preferenceSwaps.candidates.length, 1);
assert.strictEqual(preferenceSwaps.candidates[0].experiment.change.type, 'substitution_preference');
assert.strictEqual(preferenceSwaps.candidates[0].experiment.change.validated, true);

// audit gap 7: a declined (or ignored) time_cut proposal must not take the session out of CL-03. The plan stays long, the snapshot is verified
// for that long plan (estimate and baseline both over the budget), and the residual actual - baseline is independent of the proposal decision.
/** @param {number} index @param {number} actual @param {boolean} declinedCut @returns {any} */
function cutSession(index, actual, declinedCut) {
  const base = session(index, actual);
  const summary = JSON.parse(base.Summary_Json);
  summary.learning.baselineEstimatedMinutes = declinedCut ? 75 : 60;
  summary.learning.estimatedMinutes = declinedCut ? 75 : 60;
  summary.learning.acceptedProposalIds = declinedCut ? [] : ['cut:EX_A:1'];
  summary.learning.plannedSetCount = declinedCut ? 12 : 11;
  base.Summary_Json = JSON.stringify(summary);
  return base;
}
const declinedFlags = trainingPattern.concat(holdoutPattern).map((_, index) => index % 2 === 0);
const cutSessions = trainingPattern.concat(holdoutPattern).map((error, index) => cutSession(index, (declinedFlags[index] ? 75 : 60) + error, declinedFlags[index]));
cutSessions.forEach((row) => assert.strictEqual(C.eligibleSession(row, false), true, 'declined time_cut session is eligible: ' + row.Session_ID));
assert.strictEqual(C.progress(cutSessions).largestScope, 24, 'declined and accepted cuts share one duration scope');
const cutInput = Object.assign({}, durationInput(), { tables: Object.assign({}, durationInput().tables, { Sessions: cutSessions }) });
const cutResult = C.duration(cutInput);
assert.strictEqual(cutResult.artifact.status === 'insufficient', false, 'declined time_cut sessions count toward the 24 sessions');
assert.ok(cutResult.candidate, 'duration candidate from a mixed accepted/declined time_cut history');
assert.strictEqual(cutResult.candidate.experiment.change.minutes, 3, 'residual is actual - baseline, whatever the proposal decision');

const duplicate = C.dedup([durationResult.candidate], [Object.assign({}, durationResult.candidate.proposal, { Status: 'declined' })], NOW);
assert.strictEqual(duplicate.candidates.length, 0, 'declined identical candidates are not respammed');
const collisionProposal = JSON.parse(JSON.stringify(durationResult.candidate.proposal));
collisionProposal.Proposal_ID = 'PR_COLLISION';
const collisionPayload = JSON.parse(collisionProposal.Payload_Json);
collisionPayload.suggested_change.experiment.candidateEnvelope.signal.minutes = 99;
collisionProposal.Payload_Json = JSON.stringify(collisionPayload);
const collision = C.dedup([durationResult.candidate], [durationResult.candidate.proposal, collisionProposal], NOW);
assert.strictEqual(collision.candidates.length, 0);
assert.deepStrictEqual(collision.collisions, [durationResult.candidate.candidateId], 'same digest with different canonical bytes is quarantined');
const off = C.review(Object.assign({}, durationInputValue, { mode: 'off' }));
assert.strictEqual(off.proposals.length, 0);
assert.strictEqual(off.outcomeSuccessors.length, 0);

const outcomeInput = durationInput();
outcomeInput.tables.Sessions = holdoutPattern.map((error, index) => {
  const row = session(index, 60 + error);
  const summary = JSON.parse(row.Summary_Json);
  summary.learning.estimatedMinutes = 63;
  summary.learning.experimentIds = ['LE1'];
  row.Summary_Json = JSON.stringify(summary);
  return row;
});
outcomeInput.tables.LearningExperiments = [{ Experiment_ID: 'LE1', Scope_Key: 'duration|Pull|G1|A|60', Status: 'active', Rev: 1, Activated_At: '2025-12-01T00:00:00.000Z', Min_Outcomes: 12,
  Change_Json: JSON.stringify({ type: 'duration_calibration', minutes: 3 }), Baseline_Json: '{}', Outcome_Json: JSON.stringify({ duration_evaluation: { artifact_digest: 'D' } }) }];
const outcomeRows = C.outcomes(outcomeInput);
assert.strictEqual(outcomeRows.length, 1, JSON.stringify(outcomeRows));
assert.strictEqual(outcomeRows[0].Status, 'evaluating');
assert.strictEqual(outcomeRows[0].Rev, 2);
assert.strictEqual(JSON.parse(outcomeRows[0].Outcome_Json).duration_evaluation.artifact_digest, 'D', 'the clboot artifact survives outcome revisions');

const repeatOutcomeInput = Object.assign({}, outcomeInput, { tables: Object.assign({}, outcomeInput.tables, { LearningExperiments: outcomeRows }) });
assert.strictEqual(C.outcomes(repeatOutcomeInput).length, 0, 'retrying the same outcomes cannot advance the confirmation window');
const safetyOutcomeInput = Object.assign({}, outcomeInput, { tables: Object.assign({}, outcomeInput.tables, { SafetyEvents: [{ Event_ID: 'SE1', Type: 'event', Session_ID: 'S0' }] }) });
assert.strictEqual(C.outcomes(safetyOutcomeInput).length, 0, 'a safety event excludes the affected outcome session');
const futureOutcomeInput = Object.assign({}, outcomeInput, { tables: Object.assign({}, outcomeInput.tables, { Sessions: outcomeInput.tables.Sessions.concat([session(200, 60, { Session_ID: 'FUTURE', Date: '2026-03-02', Ended_At: '2026-03-02T18:00:00.000Z' })]) }) });
const futureSummary = JSON.parse(futureOutcomeInput.tables.Sessions[futureOutcomeInput.tables.Sessions.length - 1].Summary_Json);
futureSummary.learning.estimatedMinutes = 63;
futureSummary.learning.experimentIds = ['LE1'];
futureOutcomeInput.tables.Sessions[futureOutcomeInput.tables.Sessions.length - 1].Summary_Json = JSON.stringify(futureSummary);
assert.strictEqual(JSON.parse(C.outcomes(futureOutcomeInput)[0].Outcome_Json).outcomes, 12, 'future-dated rows never leak into an outcome');

const confirmationInput = Object.assign({}, outcomeInput, { tables: Object.assign({}, outcomeInput.tables, { LearningExperiments: outcomeRows }) });
confirmationInput.tables.Sessions = confirmationInput.tables.Sessions.concat(holdoutPattern.map((error, index) => {
  const date = '2026-02-' + String(15 + index).padStart(2, '0');
  const row = session(300 + index, 60 + error, { Session_ID: 'N' + index, Date: date, Ended_At: date + 'T18:00:00.000Z', Week_Start: '2026-02-13' });
  const summary = JSON.parse(row.Summary_Json);
  summary.learning.estimatedMinutes = 63;
  summary.learning.experimentIds = ['LE1'];
  row.Summary_Json = JSON.stringify(summary);
  return row;
}));
const confirmed = C.outcomes(confirmationInput);
assert.strictEqual(confirmed.length, 1, JSON.stringify(confirmed));
assert.strictEqual(confirmed[0].Status, 'kept');
assert.strictEqual(confirmed[0].Rev, 3);
assert.strictEqual(JSON.parse(confirmed[0].Outcome_Json).newSourceSessionIds.length, 12);

// D206: a legacy CL-04 experiment (volume_adjust, HorizonTargets gone) is closed, not left active forever
const legacyInput = { nowIso: '2026-03-10T00:00:00.000Z', tables: { Sessions: [], Sets: [], SafetyEvents: [], LearningExperiments: [{ Experiment_ID: 'LEV', Scope_Key: 'rpe|x', Status: 'active', Rev: 1, Activated_At: '2025-12-01T00:00:00.000Z', Min_Outcomes: 3,
  Change_Json: JSON.stringify({ type: 'volume_adjust', delta: 1 }), Baseline_Json: '{}', Outcome_Json: '{}' }] } };
const legacyRows = C.outcomes(legacyInput);
assert.strictEqual(legacyRows.length, 1, JSON.stringify(legacyRows));
assert.strictEqual(legacyRows[0].Status, 'inconclusive');
assert.strictEqual(JSON.parse(legacyRows[0].Outcome_Json).reason, 'rule_retired_d206');
assert.strictEqual(C.outcomes(Object.assign({}, legacyInput, { tables: Object.assign({}, legacyInput.tables, { LearningExperiments: legacyRows }) })).length, 0, 'a closed legacy experiment is not touched again');

/* Audit gap #3: progress counter + blocker reasons (sessionBlocker must equal eligibleSession(false) for every session) */
{
  const ok = session(0, 66);
  const unverified = session(1, 66, { Summary_Json: JSON.stringify({ learning: { verified: false, baselineEstimatedMinutes: 60, planStructure: 'A' }, context: { provided: true } }) });
  const noContext = session(2, 66, { Summary_Json: JSON.stringify({ learning: { verified: true, baselineEstimatedMinutes: 60, planStructure: 'A' } }) });
  const ill = session(3, 66, { Summary_Json: JSON.stringify({ learning: { verified: true, baselineEstimatedMinutes: 60, planStructure: 'A' }, context: { provided: true, illness: true } }) });
  const running = session(4, 66, { Status: 'running' });
  const otherScope = session(5, 66, { Gym_ID: 'G2' });
  const all = [ok, unverified, noContext, ill, running, otherScope];
  all.forEach((row) => assert.strictEqual(C.sessionBlocker(row) === '', C.eligibleSession(row, false), row.Session_ID));
  assert.deepStrictEqual([unverified, noContext, ill, running].map((row) => C.sessionBlocker(row)), ['unverified', 'no_context', 'unclean_context', 'not_finished']);
  const p = C.progress(all, 24);
  assert.deepStrictEqual([p.required, p.finished, p.eligible, p.largestScope, p.scopes], [24, 5, 2, 1, 2]);
  assert.deepStrictEqual(p.reasons, { unverified: 1, no_context: 1, unclean_context: 1 });
  assert.deepStrictEqual(C.progress([], 24).largestScope, 0);
  assert.strictEqual(C.progress(durationInput().tables.Sessions).largestScope, 24, 'the full fixture reaches the CL-03 threshold');
}

{ // D215 CL-08 skip_pattern (audit gap #5)
  /** @param {number} i @param {string} status @returns {any} */
  const skipSet = (i, status) => set(100 + i, { Set_ID: 'SK' + i, Session_ID: 'S' + i, Exercise_ID: 'EX_SKIP', Status: status });
  const sessions = [0, 1, 2, 3, 4].map((i) => session(i * 2, 60));
  const mk = (/** @type {string[]} */ statuses, /** @type {any} */ extra = undefined) => Object.assign({ mode: 'shadow', nowIso: NOW, jobId: 'J', tables: { Sessions: sessions, Sets: statuses.map((st, i) => skipSet(i * 2, st)), Proposals: [], Preferences: [] } }, extra || {});
  const hit = C.skipPatterns(mk(['skipped', 'done', 'skipped', 'skipped', 'done']));
  assert.strictEqual(hit.proposals.length, 1, JSON.stringify(hit.artifacts));
  const rule = JSON.parse(hit.proposals[0].Payload_Json).suggested_change.rule;
  assert.deepStrictEqual([rule.Priority, rule.Scope_Type, rule.Scope_Value, rule.Rule_Type, rule.Rule_Json.skip_pattern], ['soft', 'exercise', 'EX_SKIP', 'exclude', true]);
  assert.strictEqual(C.review(mk(['skipped', 'done', 'skipped', 'skipped', 'done'])).proposals.filter((/** @type {any} */ p) => p.Proposal_ID.startsWith('PR_SK_')).length, 1, 'review() carries it');
  assert.strictEqual(C.skipPatterns(mk(['skipped', 'done', 'skipped', 'done', 'done'])).proposals.length, 0, '2 of 5 is not enough');
  assert.strictEqual(C.skipPatterns(mk(['skipped', 'skipped', 'skipped'])).proposals.length, 0, 'fewer than 5 exposures');
  assert.strictEqual(C.skipPatterns(mk(['skipped', 'skipped', 'skipped', 'done', 'done'], { mode: 'off' })).proposals.length, 1, 'skipPatterns itself is mode-agnostic');
  assert.strictEqual(C.review(mk(['skipped', 'skipped', 'skipped', 'done', 'done'], { mode: 'off' })).proposals.length, 0, 'off mode proposes nothing');
  const pending = hit.proposals[0];
  assert.strictEqual(C.skipPatterns(mk(['skipped', 'done', 'skipped', 'skipped', 'done'], { tables: Object.assign(mk([]).tables, { Sets: mk(['skipped', 'done', 'skipped', 'skipped', 'done']).tables.Sets, Proposals: [pending] }) })).proposals.length, 0, 'pending proposal dedups');
  const slid = mk(['skipped', 'done', 'skipped', 'skipped', 'done']); slid.tables.Proposals = [Object.assign({}, pending, { Status: 'declined' })]; slid.tables.Sets = slid.tables.Sets.map((/** @type {any} */ x, /** @type {number} */ i) => i === 1 ? Object.assign({}, x, { Status: 'skipped' }) : x);
  assert.strictEqual(C.skipPatterns(slid).proposals.length, 0, 'a declined exercise is not re-proposed when the window slides');
  const withPref = mk(['skipped', 'done', 'skipped', 'skipped', 'done']); withPref.tables.Preferences = [{ Rule_ID: 'R', Active: 'TRUE', Scope_Type: 'exercise', Rule_Type: 'exclude', Scope_Value: 'EX_SKIP' }];
  assert.strictEqual(C.skipPatterns(withPref).proposals.length, 0, 'already excluded');
  const P = require('../server/proposal_core.js');
  let seq = 0;
  const accepted = /** @type {any} */ (P.decide(Object.assign({ Rev: 1, Applied_Change_ID: '' }, pending), { decision: 'accept', baseRev: 1, nowIso: NOW }, { preferences: [], changeLog: [], newId: (/** @type {string} */ prefix) => prefix + '_' + (++seq) }));
  assert.ok(accepted.ok, JSON.stringify(accepted.err || {}));
  const row = accepted.writes[0].row;
  assert.deepStrictEqual([row.Scope_Type, row.Scope_Value, row.Rule_Type, row.Priority, row.Active], ['exercise', 'EX_SKIP', 'exclude', 'soft', 'TRUE']);
}


/* Audit 2026-12 gap #4: 24 clean sessions split over two time budgets fall short of the exact scope, but the coarse Session_Type|Gym scope calibrates. */
{
  const split = durationInput();
  split.tables.Sessions.forEach((/** @type {any} */ row, /** @type {number} */ index) => {
    row.Time_Budget_Min = index % 2 ? 45 : 60;
  });
  assert.ok(C.progress(split.tables.Sessions).largestScope >= C.CL03_MIN_SESSIONS, 'the counter follows the same coarse fallback duration() uses');
  const fallback = C.duration(split);
  assert.ok(fallback.candidate, 'coarse fallback yields a candidate: ' + JSON.stringify(fallback.artifact));
  assert.strictEqual(fallback.candidate.scopeKey, 'duration|Pull|G1|*');
  assert.ok(C.durationScopeMatches('duration|Pull|G1|*', split.tables.Sessions[0]), 'coarse key covers its sessions in outcomes');
  assert.ok(C.durationScopeMatches('duration|Pull|G1|A|60', split.tables.Sessions[0]), 'exact key still covers its session');
  assert.ok(!C.durationScopeMatches('duration|Push|G1|*', split.tables.Sessions[0]), 'other type is not covered');
  const few = durationInput();
  few.tables.Sessions = few.tables.Sessions.slice(0, 23);
  assert.strictEqual(C.duration(few).artifact.status, 'insufficient', 'under 24 even coarsely stays insufficient');
  const other = durationInput();
  other.tables.Sessions.forEach((/** @type {any} */ row, /** @type {number} */ index) => { row.Time_Budget_Min = 45 + index; if (index % 2) row.Gym_ID = 'G2'; });
  assert.strictEqual(C.duration(other).artifact.status, 'insufficient', 'different gyms are never pooled');
  const mixed = durationInput();
  mixed.tables.Sessions.forEach((/** @type {any} */ row, /** @type {number} */ index) => { row.Time_Budget_Min = 45 + index; if (index >= 12) row.Summary_Json = row.Summary_Json.replace('"planStructure":"A"', '"planStructure":"B"'); });
  assert.strictEqual(C.duration(mixed).artifact.status, 'insufficient', 'pooled sessions of different plan structures are not mixed');
}
console.log('learning_core_test: ok');
