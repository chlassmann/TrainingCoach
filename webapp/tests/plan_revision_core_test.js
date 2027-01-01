// @ts-check
'use strict';

const assert = require('assert');
const PlanRevisionCore = require('../server/plan_revision_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** @param {any=} over @returns {any} */
function result(over) {
  return Object.assign({
    ok: true, source: 'weekplan', estMin: 55, warnings: [], proposals: [], weekAfter: { Chest: 12 },
    validation: { ok: true, issues: [], warnings: [] },
    plan: { date: '2026-12-19', sessionType: 'Push', gymId: 'GYM_a', timeBudgetMin: 60, exercises: [{ kind: 'single', exerciseId: 'EX_bench', name: 'Bench Press', sets: [{ role: 'work', reps: 8 }] }] }
  }, over || {});
}

/** @param {string=} verdict @param {string=} state @returns {any} */
function review(verdict = 'accept', state = 'done') {
  return { state, verdict, coachApproval: verdict === 'accept' ? 'approved' : 'revision_needed', findings: verdict === 'accept' ? [] : [{ rule: 'P2', severity: 'major', where: 'plan', fix: 'Volumen reduzieren' }], summary_de: 'Coach-Befund' };
}

/** @param {any} initial @param {any=} over @returns {any} */
function deps(initial, over) {
  const calls = { review: 0, repair: 0, planner: 0, findings: null, contexts: 0 };
  const base = {
    calls,
    contextFor: (/** @type {any} */ current) => { calls.contexts++; return { candidate: current.plan, validation: { passed: current.ok !== false }, marker: current.source }; },
    review: () => { calls.review++; return review(); },
    repairDeterministic: () => { calls.repair++; return null; },
    reviseWithPlanner: (/** @type {any} */ current, /** @type {any} */ lastReview) => {
      calls.planner++;
      calls.findings = lastReview && lastReview.findings;
      return { ok: true, result: initial };
    }
  };
  return Object.assign(base, over || {});
}

test('run: an accepted initial plan needs no repair and no planner call', () => {
  const initial = result();
  const d = deps(initial);
  const out = PlanRevisionCore.run(initial, d);
  assert.strictEqual(out.result, initial);
  assert.strictEqual(out.llmReview.verdict, 'accept');
  assert.strictEqual(out.revision, undefined);
  assert.deepStrictEqual([d.calls.review, d.calls.repair, d.calls.planner], [1, 0, 0]);
});

test('run: a hard validation failure is repaired deterministically and then coach-reviewed', () => {
  const initial = result({ ok: false, source: 'template', estMin: 80, validation: { ok: false, issues: [{ code: 'over_time', msg_de: 'Zu lang' }], warnings: [] } });
  const repaired = result({ source: 'template', estMin: 55 });
  const d = deps(repaired, { repairDeterministic: () => { d.calls.repair++; return repaired; } });
  const out = PlanRevisionCore.run(initial, d);
  assert.strictEqual(out.result, repaired);
  assert.strictEqual(out.revision.state, 'approved');
  assert.strictEqual(out.revision.steps[0].kind, 'deterministic');
  assert.deepStrictEqual([d.calls.review, d.calls.repair, d.calls.planner], [1, 1, 0]);
});

test('run: an unresolved hard failure goes to AG-02 with the code findings and is reviewed afterwards', () => {
  const initial = result({ ok: false, validation: { ok: false, issues: [{ code: 'over_time', msg_de: 'Zu lang' }], warnings: [] } });
  const revised = result({ source: 'llm_revision', estMin: 52 });
  const d = deps(revised, {
    reviseWithPlanner: (/** @type {any} */ current, /** @type {any} */ lastReview) => {
      d.calls.planner++;
      d.calls.findings = lastReview.findings;
      return { ok: true, result: revised };
    }
  });
  const out = PlanRevisionCore.run(initial, d);
  assert.strictEqual(out.result, revised);
  assert.strictEqual(out.revision.state, 'approved');
  assert.strictEqual(out.revision.steps.some((/** @type {any} */ s) => s.kind === 'llm'), true);
  assert.strictEqual(d.calls.findings[0].rule, 'over_time');
  assert.strictEqual(d.calls.findings[0].fix, 'Zu lang');
  assert.deepStrictEqual([d.calls.review, d.calls.repair, d.calls.planner], [1, 1, 1]);
});

test('run: a negative coach verdict triggers exactly one AG-02 revision and a second AG-03 review', () => {
  const initial = result();
  const revised = result({ source: 'llm_revision', estMin: 50 });
  const verdicts = [review('revise'), review('accept')];
  const d = deps(revised, {
    review: () => { d.calls.review++; return verdicts.shift(); },
    reviseWithPlanner: (/** @type {any} */ current, /** @type {any} */ lastReview) => { d.calls.planner++; d.calls.findings = lastReview.findings; return { ok: true, result: revised }; }
  });
  const out = PlanRevisionCore.run(initial, d);
  assert.strictEqual(out.result, revised);
  assert.strictEqual(out.llmReview.verdict, 'accept');
  assert.strictEqual(out.revision.state, 'approved');
  assert.strictEqual(out.revision.plannerCalls, 1);
  assert.strictEqual(d.calls.findings[0].fix, 'Volumen reduzieren');
  assert.deepStrictEqual([d.calls.review, d.calls.repair, d.calls.planner], [2, 0, 1]);
});

test('run: reject also triggers revision, a second negative verdict stays unresolved and preserves the exact original', () => {
  const initial = result();
  const originalJson = JSON.stringify(initial);
  const revised = result({ source: 'llm_revision' });
  const verdicts = [review('reject'), review('revise')];
  const d = deps(revised, {
    review: () => { d.calls.review++; return verdicts.shift(); },
    reviseWithPlanner: () => { d.calls.planner++; return { ok: true, result: revised }; }
  });
  const out = PlanRevisionCore.run(initial, d);
  assert.strictEqual(out.result, revised);
  assert.strictEqual(out.revision.state, 'unresolved');
  assert.strictEqual(out.revision.plannerCalls, 1);
  assert.ok(out.revision.message.includes('trotzdem'));
  assert.ok(!out.revision.message.includes('gesperrt'));
  assert.strictEqual(JSON.stringify(out.originalResult), originalJson);
  assert.notStrictEqual(out.originalResult, initial);
  assert.deepStrictEqual([d.calls.review, d.calls.planner], [2, 1]);
});

test('run: a planner draft that still fails code validation is never coach-approved and remains an explicit override warning', () => {
  const initial = result();
  const bad = result({ ok: false, source: 'llm_revision', validation: { ok: false, issues: [{ code: 'group_over_session_cap', msg_de: 'Zu viele Sätze' }], warnings: [] } });
  const d = deps(bad, {
    review: () => { d.calls.review++; return review('revise'); },
    reviseWithPlanner: () => { d.calls.planner++; return { ok: true, result: bad }; }
  });
  const out = PlanRevisionCore.run(initial, d);
  assert.strictEqual(out.result, bad);
  assert.strictEqual(out.llmReview.reason, 'hard_fail');
  assert.strictEqual(out.revision.state, 'unresolved');
  assert.strictEqual(out.revision.code, 'hard_fail');
  assert.deepStrictEqual(out.originalResult, initial);
  assert.deepStrictEqual([d.calls.review, d.calls.planner], [1, 1]);
});

test('run: planner errors and an unavailable re-review remain explicit and block only the revised suggestion', () => {
  const initial = result();
  const failed = deps(initial, {
    review: () => { failed.calls.review++; return review('revise'); },
    reviseWithPlanner: () => { failed.calls.planner++; return { ok: false, code: 'BUDGET', msg: 'Budget' }; }
  });
  const out = PlanRevisionCore.run(initial, failed);
  assert.strictEqual(out.result, initial);
  assert.strictEqual(out.revision.state, 'unresolved');
  assert.strictEqual(out.revision.code, 'BUDGET');

  const initialUnavailable = result();
  const unavailable = deps(initialUnavailable, { review: () => ({ state: 'unavailable', code: 'TIMEOUT', coachApproval: 'unchecked' }) });
  const fallback = PlanRevisionCore.run(initialUnavailable, unavailable);
  assert.strictEqual(fallback.revision, undefined);
  assert.strictEqual(unavailable.calls.planner, 0);

  const repaired = result({ source: 'template' });
  const hard = result({ ok: false, validation: { ok: false, issues: [], warnings: [] } });
  const noRecheck = deps(repaired, {
    repairDeterministic: () => { noRecheck.calls.repair++; return repaired; },
    review: () => { noRecheck.calls.review++; return { state: 'unavailable', code: 'TIMEOUT', coachApproval: 'unchecked' }; }
  });
  const uncheckedRevision = PlanRevisionCore.run(hard, noRecheck);
  assert.strictEqual(uncheckedRevision.revision.state, 'unresolved');
  assert.strictEqual(uncheckedRevision.revision.code, 'TIMEOUT');
  assert.strictEqual(noRecheck.calls.planner, 0);
});

test('run: safety-gate skips and an unimproved deterministic repair do not cause needless planner calls', () => {
  const initial = result();
  const skipped = deps(initial, { review: () => ({ state: 'skipped', reason: 'safety_gate', coachApproval: 'not_assessed' }) });
  const out = PlanRevisionCore.run(initial, skipped);
  assert.strictEqual(out.revision, undefined);
  assert.strictEqual(skipped.calls.planner, 0);

  const hard = result({ ok: false, estMin: 80, validation: { ok: false, issues: [{ code: 'over_time', msg_de: 'Zu lang' }], warnings: [] } });
  const same = result({ ok: false, estMin: 80, validation: { ok: false, issues: [{ code: 'over_time', msg_de: 'Zu lang' }], warnings: [] } });
  const d = deps(hard, {
    repairDeterministic: () => { d.calls.repair++; return same; },
    reviseWithPlanner: () => { d.calls.planner++; return { ok: false, code: 'NOT_CONFIGURED' }; }
  });
  const unresolved = PlanRevisionCore.run(hard, d);
  assert.strictEqual(unresolved.result, hard);
  assert.strictEqual(unresolved.revision.steps.length, 0);
  assert.strictEqual(d.calls.planner, 1);
});

test('autoAcceptIds: the complete time-fit chain and only the first swap per exercise are selected', () => {
  const r = result({ proposals: [
    { id: 'swap:A:B', kind: 'swap', exerciseId: 'A' }, { id: 'swap:A:C', kind: 'swap', exerciseId: 'A' },
    { id: 'swap:D:E', kind: 'swap', exerciseId: 'D' }, { id: 'cut:A:1', kind: 'time_cut' },
    { id: 'superset:A+B', kind: 'superset' }, { id: 'drop:B', kind: 'drop_exercise' }, { id: 'other', kind: 'other' }
  ] });
  assert.deepStrictEqual(PlanRevisionCore.autoAcceptIds(r), ['swap:A:B', 'swap:D:E', 'cut:A:1', 'superset:A+B', 'drop:B']);
});

test('inputFromDraft: AG-02 rows replace one frozen day while runner structure survives', () => {
  const current = result();
  const base = {
    date: '2026-12-19', sessionType: 'Push', gymId: 'GYM_a', timeBudgetMin: 60, accepted: ['old'], horizon: [{ Target_Sets: 4 }], weekPlan: [{ date: '2026-12-19' }], rules: { marker: true },
    frozenWeek: { days: [{ date: '2026-12-19', exercises: [{ exerciseId: 'EX_bench', sets: 4, kind: 'multi', structure: 'topset_backoff' }] }, { date: '2026-12-20', exercises: [{ exerciseId: 'EX_other', sets: 2, kind: 'iso' }] }] }
  };
  const draft = { scope: 'daily', schemaV: 1, sessions: [{ date: '2026-12-19', type: 'Push', gym: 'GYM_a', rows: [
    { exercise_id: 'EX_bench', sets: 3, reps: '5-7', target_rir: '2-3', rest_s: 180, note: 'neu' },
    { exercise_id: 'EX_fly', sets: 2, reps: '12', superset_with: 'EX_raise' },
    { exercise_id: 'EX_raise', sets: 2, reps: '12-15', superset_with: 'EX_fly' }
  ] }] };
  const out = PlanRevisionCore.inputFromDraft(draft, base, current);
  assert.strictEqual(out.ok, true, out.msg);
  const days = out.input.frozenWeek.days;
  const exercises = days.find((/** @type {any} */ d) => d.date === '2026-12-19').exercises;
  assert.strictEqual(exercises[0].structure, 'topset_backoff');
  assert.strictEqual(exercises[0].kind, 'multi');
  assert.strictEqual(exercises[0].sets, 3);
  assert.strictEqual(exercises[0].repMin, 5);
  assert.strictEqual(exercises[0].repMax, 7);
  assert.strictEqual(exercises[0].targetRir, '2-3');
  assert.strictEqual(exercises[0].restSec, 180);
  assert.strictEqual(exercises[1].supersetGroup, exercises[2].supersetGroup);
  assert.strictEqual(days.find((/** @type {any} */ d) => d.date === '2026-12-20').exercises[0].exerciseId, 'EX_other');
  assert.strictEqual(out.input.rules, base.rules);
  assert.strictEqual(base.frozenWeek.days[0].exercises[0].sets, 4);
  assert.strictEqual(PlanRevisionCore.inputFromDraft(draft, Object.assign({}, base, { weekExerciseDates: { EX_bench: ['2026-12-18'] } }), current).ok, true);
  assert.strictEqual(PlanRevisionCore.inputFromDraft(draft, Object.assign({}, base, { weekExerciseDates: { EX_bench: ['2026-12-17'] } }), current).ok, true);
  const crossDay = JSON.parse(JSON.stringify(draft)); crossDay.sessions[0].rows[0].exercise_id = 'EX_other';
  assert.strictEqual(PlanRevisionCore.inputFromDraft(crossDay, base, current).ok, true);
  const sameDayDup = JSON.parse(JSON.stringify(draft)); sameDayDup.sessions[0].rows.push({ exercise_id: 'EX_bench', sets: 2 });
  assert.strictEqual(PlanRevisionCore.inputFromDraft(sameDayDup, base, current).ok, false);
});

test('B5: a draft typed Other against the derived type Upper is accepted and keeps the derived type; the date and gym checks stay', () => {
  const current = result({ plan: Object.assign({}, result().plan, { sessionType: 'Upper' }) });
  const draft = { sessions: [{ date: '2026-12-19', type: 'Other', gym: 'GYM_a', rows: [{ exercise_id: 'EX_bench', sets: 3 }] }] };
  const out = PlanRevisionCore.inputFromDraft(draft, { templates: [] }, current);
  assert.strictEqual(out.ok, true, out.msg);
  assert.strictEqual(out.input.sessionType, 'Upper');
  assert.strictEqual(out.input.date, '2026-12-19');
});

test('B5: dayContext takes date-bound gym and budget from an explicit override (revision) over the outlook day; without override the outlook decides', () => {
  const day = { date: '2026-12-19', gymId: 'GYM_a', minutes: 75 };
  assert.deepStrictEqual(PlanRevisionCore.dayContext(day, { gymId: 'GYM_b', timeBudgetMin: 50 }), { ok: true, gymId: 'GYM_b', minutes: 50, err: '' });
  assert.deepStrictEqual(PlanRevisionCore.dayContext(day, {}), { ok: true, gymId: 'GYM_a', minutes: 75, err: '' });
  assert.deepStrictEqual(PlanRevisionCore.dayContext(day, { timeBudgetMin: 50 }), { ok: true, gymId: 'GYM_a', minutes: 50, err: '' });
  assert.deepStrictEqual(PlanRevisionCore.dayContext(null, { gymId: 'GYM_b', timeBudgetMin: 50 }), { ok: true, gymId: 'GYM_b', minutes: 50, err: '' }, 'no outlook row needed when the revision names gym and budget');
  assert.strictEqual(PlanRevisionCore.dayContext(null, {}).ok, false);
  assert.strictEqual(PlanRevisionCore.dayContext({ date: 'd', gymId: '', minutes: 60 }, {}).ok, false);
});

test('inputFromDraft: wrong day/type/gym and ambiguous supersets are rejected instead of silently changed', () => {
  const current = result();
  const base = { templates: [] };
  const draft = { sessions: [{ date: '2026-12-19', type: 'Push', gym: 'GYM_a', rows: [{ exercise_id: 'EX_bench', sets: 3 }] }] };
  const wrongDate = JSON.parse(JSON.stringify(draft));
  wrongDate.sessions[0].date = '2026-12-20';
  assert.strictEqual(PlanRevisionCore.inputFromDraft(wrongDate, base, current).code, 'DATE_MISMATCH');
  const wrongType = JSON.parse(JSON.stringify(draft));
  wrongType.sessions[0].type = 'Pull';
  assert.strictEqual(PlanRevisionCore.inputFromDraft(wrongType, base, current).ok, true, 'B5: the session type is no fixed planning input, it is derived from the rows'); // was TYPE_MISMATCH
  const wrongGym = JSON.parse(JSON.stringify(draft));
  wrongGym.sessions[0].gym = 'GYM_b';
  assert.strictEqual(PlanRevisionCore.inputFromDraft(wrongGym, base, current).code, 'GYM_MISMATCH');
  const badSuperset = { sessions: [{ date: '2026-12-19', type: 'Push', gym: 'GYM_a', rows: [{ exercise_id: 'EX_bench', sets: 3, superset_with: 'EX_missing' }] }] };
  assert.strictEqual(PlanRevisionCore.inputFromDraft(badSuperset, base, current).code, 'SUPERSET_INVALID');
  const duplicate = { sessions: [{ date: '2026-12-19', type: 'Push', gym: 'GYM_a', rows: [{ exercise_id: 'EX_bench', sets: 3 }, { exercise_id: 'EX_bench', sets: 2 }] }] };
  assert.strictEqual(PlanRevisionCore.inputFromDraft(duplicate, base, current).code, 'EXERCISE_INVALID');
  const badReps = { sessions: [{ date: '2026-12-19', type: 'Push', gym: 'GYM_a', rows: [{ exercise_id: 'EX_bench', sets: 3, reps: '12-6' }] }] };
  assert.strictEqual(PlanRevisionCore.inputFromDraft(badReps, base, current).code, 'REPS_INVALID');
  const zeroReps = { sessions: [{ date: '2026-12-19', type: 'Push', gym: 'GYM_a', rows: [{ exercise_id: 'EX_bench', sets: 3, reps: '0' }] }] };
  assert.strictEqual(PlanRevisionCore.inputFromDraft(zeroReps, base, current).code, 'REPS_INVALID');
});

test('opId: revision replay keys are stable, context-sensitive, short and versioned', () => {
  const context = { date: '2026-12-19', candidate: { exercises: [{ exerciseId: 'EX_bench' }] }, readinessToday: { code: 'B2' } };
  const id = PlanRevisionCore.opIdFor(context);
  assert.strictEqual(id, PlanRevisionCore.opIdFor(context));
  assert.notStrictEqual(id, PlanRevisionCore.opIdFor(Object.assign({}, context, { readinessToday: { code: 'C3' } })));
  assert.notStrictEqual(id, PlanRevisionCore.opIdFor(context, { plannerPromptVersion: 2, reviewPromptVersion: 3 }));
  assert.strictEqual(PlanRevisionCore.opIdFor(context, { plannerPromptVersion: 2, reviewPromptVersion: 3 }), PlanRevisionCore.opIdFor(context, { plannerPromptVersion: 2, reviewPromptVersion: 3 }));
  assert.ok(id.length <= 64);
  assert.ok(/^OP_pr-[A-Za-z0-9-]+$/.test(id));
});

if (failed) process.exitCode = 1;
else console.log('plan_revision_core_test: ok');
