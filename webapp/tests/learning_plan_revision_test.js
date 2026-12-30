// @ts-check
'use strict';

/* B6: the experiment plan fingerprint (planRevision) covers only stable plan rules (catalogue, preferences, rule params, principles,
   gym equipment) — never mutable week plans (WeekPlan, OutlookDays, PlanSessions). Legacy (unversioned) stored fingerprints are re-baselined. */

const assert = require('assert');
const C = require('../server/learning_core.js');
const E = require('../server/learning_eval_core.js');

/** @param {any} extra @returns {Record<string,any[]>} */
function tables(extra) {
  return Object.assign({
    Exercises: [{ Exercise_ID: 'A', Name: 'A' }, { Exercise_ID: 'B', Name: 'B' }], ExerciseMuscle: [{ Exercise_ID: 'A', Muscle: 'Back', Role: 'direct' }],
    Preferences: [{ Rule_ID: 'R1', Status: 'active', Value: 'x' }], RuleParams: [{ Param_ID: 'p', Status: 'active', Value: 1 }], Principles: [], GymEquipment: [],
    WeekPlan: [{ Week_Start: '2026-12-26', Plan_Json: '{}', Rev: 1, Updated_At: 't1' }], OutlookDays: [{ Date: '2026-12-30', Gym_ID: 'G' }], PlanSessions: [],
    Sessions: [], Sets: [], Proposals: [], EvidenceLog: []
  }, extra || {});
}
const base = C.revisions(tables(null)).planRevision;

assert.ok(/^pr2:/.test(base), 'planRevision is versioned');
assert.strictEqual(C.revisions(tables({ WeekPlan: [{ Week_Start: '2026-12-26', Plan_Json: '{"x":1}', Rev: 2, Updated_At: 't2' }, { Week_Start: '2027-01-02', Plan_Json: '{}', Rev: 1 }] })).planRevision, base, 'new WeekPlan row / revision / Updated_At do not change planRevision');
assert.strictEqual(C.revisions(tables({ OutlookDays: [{ Date: '2026-12-30', Gym_ID: 'H' }, { Date: '2026-12-31', Gym_ID: 'G' }] })).planRevision, base, 'outlook change does not change planRevision');
assert.strictEqual(C.revisions(tables({ PlanSessions: [{ Plan_Item_ID: 'P1', Exercise_ID: 'A' }] })).planRevision, base, 'legacy PlanSessions rows do not change planRevision');
assert.notStrictEqual(C.revisions(tables({ Exercises: [{ Exercise_ID: 'A', Name: 'A' }] })).planRevision, base, 'catalogue change is detected');
assert.notStrictEqual(C.revisions(tables({ Preferences: [{ Rule_ID: 'R1', Status: 'active', Value: 'y' }] })).planRevision, base, 'preference change is detected');
assert.notStrictEqual(C.revisions(tables({ RuleParams: [{ Param_ID: 'p', Status: 'active', Value: 2 }] })).planRevision, base, 'rule param change is detected');

// gate: matching fingerprint passes; changed fails; legacy (unversioned) fingerprint is re-baselined, not stale
const row = (/** @type {string} */ planRev) => ({ Experiment_ID: 'X1', Rev: 1, Status: 'active', Rule_ID: 'CL-03', Evaluate_Until: '2027-02-01T00:00:00Z', Evidence_Revision: 'e', Baseline_Revision: 'b', Plan_Revision: planRev, Change_Json: JSON.stringify({ type: 'duration_calibration', minutes: 3 }) });
const ctx = { nowIso: '2026-12-30T00:00:00Z', evidenceRevision: 'e', baselineRevision: 'b', planRevision: base };
const reasons = (/** @type {string} */ planRev) => E.gateExperiments([row(planRev)], ctx).rejected.map((/** @type {any} */ r) => r.reason);
assert.ok(reasons(base).indexOf('stale_revision') < 0, 'current fingerprint is not stale');
assert.deepStrictEqual(reasons('pr2:other'), ['stale_revision'], 'changed rules are stale');
// F10: a legacy fingerprint is re-baselined ONCE (successor row with the current pr2: value); afterwards matching is strict again
const rb = E.rebaselineSuccessors([row('1a2b3c4d')], ctx);
assert.strictEqual(rb.length, 1, 'one successor for the legacy row');
assert.strictEqual(rb[0].Plan_Revision, base, 'successor carries the current pr2 fingerprint');
assert.strictEqual(rb[0].Rev, 2, 'successor is the next revision');
assert.strictEqual(rb[0].Status, 'active', 'status unchanged');
assert.strictEqual(JSON.parse(rb[0].Change_Json).minutes, 3, 'change payload kept');
assert.deepStrictEqual(E.rebaselineSuccessors([row('1a2b3c4d')].concat(rb), ctx), [], 'idempotent once the successor exists');
assert.deepStrictEqual(E.rebaselineSuccessors([row(base), row('pr2:other')], ctx), [], 'pr2 rows (current or changed) are never re-baselined');
assert.deepStrictEqual(reasons('1a2b3c4d'), ['stale_revision'], 'a legacy fingerprint that was not re-baselined no longer passes the gate silently');
assert.ok(E.gateExperiments([row('1a2b3c4d')].concat(rb), ctx).rejected.every((/** @type {any} */ r) => r.reason !== 'stale_revision'), 'after re-baselining the plan fingerprint is not stale');
assert.strictEqual(E.invalidationSuccessors([row('1a2b3c4d')].concat(rb), ctx).length, 0, 'and not invalidated');
assert.strictEqual(E.invalidationSuccessors([row('pr2:other')], ctx).length, 1, 'changed rules invalidate');
assert.ok(!E.planRevisionMatches('', base) && !E.planRevisionMatches(null, base) && !E.planRevisionMatches('PR2:x', base), 'empty/garbage is stale, not legacy');
assert.ok(E.planRevisionMatches(base, base) && !E.planRevisionMatches('1a2b3c', base) && !E.planRevisionMatches('pr2:z', base), 'legacy hex is not a free pass any more');

console.log('learning_plan_revision_test OK');
