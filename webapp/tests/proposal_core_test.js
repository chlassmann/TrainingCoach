// @ts-check
'use strict';
/** FN-13 decideProposal core (server/proposal_core.js): decide rules, apply plans per Kind, ChangeLog, stale Rev. Usage: node tests/proposal_core_test.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ProposalCore = require('../server/proposal_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).message)); }
}
const NOW = '2026-11-15T10:00:00.000Z';
let seq = 0;
const ctxBase = () => ({
  preferences: [{ Rule_ID: 'PR_003', Active: 'TRUE', Rev: '2', Text_DE: 'alt' }],
  horizonTargets: [{ Week_Start: '2026-11-20', Session_Type: 'Pull', Muscle: 'Back', Target_Sets: '8', Notes: '', Rev: '1' }],
  exercises: [
    { Exercise_ID: 'EX_lat_raise_cable', Name_DE: 'Seitheben Kabel', Mapping_Status: 'mapped', Rev: '1' },
    { Exercise_ID: 'EX_seitheben_typed', Name_DE: '', Typed_As: 'Seitheben Maschine', Mapping_Status: 'pending_confirm', Mapping_Candidate: 'EX_lat_raise_cable', Rev: '2' }
  ],
  aliases: /** @type {any[]} */ ([]),
  validMuscles: ['Back', 'Chest', 'Calves', 'Biceps'],
  caps: { Calves: 8 },
  params: { session_cap: 11, week_max: 20 },
  ruleParams: /** @type {any[]} */ ([]), // D184: applyRuleParam reads ctx.ruleParams
  changeLog: /** @type {any[]} */ ([]),
  newId: (/** @type {string} */ p) => p + '_' + (++seq)
});
/** @param {any} kind @param {any=} payload @param {any=} over @returns {any} */
const row = (kind, payload, over) => Object.assign({ Proposal_ID: 'P1', Kind: kind, Status: 'pending', Payload_Json: JSON.stringify(payload), Validation_Json: '{"passed":true}', Summary_DE: 'x', Rev: '3', Applied_Change_ID: '' }, over || {});
/** @param {any} r @param {any=} req @param {any=} ctx @returns {any} */
const decide = (r, req, ctx) => ProposalCore.decide(r, Object.assign({ decision: 'accept', baseRev: 3, nowIso: NOW }, req || {}), ctx || ctxBase());

const prefRule = { Priority: 'hard', Scope_Type: 'exercise', Scope_Value: 'seitheben', Rule_Type: 'exclude', Rule_Json: { x: 1 }, Text_DE: 'Seitheben nur am Kabel' };

/** D-plan: a daily_plan payload as the planner stores it (one session with rows). */
const planPayload = { scope: 'daily', schemaV: 1, sessions: [{ date: '2026-11-27', type: 'Pull', gym: 'GYM1', est_min: 58, rows: [{ exercise_id: 'EX_lat_raise_cable', sets: 3, reps: '10-12', target_rir: '2', rest_s: 90, superset_with: null, role: 'main', note: '' }] }] };

test('Kinds and enums equal the TAB-19 / TAB-18 / TAB-03 definitions (no drift between code and schema)', () => {
  const tabs = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
  const en = (/** @type {string} */ t, /** @type {string} */ c) => tabs.find((/** @type {any} */ x) => x.tab === t).columns.find((/** @type {any} */ x) => x.name === c).enum;
  assert.deepStrictEqual(ProposalCore.KINDS, en('Proposals', 'Kind'));
  assert.deepStrictEqual(ProposalCore.STATUSES, en('Proposals', 'Status'));
  for (const k of ['preference', 'session_edit', 'review_finding']) assert.ok(ProposalCore.KINDS.includes(k), k);
  assert.deepStrictEqual(ProposalCore.PREF_ENUMS.Scope_Type, en('Preferences', 'Scope_Type'));
  assert.deepStrictEqual(ProposalCore.PREF_ENUMS.Rule_Type, en('Preferences', 'Rule_Type'));
});

test('stale baseRev -> STALE_REV, nothing written', () => {
  const r = decide(row('preference', { rule: prefRule }), { baseRev: 2 });
  assert.strictEqual(r.err.code, 'STALE_REV');
  assert.ok(!r.writes);
});

test('baseRev missing or not an integer -> VALIDATION; unknown decision -> VALIDATION; unknown proposal row -> NOT_FOUND', () => {
  assert.strictEqual(decide(row('preference', { rule: prefRule }), { baseRev: 'abc' }).err.code, 'VALIDATION');
  assert.strictEqual(decide(row('preference', { rule: prefRule }), { decision: 'delete' }).err.code, 'VALIDATION');
  assert.strictEqual(/** @type {any} */ (ProposalCore.decide(null, { decision: 'accept', baseRev: 1, nowIso: NOW }, ctxBase())).err.code, 'NOT_FOUND');
});

test('decline and defer need no apply support: status, Decided_At, Rev+1, no writes (also for kinds that cannot be applied)', () => {
  for (const kind of ['daily_plan', 'deload', 'report', 'preference']) {
    const d = decide(row(kind, {}), { decision: 'decline' });
    assert.strictEqual(d.next.Status, 'declined'); assert.strictEqual(d.next.Decided_At, NOW); assert.strictEqual(d.next.Rev, 4);
    assert.deepStrictEqual(d.writes, []);
    assert.strictEqual(decide(row(kind, {}), { decision: 'defer' }).next.Status, 'deferred');
  }
});

test('a deferred proposal can still be accepted or declined; a decided one cannot be changed (CONFLICT), the same decision again is a duplicate', () => {
  assert.ok(decide(row('preference', { rule: prefRule }, { Status: 'deferred' })).ok);
  const dup = decide(row('preference', { rule: prefRule }, { Status: 'accepted', Rev: '4' }), { baseRev: 3 });
  assert.strictEqual(dup.duplicate, true, 'replay of the same decision (lost response) is acked, not an error, even though Rev moved on');
  assert.strictEqual(decide(row('preference', { rule: prefRule }, { Status: 'declined', Rev: '4' }), { baseRev: 4 }).err.code, 'CONFLICT');
});

test('accept of a kind without apply target is refused explicitly (never a silent accepted)', () => {
  for (const kind of ['deload', 'principle_text', 'report']) { // D184: principle_param HAS an apply path now (RuleParams update), see the D184 tests below
    const r = decide(row(kind, {}));
    assert.strictEqual(r.err && r.err.code, 'APPLY_UNAVAILABLE', kind);
  }
  assert.strictEqual(decide(row('principle_param', {})).err.code, 'VALIDATION', 'D184: principle_param without a param payload is a validation error, not APPLY_UNAVAILABLE');
  assert.strictEqual(decide(row('daily_plan', {})).err.code, 'VALIDATION', 'D-plan: an empty plan payload is refused, never silently accepted');
  assert.strictEqual(decide(row('horizon', { scope: 'horizon', days: [] })).err.code, 'APPLY_UNAVAILABLE', 'a plan draft (no targets list) has no apply path yet');
});

test('principle_logic ends as accepted_needs_release without writes', () => {
  const r = decide(row('principle_logic', {}));
  assert.strictEqual(r.next.Status, 'accepted_needs_release'); assert.deepStrictEqual(r.writes, []);
});

test('failed validation (Validation_Json.passed === false) blocks accept, decline stays possible', () => {
  const bad = row('preference', { rule: prefRule }, { Validation_Json: '{"passed":false}' });
  assert.strictEqual(decide(bad).err.code, 'VALIDATION');
  assert.strictEqual(decide(bad, { decision: 'decline' }).next.Status, 'declined');
});

test('preference: new Preferences row (Source proposal, Active, Rev 1) + ChangeLog create; superseded rule deactivated with Rev+1', () => {
  const r = decide(row('preference', { rule: Object.assign({ Supersedes: 'PR_003' }, prefRule) }));
  assert.strictEqual(r.next.Status, 'accepted');
  const app = r.writes.find((/** @type {any} */ w) => w.mode === 'append');
  assert.strictEqual(app.tab, 'Preferences');
  assert.strictEqual(app.row.Source, 'proposal'); assert.strictEqual(app.row.Active, 'TRUE'); assert.strictEqual(app.row.Rev, 1);
  assert.strictEqual(app.row.Supersedes, 'PR_003'); assert.strictEqual(app.row.Stated_On, '2026-11-15');
  assert.deepStrictEqual(JSON.parse(app.row.Rule_Json), { x: 1 });
  const upd = r.writes.find((/** @type {any} */ w) => w.mode === 'update');
  assert.strictEqual(upd.keyCol, 'Rule_ID'); assert.strictEqual(upd.row.Rule_ID, 'PR_003'); assert.strictEqual(upd.row.Active, 'FALSE'); assert.strictEqual(upd.row.Rev, 3);
  assert.ok(r.changes.every((/** @type {any} */ c) => c.Entity === 'preference' && c.Source === 'proposal' && c.Proposal_ID === 'P1'));
  assert.deepStrictEqual(r.changes.map((/** @type {any} */ c) => c.Action).sort(), ['create', 'deactivate']);
  assert.strictEqual(r.next.Applied_Change_ID, r.changes[0].Change_ID);
  assert.strictEqual(r.bumpVersion, true);
});

test('preference: formula text guarded (safeText); unknown Supersedes / bad Rule_Json / formula Scope_Value rejected', () => {
  const r = decide(row('preference', { rule: Object.assign({}, prefRule, { Text_DE: '=HYPERLINK("x")' }) }));
  assert.strictEqual(r.writes[0].row.Text_DE[0], "'");
  assert.strictEqual(r.writes[0].row.Scope_Value.charAt(0), 's');
  for (const rule of [Object.assign({}, prefRule, { Supersedes: 'PR_999' }), Object.assign({}, prefRule, { Rule_Json: '{not json' }), Object.assign({}, prefRule, { Scope_Value: '-1' })]) {
    assert.strictEqual(decide(row('preference', { rule })).err.code, 'VALIDATION', JSON.stringify(rule));
  }
});

test('preference: stored rule with out-of-enum fields (pre-fix NL payload) is downgraded to a note rule, not rejected; empty Text_DE falls back to the proposal text', () => {
  // user report (repeat): old pending proposal stored the RAW gateway rule (Scope_Type 'gym', empty Text_DE) -> accept must still work
  const raw = { class: 'rule_preference', after: 'Erste dauerhaft Bizepsmaschine mit gym80 Bizepsmaschine f\u00fcr gym 100',
    rule: { Priority: 'soft', Scope_Type: 'gym', Scope_Value: 'GYM_gym100', Rule_Type: 'require', Rule_Json: { requires: 'gym80 Bizepsmaschine' }, Text_DE: '' } };
  const r = decide(row('preference', raw, { Summary_DE: 'Neue Regel: Erste dauerhaft Bizepsmaschine mit gym80 Bizepsmaschine f\u00fcr gym 100' }));
  assert.ok(r.ok, JSON.stringify(r.err || {}));
  assert.strictEqual(r.writes[0].row.Rule_Type, 'note');
  assert.strictEqual(r.writes[0].row.Scope_Type, 'global');
  assert.strictEqual(r.writes[0].row.Text_DE, 'Erste dauerhaft Bizepsmaschine mit gym80 Bizepsmaschine f\u00fcr gym 100');
  // enum-valid rule is applied unchanged (no silent downgrade)
  const okRule = decide(row('preference', { rule: Object.assign({}, prefRule, { Rule_Type: 'delete' }) }));
  assert.ok(okRule.ok && okRule.writes[0].row.Rule_Type === 'note', 'out-of-enum Rule_Type downgrades to note');
  const kept = decide(row('preference', { rule: prefRule }));
  assert.strictEqual(kept.writes[0].row.Rule_Type, 'exclude');
});

test('horizon targets: update of an existing row (Rev+1) and append of a new one; delta is relative to the current value', () => {
  const r = decide(row('horizon', { changes: [{ weekStart: '2026-11-20', sessionType: 'Pull', muscle: 'Back', delta: 2 }, { weekStart: '2026-11-20', sessionType: 'Upper', muscle: 'Back', target: 4 }] }));
  const u = r.writes.find((/** @type {any} */ w) => w.mode === 'update');
  assert.strictEqual(u.tab, 'HorizonTargets'); assert.strictEqual(u.row.Target_Sets, 10); assert.strictEqual(u.row.Rev, 2);
  const a = r.writes.find((/** @type {any} */ w) => w.mode === 'append');
  assert.strictEqual(a.row.Session_Type, 'Upper'); assert.strictEqual(a.row.Target_Sets, 4); assert.strictEqual(a.row.Rev, 1);
  assert.ok(r.changes.every((/** @type {any} */ c) => c.Entity === 'horizon'));
});

test('horizon targets outside the corridor / caps are rejected (Prinzip 1: session cap 11, week max 20, calves 8), never applied partly', () => {
  const ch = (/** @type {any} */ o) => row('horizon', { changes: [Object.assign({ weekStart: '2026-11-20', sessionType: 'Pull', muscle: 'Back', target: 5 }, o)] });
  assert.strictEqual(decide(ch({ target: 12 })).err.code, 'VALIDATION');
  assert.strictEqual(decide(ch({ muscle: 'Calves', target: 9 })).err.code, 'VALIDATION');
  assert.strictEqual(decide(ch({ target: -1 })).err.code, 'VALIDATION');
  assert.strictEqual(decide(ch({ muscle: 'Quadriceps' })).err.code, 'VALIDATION', 'unknown muscle');
  assert.strictEqual(decide(ch({ weekStart: '2026-11-21' })).err.code, 'VALIDATION', 'week start must be a Friday');
  assert.strictEqual(decide(ch({ sessionType: 'Arms' })).err.code, 'VALIDATION');
  assert.strictEqual(decide(ch({ target: '8' })).err.code, 'VALIDATION', 'target must be a number, not text (date-as-number class)');
  const ctx = ctxBase(); ctx.horizonTargets.push({ Week_Start: '2026-11-20', Session_Type: 'Upper', Muscle: 'Back', Target_Sets: '10', Notes: '', Rev: '1' }, { Week_Start: '2026-11-20', Session_Type: 'FullBody', Muscle: 'Back', Target_Sets: '2', Notes: '', Rev: '1' });
  assert.strictEqual(decide(ch({ target: 9 }), {}, ctx).err.code, 'VALIDATION', 'week sum 9+10+2 = 21 > 20');
  assert.strictEqual(decide(row('horizon', { changes: [] })).err.code, 'VALIDATION');
});

test('review_finding: horizon_adjust applies as horizon targets; preference reuses the preference path; calibration_note / none only acknowledge', () => {
  const hf = decide(row('review_finding', { sessionId: 'S1', finding: { type: 'volume', text_de: 'x' }, suggested_change: { type: 'horizon_adjust', changes: [{ weekStart: '2026-11-20', sessionType: 'Pull', muscle: 'Back', target: 6 }] } }));
  assert.strictEqual(hf.writes[0].tab, 'HorizonTargets');
  const pf = decide(row('review_finding', { sessionId: 'S1', suggested_change: { type: 'preference', rule: prefRule } }));
  assert.strictEqual(pf.writes[0].tab, 'Preferences');
  for (const t of ['calibration_note', 'none']) {
    const r = decide(row('review_finding', { sessionId: 'S1', suggested_change: { type: t } }));
    assert.strictEqual(r.next.Status, 'accepted'); assert.deepStrictEqual(r.writes, []); assert.deepStrictEqual(r.changes, []);
  }
  /* noteOnly parity (review_core.js offers "Gelesen" for these): preference without rule / horizon_adjust without changes must acknowledge, not VALIDATION-fail */
  for (const sc of [{ type: 'preference', detail: 'als Präferenz hinterlegen' }, { kind: 'horizon_adjust', detail: 'x' }, { kind: 'horizon_adjust', changes: [] }]) {
    const r = decide(row('review_finding', { sessionId: 'S1', suggested_change: sc }));
    assert.strictEqual(r.next.Status, 'accepted', JSON.stringify(sc)); assert.deepStrictEqual(r.writes, []); assert.deepStrictEqual(r.changes, []);
  }
  assert.strictEqual(decide(row('review_finding', { sessionId: 'S1', suggested_change: { type: 'delete_everything' } })).err.code, 'VALIDATION');
});

test('session_edit: accept via a direct call is refused (step 0 has no full server apply path for it); defer/decline still work', () => {
  const r = decide(row('session_edit', { op: 'swap' }));
  assert.strictEqual(r.err && r.err.code, 'APPLY_UNAVAILABLE');
  assert.ok(!r.writes && !r.next, 'nothing written on the refused accept');
  assert.strictEqual(decide(row('session_edit', { op: 'swap' }), { decision: 'decline' }).next.Status, 'declined');
  assert.strictEqual(decide(row('session_edit', { op: 'swap' }), { decision: 'defer' }).next.Status, 'deferred');
  assert.deepStrictEqual(ProposalCore.decisionsFor(row('session_edit', {})), ['defer', 'decline'], 'the inbox never offers accept');
});

test('supersedes requires the existing row Active=TRUE: an inactive / already superseded rule cannot be superseded again', () => {
  const ctx = ctxBase();
  ctx.preferences = [{ Rule_ID: 'PR_003', Active: 'FALSE', Rev: '3', Text_DE: 'alt' }];
  const r = decide(row('preference', { rule: Object.assign({ Supersedes: 'PR_003' }, prefRule) }), {}, ctx);
  assert.strictEqual(r.err && r.err.code, 'VALIDATION', 'inactive target row must be refused');
  assert.ok(!r.writes && !r.next, 'nothing written');
  assert.strictEqual(decide(row('preference', { rule: Object.assign({ Supersedes: 'PR_404' }, prefRule) })).err.code, 'VALIDATION', 'missing row still refused');
});

test('supersedes accepts a live-sheet boolean Active=true (Apps Script reads bool cells back as boolean, not the string "TRUE")', () => {
  const ctx = ctxBase();
  ctx.preferences = /** @type {any[]} */ ([{ Rule_ID: 'PR_003', Active: true, Rev: '2', Text_DE: 'alt' }]);
  const r = decide(row('preference', { rule: Object.assign({ Supersedes: 'PR_003' }, prefRule) }), {}, ctx);
  assert.ok(r.ok, 'boolean Active=true must count as active: ' + JSON.stringify(r.err || {}));
  const upd = r.writes.find((/** @type {any} */ x) => x.mode === 'update');
  assert.strictEqual(upd.row.Rule_ID, 'PR_003'); assert.strictEqual(upd.row.Active, 'FALSE');
  // and the other truthy spellings stay accepted, falsy ones refused
  for (const v of /** @type {any[]} */ ([true, 'true', 'TRUE', 'Yes', '1'])) {
    const c2 = ctxBase(); c2.preferences = /** @type {any} */ ([{ Rule_ID: 'PR_003', Active: v, Rev: '2', Text_DE: 'alt' }]);
    assert.ok(decide(row('preference', { rule: Object.assign({ Supersedes: 'PR_003' }, prefRule) }), {}, c2).ok, 'Active=' + JSON.stringify(v) + ' must be accepted');
  }
  for (const v of /** @type {any[]} */ ([false, 'FALSE', '', '0', null])) {
    const c3 = ctxBase(); c3.preferences = /** @type {any} */ ([{ Rule_ID: 'PR_003', Active: v, Rev: '2', Text_DE: 'alt' }]);
    assert.strictEqual(decide(row('preference', { rule: Object.assign({ Supersedes: 'PR_003' }, prefRule) }), {}, c3).err.code, 'VALIDATION', 'Active=' + JSON.stringify(v) + ' must be refused');
  }
});

test('crash replay (ChangeLog rows for this proposal already exist): writes are rebuilt from After_Json, the payload is NOT re-applied (delta must not double-apply, Rev must not bump twice)', () => {
  const ctx = ctxBase();
  ctx.horizonTargets = [{ Week_Start: '2026-11-20', Session_Type: 'Pull', Muscle: 'Back', Target_Sets: '10', Notes: '', Rev: '2' }]; // the crashed attempt already wrote this row
  ctx.changeLog = [{ Change_ID: 'CH_9', Ts: NOW, Entity: 'horizon', Entity_ID: '2026-11-20|Pull|Back', Action: 'update', Before_Json: '{"Target_Sets":8,"Rev":1}', After_Json: JSON.stringify({ Week_Start: '2026-11-20', Session_Type: 'Pull', Muscle: 'Back', Target_Sets: 10, Notes: '', Rev: 2 }), Source: 'proposal', Proposal_ID: 'P1', Reason: 'x' }];
  const r = decide(row('horizon', { changes: [{ weekStart: '2026-11-20', sessionType: 'Pull', muscle: 'Back', delta: 2 }] }), {}, ctx);
  assert.ok(r.ok, JSON.stringify(r.err || {}));
  assert.strictEqual(r.changes.length, 0, 'ChangeLog rows are not appended twice');
  const w = r.writes.find((/** @type {any} */ x) => x.tab === 'HorizonTargets');
  assert.ok(w, 'the replay still returns the write (the adapter re-upserts the same row)');
  assert.strictEqual(w.row.Target_Sets, 10, 'replay rewrites the same after-state (10), not 12');
  assert.strictEqual(w.row.Rev, 2, 'Rev stays 2, not 3');
  assert.strictEqual(r.next.Applied_Change_ID, 'CH_9');
});

test('payload that is not valid JSON -> VALIDATION on accept', () => {
  assert.strictEqual(decide(row('preference', {}, { Payload_Json: '{oops' })).err.code, 'VALIDATION');
});

test('decisionsFor: what the inbox may offer (report none; applicable kinds all three; plan drafts decline only; failed validation never accept)', () => {
  /** @param {any} k @param {any} pl @param {any=} o */
  const d = (k, pl, o) => ProposalCore.decisionsFor(row(k, pl, o));
  assert.deepStrictEqual(d('report', {}), []);
  assert.deepStrictEqual(d('preference', { rule: prefRule }), ['accept', 'defer', 'decline']);
  assert.deepStrictEqual(d('preference', {}, { Validation_Json: '{"passed":false}' }), ['defer', 'decline']);
  assert.deepStrictEqual(d('horizon', { changes: [] }), ['accept', 'defer', 'decline']);
  assert.deepStrictEqual(d('horizon', { scope: 'horizon' }), ['decline']);
  assert.deepStrictEqual(d('daily_plan', planPayload), ['accept', 'defer', 'decline'], 'D-plan: a plan draft is acceptable');
  assert.deepStrictEqual(d('daily_plan', {}), ['decline'], 'D-plan: no session payload = nothing to accept (consistent with decide, never a button that ends in VALIDATION)');
  assert.deepStrictEqual(d('daily_plan', planPayload, { Validation_Json: '{"passed":false}' }), ['defer', 'decline'], 'D-plan: failed validation never offers accept');
  assert.deepStrictEqual(d('session_edit', {}), ['defer', 'decline']);
  assert.deepStrictEqual(d('exercise_alias', { exerciseId: 'EX_seitheben_typed', candidateId: 'EX_lat_raise_cable', alias: 'Seitheben Maschine' }), ['accept', 'defer', 'decline'], 'D149: a mapping with both ids is acceptable');
  assert.deepStrictEqual(d('exercise_alias', {}), ['decline'], 'D149: without ids there is nothing to accept');
  assert.deepStrictEqual(d('exercise_alias', { exerciseId: 'X', candidateId: 'X' }), ['decline'], 'D149: identical ids are not a mapping');
  assert.deepStrictEqual(ProposalCore.decisionsFor(row('review_finding', {}, { Payload_Json: '{bad' })), ['accept', 'defer', 'decline']);
  // every kind offered 'accept' really can be accepted (no button that ends in APPLY_UNAVAILABLE)
  for (const k of ProposalCore.KINDS) {
    const pl = k === 'horizon' ? { changes: [{ weekStart: '2026-11-20', sessionType: 'Pull', muscle: 'Back', target: 6 }] } : k === 'preference' ? { rule: prefRule } : k === 'review_finding' ? { suggested_change: { type: 'none' } } : {};
    if (d(k, pl).includes('accept')) assert.ok(decide(row(k, pl)).ok, k);
  }
});

test('D-plan accept: writes the session as dated PlanSessions template rows (pickTemplate prefers newest Date) + one ChangeLog row', () => {
  const r = decide(row('daily_plan', planPayload));
  assert.ok(r.ok, JSON.stringify(r.err));
  assert.strictEqual(r.writes.length, 1);
  assert.strictEqual(r.writes[0].tab, 'PlanSessions');
  assert.strictEqual(r.writes[0].mode, 'append');
  assert.strictEqual(r.writes[0].row.Date, '2026-11-27');
  assert.strictEqual(r.writes[0].row.Session_Type, 'Pull');
  assert.strictEqual(r.writes[0].row.Exercise_ID, 'EX_lat_raise_cable');
  assert.strictEqual(r.writes[0].row.Sets, 3);
  assert.strictEqual(r.writes[0].row.Rep_Min, '10');
  assert.strictEqual(r.writes[0].row.Rep_Max, '12');
  /* P1-7 + review fixes: all eight req:true PlanSessions columns must be filled — the schema check flagged every applied day plan */
  const tabsP = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs.find((/** @type {any} */ t) => t.tab === 'PlanSessions');
  const reqCols = tabsP.columns.filter((/** @type {any} */ c) => c.req).map((/** @type {any} */ c) => c.name);
  for (const col of reqCols) assert.ok(r.writes[0].row[col] !== '' && r.writes[0].row[col] !== undefined, 'req column filled: ' + col);
  assert.strictEqual(r.writes[0].row.Plan_Kind, 'daily');
  assert.strictEqual(r.writes[0].row.Status, 'planned');
  assert.strictEqual(r.writes[0].row.Horizon_ID, 'DAILY', 'sentinel id: a daily plan has no horizon');
  assert.strictEqual(r.writes[0].row.Plan_Item_ID, 'DAILY_P1_01', 'deterministic id: proposal + position');
  assert.strictEqual(r.writes[0].row.Rev, 1);
  assert.strictEqual(r.changes.length, 1);
  assert.strictEqual(r.changes[0].Entity, 'plan');
  assert.strictEqual(r.next.Status, 'accepted');
});

test('D-plan accept: a MULTI-exercise day plan appends one PlanSessions row per exercise (rowKey by Plan_Item_ID), not one merged row', () => {
  const multi = JSON.parse(JSON.stringify(planPayload));
  multi.sessions[0].rows.push({ exercise_id: 'EX_lat_raise_cable', sets: 2, reps: '12', target_rir: '2', rest_s: 60, superset_with: null, role: 'secondary', note: '' });
  const r = decide(row('daily_plan', multi));
  assert.ok(r.ok, JSON.stringify(r.err));
  assert.strictEqual(r.writes.length, 2, 'both exercises survive as separate rows');
  assert.notStrictEqual(r.writes[0].row.Plan_Item_ID, r.writes[1].row.Plan_Item_ID, 'distinct keys (P1-7 review fix: the pending-merge must not collapse them)');
  assert.deepStrictEqual(r.writes.map((/** @type {any} */ w) => w.row.Pos), [1, 2]);
});

test('D-plan accept refuses an unmapped exercise (assign first) and a bad date / sets count', () => {
  const unmapped = JSON.parse(JSON.stringify(planPayload)); unmapped.sessions[0].rows[0].exercise_id = 'EX_seitheben_typed';
  assert.strictEqual(decide(row('daily_plan', unmapped)).err.code, 'VALIDATION');
  const badDate = JSON.parse(JSON.stringify(planPayload)); badDate.sessions[0].date = '27.11.2026';
  assert.strictEqual(decide(row('daily_plan', badDate)).err.code, 'VALIDATION');
  const badSets = JSON.parse(JSON.stringify(planPayload)); badSets.sessions[0].rows[0].sets = 99;
  assert.strictEqual(decide(row('daily_plan', badSets)).err.code, 'VALIDATION');
  assert.strictEqual(decide(row('daily_plan', { sessions: [] })).err.code, 'VALIDATION');
});

test('D-plan accept accepts an umlaut exercise id (EX_...körper) when it is a mapped catalogue row; formula ids still refused', () => {
  const UML = 'EX_kurzhantel_seitheben_hinter_dem_körper';
  const ctx = ctxBase();
  ctx.exercises.push({ Exercise_ID: UML, Name_DE: 'Kurzhantel Seitheben hinter dem Körper', Mapping_Status: 'mapped', Rev: '1' });
  const withUmlaut = JSON.parse(JSON.stringify(planPayload)); withUmlaut.sessions[0].rows[0].exercise_id = UML;
  const r = decide(row('daily_plan', withUmlaut), undefined, ctx);
  assert.ok(r.ok, JSON.stringify(r.err));
  assert.strictEqual(r.writes[0].row.Exercise_ID, UML, 'full umlaut id written to PlanSessions, not truncated');
  const formula = JSON.parse(JSON.stringify(planPayload)); formula.sessions[0].rows[0].exercise_id = '=EVIL()';
  assert.strictEqual(decide(row('daily_plan', formula), undefined, ctx).err.code, 'VALIDATION', 'formula id refused');
});

test('D-plan crash replay: ChangeLog rows of the proposal rebuild the PlanSessions writes without re-applying the payload', () => {
  const first = decide(row('daily_plan', planPayload));
  const replayCtx = ctxBase(); replayCtx.changeLog = first.changes;
  const again = decide(row('daily_plan', planPayload, { Rev: '4' }), { baseRev: 4 }, replayCtx);
  assert.ok(again.ok && again.writes.length === 1 && again.writes[0].tab === 'PlanSessions', 'replay rebuilds the write from ChangeLog');
});

test('reviewer verdict reject / offered=false: accept is refused server-side in decide() (not only hidden in the inbox); decline/defer stay possible', () => {
  const rej = row('preference', { rule: prefRule }, { Validation_Json: '{"passed":true,"review":{"state":"done","verdict":"reject","findings":[],"summary_de":"x","downgraded":false,"offered":false,"model":"m"}}' });
  const r = decide(rej);
  assert.strictEqual(r.err && r.err.code, 'VALIDATION', 'a reject verdict must block accept in decide() itself');
  assert.ok(!r.writes && !r.next, 'nothing written on the refused accept');
  assert.strictEqual(decide(rej, { decision: 'decline' }).next.Status, 'declined');
  assert.strictEqual(decide(rej, { decision: 'defer' }).next.Status, 'deferred');
  const noOffer = row('preference', { rule: prefRule }, { Validation_Json: '{"passed":true,"review":{"state":"done","verdict":"accept","offered":false}}' });
  assert.strictEqual(decide(noOffer).err.code, 'VALIDATION', 'offered=false alone (even with verdict accept) blocks accept');
  const rev = row('preference', { rule: prefRule }, { Validation_Json: '{"passed":true,"review":{"state":"done","verdict":"revise","offered":true}}' });
  assert.ok(decide(rev).ok, 'revise with offered=true may still be accepted');
  assert.deepStrictEqual(ProposalCore.decisionsFor(rej), ['defer', 'decline'], 'the inbox never offers accept on a reject');
  assert.deepStrictEqual(ProposalCore.decisionsFor(noOffer), ['defer', 'decline'], 'the inbox never offers accept when offered=false');
});

test('horizon week-sum check evaluates only the (week, muscle) pairs the proposal touches; an over-limit week elsewhere does not block', () => {
  const ctx = ctxBase();
  ctx.horizonTargets.push(
    { Week_Start: '2026-11-27', Session_Type: 'Pull', Muscle: 'Back', Target_Sets: '15', Notes: '', Rev: '1' },
    { Week_Start: '2026-11-27', Session_Type: 'Upper', Muscle: 'Back', Target_Sets: '10', Notes: '', Rev: '1' }); // week 2026-11-27 Back sums to 25 > 20, NOT touched by the proposal below
  const ok = decide(row('horizon', { changes: [{ weekStart: '2026-11-20', sessionType: 'Pull', muscle: 'Back', delta: 2 }] }), {}, ctx);
  assert.ok(ok.ok, 'an unrelated over-limit week must not block the proposal: ' + JSON.stringify(ok.err || {}));
  assert.strictEqual(ok.writes[0].row.Target_Sets, 10);
  const touched = decide(row('horizon', { changes: [{ weekStart: '2026-11-27', sessionType: 'Pull', muscle: 'Back', target: 11 }] }), {}, ctx); // 11 + 10 = 21 > 20
  assert.strictEqual(touched.err && touched.err.code, 'VALIDATION', 'a touched over-limit (week, muscle) pair still blocks');
});

if (failed) { console.log(failed + ' proposal_core test(s) failed'); process.exit(1); }
test('Api_proposals.gs: guarded public endpoint, validates input, one lock, Proposals row written LAST, bootstrap bump after the lock', () => {
  const fs = require('fs'), path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_proposals.gs'), 'utf8');
  const pub = src.slice(src.indexOf('function api_decideProposal'));
  assert.ok(/Api_guardCall_\(function/.test(pub) && /VALIDATION/.test(pub) && /ApiProp_decide_\(/.test(pub));
  const dec = src.slice(src.indexOf('function ApiProp_decide_'), src.indexOf('function api_decideProposal'));
  assert.strictEqual((dec.match(/ApiJobs_withLock_\(/g) || []).length, 1, 'exactly one lock section (locks are not reentrant)');
  assert.ok(dec.indexOf("ApiJobs_writeRow_(ss, 'Proposals'") > dec.indexOf('ApiProp_upsertMany_(') && dec.indexOf("ApiJobs_writeRow_(ss, 'Proposals'") > dec.indexOf("ApiJobs_appendRows_(ss, 'ChangeLog'"), 'status last');
  assert.ok(dec.indexOf('Api_bumpVersion_()') > dec.indexOf('});'), 'bump outside the lock');
  assert.ok(!/ApiJobs_enqueue_|LlmCore|UrlFetch/.test(src.replace(/^\s*\/\/.*$/gm, '')), 'no gateway/enqueue inside the decide path');
  assert.strictEqual((src.match(/^function (?!ApiProp_|api_decideProposal|api_assignExercise|api_exerciseOptions|api_createExercise|api_aliasExercise)/gm) || []).length, 0, 'only ApiProp_ helpers + the public endpoints (shared global scope)');
});

test('D159: the planner payload shape ({plan:{sessions:[...]}}) is accepted and offers accept (user report 28.11.2026: plan OK but only Verwerfen)', () => {
  const plannerPayload = { scope: 'daily', schemaV: 1, plan: JSON.parse(JSON.stringify(planPayload.sessions ? { sessions: planPayload.sessions } : { sessions: [] })), params: { date: '2026-11-27' } };
  plannerPayload.plan = { schemaV: 1, scope: 'daily', sessions: planPayload.sessions, assumptions: [] };
  assert.deepStrictEqual(ProposalCore.decisionsFor(row('daily_plan', plannerPayload)), ['accept', 'defer', 'decline'], 'planner shape offers accept');
  const r = decide(row('daily_plan', plannerPayload));
  assert.ok(r.ok, JSON.stringify(r.err));
  assert.strictEqual(r.writes.length, 1);
  assert.strictEqual(r.writes[0].tab, 'PlanSessions');
  assert.strictEqual(r.writes[0].row.Exercise_ID, 'EX_lat_raise_cable');
  assert.strictEqual(r.next.Status, 'accepted');
});

test('D160: exercise_alias accept creates the missing Exercises row (plan-invented id, user report 28.11.2026: "existiert nicht im Katalog") directly mapped', () => {
  const r = decide(row('exercise_alias', { exerciseId: 'EX_kurzhantel_seitheben_hinter_dem_koerper', candidateId: 'EX_lat_raise_cable', alias: 'Kurzhantel-Seitheben' }));
  assert.ok(r.ok, JSON.stringify(r.err));
  const app = r.writes.find((/** @type {any} */ w) => w.tab === 'Exercises');
  assert.strictEqual(app.mode, 'append');
  assert.strictEqual(app.row.Exercise_ID, 'EX_kurzhantel_seitheben_hinter_dem_koerper');
  assert.strictEqual(app.row.Mapping_Status, 'mapped');
  assert.strictEqual(app.row.Mapping_Candidate, 'EX_lat_raise_cable');
  assert.strictEqual(app.row.Name_DE, 'kurzhantel seitheben hinter dem koerper');
  assert.strictEqual(app.row.Typed_As, 'EX_kurzhantel_seitheben_hinter_dem_koerper');
  const al = r.writes.find((/** @type {any} */ w) => w.tab === 'ExerciseAlias');
  assert.strictEqual(al.row.Alias_Norm, 'Kurzhantel-Seitheben');
  assert.strictEqual(al.row.Exercise_ID, 'EX_lat_raise_cable');
  assert.ok(r.changes.some(function (/** @type {any} */ c) { return c.Entity === 'exercise' && c.Action === 'create'; }), 'ChangeLog create row');
  assert.strictEqual(r.next.Status, 'accepted');
});

test('exercise_alias edge cases: symbol-only id refused, 64-char id accepted / 65 refused, formula-leading alias stored escaped', () => {
  const base = { candidateId: 'EX_lat_raise_cable', alias: 'Alias' };
  assert.strictEqual(decide(row('exercise_alias', Object.assign({ exerciseId: '§' }, base))).err.code, 'VALIDATION', 'symbol-only id refused');
  assert.strictEqual(decide(row('exercise_alias', Object.assign({ exerciseId: '=EVIL()' }, base))).err.code, 'VALIDATION', 'formula id refused');
  const id64 = 'EX_' + 'a'.repeat(61); // 64 chars total: at the limit
  assert.strictEqual(id64.length, 64);
  const ok64 = decide(row('exercise_alias', { exerciseId: id64, candidateId: 'EX_lat_raise_cable', alias: 'x' }));
  assert.ok(ok64.ok, '64-char id accepted: ' + JSON.stringify(ok64.err || {}));
  const id65 = 'EX_' + 'a'.repeat(62);
  assert.strictEqual(decide(row('exercise_alias', { exerciseId: id65, candidateId: 'EX_lat_raise_cable', alias: 'x' })).err.code, 'VALIDATION', '65-char id refused');
  const inj = decide(row('exercise_alias', { exerciseId: 'EX_neu_1', candidateId: 'EX_lat_raise_cable', alias: '=SUM(A1)' }));
  assert.ok(inj.ok, 'safeText escapes instead of refusing');
  assert.strictEqual(inj.writes.find((/** @type {any} */ w) => w.tab === 'ExerciseAlias').row.Alias_Norm, "'=SUM(A1)", 'formula-leading alias stored escaped with a leading apostrophe');
});

test('workflow: accept exercise_alias for an unmapped plan-invented id, then the daily_plan referencing it is accepted (shared ctx)', () => {
  const ctx = ctxBase();
  const UML = 'EX_kurzhantel_seitheben_hinter_dem_körper';
  const aliasRes = decide(row('exercise_alias', { exerciseId: UML, candidateId: 'EX_lat_raise_cable', alias: 'Kurzhantel-Seitheben hinter dem Körper' }), undefined, ctx);
  assert.ok(aliasRes.ok, JSON.stringify(aliasRes.err));
  // the adapter applied the writes; mirror them into the ctx the next decide sees
  for (const w of aliasRes.writes) {
    if (w.tab === 'Exercises' && w.mode === 'append') ctx.exercises.push(w.row);
    if (w.tab === 'ExerciseAlias') ctx.aliases.push(w.row);
  }
  const withNew = JSON.parse(JSON.stringify(planPayload)); withNew.sessions[0].rows[0].exercise_id = UML;
  const planRes = decide(row('daily_plan', withNew), undefined, ctx);
  assert.ok(planRes.ok, 'daily_plan accepted after the alias mapped the umlaut id: ' + JSON.stringify(planRes.err || {}));
  assert.strictEqual(planRes.writes[0].row.Exercise_ID, UML, 'full unicode id written, not slugged');
});

// ---------- D184 principle_param (RuleParams apply, evidence-pack candidates) ----------

test('D184 principle_param accept updates the ONE active RuleParams row in place (Rev+1, Valid_From=today, Status active), ChangeLog entry entity rule_param', () => {
  const ctx = ctxBase();
  ctx.ruleParams = [{ Param_ID: 'hard_set.max_rir', Scope: 'global', Value: '4', Unit: 'rir', Principle_ID: 'PRI_volume', Valid_From: '2026-11-08', Status: 'active', Rev: '1' }];
  const res = decide(row('principle_param', { param: { paramId: 'hard_set.max_rir', scope: 'global', value: 3, unit: 'rir' } }), undefined, ctx);
  assert.ok(res.ok, JSON.stringify(res.err));
  assert.strictEqual(res.writes.length, 1);
  assert.strictEqual(res.writes[0].tab, 'RuleParams');
  assert.strictEqual(res.writes[0].mode, 'update');
  assert.strictEqual(res.writes[0].keyCol, 'Param_ID|Scope');
  assert.strictEqual(res.writes[0].row.Value, 3);
  assert.strictEqual(res.writes[0].row.Rev, 2);
  assert.strictEqual(res.writes[0].row.Valid_From, '2026-11-15');
  assert.strictEqual(res.writes[0].row.Status, 'active');
  assert.strictEqual(res.changes.length, 1);
  assert.strictEqual(res.changes[0].Entity, 'rule_param');
  assert.strictEqual(res.changes[0].Entity_ID, 'hard_set.max_rir|global');
  assert.strictEqual(res.next.Status, 'accepted');
  assert.strictEqual(res.bumpVersion, true);
});

test('D184 principle_param refusals: unknown param, same value, invalid id, non-numeric value; decisionsFor offers accept only with a valid payload', () => {
  const ctx = ctxBase();
  ctx.ruleParams = [{ Param_ID: 'hard_set.max_rir', Scope: 'global', Value: '4', Unit: 'rir', Principle_ID: 'PRI_volume', Valid_From: '2026-11-08', Status: 'active', Rev: '1' }];
  assert.strictEqual(decide(row('principle_param', { param: { paramId: 'nope', scope: 'global', value: 3 } }), undefined, ctx).err.code, 'VALIDATION');
  assert.strictEqual(decide(row('principle_param', { param: { paramId: 'hard_set.max_rir', scope: 'global', value: 4 } }), undefined, ctx).err.code, 'VALIDATION');
  assert.strictEqual(decide(row('principle_param', { param: { paramId: '-bad', scope: 'global', value: 3 } }), undefined, ctx).err.code, 'VALIDATION');
  assert.strictEqual(decide(row('principle_param', { param: { paramId: 'hard_set.max_rir', scope: 'global', value: 'x' } }), undefined, ctx).err.code, 'VALIDATION');
  assert.strictEqual(decide(row('principle_param', {}), undefined, ctx).err.code, 'VALIDATION');
  assert.deepStrictEqual(ProposalCore.decisionsFor(row('principle_param', { param: { paramId: 'hard_set.max_rir', scope: 'global', value: 3 } })), ['accept', 'defer', 'decline']);
  assert.deepStrictEqual(ProposalCore.decisionsFor(row('principle_param', {})), ['decline']);
});

test('D184 crash replay: a ChangeLog rule_param row rebuilds the RuleParams update instead of re-applying the payload', () => {
  const after = { Param_ID: 'hard_set.max_rir', Scope: 'global', Value: 3, Unit: 'rir', Principle_ID: 'PRI_volume', Valid_From: '2026-11-15', Status: 'active', Rev: 2 };
  const ctx = ctxBase();
  ctx.ruleParams = [{ Param_ID: 'hard_set.max_rir', Scope: 'global', Value: '4', Unit: 'rir', Principle_ID: 'PRI_volume', Valid_From: '2026-11-08', Status: 'active', Rev: '1' }];
  ctx.changeLog = [{ Change_ID: 'CH1', Source: 'proposal', Proposal_ID: 'P1', Entity: 'rule_param', Action: 'update', After_Json: JSON.stringify(after) }];
  const res = decide(row('principle_param', { param: { paramId: 'hard_set.max_rir', scope: 'global', value: 3 } }), undefined, ctx);
  assert.ok(res.ok, JSON.stringify(res.err));
  assert.strictEqual(res.writes.length, 1, 'replay rebuilds exactly the RuleParams update');
  assert.strictEqual(res.writes[0].tab, 'RuleParams');
  assert.strictEqual(res.writes[0].row.Value, 3);
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('proposal_core tests passed');
