// @ts-check
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PlanReviewCore = require('../server/plan_review_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const planResult = {
  ok: true, source: 'weekplan', estMin: 55, warnings: [], weekAfter: { Chest: 12 }, validation: { issues: [], warnings: [] },
  plan: { date: '2026-12-18', sessionType: 'Push', gymId: 'GYM_a', timeBudgetMin: 60, exercises: [
    { kind: 'single', exerciseId: 'EX_bench', name: 'Bench Press', repRange: { min: 6, max: 8 }, targetRir: { min: 1, max: 2 }, sets: [{ role: 'work', reps: 8 }] }
  ] }
};

/** @param {any=} over @returns {any} */
function raw(over) {
  return Object.assign({
    date: '2026-12-18', readiness: 'b2', gate: { blocked: false, noProgression: false }, planResult,
    sessions: [
      { Session_ID: 'S_old', Date: '2026-12-16', Status: 'finished', Session_Type: 'Push', Gym_ID: 'GYM_a', Session_Min: 52, Session_RPE: 7 },
      { Session_ID: 'S_open', Date: '2026-12-17', Status: 'open', Session_Type: 'Pull' },
      { Session_ID: 'S_future', Date: '2026-12-19', Status: 'finished', Session_Type: 'Pull' }
    ],
    sets: [
      { Set_ID: 'SET_done', Session_ID: 'S_old', Exercise_ID: 'EX_bench', Exercise_Typed: 'Bench Press', Status: 'done', Reps: 8, Weight_Kg: 60, RIR: 2 },
      { Set_ID: 'SET_skip', Session_ID: 'S_old', Exercise_ID: 'EX_bench', Status: 'skipped', Reps: 8, Weight_Kg: 60 },
      { Set_ID: 'SET_old', Session_ID: 'S_old', Exercise_ID: 'EX_bench', Status: 'done', Reps: 5, Weight_Kg: 70 },
      { Set_ID: 'SET_new', Session_ID: 'S_old', Exercise_ID: 'EX_bench', Status: 'done', Reps: 6, Weight_Kg: 65, Supersedes_ID: 'SET_old' },
      { Set_ID: 'SET_deleted', Session_ID: 'S_old', Exercise_ID: 'EX_bench', Status: 'skipped', Supersedes_ID: 'SET_old' },
      { Set_ID: 'SET_warmup', Session_ID: 'S_old', Exercise_ID: 'EX_bench', Status: 'done', Role: 'warmup', Reps: 12, Weight_Kg: 20 }
    ],
    readinessRows: [
      { Readiness_ID: 'R_old', Date: '2026-12-16', Session_ID: 'S_old', Code: 'A1' },
      { Readiness_ID: 'R_new', Date: '2026-12-16', Session_ID: 'S_old', Code: 'C3', Supersedes_ID: 'R_old' }
    ],
    outlookRows: [
      { Date: '2026-12-19', Training: 'no', Note: 'Reisetag' },
      { Date: '2026-12-20', Training: 'yes', Gym_ID: 'GYM_b', Time_Budget_Min: 45, Session_Type_Override: 'Pull', Note: 'Nur 45 Minuten' }
    ],
    split: { 5: 'Pull', 6: 'Push', 0: 'LegsA' }, preferences: [{ Rule_ID: 'PR_1', Priority: 'hard', Text_DE: 'Anker zuerst', Active: 'TRUE' }]
  }, over || {});
}

test('context: completed history excludes open/future/skipped/superseded rows and carries the latest readiness', () => {
  const c = PlanReviewCore.buildContext(raw());
  assert.strictEqual(c.readinessToday.code, 'B2');
  assert.strictEqual(c.readinessToday.sleep, 'B');
  assert.strictEqual(c.readinessToday.energy, 2);
  assert.strictEqual(c.completedTrainings.total, 1);
  assert.strictEqual(c.completedTrainings.sessions.length, 1);
  const s = c.completedTrainings.sessions[0];
  assert.strictEqual(s.readiness, 'C3');
  assert.strictEqual(s.skippedSets, 1, 'a deleted superseding skip is hidden, not counted as a normal skip');
  assert.strictEqual(s.warmupSets, 1, 'warm-up is context, not working-set volume');
  assert.strictEqual(s.exercises.length, 1);
  assert.strictEqual(s.exercises[0].sets, 2);
  assert.deepStrictEqual(s.exercises[0].reps, [8, 6]);
  assert.deepStrictEqual(s.exercises[0].weightKg, [60, 65]);
  assert.ok(!JSON.stringify(c.completedTrainings).includes('S_open'));
  assert.ok(!JSON.stringify(c.completedTrainings).includes('S_future'));
});

test('context: outlook includes the next calendar days, no-training days, overrides and notes', () => {
  const c = PlanReviewCore.buildContext(raw());
  assert.strictEqual(c.outlookNextDays.length, 10);
  assert.strictEqual(c.outlookNextDays[0].date, '2026-12-18');
  assert.strictEqual(c.outlookNextDays[1].training, 'no');
  assert.strictEqual(c.outlookNextDays[1].sessionType, '');
  assert.strictEqual(c.outlookNextDays[1].note, 'Reisetag');
  assert.strictEqual(c.outlookNextDays[2].sessionType, 'Pull');
  assert.strictEqual(c.outlookNextDays[2].gymId, 'GYM_b');
  assert.strictEqual(c.outlookNextDays[2].minutes, 45);
});

test('D209 prompt: the frozen week plan is a frozen_week section only when one exists, targets rounded and capped', () => {
  const none = JSON.stringify(PlanReviewCore.buildMessages(PlanReviewCore.buildContext(raw())));
  assert.ok(!none.includes('"frozen_week"'), 'no frozen plan, no section');
  const frozenWeek = { weekStart: '2026-11-06', rev: 2, reason: 'outlook_changed', days: [{ date: '2026-11-08', type: 'LegsA', targets: { Quads: 5.04, Calves: 2 } }] };
  const c = PlanReviewCore.buildContext({ ...raw(), frozenWeek });
  assert.deepStrictEqual(c.frozenWeek, { weekStart: '2026-11-06', rev: 2, reason: 'outlook_changed', days: [{ date: '2026-11-08', sessionType: 'LegsA', targets: { Quads: 5, Calves: 2 } }] });
  const wire = JSON.stringify(PlanReviewCore.buildMessages(c));
  assert.ok(wire.includes('frozen_week') && wire.includes('eingefrorene Wochenplan'));
  assert.strictEqual(PlanReviewCore.frozenWeekOf({ frozenWeek: { days: 'x' } }), null);
});

test('prompt: history, today readiness and outlook are data in the AG-03 request', () => {
  const c = PlanReviewCore.buildContext(raw());
  const messages = PlanReviewCore.buildMessages(c);
  const wire = JSON.stringify(messages);
  assert.ok(wire.includes('completed_trainings'));
  assert.ok(wire.includes('readiness_today'));
  assert.ok(wire.includes('outlook_next_days'));
  assert.ok(wire.includes('Gesammkontext') || wire.includes('Gesamtkontext'));
  assert.ok(wire.includes('Nur kommentieren') || wire.includes('nur kommentieren'));
  assert.ok(wire.includes('erfahrenen Coach'));
  assert.ok(wire.includes('absegnen'));
});

test('review: one schema-checked sync AG-03 call and successful-result dedup', () => {
  const c = PlanReviewCore.buildContext(raw());
  /** @type {any[]} */ const calls = [];
  /** @type {any} */ let stored = null;
  /** @type {string} */ let storedId = '';
  const deps = {
    llmCall: (/** @type {any} */ req) => { calls.push(req); return { ok: true, parsed: { verdict: 'accept', findings: [], summary_de: 'Passt zum Kontext' }, modelUsed: 'reviewer' }; },
    getCached: () => stored,
    putCached: (/** @type {string} */ id, /** @type {any} */ value) => { storedId = id; stored = value; }
  };
  const first = PlanReviewCore.review(c, deps);
  assert.strictEqual(first.state, 'done');
  assert.strictEqual(first.verdict, 'accept');
  assert.strictEqual(first.coachApproval, 'approved');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].task, 'AG-03');
  assert.strictEqual(calls[0].sync, true);
  assert.strictEqual(calls[0].maxTotalMs, 25000, 'issue #141: 6 s was shorter than a real AG-03 answer (10 s)');
  assert.strictEqual(calls[0].promptVersion, PlanReviewCore.PROMPT_VERSION);
  assert.strictEqual(calls[0].schema.name, 'plan_review');
  assert.strictEqual(storedId, PlanReviewCore.opIdFor(c));
  const second = PlanReviewCore.review(c, deps);
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(calls.length, 1, 'cached review must not spend a second call');
});

test('review: a legacy cached verdict without the coach assessment is not reused', () => {
  const c = PlanReviewCore.buildContext(raw());
  let calls = 0;
  const out = PlanReviewCore.review(c, {
    getCached: () => ({ state: 'done', verdict: 'accept', summary_de: 'alt' }),
    llmCall: () => { calls++; return { ok: true, parsed: { verdict: 'revise', findings: [], summary_de: 'Coach prüft nach' }, modelUsed: 'reviewer' }; }
  });
  assert.strictEqual(calls, 1);
  assert.strictEqual(out.coachApproval, 'revision_needed');
});

test('review: budget/error is an explicit unchecked fallback and is not cached', () => {
  const c = PlanReviewCore.buildContext(raw());
  /** @type {any} */ let cached = false;
  const out = PlanReviewCore.review(c, { llmCall: () => ({ ok: false, code: 'BUDGET' }), putCached: () => { cached = true; } });
  assert.strictEqual(out.state, 'unavailable');
  assert.strictEqual(out.code, 'BUDGET');
  assert.ok(out.summary_de.includes('nicht KI-geprüft'));
  assert.strictEqual(cached, false);
});

test('review: no readiness, safety block and hard validation failure never call the LLM', () => {
  let calls = 0;
  const deps = { llmCall: () => { calls++; return { ok: true, parsed: {} }; } };
  assert.strictEqual(PlanReviewCore.review(PlanReviewCore.buildContext(raw({ readiness: '' })), deps).state, 'not_requested');
  assert.strictEqual(PlanReviewCore.review(PlanReviewCore.buildContext(raw({ gate: { blocked: true } })), deps).state, 'skipped');
  assert.strictEqual(PlanReviewCore.review(PlanReviewCore.buildContext(raw({ gate: { branch: 'red_flag' } })), deps).reason, 'safety_gate');
  assert.strictEqual(PlanReviewCore.review(PlanReviewCore.buildContext(raw({ readiness: 'B2!' })), deps).reason, 'safety_gate');
  const hard = raw({ planResult: Object.assign({}, planResult, { ok: false }) });
  assert.strictEqual(PlanReviewCore.review(PlanReviewCore.buildContext(hard), deps).reason, 'hard_fail');
  assert.strictEqual(calls, 0);
});

test('review: code validation wins over an LLM accept and unknown rule ids are flagged', () => {
  const c = PlanReviewCore.buildContext(raw());
  c.validation.passed = false;
  const downgraded = PlanReviewCore.check(c, { verdict: 'accept', findings: [], summary_de: 'x' });
  assert.strictEqual(downgraded.verdict, 'revise');
  assert.strictEqual(downgraded.downgraded, true);
  c.validation.passed = true;
  const flagged = PlanReviewCore.check(c, { verdict: 'revise', findings: [{ rule: 'NOT_A_RULE', severity: 'major', where: 'plan', fix: 'x' }], summary_de: 'x' });
  assert.strictEqual(flagged.findings[0].rule_unverified, true);
});

test('opId: identical context is stable and a readiness/plan change changes the key', () => {
  const c = PlanReviewCore.buildContext(raw());
  assert.strictEqual(PlanReviewCore.opIdFor(c), PlanReviewCore.opIdFor(PlanReviewCore.buildContext(raw())));
  assert.notStrictEqual(PlanReviewCore.opIdFor(c), PlanReviewCore.opIdFor(PlanReviewCore.buildContext(raw({ readiness: 'C3' }))));
  assert.ok(/^OP_pc-[A-Za-z0-9-]+$/.test(PlanReviewCore.opIdFor(c)));
});

test('adapter: Api_plan.gs invokes the review only for a readiness-bearing plan', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_plan.gs'), 'utf8');
  assert.ok(src.includes('if (p.readiness && res.plan)'));
  assert.ok(src.includes('PlanReviewCore.review(context'));
  assert.ok(src.includes('ApiLlm_call_(req)'));
});

/** @param {any=} over @returns {any} */
function quiet(over) {
  return Object.assign({ readiness: 'B2', gate: { blocked: false, branch: 'ok' }, weekDay: { date: '2026-12-26', type: 'Push' },
    plannedGymId: 'GYM_a', gymId: 'GYM_a', plannedBudgetMin: 60, budgetMin: 60, plannedType: 'Push', sessionType: 'Push', valid: true }, over || {});
}
test('reviewNeed (D205): week plan stands and readiness shows no deviation -> no review', () => {
  const r = PlanReviewCore.reviewNeed(quiet());
  assert.strictEqual(r.needed, false);
  assert.deepStrictEqual(r.reasons, []);
  assert.ok(/Kein KI-Check/.test(r.reason_de));
});
test('reviewNeed (D205): explicit params equal to the plan or absent are no deviation', () => {
  assert.strictEqual(PlanReviewCore.reviewNeed(quiet({ gymId: undefined, budgetMin: undefined, sessionType: undefined })).needed, false);
  assert.strictEqual(PlanReviewCore.reviewNeed(quiet({ readiness: 'A1' })).needed, false);
});
/** @type {Array<[string, any, string]>} */
const deviations = [
  ['no week plan', { weekDay: null }, 'no_week_plan'],
  ['week plan day without type', { weekDay: { date: 'x', type: '' } }, 'no_week_plan'],
  ['no readiness code', { readiness: '' }, 'no_readiness'],
  ['sleep under 6h', { readiness: 'C2' }, 'sleep_low'],
  ['flat freshness', { readiness: 'A3' }, 'fitness_low'],
  ['pain flag', { readiness: 'B2!' }, 'safety'],
  ['blocked gate', { gate: { blocked: true, branch: 'red_flag' } }, 'safety'],
  ['needs_answers branch', { gate: { blocked: false, branch: 'needs_answers' } }, 'safety'],
  ['pain-free variants', { gate: { blocked: false, branch: 'pain_free_variants', painMode: true } }, 'safety'],
  ['missing gate', { gate: undefined }, 'no_safety_gate'],
  ['empty gate (no branch)', { gate: {} }, 'no_safety_gate'],
  ['no progression', { gate: { blocked: false, branch: 'ok', noProgression: true } }, 'safety'],
  ['different gym', { gymId: 'GYM_b' }, 'gym_changed'],
  ['unknown planned gym', { plannedGymId: '' }, 'gym_changed'],
  ['changed time budget', { budgetMin: 45 }, 'time_changed'],
  ['changed session type', { sessionType: 'Pull' }, 'type_changed'],
  ['deterministic validation failed', { valid: false }, 'rule_violation']
];
deviations.forEach(([name, over, code]) => test('reviewNeed (D205): ' + name + ' -> review (' + code + ')', () => {
  const r = PlanReviewCore.reviewNeed(quiet(over));
  assert.strictEqual(r.needed, true);
  assert.ok(r.reasons.indexOf(code) >= 0, JSON.stringify(r.reasons));
}));
test('reviewNeed (D205): several deviations are all listed', () => {
  const r = PlanReviewCore.reviewNeed(quiet({ readiness: 'C3', gymId: 'GYM_b' }));
  assert.deepStrictEqual(r.reasons.slice().sort(), ['fitness_low', 'gym_changed', 'sleep_low']);
});
test('reviewNeed (D205): ApiPlan_run_ gates the review block on reviewNeed', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_plan.gs'), 'utf8');
  assert.ok(src.includes('PlanReviewCore.reviewNeed('));
});
test('reviewNeed (D205): planned budget = raw outlook minutes (like the client sends), not capped', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_plan.gs'), 'utf8');
  assert.ok(/plannedBudgetMin: outMin != null && isFinite\(outMin\) && outMin >= 10 && outMin <= 240 \? outMin : cap/.test(src), 'plannedBudgetMin uncapped outlook minutes');
  // outlook 90 min above a 60 min cap: the client sends 90, the planned budget is 90 -> no time_changed
  assert.strictEqual(PlanReviewCore.reviewNeed(quiet({ plannedBudgetMin: 90, budgetMin: 90 })).needed, false);
});

test('reviewNeed (D208 review): the auto-split type "FB Push A" equals the explicit unit "FBPush" / "fbpush" (no type_changed); a real switch still is one', () => {
  for (const st of ['FBPush', 'fbpush', 'FB Push A']) assert.ok(!PlanReviewCore.reviewNeed(quiet({ plannedType: 'FB Push A', weekDay: { date: '2026-12-26', type: 'FB Push A' }, sessionType: st })).reasons.includes('type_changed'), st);
  assert.ok(PlanReviewCore.reviewNeed(quiet({ plannedType: 'FB Push A', weekDay: { date: '2026-12-26', type: 'FB Push A' }, sessionType: 'Pull' })).reasons.includes('type_changed'));
});

test('issue #141: review budget from Config is clamped to 6-60 s, invalid -> default', () => {
  assert.strictEqual(PlanReviewCore.budgetMs(undefined), 25000);
  assert.strictEqual(PlanReviewCore.budgetMs(''), 25000);
  assert.strictEqual(PlanReviewCore.budgetMs('abc'), 25000);
  assert.strictEqual(PlanReviewCore.budgetMs(15000), 15000);
  assert.strictEqual(PlanReviewCore.budgetMs('1000'), 6000);
  assert.strictEqual(PlanReviewCore.budgetMs(999999), 60000);
});

if (failed) process.exitCode = 1;
else console.log('plan_review_core_test: ok');
