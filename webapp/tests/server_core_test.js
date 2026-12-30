// @ts-check
'use strict';
/** MIG-30 server core: envelope, validateOp, planBatch (idempotency, natural key, replay). Usage: node tests/server_core_test.js */
const assert = require('assert');
const ApiCore = require('../server/api_core.js');
const LearningCore = require('../server/learning_core.js');
const { planContent } = require('../rules/planContent.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { applyReadiness } = require('../rules/applyReadiness.js');
const { weekOf } = require('../rules/volumeWeek.js');
const tabs = require('../schema/tabs.json');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** @type {Record<string, string[]>} */
const columns = {};
for (const t of tabs.tabs) columns[t.tab] = t.columns.map((/** @type {{name:string}} */ c) => c.name);
const schema = {
  params: { 'weight.range.min': -150, 'weight.range.max': 400, 'hard_set.max_rir': 4 },
  rules: { parseWeight, applyReadiness, weekOf },
  assistedIds: /** @type {Record<string, boolean>} */ ({}),
};
/** @type {Array<{key:string,cols:string[]}>} */ const dropped = [];
/** @type {string[][]} */ const seenCols = [];
ApiCore.trackDroppedKeys(dropped, seenCols); // pitfall 43: a key the tabs.json header lacks is dropped silently by toRow; checked at the end
const NOW = '2026-11-10T10:00:00.000Z';
const ctx = { columns, schema, nowIso: NOW };
const emptyState = () => ({ opIds: /** @type {Record<string, string>} */ ({}), naturalKeys: /** @type {string[]} */ ([]), sessionIds: /** @type {string[]|undefined} */ (undefined), readinessIds: /** @type {string[]|undefined} */ (undefined) });

/** @param {string} opId @param {Record<string, any>} [over] @param {string} [type] */
const setOp = (opId, over, type) => ({
  opId, type: type || 'set_log', createdAt: NOW,
  payload: { sessionId: 'SES1', slotId: 'SL1', date: '2026-11-10', setNo: 1, exerciseId: 'EX_bench', exerciseTyped: 'Bankdrücken', role: 'top', weightRaw: '62,5', reps: 8, rir: 2, ...(over || {}) },
});

/** Applies a plan to a state the way Api.gs would (OpsDedup rows -> opIds, set rows -> naturalKeys). @param {ReturnType<typeof ApiCore.planBatch>} plan @param {ReturnType<typeof emptyState>} st */
function applyPlan(plan, st) {
  for (const r of plan.dedupRows) st.opIds[String(r[0])] = String(r[2]);
  const iS = columns.Sets.indexOf('Session_ID'), iSl = columns.Sets.indexOf('Slot_ID'), iN = columns.Sets.indexOf('Set_No'), iSt = columns.Sets.indexOf('Status');
  for (const r of plan.appends.Sets || []) st.naturalKeys.push((r[iSt] === 'skipped' ? 'skip:' : '') + r[iS] + '|' + r[iSl] + '|' + r[iN]);
  if (st.sessionIds) for (const r of plan.appends.Sessions || []) st.sessionIds.push(String(r[columns.Sessions.indexOf('Session_ID')]));
  if (st.readinessIds) for (const r of plan.appends.Readiness || []) st.readinessIds.push(String(r[columns.Readiness.indexOf('Readiness_ID')]));
}

test('snapshot persists once and additions/swaps respect training-week history', () => {
  const snap = { date: '2026-11-10', exercises: [{ exerciseId: 'EX_bench', sets: 3, targetRir: 2 }] };
  const start = { opId: 'snapstart', type: 'session_start', payload: { sessionId: 'SES1', date: snap.date, sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60, planSnapshot: snap } };
  const batch = ApiCore.planBatch([start], emptyState(), ctx);
  assert.strictEqual(batch.results[0].status, 'acked');
  assert.deepStrictEqual(JSON.parse(batch.appends.Sessions[0][columns.Sessions.indexOf('Plan_Snapshot_Json')]), snap);
  const st = Object.assign(emptyState(), { sessionDates: { SES1: snap.date }, weekExerciseDates: { EX_bench: ['2026-11-09'] } });
  const repeat = ApiCore.planBatch([setOp('swap', {}, 'set_add')], st, ctx); // B7: a performed repeat is a fact: stored with a warning, never rejected
  assert.strictEqual(repeat.results[0].status, 'acked');
  assert.strictEqual((repeat.appends.Sets || []).length, 1);
  assert.ok(/** @type {any} */ (repeat.results[0]).stored.warnings.some((/** @type {any} */ w) => w.code === 'week_repeat'), 'warns about the week repeat');
  const same = Object.assign(emptyState(), { sessionDates: { SES1: snap.date }, weekExerciseDates: { EX_bench: [snap.date, '2026-11-05'] } });
  assert.strictEqual(ApiCore.planBatch([setOp('same', {}, 'set_add')], same, ctx).results[0].status, 'acked');
  const replay = Object.assign(emptyState(), { sessionIds: ['SES1'] });
  assert.strictEqual(ApiCore.planBatch([start], replay, ctx).results[0].status, 'duplicate');
});

test('B7: offline/retro sets, old duplicates and corrections of historical sets are stored with a warning, an unplanned exercise_add warns too', () => {
  const st = Object.assign(emptyState(), { sessionDates: { SES1: '2026-11-10' }, weekExerciseDates: { EX_bench: ['2026-11-09', '2026-11-10'] } });
  for (const type of ['set_log', 'set_add', 'set_edit']) {
    const r = ApiCore.planBatch([setOp('o_' + type, { supersedesId: type === 'set_edit' ? 'S_old' : '' }, type)], st, ctx);
    assert.strictEqual(r.results[0].status, 'acked', type);
    assert.strictEqual((r.appends.Sets || []).length, 1, type);
  }
  const add = ApiCore.planBatch([{ opId: 'ea1', type: 'exercise_add', createdAt: NOW, payload: { sessionId: 'SES1', slotId: 'SLX', exerciseId: 'EX_bench', exerciseTyped: 'Bankdrücken', sets: 3 } }], st, ctx);
  assert.strictEqual(add.results[0].status, 'acked');
  assert.ok(/** @type {any} */ (add.results[0]).stored.warnings.some((/** @type {any} */ w) => w.code === 'week_repeat'));
  const none = Object.assign(emptyState(), { sessionDates: { SES1: '2026-11-10' }, weekExerciseDates: { EX_bench: ['2026-11-10'] } });
  const clean = ApiCore.planBatch([setOp('clean', {}, 'set_add')], none, ctx);
  assert.ok(!((/** @type {any} */ (clean.results[0]).stored.warnings || []).some((/** @type {any} */ w) => w.code === 'week_repeat')), 'same day is no repeat');
});

test('B8: ApiOpsCore.performedDates builds the bootstrap week history (alias, superseded/skipped/warmup out, only dates since the cut-off)', () => {
  const OpsCore = require('../server/api_ops_core.js');
  const rows = [
    { Set_ID: 'S1', Exercise_ID: 'EX_a', Date: '2026-11-10', Role: 'work', Status: 'done' },
    { Set_ID: 'S2', Exercise_ID: '', Exercise_Typed: 'Rudern', Date: '2026-11-09', Role: 'work', Status: 'done' },
    { Set_ID: 'S3', Exercise_ID: 'EX_a', Date: '2026-11-08', Role: 'warmup', Status: 'done' },
    { Set_ID: 'S4', Exercise_ID: 'EX_b', Date: '2026-11-08', Role: 'work', Status: 'skipped' },
    { Set_ID: 'S5', Exercise_ID: 'EX_c', Date: '2026-11-08', Role: 'work', Status: 'done' }, { Set_ID: 'S6', Exercise_ID: 'EX_c', Date: '2026-11-08', Role: 'work', Status: 'done', Supersedes_ID: 'S5' },
    { Set_ID: 'S7', Exercise_ID: 'EX_old', Date: '2026-09-01', Role: 'work', Status: 'done' }, { Set_ID: 'S8', Exercise_ID: 'EX_a', Date: '2026-11-10', Role: 'work', Status: 'done' }];
  const out = OpsCore.performedDates(rows, { rudern: 'EX_row' }, '2026-10-01', (/** @type {any} */ v) => String(v));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out)), { EX_a: ['2026-11-10'], EX_row: ['2026-11-09'], EX_c: ['2026-11-08'] });
});

test('envelope shape for ok and error, German msg default', () => {
  const c = { schemaV: 1, rulesHash: 'h', nowIso: NOW };
  assert.deepStrictEqual(ApiCore.envelope(true, { a: 1 }, null, false, c), { ok: true, data: { a: 1 }, err: null, retryable: false, schemaV: 1, rulesHash: 'h', serverTs: NOW });
  const e = ApiCore.envelope(false, null, { code: 'LOCK_BUSY' }, true, c);
  assert.deepStrictEqual(Object.keys(e), ['ok', 'data', 'err', 'retryable', 'schemaV', 'rulesHash', 'serverTs']);
  assert.strictEqual(e.err && e.err.msg, 'Gerade beschäftigt, ich versuche es nochmal.');
  assert.strictEqual(e.retryable, true);
  for (const code of ['FORBIDDEN', 'VALIDATION', 'LOCK_BUSY', 'TIMEOUT', 'CLIENT_STALE', 'STALE_REV', 'NOT_FOUND', 'INTERNAL']) assert.ok(ApiCore.ERR_MSG[code], code);
});

test('validateOp: reps 0-50, RIR 0-5, enums, required ids', () => {
  const v = (/** @type {Record<string, any>} */ o) => ApiCore.validateOp(setOp('o1', o), schema);
  assert.ok(v({ reps: 0 }).ok && v({ reps: 50 }).ok);
  assert.ok(!v({ reps: 51 }).ok && !v({ reps: -1 }).ok && !v({ reps: 1.5 }).ok && !v({ reps: 'x' }).ok);
  assert.ok(v({ rir: 0 }).ok && v({ rir: 5 }).ok && v({ rir: '' }).ok);
  assert.ok(!v({ rir: 6 }).ok && !v({ rir: -1 }).ok);
  assert.ok(!v({ role: 'bogus' }).ok && !v({ date: '10.11.2026' }).ok && !v({ setNo: 0 }).ok && !v({ sessionId: '' }).ok);
  assert.ok(!ApiCore.validateOp({ opId: '', type: 'set_log', payload: {} }, schema).ok);
  assert.ok(!ApiCore.validateOp({ opId: 'x', type: 'nonsense', payload: {} }, schema).ok);
  const r = v({ reps: 99 });
  assert.ok(!r.ok && r.err.code === 'VALIDATION' && /Wiederholungen/.test(r.err.msg));
});

test('validateOp: weight via parseWeight, raw kept, never rejected', () => {
  const ok = ApiCore.validateOp(setOp('o', { weightRaw: '62,5' }), schema);
  assert.ok(ok.ok && ok.p.weightRaw === '62,5' && ok.p.weightKg === 62.5 && ok.p.weightParse === 'ok');
  const multi = ApiCore.validateOp(setOp('o', { weightRaw: '62,5;52,5' }), schema);
  assert.ok(multi.ok && multi.p.weightParse === 'multi' && multi.p.weightKg === '');
  const neg = ApiCore.validateOp(setOp('o', { weightRaw: '-20' }), schema);
  assert.ok(neg.ok && neg.p.weightParse === 'negative' && neg.p.weightRaw === '-20'); // numeric raw is not apostrophe-prefixed
});

test('learning provenance: missing legacy client source stays unknown, explicit manual and automatic sources are preserved', () => {
  const legacy = ApiCore.validateOp(setOp('legacy'), schema);
  assert.ok(legacy.ok && legacy.p.feedbackSource === 'unknown');
  const manual = ApiCore.validateOp(setOp('manual', { feedbackSource: 'user_manual' }), schema);
  assert.ok(manual.ok && manual.p.feedbackSource === 'user_manual');
  const automatic = ApiCore.validateOp(setOp('automatic', { deviation: true }), schema);
  assert.ok(automatic.ok && automatic.p.feedbackSource === 'automatic_loadcheck');
  assert.ok(!ApiCore.validateOp(setOp('bad', { feedbackSource: 'guessed' }), schema).ok);
  const planned = ApiCore.planBatch([setOp('manual-row', { feedbackSource: 'user_manual' })], emptyState(), ctx);
  assert.strictEqual(planned.appends.Sets[0][columns.Sets.indexOf('Feedback_Source')], 'user_manual');
});

test('safeText: formula injection guard and caps', () => {
  for (const s of ['=1+1', '+SUM(A1)', '-2+3', '@cmd']) assert.strictEqual(ApiCore.safeText(s), "'" + s);
  assert.strictEqual(ApiCore.safeText('Bankdrücken'), 'Bankdrücken');
  assert.strictEqual(ApiCore.safeText('x'.repeat(300)).length, 200);
  assert.strictEqual(ApiCore.safeText(null), '');
  const p = ApiCore.planBatch([setOp('o1', { notes: '=HYPERLINK("x")', exerciseTyped: '+evil' })], emptyState(), ctx);
  const row = p.appends.Sets[0];
  assert.strictEqual(row[columns.Sets.indexOf('Notes')], "'=HYPERLINK(\"x\")");
  assert.strictEqual(row[columns.Sets.indexOf('Exercise_Typed')], "'+evil");
  const txt = ApiCore.planBatch([setOp('o2', { weightRaw: '=2+2' })], emptyState(), ctx);
  assert.strictEqual(txt.appends.Sets[0][columns.Sets.indexOf('Weight_Raw')], "'=2+2");
});

test('planBatch: same opId twice in one batch -> second duplicate with stored result', () => {
  const p = ApiCore.planBatch([setOp('o1'), setOp('o1')], emptyState(), ctx);
  assert.deepStrictEqual(p.results.map((r) => r.status), ['acked', 'duplicate']);
  assert.deepStrictEqual(p.results[1].stored, p.results[0].stored);
  assert.strictEqual(p.appends.Sets.length, 1);
  assert.strictEqual(p.dedupRows.length, 1);
});

test('planBatch: known opId in state -> duplicate with parsed stored result, no rows', () => {
  const st = emptyState();
  st.opIds.o9 = JSON.stringify({ rowRef: { tab: 'Sets', id: 'S_o9' } });
  const p = ApiCore.planBatch([setOp('o9')], st, ctx);
  assert.strictEqual(p.results[0].status, 'duplicate');
  assert.deepStrictEqual(p.results[0].stored, { rowRef: { tab: 'Sets', id: 'S_o9' } });
  assert.deepStrictEqual(p.appends, {});
});

test('planBatch: re-keyed retry (new opId, same natural key) -> duplicate, no row; also within one batch', () => {
  const st = emptyState();
  st.naturalKeys.push('SES1|SL1|1');
  const p = ApiCore.planBatch([setOp('new1'), setOp('new2', { setNo: 2 }), setOp('new3', { setNo: 2 })], st, ctx);
  assert.deepStrictEqual(p.results.map((r) => r.status), ['duplicate', 'acked', 'duplicate']);
  assert.strictEqual(p.appends.Sets.length, 1);
  assert.strictEqual(p.dedupRows.length, 3); // the re-keyed opIds are remembered too
  const a = ApiCore.planBatch([setOp('x', { setNo: 3 }, 'set_add')], emptyState(), ctx);
  assert.strictEqual(a.appends.Sets[0][columns.Sets.indexOf('Status')], 'unplanned');
  const a2 = ApiCore.planBatch([setOp('y', { setNo: 3 }, 'set_add')], { opIds: {}, naturalKeys: ['SES1|SL1|3'] }, ctx);
  assert.strictEqual(a2.results[0].status, 'duplicate');
});

test('planBatch: set_edit writes Supersedes_ID and is not deduped by natural key', () => {
  const st = emptyState();
  st.naturalKeys.push('SES1|SL1|1');
  const p = ApiCore.planBatch([setOp('e1', { supersedesId: 'S_o1', reps: 9 }, 'set_edit'), setOp('e2', { supersedesId: 'S_e1', reps: 10 }, 'set_edit')], st, ctx);
  assert.deepStrictEqual(p.results.map((r) => r.status), ['acked', 'acked']);
  const iSup = columns.Sets.indexOf('Supersedes_ID'), iId = columns.Sets.indexOf('Set_ID');
  assert.strictEqual(p.appends.Sets[0][iSup], 'S_o1');
  assert.strictEqual(p.appends.Sets[1][iSup], 'S_e1');
  assert.strictEqual(p.appends.Sets[0][iId], 'S_e1');
  assert.ok(ApiCore.planBatch([setOp('e3', {}, 'set_edit')], emptyState(), ctx).results[0].status === 'rejected'); // supersedesId required
});

test('planBatch: unimplemented type rejected NOT_IMPLEMENTED without blocking others', () => {
  const p = ApiCore.planBatch([{ opId: 'b1', type: 'body_week', payload: { weights: [80] } }, setOp('o1'), { opId: 'b2', type: 'bogus_type', payload: {} }], emptyState(), ctx);
  assert.deepStrictEqual(p.results.map((r) => r.status), ['rejected', 'acked', 'rejected']);
  assert.strictEqual(p.results[0].err && p.results[0].err.code, 'NOT_IMPLEMENTED');
  assert.strictEqual(p.results[0].err && p.results[0].err.retryable, false);
  assert.strictEqual(p.appends.Sets.length, 1);
  assert.strictEqual(p.dedupRows.length, 1);
});

test('planBatch: partial failure, one invalid op does not block the rest', () => {
  const p = ApiCore.planBatch([setOp('o1', { reps: 99 }), setOp('o2', { setNo: 2 })], emptyState(), ctx);
  assert.deepStrictEqual(p.results.map((r) => r.status), ['rejected', 'acked']);
  assert.strictEqual(p.results[0].err && p.results[0].err.code, 'VALIDATION');
});

test('planBatch: set_skip, session_start, session_finish, readiness', () => {
  const ops = [
    { opId: 's1', type: 'session_start', payload: { sessionId: 'SES1', date: '2026-11-10', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60 } },
    { opId: 'r1', type: 'readiness', payload: { sleep: 'C', energy: 3, flag: false, date: '2026-11-10', sessionId: 'SES1' } },
    { ...setOp('k1', { setNo: 4 }, 'set_skip') },
    { opId: 'f1', type: 'session_finish', payload: { sessionId: 'SES1', sessionMin: 55 } },
  ];
  const p = ApiCore.planBatch(ops, emptyState(), ctx);
  assert.deepStrictEqual(p.results.map((r) => r.status), ['acked', 'acked', 'acked', 'acked']);
  assert.strictEqual(p.appends.Sets[0][columns.Sets.indexOf('Status')], 'skipped');
  assert.strictEqual(p.appends.Sessions[0][columns.Sessions.indexOf('Week_Start')], '2026-11-06');
  assert.strictEqual(p.appends.Readiness[0][columns.Readiness.indexOf('Code')], 'C3');
  assert.deepStrictEqual(JSON.parse(p.appends.Readiness[0][columns.Readiness.indexOf('Adjustment_Json')]), { noTopSetIncrease: true, dropSetPerExercise: true });
  assert.deepStrictEqual(p.updates, [{ tab: 'Sessions', keyCol: 'Session_ID', key: 'SES1', values: { Status: 'finished', Ended_At: NOW, Session_Min: 55, Session_RPE: '', Rev: 2,
    Summary_Json: '{"learning":{"planSnapshotId":"","verified":false,"reason":"no_plan_snapshot"},"feedback":{"durationSource":"user_entered","rpeSource":"user_entered"}}' } }]);
});

test('session_start recomputes plan content and rejects stale snapshot context', () => {
  const plan = { date: '2026-11-10', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60, exercises: [{ exerciseId: 'EX_A', sets: [{ weightKg: 50, reps: 10 }] }] };
  const packed = LearningCore.planSnapshot({ plan, date: plan.date, sessionType: plan.sessionType, gymId: plan.gymId, timeBudgetMin: 60,
    estimatedMinutes: 60, baselineEstimatedMinutes: 60, params: {}, planStructure: 'A', plannedSetCount: 1, planItems: [], learningContextKey: 'ctx', verified: true,
    revisions: { evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p' } });
  const start = (/** @type {any} */ content) => ({ opId: 'snapshot-start', type: 'session_start', payload: { sessionId: 'SES1', date: plan.date, sessionType: plan.sessionType, gymId: plan.gymId, timeBudgetMin: 60, planSnapshotId: packed.id, planContent: content } });
  const learningCtx = { ...ctx, learningSnapshots: { [packed.id]: packed }, learningContext: { mode: 'active', key: 'ctx' } };
  const good = ApiCore.planBatch([start(planContent(plan))], emptyState(), learningCtx);
  assert.strictEqual(good.results[0].stored.learningSnapshot.verified, true, JSON.stringify(good.results[0]));
  const summary = JSON.parse(good.appends.Sessions[0][columns.Sessions.indexOf('Summary_Json')]);
  assert.strictEqual(summary.learning.verified, true);
  assert.strictEqual(summary.learning.planHash, packed.snapshot.planHash);
  const changed = planContent(plan); changed.exercises[0].sets[0].reps = 99;
  const bad = ApiCore.planBatch([start(changed)], emptyState(), learningCtx);
  assert.strictEqual(bad.results[0].stored.learningSnapshot.verified, false);
  assert.strictEqual(bad.results[0].stored.learningSnapshot.reason, 'plan_content_mismatch');
  const stale = ApiCore.planBatch([start(planContent(plan))], emptyState(), { ...learningCtx, learningContext: { mode: 'active', key: 'new-context' } });
  assert.strictEqual(stale.results[0].stored.learningSnapshot.reason, 'stale_context');
  const missing = ApiCore.planBatch([start(undefined)], emptyState(), learningCtx);
  assert.strictEqual(missing.results[0].stored.learningSnapshot.reason, 'missing_plan_content');
});

test('D202 an unverified snapshot never blocks the session, it only leaves the calibration out', () => {
  const plan = { date: '2026-11-10', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60, exercises: [{ exerciseId: 'EX_A', sets: [{ weightKg: 50, reps: 10 }] }] };
  const packed = LearningCore.planSnapshot({ plan, date: plan.date, sessionType: plan.sessionType, gymId: plan.gymId, timeBudgetMin: 60,
    estimatedMinutes: 60, baselineEstimatedMinutes: 60, params: {}, planStructure: 'A', plannedSetCount: 1, planItems: [], learningContextKey: 'ctx', verified: false,
    revisions: { evidenceRevision: 'e', baselineRevision: 'b', planRevision: 'p' } });
  const unverifiedCtx = { ...ctx, learningSnapshots: { [packed.id]: packed }, learningContext: { mode: 'active', key: 'ctx' } };
  const start = { opId: 'unverified-start', type: 'session_start', payload: { sessionId: 'SES_UNVERIFIED', date: plan.date, sessionType: plan.sessionType, gymId: plan.gymId,
    timeBudgetMin: 60, planSnapshotId: packed.id, planContent: planContent(plan) } };
  const batch = ApiCore.planBatch([start], emptyState(), unverifiedCtx);
  assert.strictEqual(batch.results[0].status, 'acked', 'an unverified snapshot must not reject the start: ' + JSON.stringify(batch.results[0]));
  assert.strictEqual(batch.results[0].stored.learningSnapshot.verified, false);
  assert.strictEqual(batch.results[0].stored.learningSnapshot.reason, 'unverified_snapshot');
  assert.ok((batch.results[0].stored.warnings || []).some((/** @type {any} */ w) => w.code === 'learning_snapshot_unverified'), 'the client is told that the session stays unverified');
  assert.ok((batch.results[0].stored.warnings || []).some((/** @type {any} */ w) => w.code === 'learning_snapshot_unverified' && /unverifiziert/.test(w.msg) && w.reason === 'unverified_snapshot'), 'issue #124: the warning names the concrete reason');
  const summary = JSON.parse(batch.appends.Sessions[0][columns.Sessions.indexOf('Summary_Json')]);
  assert.strictEqual(summary.learning.verified, false, 'the session is excluded from the duration calibration');
});

test('WP3 plan override writes one ChangeLog audit row and a session flag consumed by AG-11', () => {
  const start = { opId: 'override-start', type: 'session_start', payload: { sessionId: 'SES1', date: '2026-11-10', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60,
    planOverride: true, planOverrideReason: 'Die Coach-Prüfung ist offen.', planRevisionCode: 'coach_rejected' } };
  const planned = ApiCore.planBatch([start], emptyState(), ctx);
  assert.strictEqual(planned.results[0].status, 'acked', JSON.stringify(planned.results[0]));
  assert.strictEqual((planned.appends.ChangeLog || []).length, 1);
  const change = planned.appends.ChangeLog[0];
  assert.strictEqual(change[columns.ChangeLog.indexOf('Change_ID')], 'CHG_override-start');
  assert.strictEqual(change[columns.ChangeLog.indexOf('Entity')], 'plan');
  assert.strictEqual(change[columns.ChangeLog.indexOf('Entity_ID')], 'SES1');
  assert.strictEqual(change[columns.ChangeLog.indexOf('Action')], 'update');
  assert.strictEqual(change[columns.ChangeLog.indexOf('Source')], 'user');
  const after = JSON.parse(change[columns.ChangeLog.indexOf('After_Json')]);
  assert.strictEqual(after.planOverride, true);
  assert.strictEqual(after.revisionCode, 'coach_rejected');
  const summary = JSON.parse(planned.appends.Sessions[0][columns.Sessions.indexOf('Summary_Json')]);
  assert.deepStrictEqual(summary.planOverride, { active: true, reason: 'Die Coach-Prüfung ist offen.', revisionCode: 'coach_rejected', changeId: 'CHG_override-start' });
  const replayState = emptyState();
  applyPlan(planned, replayState);
  const replay = ApiCore.planBatch([start], replayState, ctx);
  assert.strictEqual(replay.results[0].status, 'duplicate');
  assert.deepStrictEqual(replay.appends, {});
  assert.strictEqual(ApiCore.validateOp({ ...start, payload: { ...start.payload, planOverride: 'true' } }, schema).ok, false);
});

test('WP3 override crash replay keeps one ChangeLog row and heals Session plus OpsDedup', () => {
  const start = { opId: 'override_crash', type: 'session_start', payload: { sessionId: 'SES_CRASH', date: '2026-11-10', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60,
    planOverride: true, planOverrideReason: 'Die Coach-Prüfung ist offen.', planRevisionCode: 'coach_rejected' } };
  const firstState = Object.assign(emptyState(), { sessionIds: [], changeLog: [] });
  const first = ApiCore.planBatch([start], firstState, ctx);
  assert.strictEqual(first.results[0].status, 'acked', JSON.stringify(first.results[0]));
  assert.strictEqual(first.appends.ChangeLog.length, 1);
  const changeRow = /** @type {Record<string,any>} */ ({});
  columns.ChangeLog.forEach((name, index) => { changeRow[name] = first.appends.ChangeLog[0][index]; });
  const crashState = Object.assign(emptyState(), { sessionIds: [], changeLog: [changeRow] });
  const retry = ApiCore.planBatch([start], crashState, ctx);
  assert.strictEqual(retry.results[0].status, 'acked', JSON.stringify(retry.results[0]));
  assert.strictEqual(retry.appends.ChangeLog, undefined, 'the existing audit row is reused');
  assert.strictEqual(retry.appends.Sessions.length, 1);
  assert.strictEqual(retry.dedupRows.length, 1);
  const summary = JSON.parse(retry.appends.Sessions[0][columns.Sessions.indexOf('Summary_Json')]);
  assert.strictEqual(summary.planOverride.changeId, 'CHG_override_crash');
  const afterSession = ApiCore.planBatch([start], Object.assign(emptyState(), { sessionIds: ['SES_CRASH'], changeLog: [changeRow] }), ctx);
  assert.strictEqual(afterSession.results[0].status, 'duplicate');
  assert.deepStrictEqual(afterSession.appends, {});
  assert.strictEqual(afterSession.dedupRows.length, 1);
  const changed = { ...start, payload: { ...start.payload, planOverrideReason: 'Geänderte Begründung' } };
  const changedRetry = ApiCore.planBatch([changed], Object.assign(emptyState(), { sessionIds: [], changeLog: [changeRow] }), ctx);
  assert.strictEqual(changedRetry.results[0].status, 'rejected');
  assert.deepStrictEqual(changedRetry.appends, {});
  assert.deepStrictEqual(changedRetry.dedupRows, []);
});

test('set_skip with supersedesId (delete of a logged set): written as skipped row superseding it, even when the slot/setNo was logged before', () => {
  const p = ApiCore.planBatch([setOp('d1'), setOp('d2', { supersedesId: 'S_d1', notes: 'deleted' }, 'set_skip')], emptyState(), ctx);
  assert.deepStrictEqual(p.results.map((r) => r.status), ['acked', 'acked']);
  const row = p.appends.Sets[1];
  assert.strictEqual(row[columns.Sets.indexOf('Status')], 'skipped'); assert.strictEqual(row[columns.Sets.indexOf('Supersedes_ID')], 'S_d1');
  assert.strictEqual(ApiCore.validateOp({ opId: 'x', type: 'set_skip', payload: { ...setOp('x').payload, supersedesId: '-bad' } }, ctx.schema).ok, false);
});

test('replay of the full batch against the state of the first run adds NO rows (airplane mode)', () => {
  const ops = [
    { opId: 's1', type: 'session_start', payload: { sessionId: 'SES1', date: '2026-11-10', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60 } },
    { opId: 'r1', type: 'readiness', payload: { sleep: 'A', energy: 1, flag: false, date: '2026-11-10', sessionId: 'SES1' } },
    setOp('a1'), setOp('a2', { setNo: 2 }), setOp('a3', { setNo: 3 }, 'set_add'), setOp('a4', { setNo: 4 }, 'set_skip'),
    setOp('a5', { supersedesId: 'S_a1', reps: 9 }, 'set_edit'),
    { opId: 'f1', type: 'session_finish', payload: { sessionId: 'SES1' } },
    { opId: 'x1', type: 'body_week', payload: {} },
  ];
  const st = emptyState();
  const first = ApiCore.planBatch(ops, st, ctx);
  assert.ok(first.dedupRows.length > 0 && (first.appends.Sets || []).length === 5);
  applyPlan(first, st);
  const second = ApiCore.planBatch(ops, st, ctx);
  assert.deepStrictEqual(second.appends, {});
  assert.deepStrictEqual(second.updates, []);
  assert.deepStrictEqual(second.dedupRows, []);
  assert.deepStrictEqual(second.results.map((r) => r.status), ['duplicate', 'duplicate', 'duplicate', 'duplicate', 'duplicate', 'duplicate', 'duplicate', 'duplicate', 'rejected']);
  // a re-keyed replay (fresh opIds, same natural keys) adds no Sets rows either
  const rekeyed = ApiCore.planBatch([setOp('z1'), setOp('z2', { setNo: 2 })], st, ctx);
  assert.strictEqual((rekeyed.appends.Sets || []).length, 0);
});

test('appended rows have exactly the tabs.json column counts (Sets, Sessions, Readiness, OpsDedup)', () => {
  const p = ApiCore.planBatch([
    { opId: 's1', type: 'session_start', payload: { sessionId: 'SES1', date: '2026-11-10', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60 } },
    { opId: 'r1', type: 'readiness', payload: { sleep: 'B', energy: 2, flag: true, date: '2026-11-10' } },
    setOp('a1'),
  ], emptyState(), ctx);
  for (const tab of ['Sets', 'Sessions', 'Readiness']) for (const r of p.appends[tab]) assert.strictEqual(r.length, columns[tab].length, tab);
  for (const r of p.dedupRows) assert.strictEqual(r.length, columns.OpsDedup.length);
  assert.strictEqual(columns.OpsDedup.length, 4);
  const iHard = columns.Sets.indexOf('Hard_Set');
  assert.strictEqual(p.appends.Sets[0][iHard], true);
  assert.strictEqual(p.appends.Sets[0][columns.Sets.indexOf('Written_At')], NOW);
  assert.strictEqual(p.appends.Sets[0][columns.Sets.indexOf('Week_Start')], '2026-11-06');
});

const START = { opId: 's1', type: 'session_start', payload: { sessionId: 'SES1', date: '2026-11-10', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60 } };
const READY = { opId: 'r1', type: 'readiness', payload: { sleep: 'A', energy: 1, flag: false, date: '2026-11-10', sessionId: 'SES1' } };
const stateWithIds = () => ({ ...emptyState(), sessionIds: /** @type {string[]} */ ([]), readinessIds: /** @type {string[]} */ ([]) });

test('D174 readiness: Supersedes_ID chains per day; session_start backfills Session_ID; explicit supersedesId wins; no state.readiness = unchanged', () => {
  const sup = (/** @type {any} */ r) => r[columns.Readiness.indexOf('Supersedes_ID')];
  const ses = (/** @type {any} */ r) => r[columns.Readiness.indexOf('Session_ID')];
  const st = () => ({ ...stateWithIds(), readiness: [{ id: 'R_s0', date: '2026-11-10', sessionId: 'SESold', sup: '' }] });
  let p = ApiCore.planBatch([{ opId: 'r1', type: 'readiness', payload: { sleep: 'B', energy: 2, flag: false, date: '2026-11-10' } }], st(), ctx);
  assert.strictEqual(sup(p.appends.Readiness[0]), 'R_s0', 'same day: supersedes the newest existing row');
  assert.strictEqual(ses(p.appends.Readiness[0]), '', 'Session_ID stays empty until the session starts');
  p = ApiCore.planBatch([{ opId: 'r2', type: 'readiness', payload: { sleep: 'B', energy: 2, flag: false, date: '2026-11-11' } }], st(), ctx);
  assert.strictEqual(sup(p.appends.Readiness[0]), '', 'another day: no supersede');
  p = ApiCore.planBatch([
    { opId: 'r3', type: 'readiness', payload: { sleep: 'B', energy: 2, flag: false, date: '2026-11-12' } },
    { opId: 'r4', type: 'readiness', payload: { sleep: 'A', energy: 1, flag: false, date: '2026-11-12' } },
    { opId: 's3', type: 'session_start', payload: { sessionId: 'SES3', date: '2026-11-12', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60 } },
  ], st(), ctx);
  assert.strictEqual(sup(p.appends.Readiness[1]), 'R_r3', 'second answer in the same batch supersedes the first');
  assert.deepStrictEqual(p.updates.filter((u) => u.tab === 'Readiness'), [
    { tab: 'Readiness', keyCol: 'Readiness_ID', key: 'R_r3', values: { Session_ID: 'SES3' } },
    { tab: 'Readiness', keyCol: 'Readiness_ID', key: 'R_r4', values: { Session_ID: 'SES3' } },
  ], 'session_start backfills every empty Session_ID of its day');
  const st4 = { ...stateWithIds(), readiness: [{ id: 'R_x', date: '2026-11-13', sessionId: 'SES9', sup: '' }, { id: 'R_y', date: '2026-11-13', sessionId: '', sup: '' }] };
  p = ApiCore.planBatch([{ opId: 's5', type: 'session_start', payload: { sessionId: 'SES5', date: '2026-11-13', sessionType: 'Pull', gymId: 'gym80', timeBudgetMin: 60 } }], st4, ctx);
  assert.deepStrictEqual(p.updates.filter((u) => u.tab === 'Readiness'), [{ tab: 'Readiness', keyCol: 'Readiness_ID', key: 'R_y', values: { Session_ID: 'SES5' } }], 'filled rows stay untouched');
  p = ApiCore.planBatch([{ opId: 'r6', type: 'readiness', payload: { sleep: 'B', energy: 2, flag: false, date: '2026-11-10', supersedesId: 'R_manual' } }], st(), ctx);
  assert.strictEqual(sup(p.appends.Readiness[0]), 'R_manual', 'an explicit supersedesId wins over the auto chain');
  p = ApiCore.planBatch([{ opId: 'r7', type: 'readiness', payload: { sleep: 'B', energy: 2, flag: false, date: '2026-11-10' } }, START], emptyState(), ctx);
  assert.strictEqual(sup(p.appends.Readiness[0]), '', 'legacy caller without state.readiness: unchanged');
  assert.deepStrictEqual(p.updates.filter((u) => u.tab === 'Readiness'), []);
});

test('replay with NEW opIds after OpsDedup tail is empty: session_start/readiness/set_skip add no row', () => {
  const st = stateWithIds();
  const ops = [START, READY, setOp('k1', { setNo: 4 }, 'set_skip')];
  applyPlan(ApiCore.planBatch(ops, st, ctx), st);
  st.opIds = {}; // OpsDedup window lost
  const again = ApiCore.planBatch([{ ...START, opId: 'n1' }, { ...READY, opId: 'r1' }, setOp('n3', { setNo: 4 }, 'set_skip')], st, ctx);
  assert.deepStrictEqual(again.results.map((r) => r.status), ['duplicate', 'duplicate', 'duplicate']);
  assert.deepStrictEqual(again.appends, {});
  // readiness with the same opId (deterministic Readiness_ID) is caught by readinessIds even without the opId entry
  assert.strictEqual(ApiCore.planBatch([READY], st, ctx).results[0].status, 'duplicate');
  // a skipped set does not block a later logged set of the same slot/number, and vice versa
  assert.strictEqual(ApiCore.planBatch([setOp('l4', { setNo: 4 })], st, ctx).results[0].status, 'acked');
});

test('session_start twice in one batch (different opIds) -> second duplicate', () => {
  const p = ApiCore.planBatch([START, { ...START, opId: 's2' }], stateWithIds(), ctx);
  assert.deepStrictEqual(p.results.map((r) => r.status), ['acked', 'duplicate']);
  assert.strictEqual(p.appends.Sessions.length, 1);
});

test('session_finish for unknown Session_ID -> failed + retryable, no update, no OpsDedup row; known/in-batch works', () => {
  const fin = { opId: 'f1', type: 'session_finish', payload: { sessionId: 'GHOST' } };
  const p = ApiCore.planBatch([fin], stateWithIds(), ctx);
  assert.strictEqual(p.results[0].status, 'failed');
  assert.strictEqual(p.results[0].err && p.results[0].err.retryable, true);
  assert.deepStrictEqual(p.updates, []);
  assert.deepStrictEqual(p.dedupRows, []);
  const st = stateWithIds(); st.sessionIds.push('GHOST');
  assert.strictEqual(ApiCore.planBatch([fin], st, ctx).results[0].status, 'acked');
  const inBatch = ApiCore.planBatch([{ ...START, payload: { ...START.payload, sessionId: 'GHOST' } }, fin], stateWithIds(), ctx);
  assert.deepStrictEqual(inBatch.results.map((r) => r.status), ['acked', 'acked']);
});

test('session_reopen: finished session back to open (Ended_At cleared), unknown id retryable, bad id rejected, never a plan job', () => {
  const reo = { opId: 'r1', type: 'session_reopen', payload: { sessionId: 'SES1' } };
  assert.strictEqual(ApiCore.validateOp({ ...reo, payload: { sessionId: '' } }, schema).ok, false);
  assert.strictEqual(ApiCore.validateOp({ ...reo, payload: { sessionId: '=x' } }, schema).ok, false, 'formula guard');
  const st = stateWithIds(); st.sessionIds.push('SES1');
  const p = ApiCore.planBatch([reo], st, ctx);
  assert.strictEqual(p.results[0].status, 'acked');
  assert.deepStrictEqual(p.updates.map((u) => [u.tab, u.key, u.values.Status, u.values.Ended_At]), [['Sessions', 'SES1', 'open', '']]);
  const ghost = ApiCore.planBatch([{ ...reo, payload: { sessionId: 'GHOST' } }], stateWithIds(), ctx);
  assert.strictEqual(ghost.results[0].status, 'failed'); assert.strictEqual(ghost.results[0].err && ghost.results[0].err.retryable, true); assert.deepStrictEqual(ghost.updates, []);
  assert.deepStrictEqual(ApiCore.finishedSessionIds([reo], [{ opId: 'r1', status: 'acked' }]), [], 'a reopen is not a finish: FL-08 is not triggered');
});

test('P21: id-like fields never start with a formula character (CSV/Excel export), screens_core guard equals api_core guard', () => {
  const start = (/** @type {Record<string, any>} */ over) => ({ opId: 'o1', type: 'session_start', payload: { sessionId: 'S1', date: '2026-11-10', sessionType: 'Pull', gymId: 'gym100', timeBudgetMin: 60, ...over } });
  for (const bad of ['-23', '-x', '+1', '=1', '@x']) {
    assert.strictEqual(ApiCore.validateOp(start({ gymId: bad }), schema).ok, false, 'gymId ' + bad);
    assert.strictEqual(ApiCore.validateOp(start({ sessionId: bad }), schema).ok, false, 'sessionId ' + bad);
    assert.strictEqual(ApiCore.validateOp(setOp('o1', { slotId: bad }), schema).ok, false, 'slotId ' + bad);
  }
  assert.strictEqual(ApiCore.validateOp(setOp('-o1'), schema).ok, false, 'opId');
  assert.strictEqual(ApiCore.validateOp(setOp('o1', { exerciseId: '-x' }), schema).ok, false, 'exerciseId');
  assert.strictEqual(ApiCore.validateOp({ opId: 'o1', type: 'readiness', payload: { sleep: 'A', energy: 2, date: '2026-11-10', sessionId: '-s' } }, schema).ok, false, 'readiness sessionId');
  assert.ok(ApiCore.validateOp(start({ gymId: 'gym_100-b' }), schema).ok); // inner dash stays legal
  const SC = require('../server/screens_core.js');
  for (const s of ['=1+1', '+1', '-2', '@x', '	=1', ' =1', 'Bank', '', null]) assert.strictEqual(SC.safeText(s, 200), ApiCore.safeText(s, 200), String(s));
});

test('safeText: one shared guard and structured Cloud Logging without sheet access', () => {
  const fs = require('fs'), path = require('path'), vm = require('vm');
  assert.ok(!fs.readFileSync(path.join(__dirname, '../server/screens_core.js'), 'utf8').includes('[=+' + String.fromCharCode(92) + '-@'), 'screens_core must reuse ApiCore.safeText, not copy the regex');
  assert.ok(!fs.readFileSync(path.join(__dirname, '../server/nl_core.js'), 'utf8').includes('[=+' + String.fromCharCode(92) + '-@'), 'nl_core must reuse ApiCore.safeText, not copy the regex');
  const NL = require('../server/nl_core.js');
  for (const s of ['=1+1', '+1', '-2', '@x', '\t=1', ' =1', 'Bank', '', null]) assert.strictEqual(NL.safeText(s, 200), ApiCore.safeText(s, 200), String(s));
  assert.strictEqual(NL.safeText('=x'), ApiCore.safeText('=x', 200), 'default cap stays CAP_TEXT=200 like the old local copy');
  /** @type {any[]} */ const entries = [];
  const capture = (/** @type {any} */ entry) => entries.push(entry);
  const sandbox = { Date, String, Math, JSON, ApiCore, SCHEMA_V: 1, BUILD_ID: 'b', console: { log: capture, info: capture, warn: capture, error: capture } };
  const c = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api.gs'), 'utf8'), c, { filename: 'Api.gs' });
  Object.assign(c, { Api_ss_: () => { throw new Error('sheet access'); } });
  c.Api_log_('=EVIL', '+fn', '=HYPERLINK("http://x","y")', {});
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(typeof entries[0], 'string');
  const entry = JSON.parse(entries[0]);
  assert.ok(String(entry.level).startsWith("'=") && String(entry.fn).startsWith("'+fn") && String(entry.message).startsWith("'=HYPERLINK"), JSON.stringify(entry));
  assert.strictEqual(entry.origin, 'server'); assert.strictEqual(entry.appVersion, 'b'); assert.strictEqual(entry.schemaV, 1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(entry.context)), {});
});

test('P11 deep link: ApiCore.deepLink whitelists tab/view/period; Index.html + doGet are wired to it', () => {
  const fs = require('fs'), path = require('path');
  assert.deepStrictEqual(ApiCore.deepLink({ tab: 'woche', view: 'tabelle', period: '4w' }), { tab: 'woche', view: 'tabelle', period: '4w' });
  assert.strictEqual(ApiCore.deepLink({ view: 'trend' }).view, 'trend');
  assert.deepStrictEqual(ApiCore.deepLink({ tab: 'koerper', period: 'all' }), { tab: 'koerper', view: '', period: 'all' });
  assert.deepStrictEqual(ApiCore.deepLink({ tab: '"><script>alert(1)</script>', view: "x'y", period: '99d' }), { tab: '', view: '', period: '' }, 'anything off the lists is dropped');
  assert.deepStrictEqual(ApiCore.deepLink({ tab: ['woche'], view: { a: 1 } }), { tab: '', view: '', period: '' }, 'non-strings are dropped');
  assert.deepStrictEqual(ApiCore.deepLink(null), { tab: '', view: '', period: '' });
  const out = JSON.stringify(ApiCore.deepLink({ tab: 'woche', view: 'liste', period: 'all' }));
  assert.ok(/^[a-z0-9":,{}]*$/.test(out), 'the JSON is safe inside a single-quoted template string: ' + out);
  const api = fs.readFileSync(path.join(__dirname, '../server/Api.gs'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, '../client/Index.html'), 'utf8');
  assert.ok(/ApiCore\.deepLink\(e && e\.parameter\)/.test(api), 'doGet passes the validated deep link to the template');
  assert.ok(/TC_DEEP/.test(idx) && /flow\.go\(/.test(idx) && /deep: window\.TC_DEEP/.test(idx), 'Index.html opens the tab and hands the rest to TcScreens');
});

test('P1-4: the templated deep JSON.parse is guarded — malformed deep degrades to {} instead of white-screening the whole app', () => {
  const fs2 = require('fs'), path2 = require('path');
  const idx = fs2.readFileSync(path2.join(__dirname, '../client/Index.html'), 'utf8');
  assert.ok(/var deep = \{\};[\s\S]{0,200}?try \{[\s\S]{0,200}?deep = JSON\.parse\(/.test(idx), 'the deep parse must start from a {} default inside try');
  assert.ok(/deep = JSON\.parse\('<\?!= typeof deep === "undefined" \? "\{\}" : deep \?>'\) \|\| \{\};/.test(idx), 'the parse result itself is normalized to an object');
  assert.ok(/\} catch \(eDeep\) \{\s*deep = \{\};/.test(idx), 'a parse failure resets deep to {} (bootstrap continues)');
  assert.ok(/window\.TC_DEEP = deep && typeof deep === 'object' \? deep : \{\};/.test(idx), 'TC_DEEP is always an object');
});

test('textColumns: TYPED_COLUMNS matches tabs.json (id/enum/text -> plain text, others typed)', () => {
  for (const tab of Object.keys(ApiCore.TYPED_COLUMNS)) {
    const spec = tabs.tabs.find((/** @type {{tab:string}} */ t) => t.tab === tab);
    assert.ok(spec, tab);
    const expectTyped = spec.columns.filter((/** @type {{type:string}} */ c) => !['id', 'enum', 'text'].includes(c.type)).map((/** @type {{name:string}} */ c) => c.name);
    assert.deepStrictEqual([.../** @type {Record<string,string[]>} */ (ApiCore.TYPED_COLUMNS)[tab]].sort(), expectTyped.sort(), tab);
  }
  const hdr = columns.Sets;
  const txt = ApiCore.textColumns('Sets', hdr).map((i) => hdr[i - 1]);
  for (const c of ['Weight_Raw', 'Session_ID', 'Slot_ID', 'Op_ID', 'Set_ID', 'Notes', 'Exercise_ID']) assert.ok(txt.includes(c), c);
  assert.ok(!txt.includes('Weight_Kg') && !txt.includes('Date') && !txt.includes('Hard_Set'));
  assert.ok(ApiCore.textColumns('Readiness', columns.Readiness).map((i) => columns.Readiness[i - 1]).includes('Readiness_ID'));
});

test('body_week via planBatch: flat rows, upsert by Date (existing days updated, never appended twice), replay is duplicate, Saturday start rejected', () => {
  const ScreensCore = require('../server/screens_core.js');
  const bctx = { ...ctx, screensCore: ScreensCore };
  const mk = (/** @type {string} */ id, /** @type {any} */ over) => ({ opId: id, type: 'body_week', createdAt: NOW, payload: { weekStart: '2026-11-06', weights: [68.4, 68.5, null, 68.3, null, null, null], waist: 82, arm: null, thigh: null, kcalAvg: 2900, proteinAvg: 140, note: '=EVIL', photo: false, ...over } });
  const st = { ...emptyState(), body: {} };
  const p1 = ApiCore.planBatch([mk('b1', {}), mk('b2', { waist: 81 }), mk('b3', { weekStart: '2026-11-07' })], st, bctx);
  assert.deepStrictEqual(p1.results.map((r) => r.status), ['acked', 'acked', 'rejected']);
  const rows = p1.appends.BodyMetrics;
  // b1 (legacy weights) appends one row per weighed day (3); b2 merges and UPDATES the same 3 days (upsert by Date)
  assert.strictEqual(rows.length, 3);
  assert.strictEqual(rows[0].length, columns.BodyMetrics.length);
  assert.strictEqual(rows[0][columns.BodyMetrics.indexOf('Date')], '2026-11-06');
  assert.strictEqual(rows[0][columns.BodyMetrics.indexOf('Weight')], 68.4);
  assert.strictEqual(rows[0][columns.BodyMetrics.indexOf('Note')], "'=EVIL");
  assert.strictEqual(p1.updates.length, 3);
  assert.strictEqual(p1.updates[0].tab, 'BodyMetrics');
  assert.strictEqual(p1.updates[0].keyCol, 'Date');
  assert.strictEqual(p1.updates[0].key, '2026-11-06');
  assert.strictEqual(p1.updates[0].values.ID, 'B_b2_20261106');
  assert.strictEqual(p1.updates[0].values.Waist, 81);
  assert.deepStrictEqual(p1.updates.map((u) => u.key), ['2026-11-06', '2026-11-07', '2026-11-09']);
  applyPlan(p1, st);
  const p2 = ApiCore.planBatch([mk('b1', {})], st, bctx);
  assert.strictEqual(p2.results[0].status, 'duplicate');
  assert.ok(!p2.appends.BodyMetrics);
  assert.ok(!p2.updates.length);
  const p3 = ApiCore.planBatch([mk('b9', {})], emptyState(), ctx);
  assert.strictEqual(p3.results[0].status, 'rejected'); // no ScreensCore injected -> NOT_IMPLEMENTED, nothing written
});


test('bodyWeekStarts: only valid Friday ISO strings, deduplicated, never throws on junk', () => {
  const mk = (/** @type {any} */ ws) => ({ opId: 'x', type: 'body_week', payload: { weekStart: ws } });
  assert.deepStrictEqual(ApiCore.bodyWeekStarts([mk('2026-11-06'), mk('2026-11-06'), mk('2026-11-07'), mk(5), mk(null), null, { type: 'set_log' }, { type: 'body_week' }], weekOf), ['2026-11-06']);
  assert.deepStrictEqual(ApiCore.bodyWeekStarts(/** @type {any} */ (undefined), weekOf), []);
});

test('every enum/bool value planBatch writes is accepted by the tabs.json validation (the AppLog Level bug class)', () => {
  const ScreensCore = require('../server/screens_core.js');
  const wp = ['1', '1,5x', '', '-5', '60/70', 'kein Plan'];
  const ops = /** @type {any[]} */ ([
    { opId: 's1', type: 'session_start', payload: { sessionId: 'SES9', date: '2026-11-10', sessionType: 'FullBody', gymId: 'gym80', timeBudgetMin: 60 } },
    { opId: 'r1', type: 'readiness', payload: { sleep: 'C', energy: 3, flag: true, date: '2026-11-10' } },
    { opId: 'f1', type: 'session_finish', payload: { sessionId: 'SES9', status: 'aborted', sessionMin: 40, sessionRpe: 7 } },
    { opId: 'b1', type: 'body_week', payload: { weekStart: '2026-11-06', weights: [68.4], photo: true, source: 'screenshot' } },
    setOp('k1', { status: 'skipped' }, 'set_skip'), setOp('k2', { setNo: 2 }, 'set_add'), setOp('k3', { setNo: 3, deviation: true, newDevice: true, role: 'warmup' }),
    ...wp.map((w, i) => setOp('w' + i, { setNo: 10 + i, weightRaw: w })),
  ]);
  const st = { ...emptyState(), body: {}, sessionIds: ['SES9'] };
  const plan = ApiCore.planBatch(ops, st, { ...ctx, screensCore: ScreensCore });
  /** @type {Record<string, any[][]>} */ const ap = plan.appends;
  assert.ok(ap.Sets.length >= 8 && ap.BodyMetrics.length === 1 && ap.Readiness.length === 1);
  for (const tab of Object.keys(ap)) {
    const spec = /** @type {any} */ (tabs.tabs.find((/** @type {any} */ t) => t.tab === tab));
    for (const row of ap[tab]) spec.columns.forEach((/** @type {any} */ c, /** @type {number} */ i) => {
      const v = row[i];
      if (c.type === 'enum' && v !== '') assert.ok(c.enum.map(String).includes(String(v)), tab + '.' + c.name + ' = ' + v);
      if (c.type === 'bool' && v !== '') assert.strictEqual(typeof v, 'boolean', tab + '.' + c.name + ' = ' + v);
    });
  }
  for (const u of plan.updates) assert.ok(['open', 'finished', 'aborted'].includes(u.values.Status));
});

test('body_week: unreadable week -> failed+retryable, nothing written; crash-heal retry (own row is current) -> duplicate, no self-supersede', () => {
  const ScreensCore = require('../server/screens_core.js');
  const bctx = { ...ctx, screensCore: ScreensCore };
  const op = { opId: 'bx', type: 'body_week', createdAt: NOW, payload: { weekStart: '2026-11-06', weights: [68.4], waist: null, arm: null, thigh: null, kcalAvg: null, proteinAvg: null, photo: false, source: 'manual' } };
  const f = ApiCore.planBatch([op, setOp('ok1')], { ...emptyState(), body: {}, bodyFailed: { '2026-11-06': true } }, bbctx());
  assert.deepStrictEqual(f.results.map((r) => r.status), ['failed', 'acked']);
  assert.strictEqual(f.results[0].err && f.results[0].err.retryable, true);
  assert.ok(!f.appends.BodyMetrics && !f.dedupRows.some((r) => r[0] === 'bx'));
  const d = ApiCore.planBatch([op], { ...emptyState(), body: { '2026-11-06': { currentMetricId: 'B_bx' } } }, bbctx());
  assert.strictEqual(d.results[0].status, 'duplicate'); assert.ok(!d.appends.BodyMetrics);
  function bbctx() { return bctx; }
});

test('FL-08: finishedSessionIds returns only sessions whose status=finished op was acked/duplicate (aborted, failed, rejected never trigger a plan job)', () => {
  const ops = [
    { opId: 'f1', type: 'session_finish', payload: { sessionId: 'SES1', status: 'finished' } },
    { opId: 'f2', type: 'session_finish', payload: { sessionId: 'SES2', status: 'aborted' } },
    { opId: 'f3', type: 'session_finish', payload: { sessionId: 'SES3', status: 'finished' } },
    { opId: 'f4', type: 'session_finish', payload: { sessionId: 'SES4', status: 'finished' } },
    { opId: 'f5', type: 'session_finish', payload: { sessionId: 'SES1', status: 'finished' } },
    { opId: 's9', type: 'session_start', payload: { sessionId: 'SES9' } },
  ];
  const results = [
    { opId: 'f1', status: 'acked' }, { opId: 'f2', status: 'acked' }, { opId: 'f3', status: 'failed' }, { opId: 'f4', status: 'duplicate' },
    { opId: 'f5', status: 'duplicate' }, { opId: 's9', status: 'acked' },
  ];
  assert.deepStrictEqual(ApiCore.finishedSessionIds(ops, results), ['SES1', 'SES4']);
  assert.deepStrictEqual(ApiCore.finishedSessionIds(ops, []), []);
  assert.deepStrictEqual(ApiCore.finishedSessionIds(null, null), []);
  // review: a missing status is stored as 'finished' by validateOp, so it counts too
  assert.deepStrictEqual(ApiCore.finishedSessionIds([{ opId: 'g1', type: 'session_finish', payload: { sessionId: 'SES7', sessionMin: 50 } }], [{ opId: 'g1', status: 'acked' }]), ['SES7']);
  assert.deepStrictEqual(ApiCore.sessionStartDates([{ opId: 's', type: 'session_start', payload: { sessionId: 'SES1', date: '2026-11-13' } }, { opId: 'x', type: 'session_start', payload: { sessionId: 'B', date: 'bad' } }, null]), { SES1: '2026-11-13' });
});

test('E-9 (D137): set_log/set_add/set_skip carry equipmentId into Sets.Equipment_ID; invalid id rejected; empty stays empty', () => {
  const iEq = columns.Sets.indexOf('Equipment_ID');
  assert.ok(iEq >= 0, 'Sets.Equipment_ID must exist in tabs.json');
  const a = ApiCore.planBatch([setOp('e1', { equipmentId: 'EQ_gym80_3001' })], emptyState(), ctx);
  assert.strictEqual(a.results[0].status, 'acked');
  assert.strictEqual(String(a.appends.Sets[0][iEq]), 'EQ_gym80_3001');
  const b = ApiCore.planBatch([setOp('e2')], emptyState(), ctx);
  assert.strictEqual(String(b.appends.Sets[0][iEq]), '', 'no device -> empty cell, never guessed');
  const c = ApiCore.planBatch([setOp('e5', { equipmentId: 'EQ_x' }, 'set_skip')], emptyState(), ctx);
  assert.strictEqual(String(c.appends.Sets[0][iEq]), 'EQ_x', 'set_skip carries it too');
  assert.ok(!ApiCore.validateOp(setOp('e3', { equipmentId: '=EVIL' }), schema).ok, 'formula-like id rejected');
  assert.ok(!ApiCore.validateOp(setOp('e4', { equipmentId: 'has space' }), schema).ok, 'space rejected');
  assert.ok(ApiCore.validateOp(setOp('e6', { equipmentId: '' }), schema).ok, 'empty ok');
});

test('E-10 (D152): queue op outlook_save validates days, appends/updates OutlookDays by Date + ChangeLog row, replanOffered on Training=no, opId-dedup', () => {
  const OutlookCore = require('../server/outlook_core.js');
  const day = { Date: '2026-11-28', Training: 'yes', Gym_ID: 'GYM_a', Time_Budget_Min: 45, Session_Type_Override: '', Note: 'x', Source: 'user' };
  const octx = { ctx: { todayIso: '2026-11-27', params: { 'time.cap.weekday': 60, 'time.cap.weekend': 75 }, knownGyms: ['GYM_a'], sessionTypes: ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'Other'], maxDays: 31 }, rows: [] }; // params = RuleParams from the sheet
  const ctxO = { columns, schema, nowIso: NOW, outlookCore: OutlookCore, outlook: octx };
  const iDate = columns.OutlookDays.indexOf('Date');
  /** @param {string} id @param {any[]} days */
  const op = (id, days) => ({ opId: id, type: 'outlook_save', createdAt: NOW, payload: { days } });
  const a = ApiCore.planBatch([op('o1', [day])], emptyState(), ctxO);
  assert.strictEqual(a.results[0].status, 'acked');
  assert.strictEqual(a.appends.OutlookDays.length, 1, 'new date -> append');
  assert.strictEqual(String(a.appends.OutlookDays[0][iDate]), '2026-11-28');
  assert.strictEqual((a.appends.ChangeLog || []).length, 1, 'audit row');
  assert.strictEqual(a.results[0].stored.replanOffered, false);
  // existing date -> update, no append; Training=no -> replanOffered (D143)
  const ctx2 = { ...ctxO, outlook: { ctx: octx.ctx, rows: [{ Date: '2026-11-28', Training: 'auto', Rev: 3 }] } };
  const b = ApiCore.planBatch([op('o2', [{ ...day, Training: 'no' }])], emptyState(), ctx2);
  assert.strictEqual(b.results[0].status, 'acked');
  assert.ok(!b.appends.OutlookDays || b.appends.OutlookDays.length === 0, 'existing date -> update only');
  assert.strictEqual(b.updates.length, 1); assert.strictEqual(b.updates[0].tab, 'OutlookDays'); assert.strictEqual(b.updates[0].key, '2026-11-28');
  assert.strictEqual(b.results[0].stored.replanOffered, true, 'D143: Training=no always offers re-plan');
  // past day -> rejected (history read-only, D139)
  const c = ApiCore.planBatch([op('o3', [{ ...day, Date: '2026-11-20' }])], emptyState(), ctxO);
  assert.strictEqual(c.results[0].status, 'rejected');
  assert.ok(!c.appends.OutlookDays && !c.updates.length, 'rejected writes nothing');
  // duplicate opId -> duplicate, no rows
  const st = emptyState(); st.opIds['o1'] = JSON.stringify({ rowRef: { tab: 'OutlookDays' } });
  const d = ApiCore.planBatch([op('o1', [day])], st, ctxO);
  assert.strictEqual(d.results[0].status, 'duplicate');
  assert.ok(!d.appends.OutlookDays && !d.appends.ChangeLog, 'duplicate writes nothing');
  // shape validation
  assert.ok(!ApiCore.validateOp({ opId: 'x1', type: 'outlook_save', payload: {} }, schema).ok);
  assert.ok(!ApiCore.validateOp({ opId: 'x2', type: 'outlook_save', payload: { days: [] } }, schema).ok);
  assert.ok(!ApiCore.validateOp({ opId: 'x3', type: 'outlook_save', payload: { days: [{ Date: 5 }] } }, schema).ok);
  const v = ApiCore.validateOp(op('x4', [{ ...day, Note: '=EVIL' }]), schema);
  assert.ok(v.ok); assert.strictEqual(v.p.days[0].Note, "'=EVIL", 'note formula-guarded');
});

test('P43: every column a planned write fills exists in tabs.json (no silently dropped keys); the detector fires on a planted key', () => {
  const full = new Set(Object.values(columns));
  const registered = seenCols.filter((c) => full.has(c));
  assert.ok(registered.length > 0, 'the scan saw no toRow call with a registered tabs.json header: it tracked nothing (tracker unhooked or tests bypass toRow)');
  const real = dropped.filter((d) => full.has(d.cols)); // plans with a deliberately trimmed header (D120 fallback) are not the tabs.json contract
  assert.deepStrictEqual(real.map((d) => d.key), [], 'toRow dropped keys: add the column to tabs.json (+ seed, kit, Live-Sheet step) or stop writing it');
  const probe = /** @type {Array<{key:string,cols:string[]}>} */ ([]);
  ApiCore.trackDroppedKeys(probe);
  ApiCore.planBatch([setOp('probe1', { weightRaw: '50' })], emptyState(), { columns: { ...columns, Sets: columns.Sets.filter((c) => c !== 'Weight_Raw') }, schema, nowIso: NOW });
  ApiCore.trackDroppedKeys(dropped, seenCols);
  assert.ok(probe.some((d) => d.key === 'Weight_Raw'), 'a column missing from the header must be reported');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('all server_core tests passed');
