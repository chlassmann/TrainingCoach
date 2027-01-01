// @ts-check
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const PlanRevisionCore = require('../server/plan_revision_core.js');
const RealReviewCore = require('../server/plan_review_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const source = fs.readFileSync(path.join(__dirname, '../server/Api_plan.gs'), 'utf8');

/** @param {any=} globals @returns {any} */
function load(globals) {
  const context = Object.assign({
    console, PlanRevisionCore,
    PlanCore: { planDay: () => { throw new Error('PlanCore stub missing'); } },
    PlanReviewCore: { reviewNeed: RealReviewCore.reviewNeed, budgetMs: RealReviewCore.budgetMs },
    AgentsCore: {},
    Rules: { validatePlan: () => ({ ok: true, issues: [], warnings: [] }), estimateMinutes: () => ({ minutes: 50, cap: 60 }) },
    ApiJobs_loadRaw_: () => { throw new Error('ApiJobs_loadRaw_ stub missing'); },
    ApiLlm_call_: () => { throw new Error('unexpected LLM call'); },
    Api_log_: () => {}
  }, globals || {});
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'Api_plan.gs' });
  return context;
}

/** @param {any=} over @returns {any} */
function planResult(over) {
  return Object.assign({
    ok: true, source: 'weekplan', estMin: 55, warnings: [], proposals: [], weekAfter: {},
    validation: { ok: true, issues: [], warnings: [] },
    plan: { date: '2026-12-19', sessionType: 'Push', gymId: 'GYM_a', timeBudgetMin: 60, exercises: [{ kind: 'single', exerciseId: 'EX_bench', name: 'Bench Press', sets: [{ role: 'work', reps: 8 }] }] }
  }, over || {});
}

test('adapter: deterministic repair preserves user ids and adds only the first swap plus the full time chain', () => {
  /** @type {any[]} */
  const inputs = [];
  const ctx = load({ PlanCore: { planDay: (/** @type {any} */ input) => { inputs.push(input); return planResult({ plan: null }); } } });
  const b = { input: { accepted: ['user:id'] }, params: {}, gymId: 'GYM_a', budget: 60 };
  const candidate = planResult({ proposals: [
    { id: 'swap:A:B', kind: 'swap', exerciseId: 'A' }, { id: 'swap:A:C', kind: 'swap', exerciseId: 'A' },
    { id: 'cut:A:1', kind: 'time_cut' }, { id: 'superset:A+B', kind: 'superset' }
  ] });
  ctx.ApiPlan_repairResult_(b, candidate, b.input);
  assert.strictEqual(inputs.length, 1);
  assert.strictEqual(JSON.stringify(inputs[0].accepted), JSON.stringify(['user:id', 'swap:A:B', 'cut:A:1', 'superset:A+B']));
});

test('adapter: AG-02 output is converted, deterministically rebuilt and cached without a second planner call', () => {
  /** @type {Record<string,any>} */
  const store = {};
  /** @type {any[]} */
  const planInputs = [];
  /** @type {any[]} */
  const plannerDeps = [];
  /** @type {any[]} */
  const rawParams = [];
  const draft = { scope: 'daily', schemaV: 1, sessions: [{ date: '2026-12-19', type: 'Push', gym: 'GYM_a', rows: [{ exercise_id: 'EX_bench', sets: 2, reps: '6-8' }] }] };
  const ctx = load({
    PlanCore: { planDay: (/** @type {any} */ input) => {
      planInputs.push(input);
      return planResult({ source: 'template', warnings: [{ code: 'hint', msg: 'sichtbar' }] });
    } },
    ApiJobs_loadRaw_: (/** @type {any} */ ss, /** @type {any} */ params) => { rawParams.push(params); return { raw: { date: params.date, params: {}, prefs: [], exercises: [], muscles: [], templates: [] } }; },
    AgentsCore: {
      assembleDailyInput: (/** @type {any} */ raw) => raw,
      runPlanner: (/** @type {string} */ scope, /** @type {any} */ input, /** @type {any} */ deps) => {
        plannerDeps.push(deps);
        return { ok: true, proposal: { payload: { plan: draft }, summary_de: 'Überarbeitet' }, usage: { calls: 1 } };
      }
    }
  });
  ctx.ApiPlan_dedupCached_ = (/** @type {any} */ ss, /** @type {string} */ id, /** @type {string} */ type) => store[type + '|' + id] || null;
  ctx.ApiPlan_dedupRemember_ = (/** @type {any} */ ss, /** @type {string} */ id, /** @type {string} */ type, /** @type {any} */ value) => { store[type + '|' + id] = JSON.parse(JSON.stringify(value)); return true; };
  const current = planResult();
  const b = { input: { templates: [], accepted: [] }, params: {}, gymId: 'GYM_a', budget: 60 };
  const reviewContext = { completedTrainings: { total: 2 }, readinessToday: { code: 'B2' }, outlookNextDays: [{ date: '2026-12-20' }], weekAfter: { Chest: 12 } };
  const args = [{}, b, { date: '2026-12-19', readiness: 'B2' }, current, { findings: [{ rule: 'P2', fix: 'Kürzen' }] }, reviewContext, 'OP_pr-test-ag02'];
  const first = ctx.ApiPlan_llmRevision_(...args);
  const second = ctx.ApiPlan_llmRevision_(...args);
  assert.strictEqual(first.ok, true);
  assert.strictEqual(second.ok, true);
  assert.strictEqual(plannerDeps.length, 1, 'the paid planner answer is replayed');
  assert.strictEqual(plannerDeps[0].maxRepairs, 0);
  assert.strictEqual(plannerDeps[0].allowFallback, false);
  assert.strictEqual(plannerDeps[0].sync, true);
  assert.strictEqual(plannerDeps[0].maxTotalMs, 90000);
  assert.strictEqual(rawParams[0].findings[0].rule, 'Aktueller-Entwurf');
  assert.strictEqual(rawParams[0].findings[1].rule, 'P2');
  assert.strictEqual(planInputs[0].frozenWeek.days[0].date, '2026-12-19');
  assert.strictEqual(planInputs[0].frozenWeek.days[0].exercises[0].exerciseId, 'EX_bench');
  assert.strictEqual(planInputs[0].frozenWeek.days[0].exercises[0].sets, 2);
  assert.strictEqual(planInputs[0].accepted.length, 0);
  assert.strictEqual(first.result.source, 'llm_revision');
  assert.strictEqual(first.result.warnings.length, 1);
  assert.strictEqual(first.result.warnings[0].code, 'hint');
  assert.ok(store['plan_day_planner|OP_pr-test-ag02']);
});

/** @param {any} ctx @param {any} initial @param {any} repaired @param {any[]} reviewAnswers @returns {any} */
function wireRun(ctx, initial, repaired, reviewAnswers) {
  let planCalls = 0;
  ctx.PlanCore.planDay = () => { planCalls++; return planCalls === 1 ? initial : repaired; };
  ctx.ApiPlan_buildInput_ = () => ({ input: { accepted: [], prefs: [], templates: [] }, params: {}, gymId: 'GYM_a', budget: 60, reviewRows: {} });
  ctx.PlanReviewCore.buildContext = (/** @type {any} */ raw) => ({
    date: raw.date, candidate: raw.planResult.plan, validation: { passed: raw.planResult.ok !== false }, readinessToday: { code: 'B2' },
    completedTrainings: {}, outlookNextDays: [], weekAfter: {}, preferences: []
  });
  ctx.PlanReviewCore.review = () => reviewAnswers.shift() || { state: 'done', verdict: 'accept', findings: [] };
  return () => planCalls;
}

test('adapter: the screenshot hard-fail path returns a repaired, coach-accepted suggestion and replays it without another review', () => {
  const initial = planResult({ ok: false, estMin: 80, validation: { ok: false, issues: [{ code: 'over_time', msg_de: 'Zu lang' }], warnings: [] }, proposals: [{ id: 'cut:EX_bench:1', kind: 'time_cut', exerciseId: 'EX_bench', label: 'Ein Satz weniger' }] });
  const repaired = planResult({ estMin: 55, proposals: [{ id: 'cut:EX_bench:1', kind: 'time_cut', exerciseId: 'EX_bench', label: 'Ein Satz weniger', applied: true }] });
  const ctx = load();
  const planCalls = wireRun(ctx, initial, repaired, [{ state: 'done', verdict: 'accept', findings: [] }]);
  /** @type {any} */
  let stored = null;
  ctx.ApiPlan_revisionCached_ = () => stored;
  ctx.ApiPlan_revisionRemember_ = (/** @type {any} */ ss, /** @type {string} */ id, /** @type {any} */ value) => { stored = JSON.parse(JSON.stringify(value)); return true; };
  const params = { date: '2026-12-19', readiness: 'B2', gate: {} };
  const first = ctx.ApiPlan_run_({}, params);
  assert.strictEqual(first.ok, true);
  assert.strictEqual(first.revision.state, 'approved');
  assert.strictEqual(first.revision.steps[0].changes[0], 'Ein Satz weniger');
  assert.strictEqual(first.llmReview.verdict, 'accept');
  assert.strictEqual(planCalls(), 2);
  assert.ok(stored);
  const second = ctx.ApiPlan_run_({}, params);
  assert.strictEqual(second.revision.duplicate, true);
  assert.strictEqual(second.revision.state, 'approved');
  assert.strictEqual(planCalls(), 3, 'only the deterministic initial candidate is rebuilt on replay');
});

test('adapter: undo keeps the exact original with its own truthful snapshot, including cached replay', () => {
  const initial = planResult({ ok: false, estMin: 80, plan: { date: '2026-12-19', sessionType: 'Push', gymId: 'GYM_a', timeBudgetMin: 60, exercises: [{ exerciseId: 'EX_ORIGINAL', sets: [{ reps: 8 }] }] }, validation: { ok: false, issues: [{ code: 'over_time', msg_de: 'Zu lang' }], warnings: [] } });
  const repaired = planResult({ estMin: 55, plan: { date: '2026-12-19', sessionType: 'Push', gymId: 'GYM_a', timeBudgetMin: 60, exercises: [{ exerciseId: 'EX_REVISED', sets: [{ reps: 6 }] }] } });
  const ctx = load();
  wireRun(ctx, initial, repaired, [{ state: 'done', verdict: 'accept', findings: [] }]);
  let planCalls = 0;
  ctx.PlanCore.planDay = () => { planCalls++; return JSON.parse(JSON.stringify(planCalls === 1 ? initial : repaired)); };
  /** @type {Array<{estMin:number,preservePlan:boolean}>} */ const remembered = [];
  ctx.ApiLearning_rememberPlan_ = (/** @type {any} */ ss, /** @type {any} */ built, /** @type {any} */ params, /** @type {any} */ result, /** @type {any} */ context, /** @type {any} */ options) => {
    remembered.push({ estMin: result.estMin, preservePlan: !!(options && options.preservePlan) });
    result.plan.learningSnapshotId = 'PS_' + result.estMin;
    return result;
  };
  /** @type {any} */ let stored = null;
  ctx.ApiPlan_revisionCached_ = () => stored;
  ctx.ApiPlan_revisionRemember_ = (/** @type {any} */ ss, /** @type {string} */ id, /** @type {any} */ value) => { stored = JSON.parse(JSON.stringify(value)); return true; };
  const params = { date: '2026-12-19', readiness: 'B2', gate: {} };
  const first = ctx.ApiPlan_run_({}, params);
  assert.strictEqual(first.plan.exercises[0].exerciseId, 'EX_REVISED', 'automatic fixes stay active');
  assert.strictEqual(first.plan.learningSnapshotId, 'PS_55');
  assert.strictEqual(first.originalResult.plan.exercises[0].exerciseId, 'EX_ORIGINAL');
  assert.strictEqual(first.originalResult.plan.exercises[0].sets[0].reps, 8);
  assert.strictEqual(first.originalResult.plan.learningSnapshotId, 'PS_80');
  assert.deepStrictEqual(remembered, [{ estMin: 55, preservePlan: false }, { estMin: 80, preservePlan: true }]);
  const second = ctx.ApiPlan_run_({}, params);
  assert.strictEqual(second.revision.duplicate, true);
  assert.strictEqual(second.plan.learningSnapshotId, 'PS_55');
  assert.strictEqual(second.originalResult.plan.learningSnapshotId, 'PS_80');
  assert.strictEqual(second.originalResult.plan.exercises[0].exerciseId, 'EX_ORIGINAL');
  assert.strictEqual(planCalls, 3);
  assert.strictEqual(remembered.length, 4);
});

test('adapter: transient planner failures are visible and are not cached as a final revision', () => {
  const initial = planResult();
  const ctx = load();
  wireRun(ctx, initial, initial, [{ state: 'done', verdict: 'revise', findings: [{ rule: 'P2', fix: 'Kürzen' }] }]);
  ctx.ApiPlan_llmRevision_ = () => ({ ok: false, code: 'BUDGET', msg: 'Budget erreicht' });
  ctx.ApiPlan_revisionCached_ = () => null;
  let writes = 0;
  ctx.ApiPlan_revisionRemember_ = () => { writes++; return true; };
  const out = ctx.ApiPlan_run_({}, { date: '2026-12-19', readiness: 'B2', gate: {} });
  assert.strictEqual(out.revision.state, 'unresolved');
  assert.strictEqual(out.revision.code, 'BUDGET');
  assert.strictEqual(writes, 0);
});

test('adapter (D205): no deviation -> no review, no revision, no LLM, reason for the plan', () => {
  const ctx = load();
  wireRun(ctx, planResult(), planResult(), []);
  const base = ctx.ApiPlan_buildInput_;
  ctx.ApiPlan_buildInput_ = () => Object.assign(base(), { weekDay: { date: '2026-12-19', type: 'Push' }, plannedGymId: 'GYM_a', plannedBudgetMin: 60, plannedType: 'Push' });
  ctx.PlanRevisionCore = { opIdFor: () => { throw new Error('no revision expected'); }, run: () => { throw new Error('no revision expected'); } };
  ctx.PlanReviewCore.review = () => { throw new Error('no review expected'); };
  const out = ctx.ApiPlan_run_({}, { date: '2026-12-19', readiness: 'B2', gate: { blocked: false, branch: 'ok' } });
  assert.strictEqual(out.llmReview.state, 'not_requested');
  assert.strictEqual(out.llmReview.reason, 'no_deviation');
  assert.ok(/Kein KI-Check/.test(out.llmReview.summary_de));
  assert.ok(!out.revision);
});
test('adapter (D205): a deviation (different gym) still reviews', () => {
  const ctx = load();
  wireRun(ctx, planResult(), planResult(), [{ state: 'done', verdict: 'accept', findings: [] }]);
  const base = ctx.ApiPlan_buildInput_;
  ctx.ApiPlan_buildInput_ = () => Object.assign(base(), { weekDay: { date: '2026-12-19', type: 'Push' }, plannedGymId: 'GYM_a', plannedBudgetMin: 60, plannedType: 'Push' });
  ctx.ApiPlan_revisionCached_ = () => null;
  ctx.ApiPlan_revisionRemember_ = () => true;
  const out = ctx.ApiPlan_run_({}, { date: '2026-12-19', readiness: 'B2', gymId: 'GYM_b', gate: {} });
  assert.notStrictEqual(out.llmReview && out.llmReview.reason, 'no_deviation');
  assert.ok(out.revision || out.llmReview);
});

test('adapter: plan.revision_budget_ms overrides AG-02 budget and clamps to [10 s, 180 s]', () => {
  assert.strictEqual(PlanRevisionCore.budgetMs(undefined), 90000);
  assert.strictEqual(PlanRevisionCore.budgetMs(''), 90000);
  assert.strictEqual(PlanRevisionCore.budgetMs('   '), 90000);
  assert.strictEqual(PlanRevisionCore.budgetMs(new Date('2026-01-01T00:00:00Z')), 90000);
  assert.strictEqual(PlanRevisionCore.budgetMs('abc'), 90000);
  assert.strictEqual(PlanRevisionCore.budgetMs('5000'), 10000);
  assert.strictEqual(PlanRevisionCore.budgetMs('120000,4'), 120000);
  assert.strictEqual(PlanRevisionCore.budgetMs('999999'), 180000);
  /** @type {any[]} */ const plannerDeps = [];
  const draft = { scope: 'daily', schemaV: 1, sessions: [{ date: '2026-12-19', type: 'Push', gym: 'GYM_a', rows: [{ exercise_id: 'EX_bench', sets: 2, reps: '6-8' }] }] };
  const ctx = load({
    ApiConfig_read_: () => ({ 'plan.revision_budget_ms': '125000' }),
    PlanCore: { planDay: () => planResult({ source: 'template' }) },
    ApiJobs_loadRaw_: (/** @type {any} */ ss, /** @type {any} */ params) => ({ raw: { date: params.date, params: {}, prefs: [], exercises: [], muscles: [], templates: [] } }),
    AgentsCore: {
      assembleDailyInput: (/** @type {any} */ raw) => raw,
      runPlanner: (/** @type {string} */ scope, /** @type {any} */ input, /** @type {any} */ deps) => {
        plannerDeps.push(deps);
        return { ok: true, proposal: { payload: { plan: draft }, summary_de: 'Überarbeitet' }, usage: { calls: 1 } };
      }
    }
  });
  ctx.ApiPlan_dedupCached_ = () => null;
  ctx.ApiPlan_dedupRemember_ = () => true;
  const b = { input: { templates: [], accepted: [] }, params: {}, gymId: 'GYM_a', budget: 60 };
  const out = ctx.ApiPlan_llmRevision_({}, b, { date: '2026-12-19', readiness: 'B2' }, planResult(), { findings: [] }, {}, 'OP_pr-budget-ag02');
  assert.strictEqual(out.ok, true);
  assert.strictEqual(plannerDeps[0].maxTotalMs, 125000);
});

if (failed) process.exitCode = 1;
else console.log('plan_revision_adapter_test: ok');
