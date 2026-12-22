// @ts-check
'use strict';
/**
 * E-7 (D133/D134/D141): executePostReview — short-circuit without LLM on empty facts, one AG-11 call on findings,
 * findings become review_finding proposals (proposals only), code-only safety text, dedupe vs open proposals, max 3,
 * deterministic proposal ids (retry finds the row). Usage: node tests/agents_post_review_test.js
 */
const assert = require('assert');
const AgentsCore = require('../server/agents_core.js');


let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const SESSION = { Session_ID: 'S_9', Date: '2026-11-23', Gym_ID: 'GYM_sheraton', Session_Type: 'Push', Status: 'finished', Session_Min: '55', Time_Budget_Min: '60' };
const PLAN = [{ Plan_Item_ID: 'PI_1', Pos: 1, Exercise_ID: 'EX_bench', Sets: 3, Target_RIR: '2' }];
const PARAMS = { 'corridor.ok.min': 12, 'corridor.ok.max': 16 };

/** @param {any[]} sets @param {string[]=} keywords */
function baseInput(sets, keywords) {
  return { session: SESSION, sets: sets, planItems: PLAN, params: PARAMS, safetyKeywords: keywords || [], weekVolume: { total: 14, min: 12, max: 16 } };
}

/** @param {any} opts */
function makeEnv(opts) {
  opts = opts || {};
  /** @type {{proposals: any[], calls: any[]}} */
  const state = { proposals: [], calls: [] };
  const env = {
    loadPostReviewInput: () => opts.input,
    llmCall: (/** @type {any} */ req) => { state.calls.push(req); return opts.llm || { ok: true, parsed: { findings: [] }, costEur: 0.001 }; },
    listPendingReviewFindings: () => opts.open || [],
    appendProposal: (/** @type {any} */ row) => { const dup = state.proposals.some((/** @type {any} */ p) => p.Proposal_ID === row.Proposal_ID); if (!dup) state.proposals.push(row); return { appended: !dup }; },
    nowIso: () => '2026-11-23T18:00:00.000Z'
  };
  return { env, state };
}

const JOB = { Job_ID: 'postrev-S_9', Op_ID: 'postrev-S_9', Type: 'post_review', Params_Json: JSON.stringify({ sessionId: 'S_9' }), Started_At: '2026-11-23T17:59:00.000Z' };

test('empty facts -> short-circuit: NO llmCall, one read-only report proposal "Keine Auffälligkeiten", findings 0', () => {
  const { env, state } = makeEnv({ input: baseInput([{ Session_ID: 'S_9', Exercise_ID: 'EX_bench', Status: 'done', RIR: '2', Set_No: '1' }]) });
  const r = AgentsCore.executePostReview(JOB, env);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.llm, false);
  assert.strictEqual(state.calls.length, 0, 'no LLM call on empty facts (0 EUR)');
  assert.strictEqual(state.proposals.length, 1);
  assert.strictEqual(state.proposals[0].Kind, 'report');
  assert.ok(/Keine Auffälligkeiten/.test(state.proposals[0].Summary_DE));
});

test('findings -> one AG-11 call, review_finding proposals with deterministic ids, code-only safety text first', () => {
  const input = baseInput([
    { Session_ID: 'S_9', Exercise_ID: 'EX_bench', Status: 'done', RIR: '2', Set_No: '1', New_Device: 'TRUE' },
    { Session_ID: 'S_9', Exercise_ID: 'EX_bench', Status: 'skipped', Set_No: '2', Notes: 'Schmerz in der Schulter' }
  ], ['schmerz']);
  const llm = { ok: true, parsed: { findings: [
    { type: 'safety', severity: 'warning', text_de: 'Schmerz notiert — siehe Code-Hinweis.', suggested_change: { kind: 'none', detail: null } },
    { type: 'skip', severity: 'hint', text_de: 'Ein Satz Bankdrücken ausgelassen.', suggested_change: { kind: 'horizon_adjust', detail: 'Bankdrücken nächste Woche -1 Satz' } }
  ] }, costEur: 0.0016 };
  const { env, state } = makeEnv({ input, llm });
  const r = AgentsCore.executePostReview(JOB, env);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.llm, true);
  assert.strictEqual(state.calls.length, 1);
  assert.strictEqual(state.calls[0].task, 'AG-11');
  assert.ok(/Fakten der Einheit/.test(state.calls[0].messages[1].content));
  assert.strictEqual(state.proposals.length, 2);
  assert.ok(state.proposals.every((p) => p.Kind === 'review_finding'));
  assert.strictEqual(state.proposals[0].Proposal_ID, 'PR_postrev-S_9_1');
  assert.ok(/Sicherheitshinweis/.test(state.proposals[0].Summary_DE), 'code-only safety text prepended, not LLM wording');
  const p2 = JSON.parse(state.proposals[1].Payload_Json);
  assert.strictEqual(p2.suggested_change.kind, 'horizon_adjust');
  assert.strictEqual(JSON.parse(state.proposals[1].Validation_Json).applyable, true);
  assert.strictEqual(JSON.parse(state.proposals[0].Validation_Json).applyable, false, 'kind none -> no apply button');
});

test('LLM schema violation -> SCHEMA_FAIL; LLM transport failure -> LLM_FAIL (both non-permanent retries)', () => {
  const input = baseInput([{ Session_ID: 'S_9', Exercise_ID: 'EX_bench', Status: 'skipped', Set_No: '1' }]);
  const bad = makeEnv({ input, llm: { ok: true, parsed: { findings: [{ type: 'x' }] } } });
  const r1 = AgentsCore.executePostReview(JOB, bad.env);
  assert.strictEqual(r1.ok, false);
  assert.ok(/SCHEMA_FAIL/.test(r1.error), r1.error);
  const dead = makeEnv({ input, llm: { ok: false, code: 'TIMEOUT' } });
  const r2 = AgentsCore.executePostReview(JOB, dead.env);
  assert.strictEqual(r2.ok, false);
  assert.ok(/LLM_FAIL/.test(r2.error));
});

test('dedupe: open review_finding with same type+detail is not re-proposed; all deduped -> report fallback', () => {
  const input = baseInput([{ Session_ID: 'S_9', Exercise_ID: 'EX_bench', Status: 'skipped', Set_No: '1' }]);
  const open = [{ Payload_Json: JSON.stringify({ finding: { type: 'skip', detail: 'Bankdrücken -1 Satz' } }) }];
  const llm = { ok: true, parsed: { findings: [{ type: 'skip', severity: 'hint', text_de: 'Bankdrücken ausgelassen.', suggested_change: { kind: 'horizon_adjust', detail: 'Bankdrücken -1 Satz' } }] } };
  const { env, state } = makeEnv({ input, llm, open });
  const r = AgentsCore.executePostReview(JOB, env);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.findings, 0, 'deduped away');
  assert.strictEqual(state.proposals.length, 1);
  assert.strictEqual(state.proposals[0].Kind, 'report', 'report fallback so the session still shows as reviewed (D141)');
});

test('max 3 findings; retry after lost lease re-runs with the same deterministic proposal ids (no duplicates)', () => {
  const input = baseInput([{ Session_ID: 'S_9', Exercise_ID: 'EX_bench', Status: 'skipped', Set_No: '1' }]);
  const llm = { ok: true, parsed: { findings: [1, 2, 3, 4, 5].map((i) => ({ type: 'other', severity: 'info', text_de: 'F' + i, suggested_change: { kind: 'none', detail: null } })) } };
  const { env, state } = makeEnv({ input, llm });
  const r1 = AgentsCore.executePostReview(JOB, env);
  assert.strictEqual(r1.findings, 3, 'capped at 3');
  const r2 = AgentsCore.executePostReview(JOB, env); // retry: same ids
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(state.proposals.length, 3, 'appendProposal dedupes by Proposal_ID — no second set');
});

test('bad sessionId -> BAD_INPUT; missing loader data -> ERROR (not permanent crash)', () => {
  const { env } = makeEnv({ input: baseInput([]) });
  const r = AgentsCore.executePostReview({ Job_ID: 'x', Op_ID: 'x', Params_Json: JSON.stringify({ sessionId: 'bad id!' }) }, env);
  assert.strictEqual(r.ok, false);
  assert.ok(/BAD_INPUT/.test(r.error));
  const env2 = makeEnv({});
  env2.env.loadPostReviewInput = () => { throw new Error('Session nicht gefunden: S_x'); };
  const r2 = AgentsCore.executePostReview({ Job_ID: 'y', Op_ID: 'y', Params_Json: JSON.stringify({ sessionId: 'S_x' }) }, env2.env);
  assert.strictEqual(r2.ok, false);
  assert.ok(/ERROR/.test(r2.error) && /Session nicht gefunden/.test(r2.error));
});

if (failed) { console.log('agents_post_review_test: ' + failed + ' FAILED'); process.exit(1); }
console.log('agents_post_review_test: all ok');
