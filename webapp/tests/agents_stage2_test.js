// @ts-check
'use strict';
/**
 * MIG-41 stage 2: planner repair loop (2 repairs, then fallback), AG-03 reviewer + chaining, horizon / deload / weekly pieces, client job API helpers.
 * No Apps Script, no real LLM or proxy (fake gateway or the real LlmCore against a fake fetch). Usage: node tests/agents_stage2_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const AgentsCore = require('../server/agents_core.js');
const ReviewCore = require('../server/review_core.js');
const LlmCore = require('../server/llm_core.js');
const { validatePlan } = require('../rules/validatePlan.js');
const { estimateMinutes } = require('../rules/estimateMinutes.js');
const { deloadSets, checkDeload } = require('../rules/deloadSets.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const params = {
  'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 20, 'indirect.weight': 0.5, 'hard_set.max_rir': 4,
  'cap.week.calves': 8, 'session.group_cap': 11, 'time.cap.weekday': 60, 'time.cap.weekend': 75, 'est.multi.min': 3.75, 'est.iso.min': 2, 'est.superset_round.min': 3.75, 'est.overhead.min': 8,
  'deload.load.pct': 0.2, 'deload.reps.add.min': 3, 'deload.reps.add.max': 5, 'deload.reps.cap': 15, 'plate.step.default': 2.5
};
const CORE = ['Chest', 'Back', 'Side Delts', 'Rear Delts', 'Biceps', 'Triceps', 'Quads', 'Hamstrings', 'Glutes', 'Calves'];
/** @type {Record<number, string>} */
const SPLIT = { 5: 'Pull', 6: 'Push', 0: 'LegsA', 2: 'Upper', 3: 'FullBody' };
const OUTLOOK = ['2026-10-02', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-17', '2026-11-18', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-24', '2026-11-25'].map(Date => ({ Date, Training: 'yes', Gym_ID: 'GYM_elz', Time_Budget_Min: 60 }));
const legacyDays = () => ReviewCore.horizonDays('2026-11-13', 14, OUTLOOK).map(d => ({ date: d.date, type: SPLIT[new Date(d.date + 'T00:00:00Z').getUTCDay()] }));
const exercises = [
  { Exercise_ID: 'EX_bench_press', Name_DE: 'Bankdrücken', Equipment_Type: 'barbell' },
  { Exercise_ID: 'EX_cable_fly', Name_DE: 'Kabelfliegende', Equipment_Type: 'cable' },
  { Exercise_ID: 'EX_lateral_raise_db', Name_DE: 'Seitheben KH', Equipment_Type: 'dumbbell', Family: 'lateral_raise' },
  { Exercise_ID: 'EX_triceps_pushdown', Name_DE: 'Trizepsdrücken', Equipment_Type: 'cable' }
];
const muscles = [
  ['EX_bench_press', 'Chest', 'direct'], ['EX_bench_press', 'Triceps', 'indirect'], ['EX_cable_fly', 'Chest', 'direct'], ['EX_lateral_raise_db', 'Side Delts', 'direct'], ['EX_triceps_pushdown', 'Triceps', 'direct']
].map(([Exercise_ID, Muscle, Role]) => ({ Exercise_ID, Muscle, Role }));
const prefs = [{ Rule_ID: 'PR_001', Priority: 'hard', Scope_Type: 'family', Scope_Value: 'lateral_raise', Rule_Type: 'pairing', Rule_Json: '{"in_superset":"dumbbell_only"}', Text_DE: 'Seitheben im Supersatz nur mit Kurzhanteln', Active: 'TRUE' }];
/** @param {Record<string, any>=} over @returns {any} */
function input(over) {
  return AgentsCore.assembleDailyInput(Object.assign({ date: '2026-11-12', params, prefs, exercises, muscles, gymId: 'GYM_elz', gym: { Equipment_Class: 'full' }, sessionType: 'Push', weekVolume: { Chest: 4 }, coreGroups: CORE, readiness: 'B2', timeBudgetMin: 60 }, over || {}));
}
/** @param {any[]} rows @returns {any} */
// Azure-strict gateway schema: every properties key is required; fill optional ones with null.
const answer = (rows) => ({
  scope: 'daily', schemaV: 1, assumptions: [], changes_vs_horizon: null, proposed_changes: null,
  sessions: [{ date: '2026-11-12', type: 'Push', gym: 'GYM_elz', est_min: 30,
    rows: rows.map((r) => Object.assign({ reps: null, target_rir: null, rest_s: null, superset_with: null, role: null, note: null }, r)) }]
});
const GOOD = answer([{ exercise_id: 'EX_bench_press', sets: 3, reps: '6-8' }, { exercise_id: 'EX_triceps_pushdown', sets: 3, reps: '10-12' }]);
const BAD = answer([{ exercise_id: 'EX_bench_press', sets: 8 }, { exercise_id: 'EX_cable_fly', sets: 8 }]); // 16 chest sets in one session: group_over_session_cap
const rules = { validatePlan, estimateMinutes, deloadSets, checkDeload };

/** Scripted gateway: answers[i] for call i (the last repeats); `fb` answers calls with skipPrimary. @param {any[]} answers @param {any=} fb */
function scripted(answers, fb) {
  /** @type {any[]} */ const calls = [];
  const fn = (/** @type {any} */ req) => {
    calls.push(req);
    const parsed = req.skipPrimary && fb !== undefined ? fb : answers[Math.min(calls.length - 1, answers.length - 1)];
    return parsed === null ? { ok: false, code: 'TIMEOUT' } : { ok: true, parsed, modelUsed: req.skipPrimary ? 'planner-fb' : 'planner', fallbackUsed: !!req.skipPrimary, repairUsed: false, costEur: 0.01 };
  };
  return Object.assign(fn, { calls });
}

// ---------- repair loop ----------

test('repair: a hard failure goes back to AG-02 with the issues; a corrected draft ends passed, no fallback', () => {
  const g = scripted([BAD, GOOD]);
  const r = AgentsCore.runPlanner('daily', input(), { llmCall: g, rules });
  assert.strictEqual(r.ok, true);
  const p = /** @type {any} */ (r).proposal;
  assert.strictEqual(p.validation.passed, true, JSON.stringify(p.validation));
  assert.deepStrictEqual([g.calls.length, p.payload.planner.repairs, p.payload.planner.fallback], [2, 1, false]);
  assert.ok(g.calls.every((/** @type {any} */ c) => !c.skipPrimary), 'no fallback needed');
  const fb = g.calls[1].messages;
  assert.ok(/group_over_session_cap/.test(fb[fb.length - 1].content) && fb[fb.length - 2].role === 'assistant', 'the repair message names the failed rule and carries the previous draft');
});

test('repair: fails twice then fallback: 1 + 2 repairs on the primary, then exactly one call with skipPrimary; a good fallback draft passes', () => {
  const g = scripted([BAD], GOOD);
  const r = AgentsCore.runPlanner('daily', input(), { llmCall: g, rules });
  const p = /** @type {any} */ (r).proposal;
  assert.deepStrictEqual(g.calls.map((/** @type {any} */ c) => !!c.skipPrimary), [false, false, false, true]);
  assert.strictEqual(p.validation.passed, true);
  assert.deepStrictEqual([p.payload.planner.repairs, p.payload.planner.fallback, p.payload.planner.unresolved], [2, true, false]);
  assert.strictEqual(/** @type {any} */ (r).usage.fallbackUsed, true);
  assert.ok(Math.abs(/** @type {any} */ (r).usage.costEur - 0.04) < 1e-9, 'cost is summed over all attempts');
});

test('repair: still failing after the fallback = unresolved PROPOSAL with blocker warnings (pending, not dropped, not fixed, not applied)', () => {
  const g = scripted([BAD]);
  const r = AgentsCore.runPlanner('daily', input(), { llmCall: g, rules });
  assert.strictEqual(r.ok, true);
  const p = /** @type {any} */ (r).proposal;
  assert.strictEqual(g.calls.length, 4, 'never more than 1 + 2 repairs + 1 fallback');
  assert.deepStrictEqual([p.status, p.validation.passed, p.payload.planner.unresolved], ['pending', false, true]);
  assert.ok(p.warnings.some((/** @type {any} */ w) => w.code === 'group_over_session_cap' && w.severity === 'blocker'));
  assert.strictEqual(p.payload.plan.sessions[0].rows[0].sets, 8, 'no silent fix');
  assert.ok(!('draft' in p.payload), 'the plan is stored once (cell limit)');
  assert.ok(/weiterhin ungelöst/.test(p.summary_de));
});

test('repair: no fallback row (NO_ROUTE) or a gateway error after a first draft still yields the flagged proposal; an error before any draft is an error', () => {
  const g = scripted([BAD, BAD, BAD, null]);
  const r = AgentsCore.runPlanner('daily', input(), { llmCall: g, rules });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(/** @type {any} */ (r).proposal.payload.planner.stop, 'TIMEOUT');
  const none = AgentsCore.runPlanner('daily', input(), { llmCall: scripted([null]), rules });
  assert.deepStrictEqual([none.ok, /** @type {any} */ (none).code], [false, 'TIMEOUT']);
});

test('a failed LLM call names the HTTP status and the short provider reason in the job message (not just REJECTED)', () => {
  const rej = AgentsCore.runPlanner('daily', input(), { llmCall: () => ({ ok: false, code: 'REJECTED', status: 400, reason: 'Invalid model name' }), rules });
  assert.strictEqual(/** @type {any} */ (rej).code, 'REJECTED');
  assert.ok(/REJECTED \(HTTP 400: Invalid model name\)/.test(/** @type {any} */ (rej).msg), String(/** @type {any} */ (rej).msg));
  const plain = AgentsCore.runPlanner('daily', input(), { llmCall: () => ({ ok: false, code: 'TIMEOUT' }), rules });
  assert.strictEqual(/** @type {any} */ (plain).msg, 'LLM-Aufruf fehlgeschlagen: TIMEOUT', 'no status, no brackets');
});

test('repair: a crashed validatePlan is not repaired (no pointless LLM loop), it is a blocker warning', () => {
  const g = scripted([GOOD]);
  const r = AgentsCore.runPlanner('daily', input(), { llmCall: g, rules: { validatePlan: () => { throw new Error('boom'); }, estimateMinutes } });
  assert.strictEqual(g.calls.length, 1);
  assert.ok(/** @type {any} */ (r).proposal.warnings.some((/** @type {any} */ w) => w.code === 'validation_error' && w.severity === 'blocker'));
});

test('direct revision: maxRepairs=0 and allowFallback=false bound the run to one sync call with the supplied total budget', () => {
  const g = scripted([BAD, GOOD]);
  const r = AgentsCore.runPlanner('daily', input(), { llmCall: g, rules, maxRepairs: 0, allowFallback: false, sync: true, maxTotalMs: 12000 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(g.calls.length, 1);
  assert.strictEqual(g.calls[0].sync, true);
  assert.strictEqual(g.calls[0].maxTotalMs, 12000);
  assert.strictEqual(g.calls[0].skipPrimary, false);
  assert.strictEqual(/** @type {any} */ (r).proposal.payload.planner.unresolved, true);
});

test('direct revision: the planner receives the same completed-training and outlook context as the coach review', () => {
  const coachContext = { completedTrainings: { total: 1, sessions: [{ date: '2026-12-16' }] }, outlookNextDays: [{ date: '2026-12-20', training: 'no' }] };
  const wire = JSON.stringify(AgentsCore.buildDailyMessages(input({ coachContext })));
  assert.ok(wire.includes('coach_context'));
  assert.ok(wire.includes('completedTrainings'));
  assert.ok(wire.includes('outlookNextDays'));
});

test('gateway: req.skipPrimary starts at the fallback row (real LlmCore); without a fallback row it is NO_ROUTE', () => {
  const row = (/** @type {number} */ o, /** @type {string} */ m) => ({ Task_Key: 'AG-02', Order: o, Alias: m, Model: m, Timeout_s: 50, Max_Tokens: 4000, Temperature: 0.2, Price_In_per_1M: 0.5, Price_Out_per_1M: 1.5, Active: true });
  /** @type {string[]} */ const models = [];
  const body = JSON.stringify({ model: 'x', choices: [{ message: { content: JSON.stringify(GOOD) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  let t = 1000000;
  const deps = { now: () => t, sleep: (/** @type {number} */ ms) => { t += ms; }, random: () => 0.5, fetch: (/** @type {any} */ ...a) => { models.push((/"model":"([^"]+)"/.exec(JSON.stringify(a)) || [])[1]); t += 100; return { status: 200, headers: {}, body }; } };
  const cfg = (/** @type {any[]} */ routing) => ({ baseUrl: 'https://proxy.example/', key: 'k', usdEur: 0.9, routing, budgetEur: 30, spendEur: 0, warnPct: 80 });
  const req = { task: 'AG-02', messages: [{ role: 'user', content: 'x' }], schema: { name: 'daily_plan', schema: AgentsCore.DAILY_SCHEMA }, sync: false, skipPrimary: true };
  const ok = /** @type {any} */ (LlmCore.call(deps, cfg([row(1, 'planner'), row(2, 'planner-fb')]), req).result);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(models, ['planner-fb']);
  const none = /** @type {any} */ (LlmCore.call(deps, cfg([row(1, 'planner')]), req).result);
  assert.deepStrictEqual([none.ok, none.code], [false, 'NO_ROUTE']);
});

// ---------- chaining and reviewer ----------

/** @param {string} id @param {string} type @param {any=} p @returns {any} */
const job = (id, type, p) => ({ Job_ID: id, Op_ID: 'op_' + id, Type: type, Params_Json: JSON.stringify(p || { date: '2026-11-12' }) });
/** @param {any} over @returns {any} */
function env(over) {
  /** @type {any[]} */ const appended = [];
  /** @type {any[]} */ const enq = [];
  return Object.assign({ appended, enq, loadInput: () => input(), llmCall: scripted([GOOD]), rules, findProposalByJob: () => null, appendProposal: (/** @type {any} */ r) => appended.push(r), enqueueJob: (/** @type {string} */ t, /** @type {any} */ p, /** @type {string} */ o) => { enq.push({ t, p, o }); return { ok: true }; }, nowIso: () => '2026-11-11T10:00:00.000Z' }, over || {});
}
const stateOf = (/** @type {any} */ e) => JSON.parse(e.appended[0].Validation_Json).review.state;

test('chain: a clean daily plan is NOT reviewed (cost control); a repaired one, a fallback one or one with validatePlan warnings IS', () => {
  const clean = env({});
  AgentsCore.executeJob(job('J1', 'daily_plan'), clean);
  assert.deepStrictEqual([stateOf(clean), clean.enq.length], ['not_needed', 0]);
  const repaired = env({ llmCall: scripted([BAD, GOOD]) });
  AgentsCore.executeJob(job('J2', 'daily_plan'), repaired);
  assert.deepStrictEqual([stateOf(repaired), repaired.enq.map((/** @type {any} */ e) => [e.t, e.p.proposalId, e.o])], ['queued', [['plan_review', 'PR_J2', 'rev-PR_J2']]]);
  const soft = env({ rules: Object.assign({}, rules, { validatePlan: () => ({ ok: true, issues: [], warnings: [{ code: 'no_vertical_pull', msg: 'x' }] }) }) });
  AgentsCore.executeJob(job('J3', 'daily_plan'), soft);
  assert.strictEqual(stateOf(soft), 'queued');
});

test('chain: a hard failure that stays unresolved never calls the reviewer (04: hard failures go back to AG-02, not to Sonnet); horizon drafts are always reviewed', () => {
  const hard = env({ llmCall: scripted([BAD]) });
  AgentsCore.executeJob(job('J1', 'daily_plan'), hard);
  assert.deepStrictEqual([stateOf(hard), hard.enq.length], ['skipped_hard_fail', 0]);
  assert.strictEqual(ReviewCore.reviewState('horizon', { repairs: 0, fallback: false, unresolved: false }, { warnings: [] }), 'queued');
  assert.strictEqual(ReviewCore.reviewState('horizon', { unresolved: true }, { warnings: [] }), 'skipped_hard_fail');
});

test('chain: a failed review enqueue does not fail the job; the idempotent retry re-enqueues without a second proposal or LLM call', () => {
  const e = env({ llmCall: scripted([BAD, GOOD]), enqueueJob: () => { throw new Error('lock busy'); } });
  const r = AgentsCore.executeJob(job('J1', 'daily_plan'), e);
  assert.strictEqual(r.ok, true);
  const again = env({ findProposalByJob: () => e.appended[0] });
  const r2 = AgentsCore.executeJob(job('J1', 'daily_plan'), again);
  assert.strictEqual(r2.ok, true);
  assert.deepStrictEqual([again.appended.length, again.llmCall.calls.length, again.enq.length], [0, 0, 1]);
});

/** @param {any} planOver validation/payload overrides @returns {any} Proposals row */
function proposalRow(planOver) {
  const payload = Object.assign({ scope: 'daily', plan: GOOD, params: { date: '2026-11-12' }, isRevision: false, ctx: { preferences: [{ id: 'PR_001', text: 'x' }], weekVolume: {} } }, planOver && planOver.payload);
  const validation = Object.assign({ passed: true, issues: [], warnings: [], review: { state: 'queued' } }, planOver && planOver.validation);
  return { Proposal_ID: 'PR_J1', Kind: 'daily_plan', Status: 'pending', Payload_Json: JSON.stringify(payload), Validation_Json: JSON.stringify(validation), Summary_DE: 'Tagesplan 2026-11-12', Job_ID: 'J1' };
}
/** @param {any} verdict @param {any} row @param {any=} over */
function reviewEnv(verdict, row, over) {
  /** @type {any[]} */ const updates = [];
  /** @type {any[]} */ const enq = [];
  /** @type {any[]} */ const calls = [];
  return Object.assign({ updates, enq, calls, getProposal: () => row, updateProposal: (/** @type {string} */ id, /** @type {any} */ patch) => { updates.push({ id, patch }); return true; },
    enqueueJob: (/** @type {string} */ t, /** @type {any} */ p, /** @type {string} */ o) => { enq.push({ t, p, o }); return { ok: true }; },
    llmCall: (/** @type {any} */ req) => { calls.push(req); return { ok: true, parsed: verdict, modelUsed: 'reviewer' }; }, validateSchema: (/** @type {any} */ s, /** @type {any} */ v) => LlmCore.validate(s, v) }, over || {});
}
/** @param {string} verdict @param {any[]=} findings @returns {any} */
function review(verdict, findings) { return { verdict, findings: findings || [], summary_de: 'Kurz.' }; }

test('AG-03: the review lands in Validation_Json.review, the plan and Status stay untouched; task AG-03 with the review schema; findings citing unknown rules are flagged', () => {
  const e = reviewEnv(review('accept', [{ rule: 'PR_001', severity: 'minor', where: 'row2', fix: 'ok' }, { rule: 'P99', severity: 'minor', where: 'row1', fix: 'x' }]), proposalRow(null));
  const r = ReviewCore.executePlanReview(job('R1', 'plan_review', { proposalId: 'PR_J1' }), e);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(e.calls[0].task, 'AG-03');
  assert.strictEqual(e.updates.length, 1);
  const v = JSON.parse(e.updates[0].patch.Validation_Json);
  assert.deepStrictEqual([v.review.state, v.review.verdict, v.review.offered], ['done', 'accept', true]);
  assert.deepStrictEqual(v.review.findings.map((/** @type {any} */ f) => !!f.rule_unverified), [false, true]);
  assert.ok(!('Payload_Json' in e.updates[0].patch) && !('Status' in e.updates[0].patch), 'only validation + summary change');
  assert.ok(/Prüfung: ohne Einwand/.test(e.updates[0].patch.Summary_DE));
});

test('AG-03: a verdict never overrides code: accept on a failed validatePlan becomes revise (flagged)', () => {
  const row = proposalRow({ validation: { passed: false, issues: [{ code: 'group_over_week_cap' }], warnings: [{ code: 'group_over_week_cap', severity: 'blocker' }] } });
  const e = reviewEnv(review('accept'), row);
  ReviewCore.executePlanReview(job('R1', 'plan_review', { proposalId: 'PR_J1' }), e);
  const v = JSON.parse(e.updates[0].patch.Validation_Json);
  assert.deepStrictEqual([v.review.verdict, v.review.downgraded], ['revise', true]);
});

test('AG-03: revise enqueues exactly one re-plan with the findings (idempotent opId); a revision is not revised again; reject marks the draft as not offered', () => {
  const e = reviewEnv(review('revise', [{ rule: 'P2', severity: 'major', where: 'row1', fix: 'weniger Brust' }]), proposalRow(null));
  ReviewCore.executePlanReview(job('R1', 'plan_review', { proposalId: 'PR_J1' }), e);
  assert.deepStrictEqual(e.enq.map((/** @type {any} */ x) => [x.t, x.o, x.p.revisionOf, x.p.date, x.p.findings[0].rule]), [['daily_plan', 'rev2-PR_J1', 'PR_J1', '2026-11-12', 'P2']]);
  const again = reviewEnv(review('revise'), proposalRow({ payload: { isRevision: true } }));
  ReviewCore.executePlanReview(job('R2', 'plan_review', { proposalId: 'PR_J1' }), again);
  assert.strictEqual(again.enq.length, 0);
  const rej = reviewEnv(review('reject'), proposalRow(null));
  ReviewCore.executePlanReview(job('R3', 'plan_review', { proposalId: 'PR_J1' }), rej);
  assert.strictEqual(JSON.parse(rej.updates[0].patch.Validation_Json).review.offered, false);
  assert.ok(/Plan konnte nicht geprüft werden/.test(rej.updates[0].patch.Summary_DE));
});

test('AG-03: done review is idempotent (no LLM call), missing proposal and schema-invalid answers are permanent failures, a decided proposal is not rewritten', () => {
  const done = reviewEnv(review('accept'), proposalRow({ validation: { review: { state: 'done' } } }));
  assert.strictEqual(ReviewCore.executePlanReview(job('R1', 'plan_review', { proposalId: 'PR_J1' }), done).ok, true);
  assert.strictEqual(done.calls.length, 0);
  const miss = reviewEnv(review('accept'), null);
  const m = ReviewCore.executePlanReview(job('R2', 'plan_review', { proposalId: 'nope' }), miss);
  assert.ok(!m.ok && m.permanent);
  const bad = reviewEnv({ verdict: 'maybe', findings: [], summary_de: '' }, proposalRow(null));
  const b = ReviewCore.executePlanReview(job('R3', 'plan_review', { proposalId: 'PR_J1' }), bad);
  assert.ok(!b.ok && b.permanent && /SCHEMA_FAIL/.test(b.error));
  const decided = reviewEnv(review('accept'), Object.assign(proposalRow(null), { Status: 'accepted' }));
  ReviewCore.executePlanReview(job('R4', 'plan_review', { proposalId: 'PR_J1' }), decided);
  assert.strictEqual(decided.updates.length, 0);
});

test('AG-03: the review prompt carries the validate result as data, allowlists rule ids and forbids editing', () => {
  const m = ReviewCore.buildReviewMessages(ReviewCore.parseProposal(proposalRow(null)).payload, { passed: true, issues: [], warnings: [{ code: 'no_vertical_pull' }] });
  assert.ok(/NICHT aendern/.test(m[0].content) && /allowed_rules/.test(m[0].content));
  const d = JSON.parse(m[1].content.slice(m[1].content.indexOf('{')));
  assert.ok(d.allowed_rules.includes('PR_001') && d.allowed_rules.includes('no_vertical_pull'));
});

test('LLM draft allows exercises performed or reserved on other days of the week', () => {
  const inp = input({ date: '2026-11-12', weekExerciseDates: { EX_bench_press: ['2026-11-07', '2026-11-12'] }, frozenWeek: { days: [{ date: '2026-11-10', exercises: [{ exerciseId: 'EX_bench_press' }] }] } });
  const draft = { sessions: [{ date: '2026-11-12', weekday: 'Thu', exercises: [{ exerciseId: 'EX_bench_press', sets: 2 }] }] };
  const result = AgentsCore.validateDraft(inp, draft, { validatePlan: () => ({ issues: [], warnings: [] }) }, undefined);
  assert.strictEqual(result.passed, true);
  assert.ok(!result.issues.some((/** @type {any} */ i) => i.code === 'exercise_repeated_in_week'));
  const next = input({ date: '2026-11-13', weekExerciseDates: { EX_bench_press: ['2026-11-12'] } });
  draft.sessions[0].date = '2026-11-13'; draft.sessions[0].weekday = 'Fri';
  assert.strictEqual(AgentsCore.validateDraft(next, draft, { validatePlan: () => ({ issues: [], warnings: [] }) }, undefined).passed, true);
});

test('chain: under_time warning queues plan review when time.util.min_ratio is configured', () => {
  const underParams = Object.assign({}, params, { 'time.util.min_ratio': 0.85 });
  const e = env({ loadInput: () => input({ params: underParams }) });
  AgentsCore.executeJob(job('J_UNDER', 'daily_plan'), e);
  const val = JSON.parse(e.appended[0].Validation_Json);
  assert.ok(val.warnings.some((/** @type {any} */ w) => w.code === 'under_time'), JSON.stringify(val.warnings));
  assert.strictEqual(val.review.state, 'queued');
});

test('assembleHorizonInput ignores legacy template rows', () => {
  const days = legacyDays();
  const inp = AgentsCore.assembleHorizonInput({ date: '2026-11-12', params, prefs, exercises, muscles, coreGroups: CORE, weekVolume: {}, templates: [{ Pos: 1, Exercise_ID: 'EX_old', Session_Type: 'Push' }], days });
  assert.strictEqual(inp.rowsByType, undefined);
  assert.deepStrictEqual(inp.days, days);
});

// ---------- horizon, deload, weekly ----------

test('horizon: a week-by-week violation reaches the inbox as a blocker (kind horizon, pending); later weeks are checked as full weeks', () => {
  const days = legacyDays();
  assert.deepStrictEqual(days.slice(0, 3).map((d) => d.type), ['Pull', 'Push', 'LegsA']);
  const inp = AgentsCore.assembleHorizonInput({ date: '2026-11-12', params, prefs, exercises, muscles, coreGroups: CORE, weekVolume: {}, templates: [], days });
  const draft = { scope: 'horizon', schemaV: 1, assumptions: null, changes_vs_horizon: null, proposed_changes: null, sessions: [{ date: '2026-11-14', type: 'Push', gym: null, est_min: null, rows: [{ exercise_id: 'EX_bench_press', sets: 8, reps: null, target_rir: null, rest_s: null, superset_with: null, role: null, note: null }, { exercise_id: 'EX_cable_fly', sets: 8, reps: null, target_rir: null, rest_s: null, superset_with: null, role: null, note: null }] }] };
  const r = AgentsCore.runPlanner('horizon', inp, { llmCall: scripted([draft]), rules });
  const p = /** @type {any} */ (r).proposal;
  assert.strictEqual(p.kind, 'horizon');
  assert.strictEqual(p.status, 'pending');
  assert.ok(p.warnings.some((/** @type {any} */ w) => w.code === 'group_over_session_cap' && /Woche ab 13.11.2026/.test(w.text_de)), JSON.stringify(p.warnings.map((/** @type {any} */ w) => w.text_de)));
  assert.ok(p.warnings.some((/** @type {any} */ w) => w.code === 'week_below_corridor'), 'a full later week has a lower bound');
  assert.deepStrictEqual(p.payload.scope, 'horizon');
  assert.deepStrictEqual(LlmCore.validate(AgentsCore.HORIZON_SCHEMA, draft), []);
});

test('deload: deterministic proposal, sets unchanged, weight -20 % at the plate step, reps +3 (cap 15), no LLM call; missing load is a hint, not a guess', () => {
  const d = ReviewCore.buildDeloadProposal({
    days: [{ date: '2026-11-14', type: 'Push' }], rowsByType: { Push: [{ exercise_id: 'EX_bench_press', sets: 3, reps: '6-8' }, { exercise_id: 'EX_triceps_pushdown', sets: 3 }, { exercise_id: 'EX_cable_fly', sets: 2 }] },
    lastLoads: { EX_bench_press: { weight: 100, reps: 6 }, EX_triceps_pushdown: { weight: 40, reps: 13 } }, exerciseMap: AgentsCore.buildExerciseMap(exercises, muscles), params
  }, rules);
  const rows = d.payload.sessions[0].rows;
  assert.deepStrictEqual(rows.map((/** @type {any} */ r) => [r.sets, r.weight, r.reps]), [[3, 80, 9], [3, 32.5, 15], [2, null, null]]);
  assert.deepStrictEqual([d.kind, d.status, d.validation.passed], ['deload', 'pending', true]);
  assert.ok(d.warnings.some((/** @type {any} */ w) => w.code === 'deload_load_missing' && w.severity === 'hint'));
  const e = env({ loadDeloadInput: () => ({ days: [{ date: '2026-11-14', type: 'Push' }], rowsByType: { Push: [{ exercise_id: 'EX_bench_press', sets: 3 }] }, lastLoads: { EX_bench_press: { weight: 100, reps: 6 } }, exerciseMap: AgentsCore.buildExerciseMap(exercises, muscles), params, gate: { mode: 'ok' } }) });
  const r = AgentsCore.executeJob(job('D1', 'horizon_update', { date: '2026-11-12', deload: true }), e);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual([e.llmCall.calls.length, e.appended[0].Kind, e.enq.length], [0, 'deload', 0]);
  const gated = env({ loadDeloadInput: () => ({ days: [], rowsByType: {}, lastLoads: {}, exerciseMap: {}, params, gate: { mode: 'red_flag' } }) });
  const g = AgentsCore.executeJob(job('D2', 'horizon_update', { date: '2026-11-12', deload: true }), gated);
  assert.ok(!g.ok && g.permanent && /GATE_BLOCKED/.test(g.error));
});

test('weekly review: the pure pieces work (deload signals, untraceable numbers, prompt, schema)', () => {
  assert.deepStrictEqual(ReviewCore.deloadSignals({ readiness: ['A1', 'C2', 'B3', 'C3', 'A1'], anchors: { 'bench@elz': [100, 97.5, 95], 'row@elz': [80, 82.5, 80] } }), { readiness_low: true, anchor_drops: ['bench@elz'], sleep_drop: false }); // D185: no sleepWeeks -> false
  const tables = { volume: { Back: 13.5 }, nutrition: { gain: 0.28 } };
  const rep = { week_start: '2026-10-30', week_end: '2026-11-05', highlights_de: ['Back 13,5 Sätze, im Korridor'], recommendations: [{ type: 'nutrition', target: 'kcal', rationale: 'Zunahme 0,28 kg, aber 99 g Protein', needs_user_decision: false }], nutrition_note: null, horizon_request: null };
  assert.deepStrictEqual(ReviewCore.untraceableNumbers(rep, tables), ['99']);
  assert.deepStrictEqual(LlmCore.validate(ReviewCore.WEEKLY_SCHEMA, rep), []);
  const m = ReviewCore.buildWeeklyMessages(tables, {});
  assert.ok(/Kein Deload ohne das Wort des Nutzers/.test(m[0].content));
});

// ---------- client job API helpers ----------

test('client API: allow-listed types and params only; FL-08 afterDate -> next split day; jobView hides params and payload', () => {
  assert.strictEqual(ReviewCore.nextTrainingDay('2026-11-12', OUTLOOK), '2026-11-13'); // Thu -> Fri
  assert.strictEqual(ReviewCore.nextTrainingDay('2026-11-15', OUTLOOK), '2026-11-17'); // Sun -> Tue
  assert.strictEqual(ReviewCore.nextTrainingDay('2026-11-16', OUTLOOK), '2026-11-17'); // Mon -> Tue (Mo is a rest day)
  assert.strictEqual(ReviewCore.nextTrainingDay('2026-11-18', OUTLOOK), '2026-11-20'); // Wed -> Fri
  assert.strictEqual(ReviewCore.sanitizeEnqueue('daily_plan', { afterDate: '2026-11-18' }).ok, false, 'afterDate without split (sheet missing) fails closed');
  const ok = ReviewCore.sanitizeEnqueue('daily_plan', { afterDate: '2026-11-18', gymId: 'GYM_elz', evil: 'x', findings: [1] }, OUTLOOK);
  assert.deepStrictEqual(ok, { ok: true, type: 'daily_plan', params: { date: '2026-11-20', gymId: 'GYM_elz' } });
  assert.deepStrictEqual(ReviewCore.sanitizeEnqueue('plan_review', { proposalId: 'PR_J1' }), { ok: true, type: 'plan_review', params: { proposalId: 'PR_J1' } }, 'D165: manual plan review of a stored proposal');
  assert.strictEqual(ReviewCore.sanitizeEnqueue('plan_review', { date: '2026-11-12' }).ok, false, 'plan_review needs a proposalId, not a date');
  assert.deepStrictEqual(/** @type {any} */ (ReviewCore.sanitizeEnqueue('daily_plan', { date: '2026-11-12', revisionOf: 'PR_J1', instruction: ' weniger Volumen für Beine' })).params.findings, [{ rule: 'Nutzer-Anweisung', fix: 'weniger Volumen für Beine' }], 'D164: prompt adjust becomes one revision finding');
  assert.strictEqual(ReviewCore.sanitizeEnqueue('daily_plan', { date: '2026-11-12', instruction: 'x' }).ok, false, 'D164: an instruction without revisionOf is refused');
  assert.strictEqual(/** @type {any} */ (ReviewCore.sanitizeEnqueue('daily_plan', { date: '2026-11-12', revisionOf: 'PR_J1', instruction: 'a\nb' })).params.findings[0].fix, 'a b', 'D164: line breaks are flattened');
  assert.strictEqual(ReviewCore.sanitizeEnqueue('daily_plan', { date: 'morgen' }).ok, false);
  assert.strictEqual(ReviewCore.sanitizeEnqueue('daily_plan', {}).ok, false);
  assert.strictEqual(ReviewCore.sanitizeEnqueue('weekly_review', {}).ok, true);
  // D155: manual research trigger — allowed from the client, no date required
  assert.deepStrictEqual(ReviewCore.sanitizeEnqueue('research_run', {}), { ok: true, type: 'research_run', params: {} });
  assert.strictEqual(ReviewCore.sanitizeEnqueue('research_run', { date: '2026-11-27' }).ok, true, 'optional date accepted');
  assert.strictEqual(/** @type {any} */ (ReviewCore.sanitizeEnqueue('horizon_update', { date: '2026-11-12', deload: true })).params.deload, true);
  const v = ReviewCore.jobView({ Job_ID: 'J1', Type: 'daily_plan', Status: 'done', Attempts: 1, Error: '', Params_Json: '{"secret":1}' }, proposalRow({ validation: { review: { state: 'done', verdict: 'accept' } } }));
  assert.ok(!JSON.stringify(v).includes('secret') && !/Payload/.test(JSON.stringify(v)));
  assert.deepStrictEqual([v.proposal.id, v.proposal.review], ['PR_J1', 'done:accept']);
  // PR-73 review: the raw job Error code never reaches the client view — it is mapped to the reviewed German sentence
  const vf = ReviewCore.jobView({ Job_ID: 'J2', Type: 'research_run', Status: 'failed', Attempts: 8, Max_Attempts: 8, Error: 'TIME_BUDGET: technische Details', Params_Json: '{}' }, null);
  assert.ok(!/TIME_BUDGET/.test(JSON.stringify(vf)), 'raw code not in the view');
  assert.ok(/Zeitbudget des Laufs überschritten/.test(vf.error), 'German reason in the view: ' + vf.error);
  assert.ok(/endgültig fehlgeschlagen/.test(vf.error), 'exhausted transient job is marked terminal: ' + vf.error);
  assert.strictEqual(vf.maxAttempts, 8, 'maxAttempts exposed for the client attempt display');
  const vq = ReviewCore.jobView({ Job_ID: 'J3', Type: 'research_run', Status: 'queued', Attempts: 2, Max_Attempts: 8, Error: '', Params_Json: '{}' }, null);
  assert.strictEqual(vq.error, '', 'no error -> empty string, no mapping');
  assert.strictEqual(vq.maxAttempts, 8);
});

test('Api_jobs.gs: client functions api_enqueueJob / api_getJob exist and use the guard envelope; FL-08 uses an idempotent opId', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8');
  assert.ok(/function api_enqueueJob\(/.test(src) && /function api_getJob\(/.test(src));
  assert.ok(/Api_guardCall_\(function/.test(src.slice(src.indexOf('function api_enqueueJob'))), 'op-contract envelope via Api_guardCall_()');
  assert.ok(!/api_enqueueJob|api_getJob/.test(fs.readFileSync(path.join(__dirname, '../server/api_core.js'), 'utf8')), 'api_core OP_TYPES untouched: jobs are not offline-queue ops');
  const members = [...src.matchAll(/(ReviewCore|AgentsCore|JobsCore)[.]([A-Za-z_]+)[(]/g)];
  const mods = { ReviewCore, AgentsCore, JobsCore: require('../server/jobs_core.js') };
  members.forEach((m) => assert.strictEqual(typeof /** @type {any} */ (mods)[m[1]][m[2]], 'function', m[0]));
});

// ---------- review round findings (F2, F3, F5, F6, F7, F8) ----------

const { lastLoad } = require('../rules/lastLoad.js');

test('F2: an append that finds the proposal already written (race after the start lookup) is a no-op: one row per job, no second review', () => {
  const e = env({ llmCall: scripted([BAD, GOOD]), appendProposal: () => ({ appended: false }) });
  const r = /** @type {any} */ (AgentsCore.executeJob(job('J1', 'daily_plan'), e));
  assert.deepStrictEqual([r.ok, r.resultRef, e.enq.length], [true, 'PR_J1', 0]);
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8');
  const fn = src.slice(src.indexOf('function ApiJobs_appendProposalOnce_'), src.indexOf('function ApiJobs_enqueue_'));
  assert.ok(fn.indexOf('ApiJobs_withLock_') >= 0 && fn.indexOf('ApiJobs_getProposal_') > fn.indexOf('ApiJobs_withLock_') && fn.indexOf('ApiJobs_appendRow_') > fn.indexOf('ApiJobs_getProposal_'), 'lookup and append in ONE locked step');
});

test('F2: runPlanner has a total time budget: with a fake clock the repair loop stops, the draft stays a pending proposal with a blocker warning', () => {
  let clock = 0;
  const g = scripted([BAD]);
  const slow = Object.assign((/** @type {any} */ req) => { clock += 130000; return g(req); }, { calls: g.calls });
  const r = /** @type {any} */ (AgentsCore.runPlanner('daily', input(), { llmCall: slow, rules, now: () => clock, budgetMs: 240000 }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(g.calls.length, 2, 'no third/fourth paid call after the budget');
  assert.deepStrictEqual([r.proposal.payload.planner.stop, r.proposal.payload.planner.unresolved, r.proposal.status], ['TIME_BUDGET', true, 'pending']);
  assert.ok(r.proposal.warnings.some((/** @type {any} */ w) => w.code === 'planner_time_budget' && w.severity === 'blocker'));
});


test('F2b: per-job deadline: every call is capped to the time left, no call starts with < 30 s left, the planner ends as a flagged proposal', () => {
  const t0 = Date.parse('2026-11-11T10:00:00.000Z');
  let clock = t0 + 20000; // 20 s of loading already used
  const seen = /** @type {number[]} */ ([]);
  const g = scripted([BAD]);
  const slow = Object.assign((/** @type {any} */ req) => { seen.push(req.maxTotalMs); clock += req.maxTotalMs; return g(req); }, { calls: g.calls });
  const j = Object.assign(job('D1', 'daily_plan'), { Started_At: new Date(t0).toISOString() });
  const r = /** @type {any} */ (AgentsCore.executeJob(j, env({ llmCall: slow, nowMs: () => clock })));
  assert.strictEqual(r.ok, true);
  assert.ok(seen.length >= 2 && seen.every((m) => m <= 90000), 'attempts capped at 90 s: ' + seen);
  assert.ok(clock - t0 <= AgentsCore.JOB_DEADLINE_MS, 'last call ends before the deadline: ' + (clock - t0));
  assert.ok(clock - t0 > AgentsCore.JOB_DEADLINE_MS - 60000);
});

test('F2c: deadlineCall refuses a paid call with < 30 s left and never raises a caller cap', () => {
  let clock = 1000000;
  const calls = /** @type {any[]} */ ([]);
  const w = AgentsCore.deadlineCall((/** @type {any} */ q) => { calls.push(q); return { ok: true }; }, { Started_At: new Date(clock).toISOString() }, () => clock);
  w({ maxTotalMs: 120000 });
  assert.strictEqual(calls[0].maxTotalMs, 120000);
  clock += 250000; // 20 s left
  const r = /** @type {any} */ (w({ maxTotalMs: 90000 }));
  assert.deepStrictEqual([r.ok, r.code, calls.length], [false, 'TIME_BUDGET', 1]);
  clock -= 30000; // 50 s left -> cap 35 s
  w({ maxTotalMs: 90000 });
  assert.strictEqual(calls[1].maxTotalMs, 35000);
  w({});
  assert.strictEqual(calls[2].maxTotalMs, 35000, 'a missing cap becomes the remaining time');
});

test('F8: the gate fails CLOSED: unknown/missing mode blocks before any LLM call; none/ok/pain_mode pass; parseGate maps missing/garbled state to unknown', () => {
  [{ mode: 'unknown' }, { mode: 'red_flag' }, { mode: 'msk_warning' }, { mode: '' }, {}, undefined].forEach((gate) => {
    const g = scripted([GOOD]);
    const inp = Object.assign(input(), { gate });
    const r = /** @type {any} */ (AgentsCore.runPlanner('daily', inp, { llmCall: g, rules }));
    assert.deepStrictEqual([r.ok, r.code, g.calls.length], [false, 'GATE_BLOCKED', 0], JSON.stringify(gate));
  });
  ['none', 'ok', 'pain_mode'].forEach((mode) => assert.strictEqual(/** @type {any} */ (AgentsCore.runPlanner('daily', Object.assign(input(), { gate: { mode } }), { llmCall: scripted([GOOD]), rules })).ok, true, mode));
  assert.deepStrictEqual([undefined, '', '{', '{"since":"x"}', 'red_flag', '{"mode":"none"}'].map((v) => AgentsCore.parseGate(v).mode), ['unknown', 'unknown', '{', 'unknown', 'red_flag', 'none']);
  const dl = env({ loadDeloadInput: () => ({ days: [], rowsByType: {}, lastLoads: {}, exerciseMap: {}, params, gate: undefined }) });
  const d = /** @type {any} */ (AgentsCore.executeJob(job('D1', 'horizon_update', { date: '2026-11-12', deload: true }), dl));
  assert.ok(!d.ok && /GATE_BLOCKED/.test(d.error));
  assert.ok(/AgentsCore\.parseGate\(/.test(fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8')), 'the loader uses parseGate');
});

test('F3: deload loader: a cable row logged at another gym is NO anchor (missing load + hint), free weights are; undeterminable equipment stays missing; plate step passes through', () => {
  const emap = AgentsCore.buildExerciseMap([
    { Exercise_ID: 'EX_cable_fly', Equipment_Type: 'cable', Gym_Bound: 'TRUE', Plate_Step_Kg: '2.5' },
    { Exercise_ID: 'EX_bench_press', Equipment_Type: 'barbell', Gym_Bound: 'FALSE', Plate_Step_Kg: '10' },
    { Exercise_ID: 'EX_mystery', Equipment_Type: '' }
  ], []);
  const sets = ['EX_cable_fly', 'EX_bench_press', 'EX_mystery'].map((id, i) => ({ Set_ID: 's' + i, Date: '2026-11-08', Gym: 'GYM_other', Exercise_ID: id, Set_No: 1, Weight_Kg: id === 'EX_bench_press' ? 83 : 50, Reps: 8 }));
  const rowsByType = { Push: [{ exercise_id: 'EX_cable_fly' }, { exercise_id: 'EX_bench_press' }, { exercise_id: 'EX_mystery' }] };
  const here = ReviewCore.pickLastLoads(rowsByType, emap, sets, 'GYM_elz', lastLoad);
  assert.deepStrictEqual(here, { EX_bench_press: { weight: 83, reps: 8, plateStep: 10 } });
  const there = ReviewCore.pickLastLoads(rowsByType, emap, sets, 'GYM_other', lastLoad);
  assert.deepStrictEqual(Object.keys(there).sort(), ['EX_bench_press', 'EX_cable_fly'], 'same gym: the cable load counts; unknown equipment never');
  assert.strictEqual(there.EX_cable_fly.plateStep, 2.5);
  const d = ReviewCore.buildDeloadProposal({ days: [{ date: '2026-11-14', type: 'Push' }], rowsByType, lastLoads: here, exerciseMap: emap, params }, rules);
  const rows = d.payload.sessions[0].rows;
  assert.strictEqual(rows[1].weight, 70, '83 * 0.8 = 66.4 -> nearest step 10');
  assert.deepStrictEqual([rows[0].load_missing, rows[2].load_missing], [true, true]);
  assert.ok(d.warnings.some((/** @type {any} */ w) => w.code === 'deload_load_missing'));
});

test('F5: a revise whose re-plan enqueue failed is re-enqueued on the retry (idempotent opId) without a second paid review call', () => {
  const row = proposalRow(null);
  const e = reviewEnv(review('revise', [{ rule: 'P2', severity: 'major', where: 'row1', fix: 'x' }]), row, { enqueueJob: () => { throw new Error('lock busy'); } });
  const r = /** @type {any} */ (ReviewCore.executePlanReview(job('R1', 'plan_review', { proposalId: 'PR_J1' }), e));
  assert.deepStrictEqual([r.ok, r.permanent, e.calls.length, e.updates.length], [false, false, 1, 1], 'transient failure, verdict stored');
  const stored = Object.assign({}, row, { Validation_Json: e.updates[0].patch.Validation_Json });
  const retry = reviewEnv(review('accept'), stored);
  const r2 = /** @type {any} */ (ReviewCore.executePlanReview(job('R1', 'plan_review', { proposalId: 'PR_J1' }), retry));
  assert.deepStrictEqual([r2.ok, retry.calls.length, retry.enq.map((/** @type {any} */ x) => x.o)], [true, 0, ['rev2-PR_J1']]);
});

test('F5: updateProposal failing after the paid call is retried in place (one LLM call); persistent failure is transient and documented as unavoidable', () => {
  let n = 0;
  const e = reviewEnv(review('accept'), proposalRow(null), { updateProposal: () => { if (n++ < 1) throw new Error('lock busy'); return true; } });
  const r = /** @type {any} */ (ReviewCore.executePlanReview(job('R1', 'plan_review', { proposalId: 'PR_J1' }), e));
  assert.deepStrictEqual([r.ok, e.calls.length, n], [true, 1, 2]);
  const dead = reviewEnv(review('accept'), proposalRow(null), { updateProposal: () => { throw new Error('down'); } });
  const d = /** @type {any} */ (ReviewCore.executePlanReview(job('R2', 'plan_review', { proposalId: 'PR_J1' }), dead));
  assert.deepStrictEqual([d.ok, d.permanent], [false, false]);
});

test('F6: an over-limit proposal (big horizon) is a PERMANENT German failure, never retried; the plan is stored once', () => {
  const days = legacyDays();
  const inp = AgentsCore.assembleHorizonInput({ date: '2026-11-12', params, prefs, exercises, muscles, coreGroups: CORE, weekVolume: {}, templates: [], days });
  const rowsOf = () => Array.from({ length: 10 }, () => ({ exercise_id: 'EX_bench_press', sets: 3, reps: '6-8' }));
  const big = { scope: 'horizon', schemaV: 1, assumptions: null, changes_vs_horizon: null, proposed_changes: null, sessions: days.slice(0, 10).map((d) => ({ date: d.date, type: d.type, gym: null, est_min: null, rows: rowsOf().map((r) => Object.assign({ reps: null, target_rir: null, rest_s: null, superset_with: null, role: null, note: null }, r)) })) };
  const e = env({ loadInput: () => inp, llmCall: scripted([big]), cellMax: 3000 });
  const r = /** @type {any} */ (AgentsCore.executeJob(job('H1', 'horizon_update', { date: '2026-11-12' }), e));
  assert.ok(!r.ok && r.permanent, JSON.stringify(r));
  assert.ok(/zu groß/.test(r.error) && /PAYLOAD_TOO_LARGE/.test(r.error), r.error);
  assert.strictEqual(e.appended.length, 0);
  const small = env({});
  AgentsCore.executeJob(job('J9', 'daily_plan'), small);
  assert.ok(!('draft' in JSON.parse(small.appended[0].Payload_Json)));
});

test('F7: FL-08 re-request after a permanent failure gets a fresh opId; a running/done job stays idempotent', () => {
  const f = (/** @type {string} */ id, /** @type {string} */ s) => ({ Op_ID: 'OP_' + id, Status: s });
  assert.strictEqual(ReviewCore.resolveOpId([], 'fl08-S1'), 'fl08-S1');
  assert.strictEqual(ReviewCore.resolveOpId([f('fl08-S1', 'done')], 'fl08-S1'), 'fl08-S1');
  assert.strictEqual(ReviewCore.resolveOpId([f('fl08-S1', 'failed')], 'fl08-S1'), 'fl08-S1-r2');
  assert.strictEqual(ReviewCore.resolveOpId([f('fl08-S1', 'failed'), f('fl08-S1-r2', 'failed')], 'fl08-S1'), 'fl08-S1-r3');
  assert.strictEqual(ReviewCore.resolveOpId([f('fl08-S1', 'failed'), f('fl08-S1-r2', 'queued')], 'fl08-S1'), 'fl08-S1-r2');
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8');
  assert.ok(/ReviewCore\.resolveOpId\(/.test(src.slice(src.indexOf('function ApiJobs_enqueue_'), src.indexOf('function ApiJobs_findProposalByJob_'))), 'resolved inside the enqueue lock');
});


// ---------- weekly review persists as Kind=report (user decision 11.11.2026) ----------

const WREP = { week_start: '2026-10-30', week_end: '2026-11-05', highlights_de: ['Back 13,5 Sätze, im Korridor'], recommendations: [{ type: 'nutrition', target: 'kcal', rationale: 'Zunahme 0,28 kg', needs_user_decision: false }], nutrition_note: null, horizon_request: null };
/** @param {any=} over @returns {any} */
const weeklyIn = (over) => Object.assign({ weekStart: '2026-10-30', weekEnd: '2026-11-05', tables: { volume: { Back: 13.5 }, nutrition: { gain: 0.28 } }, ctx: {}, signals: { readiness_low: false, anchor_drops: [] }, missing: [], gate: { mode: 'ok' } }, over || {});

test('weekly review: the job writes ONE read-only Proposals row Kind=report (AG-04, German, nothing to apply, no review chain); untraceable numbers stay as blocker warnings', () => {
  const e = env({ loadWeeklyInput: () => weeklyIn(), llmCall: scripted([WREP]) });
  const r = /** @type {any} */ (AgentsCore.executeJob(job('W1', 'weekly_review', { weekStart: '2026-10-30' }), e));
  assert.deepStrictEqual([r.ok, r.resultRef, e.appended.length, e.enq.length, e.llmCall.calls[0].task], [true, 'PR_W1', 1, 0, 'AG-04']);
  const row = e.appended[0];
  const pl = JSON.parse(row.Payload_Json), va = JSON.parse(row.Validation_Json);
  assert.deepStrictEqual([row.Kind, row.Status, pl.scope, pl.readOnly, va.passed, va.review.state], ['report', 'pending', 'report', true, true, 'not_needed']);
  assert.ok(/Wochenreview/.test(row.Summary_DE) && pl.report.highlights_de.length === 1);
  const bad = env({ loadWeeklyInput: () => weeklyIn(), llmCall: scripted([Object.assign({}, WREP, { highlights_de: ['Protein 99 g'] })]) });
  AgentsCore.executeJob(job('W2', 'weekly_review', {}), bad);
  const bv = JSON.parse(bad.appended[0].Validation_Json);
  assert.ok(bv.passed === false && bv.warnings.some((/** @type {any} */ w) => w.code === 'number_untraceable' && w.severity === 'blocker'), 'kept, but flagged');
});

test('weekly review: gate closed = no LLM call; invalid answer = permanent SCHEMA_FAIL; gateway error = transient; loader error = transient', () => {
  const g = env({ loadWeeklyInput: () => weeklyIn({ gate: { mode: 'red_flag' } }) });
  const a = /** @type {any} */ (AgentsCore.executeJob(job('W1', 'weekly_review', {}), g));
  assert.ok(!a.ok && a.permanent && /GATE_BLOCKED/.test(a.error) && g.llmCall.calls.length === 0);
  const s = /** @type {any} */ (AgentsCore.executeJob(job('W2', 'weekly_review', {}), env({ loadWeeklyInput: () => weeklyIn(), llmCall: scripted([{ nope: 1 }]) })));
  assert.ok(!s.ok && s.permanent && /SCHEMA_FAIL/.test(s.error));
  const t = /** @type {any} */ (AgentsCore.executeJob(job('W3', 'weekly_review', {}), env({ loadWeeklyInput: () => weeklyIn(), llmCall: scripted([null]) })));
  assert.ok(!t.ok && !t.permanent);
  const l = /** @type {any} */ (AgentsCore.executeJob(job('W4', 'weekly_review', {}), env({ loadWeeklyInput: () => { throw new Error('x'); } })));
  assert.ok(!l.ok && !l.permanent);
});

test('weekly tables: e1RM per anchor/gym/week (warm-ups ignored), body rows (one per day, last row per Date wins), readiness signals; absent sources are listed, not invented', () => {
  const { e1rm } = require('../rules/e1rm.js');
  const mk = (/** @type {string} */ id, /** @type {string} */ date, /** @type {string} */ gym, /** @type {number} */ w, /** @type {string} */ role) => ({ Set_ID: id, Date: date, Gym: gym, Exercise_ID: 'EX_bench_press', Weight_Kg: w, Reps: 5, RIR: 1, Role: role, Status: 'done' });
  const sets = [mk('a', '2026-10-17', 'GYM_elz', 100, 'work'), mk('b', '2026-10-17', 'GYM_elz', 150, 'warmup'), mk('c', '2026-10-24', 'GYM_elz', 102.5, 'work'), mk('d', '2026-11-01', 'GYM_elz', 100, 'work'), mk('e', '2026-11-01', 'GYM_other', 80, 'work')];
  const exs = [{ Exercise_ID: 'EX_bench_press', Is_Anchor: 'TRUE', Has_E1rm: 'TRUE' }, { Exercise_ID: 'EX_cable_fly', Is_Anchor: 'FALSE' }];
  const body = [{ ID: 'b1', Date: '2026-10-23', Weight: '82.0', Kcal: '2900', Protein: '170' }, { ID: 'b2', Date: '2026-10-29', Weight: '82.4', Waist: '84', Kcal: '2950', Protein: '172' }, { ID: 'b3', Date: '2026-10-30', Weight: '82.6', Kcal: '3000' }, { ID: 'b4', Date: '2026-10-30', Weight: '83.0', Kcal: '3100' }]; // re-save of the same day: only the LAST row per Date counts
  const readiness = [{ Date: '2026-10-30', Code: 'C3' }, { Date: '2026-10-31', Code: 'B3' }, { Date: '2026-11-01', Code: 'C2' }, { Date: '2026-11-02', Code: 'A1' }];
  const w = ReviewCore.buildWeeklyTables({ weekStart: '2026-10-30', sets, exercises: exs, body, readiness, e1rmFn: e1rm, params: { 'e1rm.max_reps_rir': 12 }, volume: { Back: 13.5 } });
  assert.deepStrictEqual(w.tables.e1rm['EX_bench_press@GYM_elz'], [{ week: '2026-10-16', e1rm: 120 }, { week: '2026-10-23', e1rm: 123 }, { week: '2026-10-30', e1rm: 120 }]);
  assert.deepStrictEqual(Object.keys(w.tables.e1rm).sort(), ['EX_bench_press@GYM_elz', 'EX_bench_press@GYM_other'], 'per gym; non-anchors absent');
  assert.deepStrictEqual(w.tables.body.map((/** @type {any} */ b) => [b.week, b.weight_mean_kg, b.waist_cm]), [['2026-10-23', 82.2, 84], ['2026-10-30', 83, null]], 'duplicate Date: last row wins, no averaging (83, not 82.8)');
  assert.strictEqual(w.tables.body[1].kcal_avg, 3100, 'kcal of the last row, not the mean');
  assert.strictEqual(w.tables.volume.Back, 13.5);
  assert.deepStrictEqual(w.signals, { readiness_low: true, anchor_drops: [], sleep_drop: false }); // sleep_drop needs Sleep_Min, which the reduced tab no longer stores
  const none = ReviewCore.buildWeeklyTables({ weekStart: '2026-10-30', sets: [], exercises: [], body: [], readiness: [], e1rmFn: e1rm, params: {}, volume: {} });
  assert.deepStrictEqual(none.missing.slice().sort(), ['BodyMetrics rows', 'Is_Anchor exercises', 'Readiness rows']);
});

test("D185 weekly tables: sleep_drop fires with the Sleep column (last week >= deload.sleep_drop_min below the previous weeks mean); protein_g_per_kg in the body table", () => {
  const { e1rm } = require('../rules/e1rm.js');
  const body = [
    { ID: 's1', Date: '2026-10-09', Weight: '82', Sleep: '480', Protein: '130' },
    { ID: 's2', Date: '2026-10-16', Weight: '82', Sleep: '470', Protein: '135' },
    { ID: 's3', Date: '2026-10-23', Weight: '82', Sleep: '475', Protein: '140' },
    { ID: 's4', Date: '2026-10-30', Weight: '82', Sleep: '420', Protein: '180' }
  ];
  const exs = [{ Exercise_ID: 'EX_bench_press', Is_Anchor: 'TRUE' }];
  const w = ReviewCore.buildWeeklyTables({ weekStart: '2026-10-30', sets: [], exercises: exs, body, readiness: [{ Date: '2026-10-30', Code: 'A1' }], e1rmFn: e1rm, params: { 'deload.sleep_drop_min': 30 }, volume: {} });
  assert.strictEqual(w.signals.sleep_drop, true, 'prev mean 475, last 420 -> drop 55 >= 30');
  assert.strictEqual(w.tables.body[3].sleep_min_avg, 420);
  assert.strictEqual(w.tables.body[3].protein_g_per_kg, Math.round(180 / 82 * 100) / 100);
  const ok = ReviewCore.buildWeeklyTables({ weekStart: '2026-10-30', sets: [], exercises: exs, body: body.map((b) => Object.assign({}, b, b.ID === 's4' ? { Sleep: '460' } : {})), readiness: [{ Date: '2026-10-30', Code: 'A1' }], e1rmFn: e1rm, params: { 'deload.sleep_drop_min': 30 }, volume: {} });
  assert.strictEqual(ok.signals.sleep_drop, false, 'drop 15 < 30');
  const legacy = ReviewCore.buildWeeklyTables({ weekStart: '2026-10-30', sets: [], exercises: exs, body, readiness: [{ Date: '2026-10-30', Code: 'A1' }], e1rmFn: e1rm, params: {}, volume: {} });
  assert.strictEqual(legacy.signals.sleep_drop, true, 'default threshold 30 when the param is absent (legacy sheets)');
});

test('Kind=report is mirrored: tabs.json enum, 02-data-model and 05 list it', () => {
  const tabs = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8'));
  const kind = tabs.tabs.find((/** @type {any} */ t) => t.tab === 'Proposals').columns.find((/** @type {any} */ c) => c.name === 'Kind');
  assert.ok(kind.enum.includes('report'));
  ['02-data-model.md', '05-api-requirements.md'].forEach((f) => assert.ok(/Kind` enum.*\|report\b|daily_plan \| horizon.*\| report/.test(fs.readFileSync(path.join(__dirname, '../../docs/webapp', f), 'utf8')), f));
});

/** Loads one function from a .gs file into a vm context with stubbed Apps Script globals. @param {string} file @param {Record<string, any>} globals */
function loadGs(file, globals) {
  const vm = require('vm');
  const ctx = vm.createContext(Object.assign({ Date, String, RegExp, Array }, globals));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', file), 'utf8'), ctx, { filename: file });
  return ctx;
}

test('job context includes saved reservations and active history, not warmups or superseded sets', () => {
  /** @type {Record<string,any>} */ const sheets = {
    Sets: { rows: [
      { Set_ID: 'old', Date: '2026-11-13', Exercise_ID: 'EX_old', Status: 'done' },
      { Set_ID: 'new', Supersedes_ID: 'old', Date: '2026-11-13', Exercise_Typed: 'Rudern', Status: 'done' },
      { Set_ID: 'warm', Date: '2026-11-14', Exercise_ID: 'EX_warm', Role: 'warmup' },
      { Set_ID: 'skip', Date: '2026-11-14', Exercise_ID: 'EX_skip', Status: 'skipped' },
      { Set_ID: 'prev', Date: '2026-11-12', Exercise_ID: 'EX_prev' }
    ] },
    ExerciseAlias: { rows: [{ Alias_Norm: 'rudern', Exercise_ID: 'EX_row' }] },
    WeekPlan: { rows: [{ Week_Start: '2026-11-13', Plan_Json: JSON.stringify({ planWeek: { ok: true, days: [{ date: '2026-11-14', gymId: 'GYM_A', minutes: 45, exercises: [{ exerciseId: 'EX_plan', sets: 2 }] }] } }) }] }
  };
  Object.values(sheets).forEach(sh => { sh.getLastRow = () => sh.rows.length + 1; });
  const Rules = { weekOf: require('../rules/volumeWeek.js').weekOf, isoDateCell: (/** @type {any} */ d) => String(d) };
  const ctx = /** @type {any} */ (loadGs('Api_jobs.gs', { Rules }));
  ctx.ApiJobs_readTable_ = (/** @type {any} */ sh) => sh;
  const ss = { getSheetByName: (/** @type {string} */ name) => /** @type {any} */ (sheets)[name] || null };
  const result = ctx.ApiJobs_planningContext_(ss, '2026-11-13', '2026-11-19', () => '');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(result.weekExerciseDates)), { EX_row: ['2026-11-13'] });
  assert.strictEqual(result.frozenWeek.days[0].exercises[0].exerciseId, 'EX_plan');
});

test('FL-08 adapter: one fl08-<id> daily_plan job per finished session, date from batch ops or the Sessions row, NO retryFailed, stale dates skipped, never throws', () => {
  /** @type {any[]} */ const calls = [], logs = [];
  let reads = 0;
  const rows = [['SES_A', '2026-11-13'], ['SES_B', new Date('2026-11-14T00:00:00Z')], ['SES_C', 'garbage'], ['SES_OLD', '2026-10-01']];
  const ctx = /** @type {any} */ (loadGs('Api_jobs.gs', {
    Api_ss_: () => ({ getSpreadsheetTimeZone: () => 'UTC' }), Api_sheet_: () => ({}), Api_readTail_: () => { reads++; return { header: ['Session_ID', 'Date'], rows }; },
    ApiConfig_read_: () => { reads++; return {}; }, ApiConfig_str_: (/** @type {any} */ m, /** @type {string} */ k) => (m && m[k] !== undefined ? String(m[k]).trim() : ''), Api_isTrue_: (/** @type {any} */ v) => v === true || String(v).toUpperCase() === 'TRUE', // P3-1: ApiJobs_configValues_ reads through the ONE parser; FL-08 runs with defaults off
    ApiJobs_outlookRows_: () => OUTLOOK,
    Utilities: { formatDate: (/** @type {Date} */ d) => d.toISOString().slice(0, 10) }, ReviewCore, Api_log_: (/** @type {any[]} */ ...a) => logs.push(a),
  }));
  ctx.ApiJobs_outlookRows_ = () => OUTLOOK;
  ctx.ApiJobs_enqueueMany_ = (/** @type {any[]} */ requests) => {
    requests.forEach((/** @type {any} */ request) => calls.push([request.type, request.params, request.opId, request.retryFailed]));
    return { results: requests.map((/** @type {any} */ request) => ({ ok: true, jobId: request.opId, created: true, status: 'queued' })) };
  };
  ctx.ApiJobs_todayIso_ = () => '2026-11-12';
  ctx.ApiJobs_afterFinish_(['SES_A', 'SES_B', 'SES_C', 'SES_OLD', 'SES_MISSING']);
  assert.deepStrictEqual(calls.map((c) => [c[0], c[2], c[3]]), [['daily_plan', 'fl08-SES_A', false], ['daily_plan', 'fl08-SES_B', false]], 'retryFailed is false: a failed job is never re-created by a replayed finish');
  assert.strictEqual(calls[0][1].date, ReviewCore.nextTrainingDay('2026-11-13', OUTLOOK));
  assert.strictEqual(logs.length, 3, 'garbage date, stale date and unknown session are logged, not thrown');
  calls.length = 0; reads = 0;
  ctx.ApiJobs_afterFinish_(['SES_X'], { SES_X: '2026-11-13' });
  assert.strictEqual(reads, 1, 'date known from the batch: no Sessions read — only the single post_review_enabled Config read (E-7)');
  assert.strictEqual(calls.length, 1);
  assert.doesNotThrow(() => { ctx.Api_readTail_ = () => { throw new Error('boom'); }; ctx.ApiJobs_afterFinish_(['SES_A']); });
  assert.doesNotThrow(() => ctx.ApiJobs_afterFinish_([]));
});

test('FL-08: missing future outlook skips only the plan job, not post-review', () => {
  /** @type {any[]} */ const calls = [];
  const ctx = /** @type {any} */ (loadGs('Api_jobs.gs', { Api_ss_: () => ({}), ReviewCore, Api_log_: () => {}, Api_isTrue_: (/** @type {any} */ v) => v === true }));
  ctx.ApiJobs_todayIso_ = () => '2026-11-12';
  ctx.ApiJobs_configValues_ = () => ({ post_review_enabled: true, learning_mode: 'off' });
  ctx.ApiJobs_outlookRows_ = () => [];
  ctx.ApiJobs_enqueueMany_ = (/** @type {any[]} */ requests) => { calls.push(...requests); return { results: requests.map(() => ({ ok: true })) }; };
  ctx.ApiJobs_afterFinish_(['SES_X'], { SES_X: '2026-11-13' });
  assert.deepStrictEqual(calls.map(c => c.type), ['post_review']);
});

test('FL-08 key: one shared validator for the hook and api_enqueueJob', () => {
  assert.strictEqual(ReviewCore.fl08Key('SES_1'), 'fl08-SES_1');
  assert.strictEqual(ReviewCore.fl08Key('x'.repeat(51)), '');
  assert.strictEqual(ReviewCore.fl08Key('bad id'), '');
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8');
  assert.strictEqual((src.match(/'fl08-'/g) || []).length, 0, 'the key is built only in ReviewCore.fl08Key');
});

test('FL-08 wiring: api_batchWrite passes finishedSessionIds + batch session dates to afterFinish AFTER the try/finally that releases the lock', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api.gs'), 'utf8');
  const fn = src.slice(src.indexOf('function api_batchWrite'), src.indexOf('// ---------- Api_guardCall_'));
  assert.ok(fn.indexOf('ApiCore.finishedSessionIds(') > 0 && fn.indexOf('ApiCore.sessionStartDates(') > 0);
  assert.ok(/\} finally \{[\s\S]*?\n {4}\}\n {4}ApiJobs_afterFinish_\(finished, /.test(fn.replace(/\r\n/g, '\n')), 'the call sits after the closing brace of the finally block (enqueue takes the script lock itself)');
});

// ---------- MIG-43: client proposal inbox (server view) ----------

test('inboxView: pending proposals only, newest first; review state/verdict/findings passed through; reject = not offered; no payload/params leak', () => {
  const rev = { state: 'done', verdict: 'reject', findings: [{ rule: 'P3', severity: 'blocker', where: 'Bankdrücken', fix: 'Satzzahl senken' }], summary_de: 'Unbrauchbar.', downgraded: false, offered: false, model: 'x' };
  const a = Object.assign(proposalRow({ validation: { review: rev } }), { Proposal_ID: 'PR_A' });
  const b = Object.assign(proposalRow({}), { Proposal_ID: 'PR_B', Status: 'accepted' });
  const c = Object.assign(proposalRow({ validation: { review: { state: 'done', verdict: 'accept', findings: [], summary_de: 'ok' } } }), { Proposal_ID: 'PR_C' });
  const v = ReviewCore.inboxView([a, b, c], []);
  assert.deepStrictEqual(v.items.map((i) => i.id), ['PR_C', 'PR_A']);
  const ia = /** @type {any} */ (v.items[1]);
  assert.deepStrictEqual([ia.review.state, ia.review.verdict, ia.review.offered, ia.acceptable, ia.readOnly], ['done', 'reject', false, false, false]);
  assert.strictEqual(ia.review.findings[0].fix, 'Satzzahl senken');
  assert.strictEqual(/** @type {any} */ (v.items[0]).acceptable, true);
  assert.ok(!/Payload|Params_Json|"params"|"plan"/.test(JSON.stringify(v)), 'payload/params stay on the server');
});

test('inboxView (PR-73 review): a research report proposal reaches the client with report.highlights (payload.report.highlights_de), not null', () => {
  const ResearchCore = require('../server/research_core.js');
  const rep = ResearchCore.buildReport('RES-2026-12-14-x', [{ q: 'Q_a', c: 'no_change', f: 2, s: 1 }], 2, 0,
    [{ q: 'Q_b', reason: 'Zeitbudget des Laufs überschritten – endgültig fehlgeschlagen, keine automatische Fortsetzung mehr.' }],
    { failed: 1, winStart: '2026-10-01', winEnd: '2026-12-14' });
  const row = Object.assign(proposalRow({ payload: rep.payload, validation: { passed: rep.complete, issues: [], warnings: rep.warnings } }), { Proposal_ID: 'PR_R1', Kind: 'report', Status: 'pending', Summary_DE: rep.summary_de });
  const v = ReviewCore.inboxView([row], []);
  const it = /** @type {any} */ (v.items[0]);
  assert.strictEqual(it.readOnly, true, 'report is read-only');
  assert.ok(it.report, 'report view is not null for a research report');
  assert.strictEqual(it.report.weekStart, '2026-10-01'); // inbox view keys are camelCase
  assert.ok(it.report.highlights.some((/** @type {string} */ l) => /Q_b: nicht abgeschlossen/.test(l)), 'fail line reaches the client inbox: ' + JSON.stringify(it.report.highlights));
  assert.ok(it.report.highlights.some((/** @type {string} */ l) => /Q_a:/.test(l)), 'question line reaches the client inbox');
  assert.ok(it.warnings.some((/** @type {any} */ w) => w.code === 'run_incomplete' && /endgültig fehlgeschlagen/.test(w.text)), 'terminal-failure warning reaches the client');
});

test('inboxView (FN-13): pending AND deferred rows, rev + decide[] from the injected decisionsFor; reject never offers accept; no decisionsFor = none', () => {
  const rejRev = { state: 'done', verdict: 'reject', findings: [], summary_de: 'x', offered: false };
  const a = Object.assign(proposalRow({ validation: { review: rejRev } }), { Proposal_ID: 'PR_A', Rev: '3' });
  const b = Object.assign(proposalRow({}), { Proposal_ID: 'PR_B', Status: 'deferred', Rev: '2' });
  const c = Object.assign(proposalRow({}), { Proposal_ID: 'PR_C', Status: 'declined' });
  const v = ReviewCore.inboxView([a, b, c], [], () => ['accept', 'defer', 'decline']);
  assert.deepStrictEqual(v.items.map((i) => i.id), ['PR_B', 'PR_A']);
  const [ib, ia] = /** @type {any[]} */ (v.items);
  assert.deepStrictEqual([ib.rev, ib.deferred, ib.decide], [2, true, ['accept', 'defer', 'decline']]);
  assert.deepStrictEqual([ia.rev, ia.deferred, ia.decide], [3, false, ['defer', 'decline']]);
  assert.ok(/** @type {any[]} */ (ReviewCore.inboxView([a, b], []).items).every((i) => Array.isArray(i.decide) && i.decide.length === 0));
});

test('D164: inboxView adds German content lines + planDate for a planner-shaped daily_plan (payload.plan.sessions, D159), reports stay without content', () => {
  const row = Object.assign(proposalRow({}), { Proposal_ID: 'PR_D' });
  const v = ReviewCore.inboxView([row], []);
  const it = /** @type {any} */ (v.items[0]);
  assert.ok(it.content.length >= 2, 'one line per session row + estMin');
  assert.ok(it.content.some((/** @type {string} */ l) => l.includes('EX_bench_press')) && it.content.some((/** @type {string} */ l) => l.includes('Wdh.')), 'rows in German copy');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(it.planDate), 'planDate for the D164 adjust button');
  const rep = { Proposal_ID: 'PR_R', Kind: 'report', Status: 'pending', Payload_Json: JSON.stringify({ schemaV: 1, scope: 'report', report: { week_start: '2026-11-06' } }), Validation_Json: '{"passed":true}', Summary_DE: 'Wochenreview' };
  assert.deepStrictEqual(/** @type {any} */ (ReviewCore.inboxView([rep], []).items[0]).content, [], 'report: no content lines');
  assert.ok(!/Payload|Params_Json|"plan"/.test(JSON.stringify(v)), 'still no payload leak');
});

test('inboxView (FN-13): new kinds without a review key are offered accept; empty Rev = 0', () => {
  const row = { Proposal_ID: 'PR_P', Kind: 'preference', Status: 'pending', Rev: '', Payload_Json: '{}', Validation_Json: '{"passed":true}', Summary_DE: 'x' };
  const it = /** @type {any} */ (ReviewCore.inboxView([row], [], () => ['accept', 'defer', 'decline']).items[0]);
  assert.deepStrictEqual([it.rev, it.decide], [0, ['accept', 'defer', 'decline']]);
});

test('inboxView: revise shows the re-plan job (Job_ID rev2-<id>) state; a revision itself has none; queued review has no verdict', () => {
  const rev = { state: 'done', verdict: 'revise', findings: [], summary_de: 'Nachbessern', offered: true };
  const r = Object.assign(proposalRow({ validation: { review: rev } }), { Proposal_ID: 'PR_R' });
  const at = (/** @type {any[]} */ jobs) => /** @type {any} */ (ReviewCore.inboxView([r], jobs).items[0]).replan;
  assert.strictEqual(at([]), 'none');
  assert.strictEqual(at([{ Job_ID: 'JOB_rev2-PR_R', Status: 'running' }]), 'running');
  assert.strictEqual(at([{ Job_ID: 'JOB_rev2-PR_R', Status: 'done' }]), 'done');
  assert.strictEqual(at([{ Job_ID: 'JOB_rev2-PR_R', Status: 'failed' }, { Job_ID: 'JOB_rev2-PR_R-r2', Status: 'queued' }]), 'queued', 'retry key -r2 wins');
  const rv = Object.assign(proposalRow({ payload: { isRevision: true }, validation: { review: rev } }), { Proposal_ID: 'PR_V' });
  assert.strictEqual(/** @type {any} */ (ReviewCore.inboxView([rv], [{ Job_ID: 'JOB_rev2-PR_V', Status: 'done' }]).items[0]).replan, '');
  const q = Object.assign(proposalRow({}), { Proposal_ID: 'PR_Q' });
  assert.deepStrictEqual([/** @type {any} */ (ReviewCore.inboxView([q], []).items[0]).review.state, /** @type {any} */ (ReviewCore.inboxView([q], []).items[0]).replan], ['queued', '']);
});

test('inboxView: Kind report is read-only (never acceptable), carries the German report fields, drops the code tables; broken JSON does not throw', () => {
  const report = { week_start: '2026-11-06', week_end: '2026-11-12', highlights_de: ['Rücken im Korridor'], recommendations: [{ type: 'deload_ask', target: 'Gesamt', rationale: 'Readiness C an 3 Tagen', needs_user_decision: true }], nutrition_note: { gain_kg_per_week: 0.2, within_target: true }, horizon_request: null };
  const row = { Proposal_ID: 'PR_W', Kind: 'report', Status: 'pending', Payload_Json: JSON.stringify({ scope: 'report', readOnly: true, report, tables: { big: [1, 2, 3] }, missing: ['BodyMetrics rows'] }), Validation_Json: JSON.stringify({ passed: true, warnings: [{ code: 'number_untraceable', severity: 'blocker', text_de: 'Zahl nicht belegt' }], review: { state: 'not_needed' } }), Summary_DE: 'Wochenreview' };
  const bad = { Proposal_ID: 'PR_X', Kind: 'daily_plan', Status: 'pending', Payload_Json: '{oops', Validation_Json: 'nope', Summary_DE: 's' };
  const v = ReviewCore.inboxView([row, bad], []);
  const w = /** @type {any} */ (v.items.find((i) => i.id === 'PR_W'));
  assert.deepStrictEqual([w.kind, w.readOnly, w.acceptable], ['report', true, false]);
  assert.deepStrictEqual([w.report.weekStart, w.report.highlights, w.report.missing], ['2026-11-06', ['Rücken im Korridor'], ['Körperdaten']]);
  assert.strictEqual(w.report.recommendations[0].needsUser, true); assert.strictEqual(w.report.nutrition.within, true);
  assert.strictEqual(w.warnings[0].text, 'Zahl nicht belegt'); assert.ok(!JSON.stringify(w).includes('"big"'));
  assert.strictEqual(v.items.length, 2);
});

test('Api_jobs.gs: api_listProposals exists, guard envelope, read-only (no write helper), uses ReviewCore.inboxView', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_jobs.gs'), 'utf8');
  const fn = src.slice(src.indexOf('function api_listProposals'), src.indexOf('function api_processJobs'));
  assert.ok(fn.length > 40 && /Api_guardCall_\(function/.test(fn) && /ReviewCore\.inboxView\(/.test(fn) && /ProposalCore\.decisionsFor/.test(fn));
  assert.ok(!/Api_append_|ApiJobs_appendRow_|ApiJobs_writeRow_|setValues|ApiJobs_withLock_/.test(fn), 'read endpoint never writes');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('agents_stage2_test: all passed');
