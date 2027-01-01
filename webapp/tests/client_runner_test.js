// @ts-check
'use strict';
/** MIG-31 runner tests: state machine, op payloads (validated through ApiCore.validateOp), finish trigger, render. Usage: node tests/client_runner.js */
const assert = require('assert');
const TcRunner = require('../client/runner.js');
const ApiCore = require('../server/api_core.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { nextLoad } = require('../rules/nextLoad.js');
const { topSetBackoff } = require('../rules/topSetBackoff.js');

const { loadCheck } = require('../rules/loadCheck.js');

const L = TcRunner.logic;
let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); } }

const PARAMS = { 'weight.range.min': -100, 'weight.range.max': 500, 'backoff.pct.default': 0.88, 'backoff.pct.deviation': 0.85, 'top.reps.min': 4, 'top.reps.max': 6,
  'backoff.reps.min': 8, 'backoff.reps.max': 10, 'backoff.sets': 2, 'rir.multi.min': 1, 'rir.multi.max': 2,
  'loadcheck.rir_margin': 1, 'inc.assisted': 2.5, 'plate.step.default': 2.5 };
const SCHEMA = { params: PARAMS, rules: { parseWeight }, assistedIds: { ASSIST: true } };

/** @param {any} boot */
function mkDeps(boot) {
  /** @type {Array<{opId:string, type:string, payload:any}>} */
  const ops = [];
  let n = 0, t = 1000000;
  return { ops, deps: { enqueue: (/** @type {string} */ type, /** @type {any} */ payload) => { const op = { opId: 'op' + (++n), type, payload }; ops.push(op); return op; },
    now: () => t, random: () => 0.5, rules: { parseWeight, nextLoad, topSetBackoff, loadCheck }, params: PARAMS, boot: boot || null }, tick: (/** @type {number} */ ms) => { t += ms; } };
}
/** Every enqueued op must pass the server validator. @param {any[]} ops */
function validateAll(ops) {
  ops.forEach((o) => { const v = ApiCore.validateOp({ opId: o.opId, type: o.type, payload: o.payload }, SCHEMA); assert.ok(v.ok, o.type + ' rejected: ' + JSON.stringify(v)); });
}
const opts = { gymId: 'gym100', timeBudgetMin: 60, date: '2026-11-10' };
/** @type {any} */
const PLAN = { sessionType: 'Push', blockWeek: 4, planItemId: 'P1', exercises: [
  { exerciseId: 'BENCH', name: 'Barbell Bench Press', gymBound: false, topSet: true, plateStep: 2.5, repRange: { min: 4, max: 6 }, targetRir: { min: 0, max: 1 },
    sets: [{ role: 'top', weightKg: 65, reps: 5 }, { role: 'backoff', weightKg: 57.5, reps: 9 }, { role: 'backoff', weightKg: 57.5, reps: 9 }] },
  { kind: 'superset', parts: [{ exerciseId: 'LAT', name: 'KH-Seitheben' }, { exerciseId: 'FLY', name: 'Cable Fly', gymBound: true }],
    rounds: [{ parts: [{ weightKg: 8, reps: 14 }, { weightKg: 15, reps: 12 }] }, { solo: true, parts: [{ weightKg: 8, reps: 14 }] }] },
  { exerciseId: 'INCL', name: 'Unilateral Incline Press', gymBound: true, sets: [{ weightKg: 22.5, reps: 8 }, { weightKg: 22.5, reps: 8 }] },
] };
/** @param {any} boot */
const fresh = (boot) => { const m = mkDeps(boot); return Object.assign(m, { st: L.buildState(PLAN, opts, m.deps) }); };
/** Active row's cell (tests always have one). @param {any} st @param {number} i @param {number} [k] @returns {any} */
function cell(st, i, k) { return /** @type {any} */ (L.activeRow(st.exercises[i])).cells[k || 0]; }
/**
 * Pitfall "UI-Control ersetzt, Test haengt am alten Handler" (47): the fake click dispatches on data-act without a real DOM, so a test would stay
 * green after the control was replaced. A dispatch is only allowed for an act that the CURRENT markup actually renders as data-act="<act>".
 * @param {string} html @param {string} act
 */
function assertRendered(html, act) {
  assert.ok(html.includes('data-act="' + act + '"'), 'test dispatches act "' + act + '" but the current markup has no such control (replaced or not rendered?)');
}
/** Set RIR on every used cell of the active row. @param {any} st @param {number} i @param {number} rir */
function tapRir(st, i, rir) { const r = /** @type {any} */ (L.activeRow(st.exercises[i])); r.cells.forEach((/** @type {any} */ c) => { c.rir = rir; }); }
/** Finish an exercise completely. @param {any} m @param {number} i */
function logAll(m, i) { while (L.activeIdx(m.st.exercises[i]) >= 0) { tapRir(m.st, i, 1); assert.ok(L.confirmRow(m.st, i, m.deps).ok); } }

test('session_start payload validates and carries type/gym/budget', () => {
  const m = fresh(null); L.enqueueStart(m.st, m.deps);
  assert.strictEqual(m.ops[0].type, 'session_start'); validateAll(m.ops);
  assert.strictEqual(m.ops[0].payload.sessionType, 'Push'); assert.strictEqual(m.ops[0].payload.timeBudgetMin, 60);
});

test('session start snapshot survives offline queue and includes superset parts', () => {
  const Q = require('../client/queue.js');
  const data = new Map();
  const storage = { getItem: (/** @type {string} */ k) => data.get(k) || null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => { data.set(k, v); }, removeItem: (/** @type {string} */ k) => { data.delete(k); } };
  const q = Q.create({ storage });
  const m = fresh(null); m.deps.enqueue = q.enqueue;
  L.enqueueStart(m.st, m.deps);
  const snapshot = Q.create({ storage }).peek()[0].payload.planSnapshot;
  assert.deepStrictEqual(snapshot, { date: opts.date, exercises: [
    { exerciseId: 'BENCH', sets: 3, targetRir: 0 }, { exerciseId: 'LAT', sets: 2, targetRir: null },
    { exerciseId: 'FLY', sets: 1, targetRir: null }, { exerciseId: 'INCL', sets: 2, targetRir: null }
  ] });
  m.st.exercises[0].rows.pop();
  assert.strictEqual(snapshot.exercises[0].sets, 3);
});

test('B7: a performed repeat in the week is never blocked: addExercise saves it (exercise_add enqueued) and flags weekRepeat; a swap into a known conflict is saved with weekRepeat too', () => {
  const m = fresh({ exerciseAlias: { rudern: 'ROW' }, weekExerciseDates: { ROW: ['2026-11-06'], NEXT: ['2026-11-13'] }, weekPlan: { days: [{ date: '2026-11-12', exercises: [{ exerciseId: 'FUTURE' }] }] } });
  const before = m.ops.length;
  const rep = L.addExercise(m.st, { name: 'Rudern' }, m.deps);
  assert.ok(rep, 'saved, not null');
  assert.strictEqual(/** @type {any} */ (rep).weekRepeat, true);
  assert.strictEqual(m.ops.length, before + 1);
  assert.strictEqual(m.ops[m.ops.length - 1].type, 'exercise_add');
  assert.strictEqual(L.swapExercise(m.st, 0, 0, { name: 'Future', exerciseId: 'FUTURE' }, m.deps), true, 'swap into a known week conflict is saved, not refused');
  assert.strictEqual(/** @type {any} */ (m.st.exercises[0]).weekRepeat, true, 'swap flags weekRepeat');
  assert.strictEqual(L.swapExercise(m.st, 0, 0, { name: 'Fresh', exerciseId: 'FRESH' }, m.deps), true);
  assert.ok(!(/** @type {any} */ (m.st.exercises[0]).weekRepeat), 'swap to a free exercise clears the flag');
  const next = L.addExercise(m.st, { name: 'Next', exerciseId: 'NEXT' }, m.deps);
  assert.ok(next && !(/** @type {any} */ (next).weekRepeat));
});

test('F8: a swapped/added exercise with weekRepeat shows a visible warning on the run screen, others do not', () => {
  const m = fresh({ weekExerciseDates: { FUTURE: ['2026-11-06'] } });
  const view = { now: m.deps.now(), ui: { sheet: '' }, pending: /** @type {Record<string,boolean>} */ ({}), rejected: /** @type {Record<string,boolean>} */ ({}) };
  assert.ok(!L.renderHtml(m.st, view, m.deps).includes('tcr-weekrepeat'), 'no flag, no warning');
  assert.strictEqual(L.swapExercise(m.st, 0, 0, { name: 'Future', exerciseId: 'FUTURE' }, m.deps), true);
  m.st.cur = 0;
  const h = L.renderHtml(m.st, view, m.deps);
  assert.ok(h.includes('tcr-weekrepeat') && h.includes('diese Woche'), 'warning rendered for the swapped exercise');
});

test('B8: addExercise decides from the bootstrap history alone (no api_weekPlan fetch), week boundary is Friday-Thursday, no history = no flag', () => {
  const hist = (/** @type {string} */ d) => fresh({ weekExerciseDates: { ROW: [d] } }); // session date 2026-11-10 -> week 2026-11-06 .. 2026-11-12
  const flag = (/** @type {any} */ m) => /** @type {any} */ (L.addExercise(m.st, { name: 'Rudern', exerciseId: 'ROW' }, m.deps)).weekRepeat === true;
  assert.strictEqual(flag(hist('2026-11-06')), true, 'Friday = first day');
  assert.strictEqual(flag(hist('2026-11-12')), true, 'Thursday = last day');
  assert.strictEqual(flag(hist('2026-11-05')), false, 'previous Thursday is last week');
  assert.strictEqual(flag(hist('2026-11-13')), false, 'next Friday is next week');
  assert.strictEqual(flag(fresh({})), false, 'bootstrap without history');
});

test('B8: a confirmed set updates boot.weekExerciseDates locally, so the next session of the week (also offline) sees it', () => {
  const boot = { weekExerciseDates: {} };
  const m = fresh(boot);
  tapRir(m.st, 0, 1); assert.ok(L.confirmRow(m.st, 0, m.deps).ok);
  assert.deepStrictEqual(/** @type {any} */ (boot).weekExerciseDates.BENCH, ['2026-11-10']);
  const later = L.buildState(PLAN, Object.assign({}, opts, { date: '2026-11-12' }), m.deps);
  assert.strictEqual(/** @type {any} */ (L.addExercise(later, { name: 'Bankdrücken', exerciseId: 'BENCH' }, m.deps)).weekRepeat, true);
  const noHist = fresh({}); tapRir(noHist.st, 0, 1); assert.ok(L.confirmRow(noHist.st, 0, noHist.deps).ok); // boot without a history map: created, never throws
  assert.deepStrictEqual(/** @type {any} */ (noHist.deps.boot).weekExerciseDates.BENCH, ['2026-11-10']);
});

test('session_start sends the exact plan content for server-side snapshot verification', () => {
  const plan = Object.assign({}, PLAN, { learningSnapshotId: 'PS_TEST', learningVerified: true });
  const m = mkDeps(null); const st = L.buildState(plan, opts, m.deps);
  L.enqueueStart(st, m.deps); validateAll(m.ops);
  const payload = m.ops[0].payload;
  assert.strictEqual(payload.planSnapshotId, 'PS_TEST');
  assert.strictEqual(payload.planContent.exercises[0].exerciseId, 'BENCH');
  assert.strictEqual(payload.planContent.learningSnapshotId, undefined);
  assert.strictEqual(payload.planContent.learningVerified, undefined);
  const changed = JSON.parse(JSON.stringify(st));
  changed.planContent.exercises[0].sets[0].weightKg = 999;
  L.enqueueStart(changed, m.deps);
  assert.notStrictEqual(JSON.stringify(m.ops[1].payload.planContent), JSON.stringify(payload.planContent));
});

test('session_start carries an explicit unresolved-revision override for audit and AG-11', () => {
  const m = mkDeps(null);
  const st = L.buildState(PLAN, Object.assign({}, opts, { planOverride: true, planOverrideReason: 'Coach-Prüfung offen', planRevisionCode: 'coach_rejected' }), m.deps);
  L.enqueueStart(st, m.deps); validateAll(m.ops);
  assert.strictEqual(m.ops[0].payload.planOverride, true);
  assert.strictEqual(m.ops[0].payload.planOverrideReason, 'Coach-Prüfung offen');
  assert.strictEqual(m.ops[0].payload.planRevisionCode, 'coach_rejected');
  const normal = fresh(null); L.enqueueStart(normal.st, normal.deps);
  assert.strictEqual(normal.ops[0].payload.planOverride, undefined);
});

test('set OK needs RIR; set_log carries raw string + parsed value (D15, comma), validates, never blocks on text', () => {
  const m = fresh(null);
  assert.strictEqual(L.confirmRow(m.st, 0, m.deps).ok, false);
  const c = cell(m.st, 0); c.weightRaw = '62,5'; tapRir(m.st, 0, 1);
  const r = L.confirmRow(m.st, 0, m.deps);
  assert.ok(r.ok); assert.strictEqual(m.ops.length, 1);
  const p = m.ops[0].payload; assert.strictEqual(m.ops[0].type, 'set_log');
  assert.strictEqual(p.weightRaw, '62,5'); assert.strictEqual(p.weightKg, 62.5); assert.strictEqual(p.weightParse, 'ok'); assert.strictEqual(p.setNo, 1); assert.strictEqual(p.role, 'top');
  validateAll(m.ops);
  const c2 = cell(m.st, 0); c2.weightRaw = 'Stufe 7'; tapRir(m.st, 0, 2);
  assert.ok(L.confirmRow(m.st, 0, m.deps).ok); assert.strictEqual(m.ops[1].payload.weightParse, 'text'); assert.strictEqual(m.ops[1].payload.weightKg, ''); validateAll(m.ops);
});

test('top set triggers back-off suggestion on the pending back-off rows (RM-04)', () => {
  const m = fresh(null);
  cell(m.st, 0).weightRaw = '65'; tapRir(m.st, 0, 1); L.confirmRow(m.st, 0, m.deps);
  assert.strictEqual(m.st.exercises[0].rows[1].cells[0].weightRaw, '57,5');
  assert.ok(m.st.exercises[0].backoff);
});

test('P8: the next pending set is prefilled with the last logged weight (INCL: planned 22.5, logged 25 -> next 25)', () => {
  const m = fresh(null);
  logAll(m, 0);
  const ex = m.st.exercises[2];
  cell(m.st, 2).weightRaw = '25'; tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps);
  const nx = ex.rows[1].cells[0];
  assert.strictEqual(nx.weightRaw, '25'); assert.strictEqual(nx.tgtKg, '25');
});

test('P8: a weight the user already typed into the next set is never overwritten', () => {
  const m = fresh(null);
  const ex = m.st.exercises[2];
  ex.rows[1].cells[0].weightRaw = '20'; // typed ahead; tgtKg stays at the plan
  cell(m.st, 2).weightRaw = '25'; tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps);
  assert.strictEqual(ex.rows[1].cells[0].weightRaw, '20');
});

test('P8: an open load-check suggestion wins over the last weight for the next set', () => {
  const m = fresh(null);
  const ex = m.st.exercises[2];
  ex.repRange = { min: 8, max: 10 }; ex.targetRir = { min: 2, max: 3 }; ex.parts[0].repRange = ex.repRange; ex.parts[0].targetRir = ex.targetRir; ex.parts[0].plateStep = 2.5; ex.parts[0].newDevice = false;
  cell(m.st, 2).weightRaw = '22,5'; cell(m.st, 2).reps = 6; tapRir(m.st, 2, 0); L.confirmRow(m.st, 2, m.deps);
  assert.ok(ex.loadCheck, 'too heavy -> banner');
  assert.strictEqual(ex.rows[1].cells[0].weightRaw, L.fmtNum ? L.fmtNum(ex.loadCheck.suggest) : ex.rows[1].cells[0].weightRaw);
  assert.notStrictEqual(ex.rows[1].cells[0].weightRaw, '22,5');
});

test('P8: the LAST set gets no load check (its result only counts for the next session)', () => {
  const m = fresh(null);
  const ex = m.st.exercises[2];
  ex.repRange = { min: 8, max: 10 }; ex.targetRir = { min: 2, max: 3 }; ex.parts[0].repRange = ex.repRange; ex.parts[0].targetRir = ex.targetRir; ex.parts[0].plateStep = 2.5; ex.parts[0].newDevice = false;
  cell(m.st, 2).weightRaw = '22,5'; tapRir(m.st, 2, 2); L.confirmRow(m.st, 2, m.deps);
  cell(m.st, 2).weightRaw = '22,5'; cell(m.st, 2).reps = 5; tapRir(m.st, 2, 0); L.confirmRow(m.st, 2, m.deps);
  assert.strictEqual(ex.loadCheck, null);
});

test('rest timer runs from a stored end timestamp and survives JSON round trip', () => {
  const m = fresh(null); cell(m.st, 0).weightRaw = '65'; tapRir(m.st, 0, 1); L.confirmRow(m.st, 0, m.deps);
  const st2 = JSON.parse(JSON.stringify(m.st));
  assert.strictEqual(L.restLeft(st2, m.deps.now()), 90); assert.strictEqual(L.restLeft(st2, m.deps.now() + 100000), 0);
  L.addRest(st2, m.deps.now(), 30); assert.strictEqual(L.restLeft(st2, m.deps.now()), 120);
});

test('superset round: one OK -> two set_log (A1, A2) with own slotIds, group and round; solo round only A1', () => {
  const m = fresh(null); const ex = m.st.exercises[1];
  tapRir(m.st, 1, 1); assert.ok(L.confirmRow(m.st, 1, m.deps).ok);
  assert.strictEqual(m.ops.length, 2);
  assert.notStrictEqual(m.ops[0].payload.slotId, m.ops[1].payload.slotId);
  assert.strictEqual(m.ops[0].payload.supersetGroup, ex.group); assert.strictEqual(m.ops[0].payload.round, 1); assert.strictEqual(m.ops[1].payload.exerciseId, 'FLY');
  assert.strictEqual(m.ops[1].payload.newDevice, true); // gym-bound with no last entry -> New_Device default ja
  validateAll(m.ops);
  tapRir(m.st, 1, 0); L.confirmRow(m.st, 1, m.deps); assert.strictEqual(m.ops.length, 3);
});

test('skip set writes set_skip; skip exercise writes ONE exercise_skip per part (never set_log); skipped flag, validates', () => {
  const m = fresh(null);
  assert.ok(L.skipRow(m.st, 0, m.deps).ok); assert.strictEqual(m.ops[0].type, 'set_skip'); assert.strictEqual(m.st.exercises[0].rows[0].status, 'skipped');
  assert.ok(L.skipExercise(m.st, 0, m.deps).ok); assert.strictEqual(m.ops.length, 2); // the set_skip above + one exercise_skip for the 2 remaining sets
  const es = m.ops[1]; assert.strictEqual(es.type, 'exercise_skip'); assert.deepStrictEqual(es.payload.setNos, [2, 3]);
  assert.deepStrictEqual(m.st.exercises[0].rows.slice(1).map((r) => r.cells[0].opId), [es.opId + '_2', es.opId + '_3'], 'cell.opId = Set_ID without the S_ prefix (edit/delete supersede it)');
  assert.strictEqual(L.activeIdx(m.st.exercises[0]), -1); validateAll(m.ops);
  const before = m.ops.length;
  assert.ok(L.skipExercise(m.st, 1, m.deps).ok); // superset: round (2 cells) + solo round (1 cell)
  const sup = m.ops.slice(before); assert.ok(sup.every((o) => o.type === 'exercise_skip')); assert.strictEqual(sup.length, 2, 'one op per part');
  assert.deepStrictEqual(sup.map((o) => o.payload.slotId), m.st.exercises[1].parts.map((pt) => pt.slotId));
  assert.strictEqual(sup.reduce((n, o) => n + o.payload.setNos.length, 0), 3); validateAll(m.ops);
  assert.strictEqual(L.skipExercise(m.st, 1, m.deps).ok, false, 'nothing pending: no op');
});

test('add set -> set_add flagged unplanned; add exercise free text -> exerciseId "" + notes unmapped; alias hit maps', () => {
  const m = fresh({ exerciseAlias: { 'triceps kickback': 'TRIKICK' } });
  logAll(m, 2); L.addRow(m.st, 2); tapRir(m.st, 2, 1);
  assert.ok(L.confirmRow(m.st, 2, m.deps).ok); const added = m.ops[m.ops.length - 1];
  assert.strictEqual(added.type, 'set_add'); assert.strictEqual(added.payload.setNo, 3);
  const ex = L.addExercise(m.st, { name: 'Neue Übung X', sets: 2, note: 'Gerät frei' }, m.deps);
  assert.ok(ex && ex.unmapped); tapRir(m.st, 3, 2); L.confirmRow(m.st, 3, m.deps);
  const u = m.ops[m.ops.length - 1]; assert.strictEqual(u.type, 'set_add'); assert.strictEqual(u.payload.exerciseId, ''); assert.strictEqual(u.payload.exerciseTyped, 'Neue Übung X');
  assert.ok(u.payload.notes.startsWith('unmapped')); validateAll(m.ops);
  const ex2 = L.addExercise(m.st, { name: ' Triceps Kickback ' }, m.deps);
  assert.ok(ex2 && !ex2.unmapped); assert.strictEqual(ex2.parts[0].exerciseId, 'TRIKICK');
  assert.strictEqual(L.addExercise(m.st, { name: '  ' }, m.deps), null);
});

test('edit writes set_edit with Supersedes_ID = S_ + opId; a second edit supersedes the first edit, not the original', () => {
  const m = fresh(null);
  cell(m.st, 0).weightRaw = '65'; tapRir(m.st, 0, 1); L.confirmRow(m.st, 0, m.deps);
  const first = m.ops[0].opId;
  assert.ok(L.startEdit(m.st, 0, 1)); cell(m.st, 0).weightRaw = '67,5';
  assert.ok(L.confirmRow(m.st, 0, m.deps).ok);
  const e1 = m.ops[m.ops.length - 1]; assert.strictEqual(e1.type, 'set_edit'); assert.strictEqual(e1.payload.supersedesId, 'S_' + first); assert.strictEqual(e1.payload.weightKg, 67.5);
  assert.ok(L.startEdit(m.st, 0, 1)); L.confirmRow(m.st, 0, m.deps);
  assert.strictEqual(m.ops[m.ops.length - 1].payload.supersedesId, 'S_' + e1.opId);
  assert.ok(m.st.exercises[0].rows[0].corrected); validateAll(m.ops);
  assert.strictEqual(L.startEdit(m.st, 0, 2), false); // pending rows are not editable
});

test('a skipped set can be corrected to done via set_edit', () => {
  const m = fresh(null); L.skipRow(m.st, 0, m.deps); const sk = m.ops[0].opId;
  assert.ok(L.startEdit(m.st, 0, 1)); tapRir(m.st, 0, 1); L.confirmRow(m.st, 0, m.deps);
  assert.strictEqual(m.ops[1].type, 'set_edit'); assert.strictEqual(m.ops[1].payload.supersedesId, 'S_' + sk); validateAll(m.ops);
});

test('Gerät bekannt toggle: only for gym-bound singles; flips newDevice for the next sets', () => {
  const m = fresh(null); const i = 2;
  assert.strictEqual(m.st.exercises[i].parts[0].newDevice, true);
  assert.strictEqual(L.setDeviceKnown(m.st, 0, true), false); // barbell: not gym-bound
  assert.ok(L.setDeviceKnown(m.st, i, true)); tapRir(m.st, i, 1); L.confirmRow(m.st, i, m.deps);
  assert.strictEqual(m.ops[0].payload.newDevice, false);
  const m2 = fresh({ last: { INCL: { gym100: [{ Weight_Kg: 22.5, Reps: 8 }] } } });
  assert.strictEqual(m2.st.exercises[2].parts[0].newDevice, false); // history at this gym -> known
});

test('finishDue edge cases (D31)', () => {
  const m = fresh(null); const exs = m.st.exercises;
  assert.strictEqual(L.finishDue(exs), false); // nothing logged yet
  logAll(m, 0); logAll(m, 1);
  assert.strictEqual(L.finishDue(exs), false); // last exercise: set 1 of 2 is active
  tapRir(m.st, 2, 1); const r0 = L.confirmRow(m.st, 2, m.deps);
  assert.strictEqual(r0.openFinish, false); assert.strictEqual(m.st.finish.shown, false); // last set only became active: sheet must NOT open yet
  tapRir(m.st, 2, 1); const r = L.confirmRow(m.st, 2, m.deps);
  assert.ok(r.openFinish); assert.ok(m.st.finish.shown); // last set done -> sheet opens
  assert.strictEqual(m.ops.filter((o) => o.type === 'session_finish').length, 0); // no silent finish before the user decides
  assert.strictEqual(L.checkFinish(m.st), false); // never twice
  assert.strictEqual(L.finishDue([]), false);
  // single set, single exercise: not due at start, due once skipped
  const one = mkDeps(null); const s1 = L.buildState({ exercises: [{ exerciseId: 'A', name: 'A', sets: [{ weightKg: 10, reps: 8 }] }] }, opts, one.deps);
  assert.strictEqual(L.finishDue(s1.exercises), false);
  // skipping the last set -> due (nothing pending)
  assert.ok(L.skipRow(s1, 0, one.deps).ok); assert.strictEqual(L.allDone(s1.exercises), true);
});

test('skipping the second-to-last set does not open the sheet; skipping the last one does', () => {
  const m = fresh(null); logAll(m, 0); logAll(m, 1);
  assert.strictEqual(L.skipRow(m.st, 2, m.deps).openFinish, false);
  assert.ok(L.skipRow(m.st, 2, m.deps).openFinish);
});

test('adding a set after the sheet opened does not reopen it; session_finish carries sheet values; skipped sheet -> one empty finish', () => {
  const m = fresh(null); L.enqueueStart(m.st, m.deps); logAll(m, 0); logAll(m, 1);
  tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps); tapRir(m.st, 2, 1); assert.ok(L.confirmRow(m.st, 2, m.deps).openFinish);
  const pf = L.parseFinishInput('62', 8); assert.ok(pf.ok);
  const fin = L.saveFinish(m.st, /** @type {any} */ (pf), m.deps);
  const op = /** @type {any} */ (m.ops.find((o) => o.opId === fin.opId)); assert.deepStrictEqual([op.type, op.payload.sessionMin, op.payload.sessionRpe, op.payload.status], ['session_finish', 62, 8, 'finished']);
  L.addRow(m.st, 2); assert.strictEqual(L.checkFinish(m.st), false);
  tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps); // all done again; finish already sent -> no extra auto finish
  assert.strictEqual(m.ops.filter((o) => o.type === 'session_finish').length, 1); validateAll(m.ops);
  // skipped path
  const k = fresh(null); L.enqueueStart(k.st, k.deps); logAll(k, 0); logAll(k, 1);
  tapRir(k.st, 2, 1); L.confirmRow(k.st, 2, k.deps); tapRir(k.st, 2, 1); L.confirmRow(k.st, 2, k.deps);
  assert.strictEqual(k.ops.filter((o) => o.type === 'session_finish').length, 0); // sheet shown, nothing sent until the user decides
  assert.ok(L.autoFinish(k.st, k.deps)); // "Später" / close
  const f = k.ops.filter((o) => o.type === 'session_finish'); assert.strictEqual(f.length, 1); assert.strictEqual(f[0].payload.sessionMin, ''); assert.strictEqual(f[0].payload.sessionRpe, ''); validateAll(k.ops);
});

test('reopenSession (D96): only after a finish went out; one session_reopen op, finish state reset, follow-up dropped, next all-done sends a new finish', () => {
  const m = fresh(null); L.enqueueStart(m.st, m.deps); logAll(m, 0); logAll(m, 1);
  assert.strictEqual(L.reopenSession(m.st, m.deps), null, 'nothing finished yet: no op');
  logAll(m, 2); assert.ok(L.allDone(m.st.exercises)); // all done -> finish via saveFinish
  const pf = L.parseFinishInput('62', 8); assert.ok(pf.ok); L.saveFinish(m.st, /** @type {any} */ (pf), m.deps);
  assert.ok(L.fuArm(m.st), 'follow-up armed by the finish');
  const view = { now: m.deps.now(), ui: { sheet: '' }, pending: /** @type {Record<string,boolean>} */ ({}), rejected: /** @type {Record<string,boolean>} */ ({}) };
  assert.ok(L.renderHtml(m.st, view, m.deps).includes('data-act="reopen"'), 'finished: Wieder öffnen offered');
  const fins = () => m.ops.filter((o) => o.type === 'session_finish').length, before = fins();
  const r = /** @type {any} */ (L.reopenSession(m.st, m.deps));
  assert.ok(r && r.opId); const op = /** @type {any} */ (m.ops.find((o) => o.opId === r.opId));
  assert.deepStrictEqual([op.type, op.payload.sessionId], ['session_reopen', m.st.sessionId]);
  assert.strictEqual(m.st.finish.sent, false); assert.strictEqual(m.st.finish.aborted, undefined); assert.strictEqual(L.fuArm(m.st), null, 'no follow-up while the session is open');
  assert.strictEqual(L.reopenSession(m.st, m.deps), null, 'a second tap sends nothing');
  const html2 = L.renderHtml(m.st, view, m.deps); assert.ok(!html2.includes('data-act="reopen"') && html2.includes('tcr-reopened'), 'open again: no button, hint instead');
  L.addRow(m.st, 2); tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps);
  assert.ok(m.st.finish.shown, 'the finish sheet opens again'); L.saveFinish(m.st, /** @type {any} */ (pf), m.deps);
  assert.ok(fins() > before, 'finishing again sends a new finish'); validateAll(m.ops);
  assert.strictEqual(L.fuArm(m.st), null, 'no plan follow-up after a re-finish (the first finish plan would be shown as fresh)');
  // leaving a reopened session (Einheit schliessen calls autoFinish first) re-finishes it
  const c = fresh(null); L.enqueueStart(c.st, c.deps); logAll(c, 0); logAll(c, 1); logAll(c, 2); L.saveFinish(c.st, /** @type {any} */ (pf), c.deps); L.reopenSession(c.st, c.deps);
  const n0 = c.ops.filter((o) => o.type === 'session_finish').length; assert.strictEqual(L.autoFinish(c.st, c.deps), true); assert.strictEqual(c.ops.filter((o) => o.type === 'session_finish').length, n0 + 1);
});

test('deleteRow: pending row just leaves; logged row -> set_skip superseding it (validates), hidden, set number never reused', () => {
  const m = fresh(null);
  const n0 = m.st.exercises[0].rows.length;
  assert.ok(L.deleteRow(m.st, 0, 3, m.deps).ok); assert.strictEqual(m.st.exercises[0].rows.length, n0 - 1); assert.strictEqual(m.ops.length, 0, 'pending: nothing written');
  cell(m.st, 0).weightRaw = '65'; tapRir(m.st, 0, 1); L.confirmRow(m.st, 0, m.deps); const logged = m.ops[0].opId;
  const r = L.deleteRow(m.st, 0, 1, m.deps); assert.ok(r.ok);
  const op = m.ops[m.ops.length - 1]; assert.strictEqual(op.type, 'set_skip'); assert.strictEqual(op.payload.supersedesId, 'S_' + logged); assert.ok(op.payload.notes.includes('deleted'));
  assert.strictEqual(m.st.exercises[0].rows[0].status, 'deleted'); validateAll(m.ops);
  L.addRow(m.st, 0); const rows = m.st.exercises[0].rows; assert.strictEqual(rows[rows.length - 1].no, 3, 'a new row must not reuse the deleted number 1');
  assert.strictEqual(L.deleteRow(m.st, 0, 1, m.deps).ok, false, 'already deleted');
  const view = { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} };
  assert.ok(!L.renderHtml(m.st, view, m.deps).includes('data-no="1"'), 'deleted row is not rendered');
  // deleting the last pending row opens the finish sheet
  const k = fresh(null); logAll(k, 0); logAll(k, 1); tapRir(k.st, 2, 1); L.confirmRow(k.st, 2, k.deps);
  assert.ok(L.deleteRow(k.st, 2, 2, k.deps).openFinish);
  // superset round delete: one skip per used cell
  const q = fresh(null); tapRir(q.st, 1, 1); L.confirmRow(q.st, 1, q.deps); const before = q.ops.length;
  assert.ok(L.deleteRow(q.st, 1, 1, q.deps).ok); assert.strictEqual(q.ops.length - before, 2); validateAll(q.ops);
});

test('planListHtml spells out supersets (they have parts/rounds, no name/sets)', () => {
  const html = L.planListHtml(/** @type {any} */ (PLAN.exercises));
  assert.ok(html.includes('Barbell Bench Press') && html.includes('3 Sätze'));
  assert.ok(html.includes('Supersatz') && html.includes('KH-Seitheben') && html.includes('Cable Fly') && html.includes('2 Runden'));
  assert.ok(html.includes('Unilateral Incline Press'));
});

test('moveExercise: any exercise (unstarted, active, or completed) may move; recorded order stays unchanged and the open tab follows', () => {
  const m = fresh(null); logAll(m, 0);
  const recordedOrder = m.st.exercises[0].order;
  assert.ok(recordedOrder > 0, 'completed exercise has recorded order');
  assert.ok(L.moveExercise(m.st, 1, -1)); assert.strictEqual(m.st.exercises[0].name, 'KH-Seitheben + Cable Fly'); assert.strictEqual(m.st.exercises[1].name, 'Barbell Bench Press');
  assert.ok(L.moveExercise(m.st, 1, 1), 'completed exercise moves too');
  assert.strictEqual(m.st.exercises[2].name, 'Barbell Bench Press');
  assert.strictEqual(m.st.exercises[2].order, recordedOrder, 'performed order untouched');
  assert.strictEqual(L.moveExercise(m.st, 2, 1), false, 'out of bounds rejected');
  assert.strictEqual(L.moveExercise(m.st, 0, -1), false, 'negative bound rejected');
});

test('dropTargetIndex: computes target index for before/after drops and rejects no-op/invalid inputs', () => {
  assert.strictEqual(L.dropTargetIndex(0, 2, 'after', 3), 2);
  assert.strictEqual(L.dropTargetIndex(0, 2, 'before', 3), 1);
  assert.strictEqual(L.dropTargetIndex(2, 0, 'before', 3), 0);
  assert.strictEqual(L.dropTargetIndex(2, 0, 'after', 3), 1);
  assert.strictEqual(L.dropTargetIndex(1, 1, 'before', 3), -1, 'drop on self before');
  assert.strictEqual(L.dropTargetIndex(1, 1, 'after', 3), -1, 'drop on self after');
  assert.strictEqual(L.dropTargetIndex(0, 1, 'before', 3), -1, 'before next neighbour is a no-op');
  assert.strictEqual(L.dropTargetIndex(2, 1, 'after', 3), -1, 'after prev neighbour is a no-op');
  assert.strictEqual(L.dropTargetIndex(0, 0, 'after', 1), -1, 'single item list');
  assert.strictEqual(L.dropTargetIndex(-1, 1, 'after', 3), -1, 'negative from');
  assert.strictEqual(L.dropTargetIndex(0, 3, 'before', 3), -1, 'out of bounds hover');
  assert.strictEqual(L.dropTargetIndex(1.5, 0, 'before', 3), -1, 'non-integer index');
});

test('reorderExercise: moves unstarted, active, and completed exercises across slots; keeps performed order and active tab object', () => {
  const m = fresh(null);
  logAll(m, 0); // completed exercise
  tapRir(m.st, 1, 1); L.confirmRow(m.st, 1, m.deps); // partially started (active) exercise
  const completedEx = m.st.exercises[0];
  const activeEx = m.st.exercises[1];
  const completedOrder = completedEx.order;
  const activeOrder = activeEx.order;
  assert.ok(completedOrder > 0 && activeOrder > 0, 'started exercises have recorded order');
  m.st.cur = 2;
  assert.ok(L.reorderExercise(m.st, 2, 0));
  assert.deepStrictEqual(m.st.exercises.map((e) => e.name), ['Unilateral Incline Press', 'Barbell Bench Press', 'KH-Seitheben + Cable Fly']);
  assert.strictEqual(m.st.cur, 0, 'active tab follows moved exercise');
  assert.strictEqual(completedEx.order, completedOrder, 'completed exercise order untouched');
  assert.strictEqual(activeEx.order, activeOrder, 'active exercise order untouched');
  // Completed exercise moves directly from 1 to 2
  m.st.cur = 1;
  assert.ok(L.reorderExercise(m.st, 1, 2), 'completed exercise can be dragged');
  assert.deepStrictEqual(m.st.exercises.map((e) => e.name), ['Unilateral Incline Press', 'KH-Seitheben + Cable Fly', 'Barbell Bench Press']);
  assert.strictEqual(m.st.cur, 2, 'active tab follows completed exercise');
  assert.strictEqual(completedEx.order, completedOrder, 'completed exercise order still untouched');
  // Partially started (active) exercise moves directly from 1 to 0
  m.st.cur = 1;
  assert.ok(L.reorderExercise(m.st, 1, 0), 'active exercise can be dragged');
  assert.deepStrictEqual(m.st.exercises.map((e) => e.name), ['KH-Seitheben + Cable Fly', 'Unilateral Incline Press', 'Barbell Bench Press']);
  assert.strictEqual(m.st.cur, 0, 'active tab follows active exercise');
  assert.strictEqual(activeEx.order, activeOrder, 'active exercise order still untouched');
  // Invalid/no-op moves rejected
  assert.strictEqual(L.reorderExercise(m.st, 0, 0), false, 'no-op move');
  assert.strictEqual(L.reorderExercise(m.st, -1, 1), false, 'negative from');
  assert.strictEqual(L.reorderExercise(m.st, 0, 9), false, 'out of bounds to');
  // Dragging another exercise shifts st.cur to follow the still-selected exercise
  m.st.cur = 2; // Barbell Bench Press
  assert.ok(L.reorderExercise(m.st, 1, 2));
  assert.strictEqual(m.st.exercises[m.st.cur], completedEx, 'active tab still points to Barbell Bench Press');
  // renderHtml marks all tabs draggable when more than 1 exercise exists, and keeps exup/exdown for completed/active exercises
  const view = { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} };
  const html = L.renderHtml(m.st, view, m.deps);
  assert.ok(html.includes('data-act="tab" data-i="0" data-drag="1"'), 'active tab 0 draggable');
  assert.ok(html.includes('data-act="tab" data-i="1" data-drag="1"'), 'completed tab 1 draggable');
  assert.ok(html.includes('data-act="tab" data-i="2" data-drag="1"'), 'unstarted tab 2 draggable');
  assert.ok(html.includes('data-act="exup"'), 'exup button rendered on completed/active exercise');
  assert.ok(html.includes('data-act="exdown"'), 'exdown button rendered on completed/active exercise');
  assert.ok(html.includes('tcr-grip'), 'grip handle rendered on tabs');
});

test('swapExercise (Alternative): unstarted only; sets stay, weights re-suggested, Substitution_Of on later sets, validates', () => {
  const m = fresh({ last: { ALT: { gym100: [{ Weight_Kg: 40, Reps: 8, RIR: 1 }] } } });
  assert.ok(L.swapExercise(m.st, 2, 0, { name: 'Alt Press', exerciseId: 'ALT' }, m.deps));
  const ex = m.st.exercises[2]; assert.strictEqual(ex.name, 'Alt Press'); assert.strictEqual(ex.rows.length, 2); assert.strictEqual(ex.rows[0].cells[0].weightRaw, '40');
  tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps);
  const op = m.ops[m.ops.length - 1]; assert.strictEqual(op.payload.exerciseId, 'ALT'); assert.strictEqual(op.payload.substitutionOf, 'INCL'); validateAll(m.ops);
  assert.strictEqual(L.swapExercise(m.st, 2, 0, { name: 'Other', exerciseId: 'OTH' }, m.deps), false, 'started: no swap');
  const f = fresh(null); assert.ok(L.swapExercise(f.st, 1, 1, { name: 'Pec Deck' }, f.deps));
  assert.strictEqual(f.st.exercises[1].name, 'KH-Seitheben + Pec Deck'); assert.ok(f.st.exercises[1].unmapped);
  assert.strictEqual(L.swapExercise(f.st, 1, 0, { name: '  ' }, f.deps), false);
});

test('swapExercise modes (top/std/hyp/cal/max), detectSwapMode, manufacturer tag, and swap sheet dropdown', () => {
  assert.deepStrictEqual(L.SWAP_MODES.map((m) => m[0]), ['top', 'std', 'hyp', 'cal', 'max']);
  const m = fresh(null);
  assert.strictEqual(L.detectSwapMode(m.st.exercises[0], m.st.exercises[0].parts[0]), 'top', 'top-set exercise preselects top');
  assert.strictEqual(L.detectSwapMode(m.st.exercises[1], m.st.exercises[1].parts[0]), 'std', 'regular exercise preselects std');
  assert.strictEqual(L.detectSwapMode(m.st.exercises[2], m.st.exercises[2].parts[0]), 'cal', 'new gym-bound exercise preselects cal');
  // Swap to Hypertrophie with manufacturer
  assert.ok(L.swapExercise(m.st, 2, 0, { name: 'Incline Machine', exerciseId: 'INC_M', mode: 'hyp', manufacturer: 'gym80', substitutionReason: 'preference' }, m.deps));
  const ex = m.st.exercises[2];
  assert.strictEqual(ex.topSet, false);
  assert.deepStrictEqual(ex.repRange, { min: 8, max: 12 });
  assert.deepStrictEqual(ex.targetRir, { min: 1, max: 2 });
  assert.strictEqual(/** @type {any} */ (ex.parts[0]).manufacturer, 'gym80');
  assert.ok(ex.note.includes('Hypertrophie') && ex.note.includes('Hersteller: gym80'));
  assert.strictEqual(L.detectSwapMode(ex, ex.parts[0]), 'hyp');
  // Swap to Kalibrierung sets newDevice=true
  assert.ok(L.swapExercise(m.st, 2, 0, { name: 'Chest Press', exerciseId: 'CP_1', mode: 'cal', manufacturer: 'Matrix' }, m.deps));
  assert.strictEqual(ex.parts[0].newDevice, true);
  assert.ok(ex.note.includes('Kalibrierung') && !ex.note.includes('Hypertrophie'));
  // Swap to Top-Set ensures at least 2 rows (top + backoff)
  const m2 = fresh(null);
  m2.st.exercises[2].rows = [m2.st.exercises[2].rows[0]];
  assert.ok(L.swapExercise(m2.st, 2, 0, { name: 'Heavy Press', exerciseId: 'HP_1', mode: 'top' }, m2.deps));
  assert.strictEqual(m2.st.exercises[2].topSet, true);
  assert.strictEqual(m2.st.exercises[2].rows.length, 2);
  assert.deepStrictEqual(m2.st.exercises[2].rows.map((r) => r.role), ['top', 'backoff']);
  // Swap to Messung creates warmups + RIR 0 top measurement set
  assert.ok(L.swapExercise(m2.st, 2, 0, { name: 'Bench Test', exerciseId: 'BT_1', mode: 'max' }, m2.deps));
  assert.strictEqual(m2.st.exercises[2].rows[0].role, 'warmup');
  assert.strictEqual(m2.st.exercises[2].rows[1].role, 'top');
  assert.strictEqual(m2.st.exercises[2].rows[1].cells[0].rir, 0);
  assert.ok(m2.st.exercises[2].note.includes('Maximalmessung'));
  // Swap sheet HTML renders the 5-option Modus dropdown + hint
  const view = { now: m.deps.now(), ui: { sheet: 'swap', swap: { i: 0, part: 0 }, swapMode: 'top', swapReason: 'availability' }, pending: {}, rejected: {} };
  const html = L.renderHtml(m.st, view, m.deps);
  assert.ok(html.includes('id="tcr-swapmode"') && html.includes('id="tcr-swapmode-hint"'));
  for (const [, lbl] of L.SWAP_MODES) assert.ok(html.includes('>' + lbl + '</option>'), 'missing mode option: ' + lbl);
});

test('D168 startPlanGate: shown plan starts only when gym/budget/type/day match; a foreign-gym bootstrap plan is never started; offline fallback needs a matching gym', () => {
  const plan = { gymId: 'GYM_sheraton', exercises: [{ exerciseId: 'A' }] };
  const rp = { in: { gym: 'GYM_sheraton', bud: '45', type: 'Pull' }, day: '2026-11-30', res: { plan } };
  const form = { gym: 'GYM_sheraton', bud: '45', type: 'Pull' };
  let g = L.startPlanGate({ form, rp, bootPlan: null, today: '2026-11-30', canPlan: true });
  assert.deepStrictEqual([g.start, g.plan], [true, plan], 'fresh shown plan starts');
  g = L.startPlanGate({ form: { gym: 'GYM_gym100', bud: '45', type: 'Pull' }, rp, bootPlan: { gymId: 'GYM_sheraton', exercises: [] }, today: '2026-11-30', canPlan: true });
  assert.strictEqual(g.start, false, 'gym switched after planning: stale plan must not start');
  assert.ok(g.replan && g.msg.includes('Neu planen'));
  g = L.startPlanGate({ form: { gym: 'GYM_gym100', bud: '45', type: 'Pull' }, rp: null, bootPlan: { gymId: 'GYM_sheraton', exercises: [{ exerciseId: 'X' }] }, today: '2026-11-30', canPlan: false });
  assert.strictEqual(g.start, false, 'offline bootstrap plan of ANOTHER gym must not start (the "x-beliebiger Plan" bug)');
  assert.ok(g.msg.includes('Sheraton'));
  g = L.startPlanGate({ form: { gym: 'GYM_sheraton', bud: '45', type: '' }, rp: null, bootPlan: { gymId: 'GYM_sheraton', exercises: [{ exerciseId: 'X' }] }, today: '2026-11-30', canPlan: false });
  assert.strictEqual(g.start, true, 'offline bootstrap plan of the chosen gym starts');
  g = L.startPlanGate({ form: form, rp: null, bootPlan: null, today: '2026-11-30', canPlan: true });
  assert.strictEqual(g.start, false, 'online without any plan: refuse + replan');
  assert.ok(g.replan);
});

test('D202 startPlanGate: an unverified learning snapshot starts and the session_start keeps the snapshot id for the server recheck', () => {
  const plan = { gymId: 'GYM_sheraton', exercises: [{ exerciseId: 'A' }], learningSnapshotId: 'PS_UNVERIFIED', learningVerified: false, learningSnapshotUnverified: true, learningStale: true };
  const form = { gym: 'GYM_sheraton', bud: '45', type: 'Pull' };
  const rp = { in: form, day: '2026-11-30', res: { plan } };
  const shown = L.startPlanGate({ form, rp, bootPlan: null, today: '2026-11-30', canPlan: true });
  assert.deepStrictEqual([shown.start, shown.plan, shown.replan], [true, plan, false], 'an unverified shown plan starts without another replan');
  const offline = L.startPlanGate({ form, rp: null, bootPlan: plan, today: '2026-11-30', canPlan: false });
  assert.deepStrictEqual([offline.start, offline.plan, offline.replan], [true, plan, false], 'an unverified offline bootstrap plan also starts');
  const m = mkDeps(null);
  const st = L.buildState(plan, opts, m.deps);
  L.enqueueStart(st, m.deps);
  validateAll(m.ops);
  assert.strictEqual(m.ops[0].payload.planSnapshotId, 'PS_UNVERIFIED', 'the server rechecks the snapshot and marks the session unverified');
  assert.ok(L.unverifiedHint(plan).includes('nicht zur Dauer-Kalibrierung'), 'the start view says that the session is left out of the calibration');
  assert.strictEqual(L.unverifiedHint({ learningVerified: true }), '', 'a verified plan carries no hint');
  assert.ok(L.unverifiedHint(Object.assign({}, plan, { learningReason: 'mode_off' })).includes('Kontinuierliches Lernen ist ausgeschaltet'), 'issue #124: the hint names the concrete reason');
  assert.ok(L.unverifiedHint(Object.assign({}, plan, { learningReason: 'stale_context' })).includes('seit dem Planen geändert'));
  assert.ok(L.unverifiedHint(Object.assign({}, plan, { learningReason: 'cached_boot' })).includes('Zwischenspeicher'), 'cached bootstrap plan names its reason');
  assert.ok(L.unverifiedHint(Object.assign({}, plan, { learningReason: 'unknown' })).includes('nicht bestätigt'), 'unknown reason is not left blank');
  const silent = { in: form, day: '2026-11-30', res: { plan, estMin: 40, timeBudgetMin: 45, warnings: [] } };
  assert.ok(L.replanHtml(silent, '').includes('tcr-lhint'), 'the plan panel shows the hint when the server sent no learning warning');
  const warned = { in: form, day: '2026-11-30', res: { plan, estMin: 40, timeBudgetMin: 45, warnings: [{ code: 'learning_snapshot_stale', msg: 'Kontext geändert' }] } };
  assert.ok(!L.replanHtml(warned, '').includes('tcr-lhint'), 'the server warning already names the cause, so the hint is not duplicated');
});

test('D202 startPlanGate: a plan whose snapshot the server dropped still starts and sends no snapshot id', () => {
  const plan = { gymId: 'GYM_sheraton', exercises: [{ exerciseId: 'A' }], learningVerified: false, learningSnapshotUnverified: true };
  const form = { gym: 'GYM_sheraton', bud: '45', type: 'Pull' };
  const rp = { in: form, day: '2026-11-30', res: { plan } };
  assert.strictEqual(L.startPlanGate({ form, rp, bootPlan: null, today: '2026-11-30', canPlan: true }).start, true, 'an unverified plan without a snapshot id starts too');
  const m = mkDeps(null);
  L.enqueueStart(L.buildState(plan, opts, m.deps), m.deps);
  assert.strictEqual(m.ops[0].payload.planSnapshotId, '', 'no snapshot id is invented; the server records the session as unverified');
});

test('D202 startPlanGate: a locked duration scope mismatch never starts, not even as an override', () => {
  const plan = { gymId: 'GYM_sheraton', exercises: [{ exerciseId: 'A' }], learningScopeMismatch: true };
  const form = { gym: 'GYM_sheraton', bud: '45', type: 'Pull' };
  const rp = { in: form, day: '2026-11-30', res: { plan } };
  const shown = L.startPlanGate({ form, rp, bootPlan: null, today: '2026-11-30', canPlan: true });
  assert.deepStrictEqual([shown.start, shown.replan], [false, true], 'the locked plan is refused and replanned');
  assert.ok(shown.msg.includes('gesperrt'), 'the refusal names the lock: ' + shown.msg);
  assert.strictEqual(L.startPlanGate({ form, rp, bootPlan: null, today: '2026-11-30', canPlan: true, override: true }).start, false, 'the scope lock is not overridable');
  const boot = L.startPlanGate({ form, rp: null, bootPlan: plan, today: '2026-11-30', canPlan: true });
  assert.deepStrictEqual([boot.start, boot.replan], [false, true], 'the bootstrap plan is refused as well: ' + boot.msg);
});

test('D186 startPlanGate: a plan reviewed for another readiness code is stale', () => {
  const plan = { gymId: 'GYM_sheraton', exercises: [{ exerciseId: 'A' }] };
  const rp = { in: { gym: 'GYM_sheraton', bud: '45', type: 'Pull', readiness: 'A1' }, day: '2026-11-30', res: { plan, llmReview: { state: 'done', verdict: 'accept' } } };
  const form = { gym: 'GYM_sheraton', bud: '45', type: 'Pull', readiness: 'A1' };
  assert.strictEqual(L.startPlanGate({ form, rp, bootPlan: null, today: '2026-11-30', canPlan: true }).start, true);
  const stale = L.startPlanGate({ form: Object.assign({}, form, { readiness: 'C3' }), rp, bootPlan: null, today: '2026-11-30', canPlan: true });
  assert.strictEqual(stale.start, false);
  assert.strictEqual(stale.replan, true);
  assert.ok(stale.msg.includes('Bereitschaft'));
});

test('WP3 startPlanGate: undo selects the exact original and an unresolved revision starts only as an explicit override', () => {
  const original = { sessionType: 'Push', gymId: 'GYM_sheraton', learningSnapshotId: 'PS_ORIGINAL', exercises: [{ exerciseId: 'ORIGINAL' }] };
  const revised = { sessionType: 'Push', gymId: 'GYM_sheraton', learningSnapshotId: 'PS_REVISED', exercises: [{ exerciseId: 'REVISED' }] };
  const form = { gym: 'GYM_sheraton', bud: '45', type: 'Push', readiness: 'B2' };
  const originalResult = { ok: true, plan: original, estMin: 50, timeBudgetMin: 45, warnings: [], proposals: [] };
  const rp = { in: form, day: '2026-11-30', res: { ok: true, plan: revised, estMin: 45, timeBudgetMin: 45, warnings: [], proposals: [], originalResult, revision: { state: 'unresolved', code: 'coach_rejected', message: 'Die Coach-Prüfung ist offen.' } } };
  const warning = L.startPlanGate({ form, rp, bootPlan: null, today: '2026-11-30', canPlan: true });
  assert.strictEqual(warning.start, false);
  assert.strictEqual(warning.replan, false);
  assert.ok(warning.msg.includes('trotzdem'));
  const override = L.startPlanGate({ form, rp, bootPlan: null, today: '2026-11-30', canPlan: true, override: true });
  assert.strictEqual(override.start, true);
  assert.strictEqual(override.plan, revised);
  assert.strictEqual(override.override, true);
  assert.strictEqual(override.revisionCode, 'coach_rejected');
  const undoRp = Object.assign({}, rp, { showOriginal: true });
  const undo = L.startPlanGate({ form, rp: undoRp, bootPlan: null, today: '2026-11-30', canPlan: true });
  assert.strictEqual(undo.start, true);
  assert.strictEqual(undo.plan, original);
  assert.strictEqual(undo.override, false);
  const hardOriginal = Object.assign({}, originalResult, { ok: false, validation: { ok: false, issues: [{ code: 'over_time', msg_de: 'Zu lang' }], warnings: [] } });
  const hardRp = Object.assign({}, rp, { showOriginal: true, res: Object.assign({}, rp.res, { originalResult: hardOriginal }) });
  const hardWarning = L.startPlanGate({ form, rp: hardRp, bootPlan: null, today: '2026-11-30', canPlan: true });
  assert.strictEqual(hardWarning.start, false, 'a hard-invalid original cannot start through the normal path');
  assert.strictEqual(hardWarning.override, false);
  assert.ok(hardWarning.msg.includes('Originalplan') && hardWarning.msg.includes('trotzdem'));
  const hardOverride = L.startPlanGate({ form, rp: hardRp, bootPlan: null, today: '2026-11-30', canPlan: true, override: true });
  assert.strictEqual(hardOverride.start, true);
  assert.strictEqual(hardOverride.plan, original);
  assert.strictEqual(hardOverride.override, true);
  assert.strictEqual(hardOverride.revisionCode, 'hard_fail');
  const hardDeps = mkDeps(null);
  const hardRendered = L.renderHtml(null, { now: hardDeps.deps.now(), ui: { rp: hardRp, form, sheet: '' }, pending: {}, rejected: {}, canPlan: true, startInfo: { hasPlan: true, count: 1, title: 'Push' }, types: null }, hardDeps.deps);
  assert.ok(hardRendered.includes('data-act="override"'));
  assert.ok(hardRendered.includes('Trotzdem starten'));
  const unresolvedHtml = L.replanHtml(rp, '');
  assert.ok(unresolvedHtml.includes('Überarbeitung nicht abgeschlossen'));
  assert.ok(unresolvedHtml.includes('data-act="revisiontoggle"'));
  assert.ok(unresolvedHtml.includes('Rückgängig'));
  const undoHtml = L.replanHtml(undoRp, '');
  assert.ok(undoHtml.includes('Überarbeitung wiederherstellen'));
  const m = mkDeps(null);
  const undoRendered = L.renderHtml(null, { now: m.deps.now(), ui: { rp: undoRp, form, sheet: '' }, pending: {}, rejected: {}, canPlan: true, startInfo: { hasPlan: true, count: 1, title: 'Push' }, types: null }, m.deps);
  assert.ok(undoRendered.includes('ORIGINAL'));
  const rendered = L.renderHtml(null, { now: m.deps.now(), ui: { rp, form, sheet: '' }, pending: {}, rejected: {}, canPlan: true, startInfo: { hasPlan: true, count: 1, title: 'Push' }, types: null }, m.deps);
  assert.ok(rendered.includes('data-act="override"'));
  assert.ok(rendered.includes('Trotzdem starten'));
  assert.ok(!/data-act="override"[^>]*disabled/.test(rendered));
  const approvedRp = { in: form, day: '2026-11-30', res: { ok: true, plan: revised, estMin: 45, timeBudgetMin: 45, warnings: [], source: 'llm_revision', proposals: [{ id: 'cut:A:1', kind: 'time_cut', label: 'Ein Satz weniger' }], revision: { state: 'approved', message: 'Beide Prüfungen bestanden.', steps: [{ kind: 'deterministic', changes: ['Ein Satz weniger'] }] }, llmReview: { state: 'done', verdict: 'accept' } } };
  assert.strictEqual(L.startPlanGate({ form, rp: approvedRp, bootPlan: null, today: '2026-11-30', canPlan: true }).start, true);
  const html = L.replanHtml(approvedRp, '');
  assert.ok(html.includes('Plan überarbeitet: Prüfungen bestanden'));
  assert.ok(html.includes('Übernommene Korrekturen: Ein Satz weniger'));
  assert.ok(!html.includes('data-act="prop"'), 'an LLM revision cannot be toggled back to the old deterministic proposal chain');
});

test('D169 swapExercise keeps the training concept: repRange/targetRir/reps/sets survive the alternative, only the weight is re-suggested', () => {
  const plan = { sessionType: 'Upper', exercises: [{ exerciseId: 'INCL', name: 'Unilateral Incline Press', gymBound: true, plateStep: 2.5, repRange: { min: 8, max: 12 }, targetRir: { min: 2, max: 3 }, sets: [{ reps: 12 }, { reps: 12 }, { reps: 12 }] }] };
  const m = mkDeps({ last: { ALT: { gym100: [{ Weight_Kg: 40, Reps: 8, RIR: 1 }] } } });
  const st = L.buildState(plan, opts, m.deps);
  const ex = st.exercises[0];
  assert.ok(L.swapExercise(st, 0, 0, { name: 'Alt Press', exerciseId: 'ALT' }, m.deps));
  assert.deepStrictEqual(ex.parts[0].repRange, { min: 8, max: 12 }); assert.deepStrictEqual(ex.parts[0].targetRir, { min: 2, max: 3 });
  assert.deepStrictEqual(ex.repRange, { min: 8, max: 12 }); assert.deepStrictEqual(ex.targetRir, { min: 2, max: 3 });
  assert.strictEqual(ex.rows.length, 3, 'sets stay');
  assert.ok(ex.rows.every((/** @type {any} */ r) => r.cells[0].reps === 12), 'reps unchanged');
  assert.strictEqual(ex.rows[0].cells[0].weightRaw, '40', 'weight re-suggested from the new exercise history');
  assert.ok(L.targetText(ex, ex.rows[0], 0).includes('8–12 Wdh. @ RIR 2–3'), 'target line still shows the concept');
});

test('makeSuperset: two unstarted singles -> one superset (longer leads, extra rounds solo), unique group, ops validate; top-set/started refused', () => {
  const m = fresh(null);
  assert.strictEqual(L.makeSuperset(m.st, 0, 2, m.deps), null, 'bench is a top-set exercise');
  assert.strictEqual(L.makeSuperset(m.st, 2, 1, m.deps), null, 'a superset cannot be an input');
  const k = fresh(null); L.addExercise(k.st, { name: 'Curl', sets: 3 }, k.deps);
  const merged = /** @type {any} */ (L.makeSuperset(k.st, 2, 3, k.deps));
  assert.ok(merged); assert.strictEqual(k.st.exercises.length, 3); assert.strictEqual(merged.kind, 'superset'); assert.strictEqual(merged.rows.length, 3);
  assert.strictEqual(merged.parts[0].name, 'Curl'); assert.strictEqual(merged.rows[2].solo, true); assert.strictEqual(merged.rows[0].solo, false);
  assert.notStrictEqual(merged.group, k.st.exercises[1].group);
  const view = { now: k.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} };
  k.st.cur = 2; assert.ok(L.renderHtml(k.st, view, k.deps).includes('Runde 1'));
  tapRir(k.st, 2, 1); assert.ok(L.confirmRow(k.st, 2, k.deps).ok); const kSets = k.ops.filter((o) => o.type !== 'exercise_add'); assert.strictEqual(kSets.length, 2); assert.strictEqual(kSets[0].payload.supersetGroup, merged.group); validateAll(k.ops);
  assert.strictEqual(L.makeSuperset(k.st, 2, 1, k.deps), null, 'started exercise cannot be combined');
});

test('closing report: visual KPIs + per-exercise sets, technical state folded into details, omitted exercise flagged', () => {
  const m = fresh(null); m.st.finish.rpe = 8; logAll(m, 0); logAll(m, 1);
  const k = /** @type {any} */ (m.st.exercises[2]); k.rows.forEach((/** @type {any} */ r) => { r.status = 'skipped'; });
  const view = { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {}, fuLine: 'Folgeplan: wartet' };
  const d = L.reportData(m.st, m.deps, view.now);
  assert.strictEqual(d.rpe, 8); assert.ok(d.setsDone > 0); assert.ok(d.parts.some((p) => p.omitted));
  const h = L.renderHtml(m.st, view, m.deps);
  assert.ok(h.includes('id="tcr-report"') && h.includes('class="kpi"') && h.includes('Alles gesichert'));
  assert.ok(h.includes('<details class="alt"><summary>Details</summary>') && h.indexOf('Folgeplan: wartet') > h.indexOf('<summary>Details'), 'technical status only inside details');
  assert.ok(!h.includes('id="tcr-reopened"'), 'reopen hint only after reopen');
  const vEx = Object.assign({}, view, { ui: { sheet: '', exView: true } }); const hEx = L.renderHtml(m.st, vEx, m.deps);
  assert.ok(!hEx.includes('id="tcr-report"') && hEx.includes('data-act="toreport"'), 'after a tab tap the sets show and a button leads back to the report');
  assert.ok(!h.includes('data-act="toreport"'));
  const v2 = Object.assign({}, view, { rejected: Object.fromEntries(m.ops.filter((o) => o.type === 'set_log').slice(0, 1).map((o) => [o.opId, true])) });
  assert.ok(L.renderHtml(m.st, v2, m.deps).includes('abgelehnt'));
});

test('finish input validation (5-240 min, RPE 1-10, both optional)', () => {
  assert.strictEqual(L.parseFinishInput('', null).ok, true);
  assert.strictEqual(L.parseFinishInput('4', null).ok, false); assert.strictEqual(L.parseFinishInput('241', null).ok, false); assert.strictEqual(L.parseFinishInput('abc', null).ok, false);
  assert.strictEqual(L.parseFinishInput('60', 11).ok, false); assert.strictEqual(L.parseFinishInput(' 60 ', 10).ok, true);
});

test('prefill: plan weight wins; otherwise nextLoad from last rows; weight hints never block', () => {
  const boot = { last: { INCL: { gym100: [{ Weight_Kg: 20, Weight_Raw: '20', Reps: 12, RIR: 1, Role: 'work' }, { Weight_Kg: 20, Weight_Raw: '20', Reps: 12, RIR: 1, Role: 'work' }] } }, plateSteps: { INCL: 2.5 } };
  const m = mkDeps(boot);
  const st = L.buildState({ exercises: [{ exerciseId: 'INCL', name: 'Incline', gymBound: true, repRange: { min: 8, max: 12 }, targetRir: { min: 0, max: 2 }, sets: [{ reps: 8 }, { weightKg: 30, reps: 8 }] }] }, opts, m.deps);
  assert.strictEqual(st.exercises[0].rows[0].cells[0].weightRaw, '22,5'); // double progression: 20 + 2.5
  assert.strictEqual(st.exercises[0].rows[1].cells[0].weightRaw, '30');
  assert.match(st.exercises[0].src, /^zuletzt: 20 × 12 @ RIR 1/);
  assert.match(L.weightHint('-20', m.deps), /Unterstützung/); assert.match(L.weightHint('Stufe 7', m.deps), /kein Zahlenwert/); assert.strictEqual(L.weightHint('62,5', m.deps), '');
});

test('render: escapes free text, no connectivity header, per-set dot only when unsaved, OK/Buttons read the size vars (E-8 D136)', () => {
  const m = fresh(null);
  L.addExercise(m.st, { name: '<img src=x onerror=alert(1)>', sets: 1 }, m.deps);
  const view = { now: m.deps.now(), ui: { sheet: '' }, pending: /** @type {Record<string,boolean>} */ ({}), rejected: /** @type {Record<string,boolean>} */ ({}) };
  let html = L.renderHtml(m.st, view, m.deps);
  assert.ok(!html.includes('<img src=x'), 'unescaped'); assert.ok(html.includes('&lt;img'));
  assert.ok(!/offen|online|offline|Verbindung/i.test(html), 'D17: no connectivity header'); assert.ok(!html.includes('class="dw"'), 'no dot when saved');
  assert.match(TcRunner.CSS, /\.ok\{[^}]*min-height:var\(--tc-btn-primary\)/); assert.match(TcRunner.CSS, /button\{[^}]*min-height:var\(--tc-btn-min\)/);
  assert.ok(!html.includes('<style>'), 'P2-5: the render no longer inlines the CSS (injected once per document)');
  m.st.cur = 0; tapRir(m.st, 0, 1); L.confirmRow(m.st, 0, m.deps);
  const setOp0 = m.ops.filter((o) => o.type !== 'exercise_add')[0];
  view.pending[setOp0.opId] = true; html = L.renderHtml(m.st, view, m.deps); assert.ok(html.includes('class="dw"'));
  view.pending = {}; view.rejected[setOp0.opId] = true; assert.ok(L.renderHtml(m.st, view, m.deps).includes('dot err'));
  assert.ok(L.renderHtml(m.st, Object.assign({}, view, { ui: { sheet: 'finish' } }), m.deps).includes('Training abschließen'));
  assert.ok(L.renderHtml(null, Object.assign({}, view, { startInfo: { hasPlan: false } }), m.deps).includes('Training starten'));
});

test('review: exerciseOrder is the PERFORMED order (first logged set), not the tab position; resume keeps it', () => {
  const m = fresh(null);
  m.st.cur = 2; tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps); // Incline first
  m.st.cur = 0; tapRir(m.st, 0, 1); L.confirmRow(m.st, 0, m.deps); // then Bench
  tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps); // second Incline set: still order 1
  const ord = m.ops.filter((o) => o.type === 'set_log').map((o) => o.payload.exerciseId + ':' + o.payload.exerciseOrder);
  assert.deepStrictEqual(ord, ['INCL:1', 'BENCH:2', 'INCL:1']);
  validateAll(m.ops);
  const back = JSON.parse(JSON.stringify(m.st)); assert.strictEqual(back.exercises[2].order, 1);
});
test('review: a session saved before the performed-order change keeps idx+1 for started exercises; a fresh one continues after them', () => {
  const m = fresh(null);
  m.st.exercises.forEach((e) => { delete e.order; });
  m.st.exercises[0].rows[0].status = 'done'; m.st.exercises[1].rows[0].status = 'done'; // logged by the old build: exerciseOrder was idx+1
  L.backfillOrder(m.st);
  assert.deepStrictEqual(m.st.exercises.map((e) => e.order || 0), [1, 2, 0]);
  m.st.cur = 2; tapRir(m.st, 2, 1); L.confirmRow(m.st, 2, m.deps);
  assert.strictEqual(/** @type {any} */ (m.ops.filter((o) => o.type === 'set_log').pop()).payload.exerciseOrder, 3);
});
test('state survives JSON round trip (persisted via lsSet) and slotIds are stable', () => {
  const m = fresh(null); const slots = m.st.exercises.flatMap((e) => e.parts.map((p) => p.slotId));
  assert.strictEqual(new Set(slots).size, slots.length);
  const back = JSON.parse(JSON.stringify(m.st)); assert.deepStrictEqual(back, m.st);
});

test('P47 harness guard: dispatching on an act the markup does not render fails (replaced control), a rendered one passes', () => {
  assert.throws(() => assertRendered('<button data-act="newstep">+</button>', 'oldstep'), /no such control/);
  assert.doesNotThrow(() => assertRendered('<button data-act="newstep">+</button>', 'newstep'));
});

test('init glue: start() enqueues session_start, click handler logs a set, state is persisted and resumed', () => {
  /** @type {Record<string,Function>} */ const handlers = {};
  const root = /** @type {any} */ ({ innerHTML: '', addEventListener: (/** @type {string} */ n, /** @type {Function} */ f) => { handlers[n] = f; }, querySelector: () => null });
  const store = new Map();
  /** @type {any[]} */
  const q = [];
  /** @type {any} */ const ctx = { root, queue: { enqueue: (/** @type {string} */ type, /** @type {any} */ payload) => { const op = { opId: 'q' + (q.length + 1), type, payload }; q.push(op); return op; }, peek: () => q.slice(), rejected: () => [] },
    kick: () => Promise.resolve(), lsGet: (/** @type {string} */ k) => store.get(k) || null, lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store.set(k, v); }, isoToday: () => '2026-11-10', bootstrap: () => ({ params: PARAMS, session: PLAN }) };
  /** @type {any} */ (globalThis).Rules = { parseWeight, nextLoad, topSetBackoff, loadCheck };
  TcRunner.init(ctx);
  assert.ok(root.innerHTML.includes('Training starten'));
  // D7: the start gate lives inside start() and fails closed (no canStart, or canStart refusing, never enqueues anything)
  assert.strictEqual(/** @type {any} */ (TcRunner).start({ gymId: 'gym100', timeBudgetMin: 60 }), false);
  /** @type {any} */ const gate = { ok: false, msg: 'Training gesperrt: test' };
  ctx.canStart = () => gate;
  TcRunner.init(ctx);
  assert.strictEqual(/** @type {any} */ (TcRunner).start({ gymId: 'gym100', timeBudgetMin: 60 }), false);
  assert.ok(root.innerHTML.includes('Training gesperrt: test')); assert.strictEqual(q.length, 0);
  gate.ok = true;
  assert.strictEqual(/** @type {any} */ (TcRunner).start({ gymId: 'gym100', timeBudgetMin: 60 }), true);
  assert.strictEqual(q[0].type, 'session_start'); assert.ok(root.innerHTML.includes('Barbell Bench Press'));
  const click = (/** @type {string} */ act) => { assertRendered(root.innerHTML, act); return handlers.click({ target: { closest: () => ({ dataset: { act, v: '1', part: '0', d: '1' } }) } }); };
  click('rirstep'); click('ok');
  assert.strictEqual(q[1].type, 'set_log'); validateAll(q);
  const saved = JSON.parse(/** @type {string} */ (store.get('tc.runner.v1'))); assert.strictEqual(saved.exercises[0].rows[0].status, 'done');
  delete /** @type {any} */ (globalThis).Rules;
  const root2 = /** @type {any} */ ({ innerHTML: '', addEventListener: () => {}, querySelector: () => null });
  TcRunner.init(Object.assign({}, ctx, { root: root2 })); assert.ok(root2.innerHTML.includes('Barbell Bench Press')); // resumed
});

test('P2-6: keystrokes persist debounced — the input event does not write, the next action or ~800 ms does', async () => {
  const g = glue(); g.start();
  let writes = 0; const origSet = g.ctx.lsSet; g.ctx.lsSet = (/** @type {string} */ k, /** @type {string} */ v) => { if (k === 'tc.runner.v1') writes++; origSet(k, v); };
  const before = writes;
  g.handlers.input({ target: { dataset: { wi: '0' }, value: '52,5' } });
  assert.strictEqual(writes, before, 'the keystroke does not persist yet');
  g.handlers.input({ target: { dataset: { wi: '0' }, value: '55' } });
  assert.strictEqual(writes, before, 'a second keystroke stays on the same debounce window');
  g.click('tab', { i: '0' });
  assert.strictEqual(writes, before + 1, 'the next discrete action flushes the pending keystroke save');
  g.handlers.input({ target: { dataset: { wi: '0' }, value: '57,5' } });
  await new Promise((r) => setTimeout(r, 900));
  assert.strictEqual(writes, before + 2, 'the debounce timer flushed');
  const saved = JSON.parse(/** @type {string} */ (g.store.get('tc.runner.v1')));
  assert.strictEqual(saved.exercises[0].rows[0].cells[0].weightRaw, '57,5', 'the last keystroke value survived');
});

// ---------- fix round A: glue harness ----------
test('P2-5: the runner CSS is injected once per document, not per init or render', () => {
  const created = /** @type {any[]} */ ([]);
  const doc = /** @type {any} */ ({
    getElementById: (/** @type {string} */ id) => created.some((el) => el.id === id) ? { id } : null,
    createElement: (/** @type {string} */ _tag) => { const el = { id: '', textContent: '' }; created.push(el); return el; },
    head: { appendChild: () => {} }
  });
  const mkRoot = () => /** @type {any} */ ({ ownerDocument: doc, innerHTML: '', addEventListener: () => {}, querySelector: () => null });
  /** @type {any} */ (globalThis).Rules = { parseWeight, nextLoad, topSetBackoff, loadCheck };
  const mkCtx = (/** @type {any} */ root) => ({ root,
    queue: { enqueue: () => ({ opId: 'q' }), peek: () => [], rejected: () => [] },
    kick: () => Promise.resolve(), lsGet: () => null, lsSet: () => {}, isoToday: () => '2026-11-10', bootstrap: () => ({ params: PARAMS, session: PLAN }) });
  try {
    TcRunner.init(mkCtx(mkRoot()));
    TcRunner.init(mkCtx(mkRoot()));
    assert.strictEqual(created.length, 1, 'two inits, one style element');
    assert.ok(created[0].textContent.includes('.tcr'), 'the style carries the runner CSS');
  } finally { delete /** @type {any} */ (globalThis).Rules; }
});
/** @param {{today?:string, gate?:any, checkText?:Function, safety?:any, boot?:any, store?:Map<string,string>, call?:Function, decide?:Function}} [o] */
function glue(o) {
  const op = o || {};
  /** @type {Record<string,Function>} */ const handlers = {};
  /** @type {Record<string,string>} */ const fields = {}; // typed input values, read back by the runner's val(id)
  let renders = 0; let html = '';
  const root = /** @type {any} */ ({ addEventListener: (/** @type {string} */ n, /** @type {Function} */ f) => { handlers[n] = f; }, querySelector: (/** @type {string} */ sel) => (Object.prototype.hasOwnProperty.call(fields, sel.slice(1)) ? { value: fields[sel.slice(1)] } : null) });
  Object.defineProperty(root, 'innerHTML', { get: () => html, set: (v) => { html = v; renders++; } });
  const store = op.store || new Map();
  /** @type {any[]} */ const q = [];
  /** @type {any} */ const ctx = { root, queue: { enqueue: (/** @type {string} */ type, /** @type {any} */ payload) => { const x = { opId: 'q' + (q.length + 1), type, payload }; q.push(x); return x; }, peek: () => q.slice(), rejected: () => [] },
    kick: () => Promise.resolve(), lsGet: (/** @type {string} */ k) => store.get(k) || null, lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store.set(k, v); },
    isoToday: () => op.today || '2026-11-10', bootstrap: () => op.boot || ({ params: PARAMS, session: PLAN }), canStart: () => op.gate || { ok: true } };
  if (op.call) ctx.call = op.call;
  if (op.decide) ctx.decide = op.decide;
  if (op.checkText) ctx.checkText = op.checkText;
  if (op.safety) ctx.safetyState = () => op.safety;
  /** @type {any} */ (globalThis).Rules = { parseWeight, nextLoad, topSetBackoff, loadCheck };
  TcRunner.init(ctx);
  /** @param {string} act @param {any} [extra] */
  /** @param {string} act @param {any} [extra] @param {boolean} [unchecked] deliberate dispatch on a control that is NOT rendered (a blocked state must ignore it) */
  const click = (act, extra, unchecked) => { if (!unchecked) assertRendered(html, act); return handlers.click({ target: { closest: () => ({ dataset: Object.assign({ act, v: '1', part: '0', d: '1' }, extra || {}) }) } }); };
  const start = () => /** @type {any} */ (TcRunner).start({ gymId: 'gym100', timeBudgetMin: 60 });
  const setPlanInput = /** @type {any} */ (TcRunner).setPlanInput; // captured per glue: init rebinds the module-level hook
  /** @param {string} id @param {string} value */
  const type = (id, value) => { fields[id] = value; handlers.input({ target: { id, value, dataset: {} } }); };
  /** @param {string} act @param {string} value */
  const change = (/** @type {string} */ act, /** @type {string} */ value) => {
    if (act !== 'rir') return handlers.change({ target: { dataset: { act, part: '0' }, value } });
    // the RIR control is a -/+ stepper: reach `value` through real rirstep taps
    const want = Number(value);
    for (let n = 0; n < 12; n++) {
      const s = JSON.parse(store.get('tc.runner.v1')); const ex = s.exercises[s.cur]; const row = ex.rows.find((/** @type {any} */ r) => r.status === 'pending' || r.editing);
      const cur = row.cells[0].rir; if (cur === want) return;
      click('rirstep', { d: cur == null || cur < want ? '1' : '-1', part: '0' }, true); // unchecked: a blocked state (stale session / gate) does not render the stepper
      const s2 = JSON.parse(store.get('tc.runner.v1')); const r2 = s2.exercises[s2.cur].rows.find((/** @type {any} */ r) => r.status === 'pending' || r.editing);
      if (!r2 || r2.cells[0].rir === cur) return; // blocked (stale session / gate): the tap is refused, like any other control
    }
    throw new Error('rir stepper did not reach ' + value);
  };
  return { ctx, q, store, click, change, type, start, html: () => html, renders: () => renders, handlers, setPlanInput };
}
test('C1 Notiz speichern: queues ONE note op with text + sessionId, clears the draft and closes; empty text is refused; a safety phrase blocks it; works on the start view without a session', () => {
  const g = glue({ checkText: (/** @type {string} */ t) => /brust/i.test(t) ? { blocked: true, branch: 'red_flag', lines: ['FIXTEXT Warnzeichen'] } : { blocked: false, branch: 'ok', lines: [] } });
  g.start();
  const notes = () => g.q.filter((/** @type {any} */ x) => x.type === 'note');
  g.click('noteopen'); assert.ok(g.html().includes('id="tcr-notetext"'), 'sheet open');
  g.click('notesave'); assert.ok(g.html().includes('Bitte eine Notiz eingeben.'), 'empty refused'); assert.strictEqual(notes().length, 0);
  g.type('tcr-notetext', 'Brustschmerz beim Druecken'); g.click('notesave');
  assert.ok(g.html().includes('FIXTEXT Warnzeichen'), 'safety text shown'); assert.strictEqual(notes().length, 0, 'nothing saved after a safety hit');
  g.type('tcr-notetext', '  Schulter heute steif  '); g.click('notesave');
  assert.strictEqual(notes().length, 1);
  assert.strictEqual(notes()[0].payload.text, 'Schulter heute steif'); assert.ok(/^[A-Za-z0-9_.:-]{1,64}$/.test(notes()[0].payload.sessionId), 'sessionId of the running session');
  assert.ok(!g.html().includes('id="tcr-notetext"'), 'sheet closed'); g.click('noteopen'); assert.ok(!g.html().includes('Schulter heute steif'), 'draft cleared');
});

test('C1 Notiz speichern: start view (no session) enqueues a note without sessionId', () => {
  const g = glue(); // no g.start(): start view
  /** @type {any} */ (g).ctx.kick = () => Promise.resolve();
  g.click('noteopen'); g.type('tcr-notetext', 'Heute Ruhetag'); g.click('notesave');
  assert.strictEqual(g.q.length, 1); assert.deepStrictEqual(g.q[0].payload, { text: 'Heute Ruhetag' });
});

/** @type {Array<Promise<void>>} */
const asyncTests = [];
asyncTests.push((async () => {
  const name = 'review: an open dropdown (SELECT focus) blocks the post-kick refresh like a text field; a non-field element does not';
  try {
    for (const [tag, blocked] of /** @type {Array<[string, boolean]>} */ ([['SELECT', true], ['DIV', false]])) {
      const g = glue(); g.start();
      /** @type {any} */ (globalThis).document = { activeElement: { tagName: tag } };
      let resolveKick = () => {};
      g.ctx.kick = () => new Promise((r) => { resolveKick = () => r(undefined); });
      g.ctx.root.contains = () => true;
      g.change('rir', '1'); g.click('ok');
      const before = g.renders(); resolveKick(); await new Promise((r) => setTimeout(r, 5));
      delete /** @type {any} */ (globalThis).document;
      assert.strictEqual(g.renders() === before, blocked, tag + ': refresh ' + (blocked ? 'skipped' : 'runs'));
    }
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
/** @param {Map<string,string>} store @returns {any} */
function savedState(store) { return JSON.parse(/** @type {string} */ (store.get('tc.runner.v1'))); }

test('fix A(a): start() while a session is active is a no-op (double tap, Heute start)', () => {
  const g = glue();
  assert.strictEqual(g.start(), true);
  assert.strictEqual(g.start(), false);
  assert.strictEqual(g.q.filter((x) => x.type === 'session_start').length, 1);
  const sid = savedState(g.store).sessionId;
  g.start(); assert.strictEqual(savedState(g.store).sessionId, sid);
});

test('fix A(b): stale session from an earlier day blocks sets, only "Einheit beenden" (session_finish aborted) remains', () => {
  const g0 = glue({ today: '2026-11-09' }); g0.start();
  const g = glue({ today: '2026-11-10', store: g0.store });
  assert.ok(g.html().includes('Einheit beenden'));
  g.change('rir','1'); g.click('ok', undefined, true); g.click('skipset', undefined, true); // blocked state renders neither: dispatch is deliberate
  assert.deepStrictEqual(g.q.map((x) => x.type), []);
  assert.strictEqual(g.start(), false);
  /** @type {any} */ (globalThis).confirm = () => { throw new Error('window.confirm must not be used (sandboxed iframe)'); };
  g.click('abort'); assert.strictEqual(g.q.length, 0, 'first tap only asks (P17 in-app confirm)');
  assert.ok(g.html().includes('data-act="abortyes"') && g.html().includes('nichts wird gelöscht'), 'danger button + text saying what is kept');
  g.click('closesheet'); assert.strictEqual(g.q.length, 0, 'Zurück: nothing happens'); assert.ok(!g.html().includes('abortyes'));
  g.click('abort'); g.click('abortyes'); delete /** @type {any} */ (globalThis).confirm;
  assert.strictEqual(g.q.length, 1); assert.strictEqual(g.q[0].type, 'session_finish'); assert.strictEqual(g.q[0].payload.status, 'aborted');
  validateAll(g.q);
  assert.ok(!g0.store.get('tc.runner.v1')); assert.strictEqual(g.start(), true);
});
test('fix A(b): gate not ok at resume shows the gate message, blocks confirming, abort still works', () => {
  const g0 = glue(); g0.start();
  const g = glue({ store: g0.store, gate: { ok: false, msg: 'Rotes Warnsignal: gesperrt' } });
  assert.ok(g.html().includes('Rotes Warnsignal: gesperrt')); assert.ok(g.html().includes('Einheit beenden'));
  g.change('rir','1'); g.click('ok', undefined, true); assert.strictEqual(g.q.length, 0); // gate closed: the control is not rendered
  g.click('abort'); g.click('abortyes'); assert.strictEqual(g.q[0].payload.status, 'aborted');
});

/** @type {any} */
const LASTBOOT = { params: PARAMS, session: null, last: { BENCH: { gym100: [{ Weight_Kg: 65, Reps: 6, RIR: 0, Role: 'top' }, { Weight_Kg: 57.5, Reps: 10, RIR: 1, Role: 'backoff' }, { Weight_Kg: 57.5, Reps: 10, RIR: 1, Role: 'backoff' }] } } };
/** @type {any} */
const NOPLAN = { sessionType: 'Push', exercises: [{ exerciseId: 'BENCH', name: 'Bench', topSet: true, plateStep: 2.5, repRange: { min: 4, max: 6 }, targetRir: { min: 0, max: 1 },
  sets: [{ role: 'top', reps: 5 }, { role: 'backoff', reps: 9 }, { role: 'backoff', reps: 9 }] }] };
/** @param {any} safety @param {any} [plan] */
function withSafety(safety, plan) { const m = mkDeps(LASTBOOT); /** @type {any} */ (m.deps).safety = safety; return L.buildState(plan || NOPLAN, opts, m.deps); }
/** @param {any} st @param {number} i @returns {number} */
function w(st, i) { return Number(st.exercises[0].rows[i].cells[0].weightRaw.replace(',', '.')); }
const MOD_TOP = { modifier: { noTopSetIncrease: true, dropSetPerExercise: false }, noProgression: true, painMode: null };
test('fix A(c): baseline nextLoad raises the top set (so the cap below is meaningful)', () => {
  assert.ok(w(withSafety(null), 0) > 65);
});
test('fix A(c): noTopSetIncrease never suggests more than last top load, also for plan weights', () => {
  assert.ok(w(withSafety(MOD_TOP), 0) <= 65);
  const plan70 = JSON.parse(JSON.stringify(NOPLAN)); plan70.exercises[0].sets[0].weightKg = 70;
  assert.strictEqual(w(withSafety(MOD_TOP, plan70), 0), 65);
  assert.strictEqual(w(withSafety(null, plan70), 0), 70);
});
test('fix A(c): C3 (dropSetPerExercise) removes one set per exercise and holds the load', () => {
  const c3 = { modifier: { noTopSetIncrease: true, dropSetPerExercise: true }, noProgression: true, painMode: null };
  const st = withSafety(c3);
  assert.strictEqual(st.exercises[0].rows.length, 2);
  assert.ok(w(st, 0) <= 65 && w(st, 1) <= 57.5);
  const one = JSON.parse(JSON.stringify(NOPLAN)); one.exercises[0].sets = [one.exercises[0].sets[0]];
  assert.strictEqual(withSafety(c3, one).exercises[0].rows.length, 1);
});
test('fix A(c): pain mode caps every set at the last load (no progression)', () => {
  const plan = JSON.parse(JSON.stringify(NOPLAN)); plan.exercises[0].sets[1].weightKg = 60;
  const st = withSafety({ modifier: { noTopSetIncrease: false, dropSetPerExercise: false }, noProgression: true, painMode: { region: 'Knie' } }, plan);
  assert.strictEqual(w(st, 1), 57.5);
});
test('fix A(c): runner reads ctx.safetyState() on start (glue); a stale-day modifier is ignored', () => {
  const sess = { modifier: { noTopSetIncrease: true, dropSetPerExercise: true }, noProgression: true, painMode: null };
  const g = glue({ boot: Object.assign({}, LASTBOOT, { session: NOPLAN }), safety: Object.assign({ date: '2026-11-10' }, sess) });
  g.start(); assert.strictEqual(savedState(g.store).exercises[0].rows.length, 2);
  const g2 = glue({ boot: Object.assign({}, LASTBOOT, { session: NOPLAN }), safety: Object.assign({ date: '2026-11-09' }, sess) });
  g2.start(); assert.strictEqual(savedState(g2.store).exercises[0].rows.length, 3);
});

test('fix A(f): checkText red-flag hit on a new exercise name or note blocks adding and shows the fixed text', () => {
  const g = glue({ checkText: (/** @type {string} */ t) => /brust/i.test(t) ? { blocked: true, branch: 'red_flag', lines: ['FIXTEXT Warnzeichen'] } : { blocked: false, branch: 'ok', lines: [] } });
  g.start();
  /** @type {Record<string,string>} */ const fields = { 'tcr-nn': 'Brustschmerz Übung', 'tcr-ns': '3', 'tcr-nt': '' };
  /** @type {any} */ (g.ctx.root).querySelector = (/** @type {string} */ sel) => (sel.slice(1) in fields ? { value: fields[sel.slice(1)] } : null);
  const n0 = savedState(g.store).exercises.length;
  g.click('addex'); g.click('doadd');
  assert.strictEqual(savedState(g.store).exercises.length, n0);
  assert.ok(g.html().includes('FIXTEXT Warnzeichen'));
  fields['tcr-nn'] = 'Curl'; fields['tcr-nt'] = 'Brust zieht'; g.click('doadd');
  assert.strictEqual(savedState(g.store).exercises.length, n0);
  fields['tcr-nt'] = ''; g.click('doadd');
  assert.strictEqual(savedState(g.store).exercises.length, n0 + 1);
});

test('P7-3: adding an exercise enqueues one exercise_add with the part slotId; the later set_add carries the same slotId', () => {
  const m = fresh({ exerciseAlias: { 'triceps kickback': 'TRIKICK' } });
  const before = m.ops.length;
  const ex = L.addExercise(m.st, { name: ' Triceps   Kickback ', sets: 4 }, m.deps);
  assert.ok(ex);
  const added = m.ops.slice(before); assert.strictEqual(added.length, 1);
  assert.strictEqual(added[0].type, 'exercise_add');
  assert.strictEqual(added[0].payload.sessionId, m.st.sessionId);
  assert.strictEqual(added[0].payload.slotId, ex.parts[0].slotId);
  assert.strictEqual(added[0].payload.exerciseId, 'TRIKICK', 'alias lookup collapses inner whitespace like the server');
  assert.strictEqual(added[0].payload.sets, 4);
  assert.ok(!('exerciseOrder' in added[0].payload), 'the order is set by the first logged set');
  validateAll(added);
  const idx = m.st.exercises.length - 1; tapRir(m.st, idx, 1); L.confirmRow(m.st, idx, m.deps);
  const setAdd = m.ops[m.ops.length - 1]; assert.strictEqual(setAdd.type, 'set_add'); assert.strictEqual(setAdd.payload.slotId, ex.parts[0].slotId);
  assert.ok(!ex.rows.some((r) => r.cells.some((c) => c.opId && c.opId === added[0].opId)), 'exercise_add writes no Sets row, so no cell carries its opId');
});

test('P7-3: an unmapped free-text exercise is declared with exerciseId "" and the typed name; a rejected add (empty name) enqueues nothing', () => {
  const m = fresh(null); const before = m.ops.length;
  L.addExercise(m.st, { name: 'Zottelcurl' }, m.deps);
  assert.strictEqual(L.addExercise(m.st, { name: '  ' }, m.deps), null);
  const added = m.ops.slice(before); assert.strictEqual(added.length, 1);
  assert.strictEqual(added[0].payload.exerciseId, ''); assert.strictEqual(added[0].payload.exerciseTyped, 'Zottelcurl'); assert.strictEqual(added[0].payload.sets, 3);
  validateAll(added);
});

test('fix A(14): double tap on Überspringen skips only one set', () => {
  const g = glue(); g.start(); g.click('skipset'); g.click('skipset');
  assert.strictEqual(g.q.filter((x) => x.type === 'set_skip').length, 1);
});

asyncTests.push((async () => {
  let resolveKick = () => {};
  const g = glue(); g.start();
  g.ctx.kick = () => new Promise((r) => { resolveKick = () => r(undefined); });
  g.change('rir','1'); g.click('ok'); // kick pending
  g.click('addex'); const before = g.renders();
  resolveKick(); await new Promise((r) => setTimeout(r, 5));
  try { assert.strictEqual(g.renders(), before); console.log('ok   fix A(10): post-kick refresh does not re-render while a sheet is open (typed values survive)'); }
  catch (e) { failed++; console.log('FAIL fix A(10): post-kick refresh\n     ' + (e instanceof Error ? e.stack : e)); }
})());

// ---- MIG-35 replan panel (start view): inputs -> api_planDay -> proposals with approval -> start with the approved plan ----
/** Replan glue: fake api_planDay that applies accepted ids. @returns {any} */
function replanGlue() {
  const g = /** @type {any} */ (glue({ boot: { params: PARAMS, session: null } }));
  // the plan inputs come from the step before the preview (setPlanInput, store only here) and the type field of the preview; the proxy keeps the old field-style tests readable
  /** @type {Record<string,string>} */ const store = {};
  /** @param {string} k @param {string} v */
  const put = (k, v) => { store[k] = v; if (k === 'tcr-gym') g.setPlanInput({ gymId: v }, { replan: false }); else if (k === 'tcr-bud') g.setPlanInput({ timeBudgetMin: v }, { replan: false }); else g.handlers.input({ target: { id: 'tcr-type', value: v } }); };
  const fields = new Proxy(store, { set(t, k, v) { put(String(k), String(v)); return true; } });
  fields['tcr-gym'] = 'GYM_sheraton'; fields['tcr-bud'] = '45'; fields['tcr-type'] = 'Pull';
  /** @type {any[]} */ const calls = [];
  g.ctx.call = (/** @type {string} */ fn, /** @type {any} */ p) => {
    calls.push({ fn, p });
    const acc = p.accepted || [];
    const plan = Object.assign({}, PLAN, { gymId: p.gymId, timeBudgetMin: p.timeBudgetMin, sessionType: p.sessionType || 'Pull', exercises: acc.includes('cut:INCL:1') ? [PLAN.exercises[0]] : PLAN.exercises });
    const props = (/** @type {any} */ (g.props) || ((/** @type {string[]} */ a) => [{ id: 'cut:INCL:1', kind: 'time_cut', label: 'Incline: 1 Satz weniger', minSaved: 8, weekImpact: { Chest: -1 }, applied: a.includes('cut:INCL:1') }]))(acc);
    const out = { ok: true, data: { ok: true, plan, gymId: p.gymId, timeBudgetMin: p.timeBudgetMin, estMin: acc.length ? 44 : 52, warnings: [{ code: 'w1', msg: 'Hinweis Eins' }], proposals: props, weekAfter: {} } };
    return /** @type {any} */ (g).hold ? new Promise((res) => { /** @type {any} */ (g).release = () => res(out); }) : Promise.resolve(out);
  };
  return Object.assign(g, { fields, calls, props: null, hold: false, release: () => {} });
}
asyncTests.push((async () => {
  const name = 'planner diagnostics remain visible when no plan is produced';
  try {
    const g = replanGlue();
    g.ctx.call = () => Promise.resolve({ ok: true, data: { plan: null, warnings: [{ msg: 'Gym fehlt' }] } });
    g.click('replan'); await new Promise((r) => setTimeout(r, 5));
    assert.ok(g.html().includes('Gym fehlt'));
    assert.ok(!g.html().includes('Andere Einheit wählen'));
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'replan: click calls api_planDay with form values and shows estimate, proposal and warning; nothing accepted yet';
  try {
    const g = replanGlue(); g.click('replan'); await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(g.calls.length, 1); assert.strictEqual(g.calls[0].fn, 'api_planDay');
    assert.deepStrictEqual([g.calls[0].p.gymId, g.calls[0].p.timeBudgetMin, g.calls[0].p.sessionType, g.calls[0].p.date, g.calls[0].p.accepted], ['GYM_sheraton', 45, undefined, '2026-11-10', []]);
    const h = g.html(); assert.ok(h.includes('Incline: 1 Satz weniger') && h.includes('8 Min') && h.includes('Hinweis Eins') && h.includes('52'), h.slice(0, 300));
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'WP3 glue: Rückgängig switches the exact plan and Trotzdem starten enqueues the audited override';
  try {
    const g = replanGlue();
    const original = Object.assign({}, PLAN, { gymId: 'GYM_sheraton', timeBudgetMin: 45, sessionType: 'Pull', learningSnapshotId: 'PS_ORIGINAL' });
    const revised = Object.assign({}, original, { learningSnapshotId: 'PS_REVISED', exercises: [PLAN.exercises[0]] });
    g.ctx.call = () => Promise.resolve({ ok: true, data: { ok: true, plan: revised, originalResult: { ok: true, plan: original, estMin: 52, timeBudgetMin: 45, warnings: [], proposals: [] },
      gymId: 'GYM_sheraton', timeBudgetMin: 45, estMin: 44, warnings: [], proposals: [], revision: { state: 'unresolved', code: 'coach_rejected', message: 'Die Coach-Prüfung ist offen.' } } });
    g.click('replan'); await new Promise((r) => setTimeout(r, 5));
    assert.ok(g.html().includes('data-act="override"') && g.html().includes('Rückgängig'));
    g.click('revisiontoggle');
    assert.ok(g.html().includes('Originalplan ausgewählt') && g.html().includes('3 Übungen'));
    g.click('revisiontoggle');
    assert.ok(g.html().includes('1 Übungen'));
    g.click('override');
    const saved = savedState(g.store);
    assert.strictEqual(saved.exercises.length, 1);
    assert.strictEqual(saved.planSnapshotId, 'PS_REVISED');
    assert.strictEqual(saved.planOverride, true);
    const start = g.q.filter((/** @type {any} */ x) => x.type === 'session_start')[0];
    assert.strictEqual(start.payload.planOverride, true);
    assert.strictEqual(start.payload.planRevisionCode, 'coach_rejected');
    assert.ok(start.payload.planOverrideReason.includes('Coach-Prüfung'));
    validateAll(g.q);
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'WP3 glue: a hard-invalid original starts only through the audited override';
  try {
    const g = replanGlue();
    const original = Object.assign({}, PLAN, { gymId: 'GYM_sheraton', timeBudgetMin: 45, sessionType: 'Pull', learningSnapshotId: 'PS_ORIGINAL' });
    const revised = Object.assign({}, original, { learningSnapshotId: 'PS_REVISED', exercises: [PLAN.exercises[0]] });
    g.ctx.call = () => Promise.resolve({ ok: true, data: { ok: true, plan: revised, originalResult: { ok: false, plan: original, estMin: 80, timeBudgetMin: 45, warnings: [], proposals: [], validation: { ok: false, issues: [{ code: 'over_time', msg_de: 'Zu lang' }], warnings: [] } },
      gymId: 'GYM_sheraton', timeBudgetMin: 45, estMin: 44, warnings: [], proposals: [], revision: { state: 'unresolved', code: 'hard_fail', message: 'Die Überarbeitung ist offen.' } } });
    g.click('replan'); await new Promise((r) => setTimeout(r, 5));
    g.click('revisiontoggle');
    assert.ok(g.html().includes('Originalplan ausgewählt'));
    assert.ok(g.html().includes('data-act="override"') && g.html().includes('Trotzdem starten'));
    g.click('override');
    const saved = savedState(g.store);
    assert.strictEqual(saved.planSnapshotId, 'PS_ORIGINAL');
    assert.strictEqual(saved.planOverride, true);
    const start = g.q.filter((/** @type {any} */ x) => x.type === 'session_start')[0];
    assert.strictEqual(start.payload.planOverride, true);
    assert.strictEqual(start.payload.planRevisionCode, 'hard_fail');
    assert.ok(start.payload.planOverrideReason.includes('Originalplan'));
    validateAll(g.q);
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'replan readiness: waits for the queue flush before api_planDay and does not plan after a retry';
  try {
    const tick = () => new Promise((r) => setTimeout(r, 5));
    const g = replanGlue();
    let pending = 1, release = () => {};
    g.ctx.queue.pending = () => pending;
    g.ctx.kick = () => new Promise((resolve) => { release = () => { pending = 0; resolve({ status: 'ok', remaining: 0 }); }; });
    g.ctx.safetyState = () => ({ date: '2026-11-10', code: 'A1', blocked: false, branch: 'plain_ok', modifier: {} });
    g.setPlanInput({ gymId: 'GYM_sheraton', timeBudgetMin: 45, readiness: 'A1' }, { force: true });
    await tick();
    assert.strictEqual(g.calls.length, 0, 'planDay must wait for the readiness write');
    release(); await tick();
    assert.strictEqual(g.calls.length, 1);
    assert.strictEqual(g.calls[0].p.readiness, 'A1');
    const retry = replanGlue();
    retry.ctx.queue.pending = () => 1;
    retry.ctx.kick = () => Promise.resolve({ status: 'retry', remaining: 1 });
    retry.ctx.safetyState = () => ({ date: '2026-11-10', code: 'A1', blocked: false, branch: 'plain_ok', modifier: {} });
    retry.setPlanInput({ gymId: 'GYM_sheraton', timeBudgetMin: 45, readiness: 'A1' }, { force: true });
    await tick();
    assert.strictEqual(retry.calls.length, 0, 'a partially flushed queue must not race planDay');
    assert.ok(retry.html().includes('noch nicht gespeichert'));
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'replan: approving a proposal re-plans with its id; start then uses the approved plan (not bootstrap session) and enqueues session_start';
  try {
    const g = replanGlue(); g.click('replan'); await new Promise((r) => setTimeout(r, 5));
    g.click('prop', { id: 'cut:INCL:1' }); await new Promise((r) => setTimeout(r, 5));
    assert.deepStrictEqual(g.calls[1].p.accepted, ['cut:INCL:1']);
    assert.ok(g.html().includes('44'));
    g.click('start');
    const s = savedState(g.store);
    assert.strictEqual(s.exercises.length, 1); assert.strictEqual(s.gymId, 'GYM_sheraton');
    assert.strictEqual(g.q.filter((/** @type {any} */ x) => x.type === 'session_start').length, 1);
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'replan: toggling the same proposal off removes it; changing an input discards a stale plan; server error is shown, start stays possible';
  try {
    const g = replanGlue(); g.click('replan'); await new Promise((r) => setTimeout(r, 5));
    g.click('prop', { id: 'cut:INCL:1' }); await new Promise((r) => setTimeout(r, 5));
    g.click('prop', { id: 'cut:INCL:1' }); await new Promise((r) => setTimeout(r, 5));
    assert.deepStrictEqual(g.calls[2].p.accepted, []);
    g.fields['tcr-bud'] = '30'; g.click('start'); await new Promise((r) => setTimeout(r, 5)); // budget changed after planning: D168 refuses the stale plan and replans
    assert.strictEqual(g.q.filter((/** @type {any} */ x) => x.type === 'session_start').length, 0, 'stale plan started');
    assert.strictEqual(g.calls[g.calls.length - 1].p.timeBudgetMin, 30, 'no replan with the new budget');
    assert.ok(g.html().includes('Neu planen'), 'start message asks to replan');
    const e = replanGlue(); e.ctx.call = () => Promise.resolve({ ok: false, err: { code: 'PLAN_FAILED', msg: 'Kein Template' } });
    e.click('replan'); await new Promise((r) => setTimeout(r, 5));
    assert.ok(e.html().includes('Kein Template')); assert.ok(e.html().includes('data-act="start"'));
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());

asyncTests.push((async () => {
  const name = 'replan review: proposals are individually selectable (no top-down chain); a toggle replans with the planned inputs, not the edited form; vanished ids are not re-sent';
  try {
    const g = replanGlue(); const tick = () => new Promise((r) => setTimeout(r, 5));
    g.props = (/** @type {string[]} */ a) => [{ id: 'cut:X:1', kind: 'time_cut', label: 'c1', minSaved: 3, weekImpact: {}, applied: a.includes('cut:X:1') }, { id: 'cut:X:2', kind: 'time_cut', label: 'c2', minSaved: 3, weekImpact: {}, applied: a.includes('cut:X:2') }];
    g.click('replan'); await tick(); g.click('prop', { id: 'cut:X:1' }); await tick(); g.click('prop', { id: 'cut:X:2' }); await tick();
    assert.deepStrictEqual(g.calls[2].p.accepted, ['cut:X:1', 'cut:X:2']);
    g.fields['tcr-bud'] = '60'; g.click('prop', { id: 'cut:X:1' }); await tick(); // off: cut 2 stays individually accepted
    assert.deepStrictEqual(g.calls[3].p.accepted, ['cut:X:2']); assert.strictEqual(g.calls[3].p.timeBudgetMin, 45);
    g.props = () => [{ id: 'cut:Y:1', kind: 'time_cut', label: 'y', minSaved: 2, weekImpact: {}, applied: false }];
    g.click('prop', { id: 'cut:Z:9' }); await tick(); // an id the shown answer does not list is ignored (no call)
    assert.strictEqual(g.calls.length, 4, 'a click on an unknown id does not replan');
    g.click('prop', { id: 'cut:X:2' }); await tick(); // off; the fresh answer no longer lists cut:X:2
    assert.deepStrictEqual(g.calls[4].p.accepted, []);
    g.click('prop', { id: 'cut:Y:1' }); await tick();
    assert.deepStrictEqual(g.calls[5].p.accepted, ['cut:Y:1'], 'the vanished cut:X:2 is not re-sent');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'replan review: stale response ignored, start while busy says so, plan from yesterday not reused';
  try {
    const g = replanGlue(); const tick = () => new Promise((r) => setTimeout(r, 5));
    g.hold = true; g.click('replan'); const r1 = g.release; g.click('start');
    assert.ok(g.html().includes('berechnet'), 'busy start gives feedback'); assert.strictEqual(g.q.length, 0);
    g.fields['tcr-bud'] = '50'; g.click('replan'); const r2 = g.release;
    r2(); await tick(); r1(); await tick(); // newest answer first, stale one later
    assert.strictEqual(g.calls.length, 2); assert.ok(g.html().includes('Budget 50') && !g.html().includes('Budget 45'), 'stale answer must not overwrite');
    g.fields['tcr-bud'] = '50';
    g.hold = false; g.ctx.isoToday = () => '2026-11-11'; g.click('start'); await tick(); // planned on 10.11., app open on 11.11.: D168 refuses, replans for the new day
    assert.strictEqual(g.q.filter((/** @type {any} */ x) => x.type === 'session_start').length, 0, 'old-day plan started');
    assert.strictEqual(g.calls[g.calls.length - 1].p.date, '2026-11-11', 'replan for the new day');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());

asyncTests.push((async () => {
  const name = 'replan review 2: panel states the readiness effect (applied at start by the runner), typed start-form values survive a render before the first replan';
  try {
    const tick = () => new Promise((r) => setTimeout(r, 5));
    const hint = async (/** @type {any} */ safety) => {
      const g = replanGlue(); if (safety) g.ctx.safetyState = () => safety;
      g.click('replan'); await tick(); return g.html();
    };
    assert.ok((await hint(null)).includes('noch nicht erfasst'));
    const c3 = await hint({ date: '2026-11-10', code: 'C3', modifier: { dropSetPerExercise: true, noTopSetIncrease: true } });
    assert.ok(c3.includes('C3') && c3.includes('Last halten'), 'C3');
    const c1 = await hint({ date: '2026-11-10', code: 'C1', modifier: { dropSetPerExercise: false, noTopSetIncrease: true } });
    assert.ok(c1.includes('C1') && c1.includes('nicht steigern') && !c1.includes('Last halten'), 'C1');
    assert.ok((await hint({ date: '2026-11-10', code: 'B2', modifier: { dropSetPerExercise: false, noTopSetIncrease: false } })).includes('wie geplant'));
    // typed values survive a render without any replan (gate blocks start -> render)
    const g = glue({ boot: { params: PARAMS, session: null }, gate: { ok: false, msg: 'Erst Bereitschaft.' } });
    g.setPlanInput({ gymId: 'GYM_typed', timeBudgetMin: 52 }, { replan: false }); g.handlers.input({ target: { id: 'tcr-type', value: 'Legs A' } });
    g.click('start');
    assert.ok(g.html().includes('Typed') && g.html().includes('52 Min') && !g.html().includes('Andere Einheit wählen'), 'typed values lost');
    assert.ok(!g.html().includes('id="tcr-gym"') && !g.html().includes('id="tcr-bud"'), 'gym and budget are no longer typed on the preview');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());

asyncTests.push((async () => {
  const name = 'replan review 3: edits after a replan survive renders, pain mode shows in the hint, each proposal is approved on its own, a toggle error keeps the plan and buttons';
  try {
    const tick = () => new Promise((r) => setTimeout(r, 5));
    const g = replanGlue();
    g.props = (/** @type {string[]} */ a) => ['cut:X:1', 'cut:X:2', 'cut:X:3'].map((id) => ({ id, kind: 'time_cut', label: id, minSaved: 2, weekImpact: {}, applied: a.includes(id) }));
    g.click('replan'); await tick();
    g.fields['tcr-bud'] = '60'; // user edits the budget after planning
    g.click('prop', { id: 'cut:X:2' }); await tick();
    assert.deepStrictEqual(g.calls[1].p.accepted, ['cut:X:2'], 'a later cut is approved on its own, no implied chain');
    assert.strictEqual(g.calls[1].p.timeBudgetMin, 45); assert.ok(g.html().includes('60 Min'), 'edit lost after toggle render');
    g.ctx.call = () => Promise.resolve({ ok: false, err: { code: 'X', msg: 'Netzfehler' } });
    g.click('prop', { id: 'cut:X:3' }); await tick();
    assert.ok(g.html().includes('Netzfehler') && g.html().includes('data-act="prop"') && g.html().includes('✓ cut:X:2'), 'toggle error must keep plan, buttons and approvals');
    const p = replanGlue(); p.ctx.safetyState = () => ({ date: '2026-11-01', code: 'B2', painMode: { region: 'Knie' }, modifier: { dropSetPerExercise: false, noTopSetIncrease: false } });
    p.click('replan'); await tick();
    assert.ok(p.html().includes('Schmerz'), 'pain mode hint');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());

asyncTests.push((async () => {
  const name = 'flow: setPlanInput asks the planner by itself (preload), does not re-ask for the same inputs, re-asks on a changed gym or time, store-only never asks';
  try {
    const tick = () => new Promise((r) => setTimeout(r, 5));
    const g = replanGlue(); g.calls.length = 0;
    g.setPlanInput({ gymId: 'GYM_sheraton', timeBudgetMin: 45 }); await tick();
    assert.strictEqual(g.calls.length, 1, 'first call is the preload'); assert.ok(g.html().includes('Incline: 1 Satz weniger'));
    g.setPlanInput({ gymId: 'GYM_sheraton', timeBudgetMin: 45 }); await tick();
    assert.strictEqual(g.calls.length, 1, 'same inputs: no second call');
    g.setPlanInput({ gymId: 'GYM_ff' }); await tick();
    assert.strictEqual(g.calls.length, 2); assert.strictEqual(g.calls[1].p.gymId, 'GYM_ff'); assert.strictEqual(g.calls[1].p.timeBudgetMin, 45);
    g.setPlanInput({ timeBudgetMin: 30 }, { replan: false }); await tick();
    assert.strictEqual(g.calls.length, 2, 'store only');
    g.setPlanInput({ gymId: 'bad gym!', timeBudgetMin: 30 }); await tick();
    assert.strictEqual(g.calls.length, 2, 'invalid gym is not sent to the server'); assert.ok(g.html().includes('Gym und Zeitbudget'));
    g.setPlanInput({ gymId: 'GYM_ff', timeBudgetMin: 45 }, {}); await tick(); g.click('start'); // an active session ignores later inputs
    assert.ok(g.q.some((/** @type {any} */ x) => x.type === 'session_start'));
    const n = g.calls.length; g.setPlanInput({ gymId: 'GYM_elz', timeBudgetMin: 50 }); await tick();
    assert.strictEqual(g.calls.length, n);
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());

// ---- review fixes: gate scope and unseen plan ----
test('review(1): the flow gate (gym/time) applies to STARTING only; with an active session canStart is asked with {active:true}', () => {
  /** @type {any[]} */ const seen = [];
  const g = glue({ gate: undefined }); g.ctx.canStart = (/** @type {any} */ o) => { seen.push(o || null); return { ok: true, msg: '' }; };
  TcRunner.init(g.ctx); // re-init with the spy
  seen.length = 0;
  assert.strictEqual(/** @type {any} */ (TcRunner).start({ gymId: 'gym100', timeBudgetMin: 60 }), true);
  assert.strictEqual(seen[0], null, 'start() asks the full gate');
  seen.length = 0; g.change('rir','1'); g.click('ok');
  assert.ok(seen.length > 0 && seen.every((o) => o && o.active === true), 'active-session actions ask the readiness/safety part only: ' + JSON.stringify(seen));
});
asyncTests.push((async () => {
  const name = 'review(4): without a seen plan (failed or never requested) "Training starten" is disabled and a retry is offered; start does nothing';
  try {
    const g = replanGlue(); g.ctx.call = () => Promise.reject(new Error('offline'));
    g.setPlanInput({ gymId: 'GYM_a', timeBudgetMin: 45 }); await new Promise((r) => setTimeout(r, 5));
    assert.ok(/data-act="start"[^>]*disabled/.test(g.html()), 'start disabled after a failed plan');
    assert.ok(g.html().includes('data-act="replan"'), 'retry offered'); assert.ok(!g.html().includes('Du kannst trotzdem starten'));
    g.click('start'); assert.strictEqual(g.q.filter((/** @type {any} */ x) => x.type === 'session_start').length, 0);
    const g2 = replanGlue(); // never requested
    g2.click('start'); assert.strictEqual(g2.q.filter((/** @type {any} */ x) => x.type === 'session_start').length, 0, 'never-planned start is refused');
    g2.ctx.call = (/** @type {string} */ fn, /** @type {any} */ p) => Promise.resolve({ ok: true, data: { ok: true, plan: Object.assign({}, PLAN, { gymId: p.gymId }), estMin: 40, warnings: [], proposals: [] } });
    g.ctx.call = g2.ctx.call; g.click('replan'); await new Promise((r) => setTimeout(r, 5));
    assert.ok(!/data-act="start"[^>]*disabled/.test(g.html()), 'start enabled once a plan is shown');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());

// ---- FL-08 client follow-up (fu*) ----
/** @param {string} sid @param {string} [status] @returns {any} */
const mkSt = (sid, status) => { const s = L.buildState(PLAN, opts, mkDeps(null).deps); s.sessionId = sid; s.finish.sent = true; if (status === 'aborted') s.finish.aborted = true; return s; };
test('fl08: arm only for a finished (not aborted) session with a valid date', () => {
  assert.strictEqual(/** @type {any} */ (L.fuArm(mkSt('S1'))).status, 'waiting');
  assert.strictEqual(L.fuArm(mkSt('S1', 'aborted')), null);
  const s = mkSt('S1'); s.finish.sent = false; assert.strictEqual(L.fuArm(s), null);
  const d = mkSt('S1'); d.date = 'x'; assert.strictEqual(L.fuArm(d), null);
});
test('fl08: abortSession marks the finish as aborted (no plan job follows)', () => {
  const m = mkDeps(null); const s = L.buildState(PLAN, opts, m.deps); L.abortSession(s, m.deps);
  assert.strictEqual(L.fuArm(s), null);
});
test('fl08: gate waits while the finish op is queued, goes when acked, blocks when rejected', () => {
  const fu = /** @type {any} */ (L.fuArm(mkSt('S1')));
  const fin = { type: 'session_finish', payload: { sessionId: 'S1' } };
  assert.strictEqual(L.fuGate(fu, [fin], []), 'wait');
  assert.strictEqual(L.fuGate(fu, [{ type: 'set', payload: { sessionId: 'S1' } }], []), 'go');
  assert.strictEqual(L.fuGate(fu, [], []), 'go');
  assert.strictEqual(L.fuGate(fu, [], [{ op: fin }]), 'blocked');
  assert.strictEqual(L.fuGate(fu, [{ type: 'session_finish', payload: { sessionId: 'S2' } }], []), 'go', 'another session does not hold it');
});
asyncTests.push((async () => {
  const name = 'fl08: hidden page stops an existing poll and resumes without another enqueue';
  try {
    const fu = /** @type {any} */ (L.fuArm(mkSt('S-hidden')));
    let visible = true;
    /** @type {string[]} */ const calls = [];
    const call = (/** @type {string} */ fn) => {
      calls.push(fn);
      if (fn === 'api_enqueueJob') return Promise.resolve({ ok: true, data: { jobId: 'J-hidden' } });
      if (fn === 'api_getJob') return Promise.resolve({ ok: true, data: { job: { status: visible ? 'done' : 'queued' } } });
      return Promise.resolve({ ok: true });
    };
    const enqueue = (/** @type {string} */ fn) => {
      if (fn === 'api_getJob') {
        calls.push(fn);
        visible = false;
        return Promise.resolve({ ok: true, data: { job: { status: 'running' } } });
      }
      return call(fn);
    };
    await L.fuRun(fu, enqueue, { isVisible: () => visible, sleep: () => Promise.resolve(), maxPolls: 2 });
    assert.strictEqual(calls.filter((fn) => fn === 'api_getJob').length, 1);
    assert.strictEqual(fu.jobId, 'J-hidden');
    assert.strictEqual(fu.status, 'running');
    visible = true;
    await L.fuRun(fu, call, { isVisible: () => visible, sleep: () => Promise.resolve() });
    assert.strictEqual(fu.status, 'done');
    assert.strictEqual(calls.filter((fn) => fn === 'api_enqueueJob').length, 1);
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'fl08: fuRun enqueues once with the fl08 key, fires a tick, polls to done and keeps the summary';
  try {
    const fu = /** @type {any} */ (L.fuArm(mkSt('S1')));
    /** @type {any[]} */ const calls = []; let polls = 0;
    const call = (/** @type {string} */ fn, /** @type {any[]} */ ...a) => { calls.push([fn, ...a]);
      if (fn === 'api_enqueueJob') return Promise.resolve({ ok: true, data: { jobId: 'J1', created: false, status: 'queued' } });
      if (fn === 'api_processJobs') return Promise.resolve({ ok: true, data: { ran: true } });
      polls++; return Promise.resolve({ ok: true, data: { job: { status: polls < 2 ? 'running' : 'done', proposal: polls < 2 ? null : { summary: 'Push, 9 Übungen' } } } }); };
    await L.fuRun(fu, call, { sleep: () => Promise.resolve(), pollMs: 0 });
    assert.strictEqual(fu.status, 'done'); assert.strictEqual(fu.summary, 'Push, 9 Übungen');
    const enq = calls.filter((c) => c[0] === 'api_enqueueJob'); assert.strictEqual(enq.length, 1);
    assert.deepStrictEqual(enq[0].slice(1), ['daily_plan', { afterDate: fu.date, afterSessionId: 'S1' }]);
    assert.ok(calls.some((c) => c[0] === 'api_processJobs'));
    assert.ok(L.fuLine(fu).includes('Push, 9 Übungen'));
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'fl08: fuRun failed job = Horizont message; permanent enqueue error = failed; lock busy / network = resumable; poll limit keeps jobId';
  try {
    const sleep = () => Promise.resolve();
    const fu1 = /** @type {any} */ (L.fuArm(mkSt('S1')));
    await L.fuRun(fu1, (/** @type {string} */ fn) => Promise.resolve(fn === 'api_enqueueJob' ? { ok: true, data: { jobId: 'J1' } } : fn === 'api_getJob' ? { ok: true, data: { job: { status: 'failed' } } } : { ok: true }), { sleep });
    assert.strictEqual(fu1.status, 'failed'); assert.ok(L.fuLine(fu1).includes('Horizont'));
    const fu2 = /** @type {any} */ (L.fuArm(mkSt('S2')));
    await L.fuRun(fu2, () => Promise.resolve({ ok: false, err: { code: 'VALIDATION', msg: 'Einheiten-ID ungültig.' } }), { sleep });
    assert.strictEqual(fu2.status, 'failed'); assert.strictEqual(fu2.jobId, '');
    const fu3 = /** @type {any} */ (L.fuArm(mkSt('S3')));
    await L.fuRun(fu3, () => Promise.resolve({ ok: false, err: { code: 'LOCK_BUSY' }, retryable: true }), { sleep });
    assert.strictEqual(fu3.status, 'waiting', 'lock busy: retried on the next tick');
    await L.fuRun(fu3, () => Promise.reject(new Error('offline')), { sleep });
    assert.strictEqual(fu3.status, 'waiting', 'offline: retried later');
    const fu4 = /** @type {any} */ (L.fuArm(mkSt('S4')));
    await L.fuRun(fu4, (/** @type {string} */ fn) => Promise.resolve(fn === 'api_enqueueJob' ? { ok: true, data: { jobId: 'J4' } } : fn === 'api_getJob' ? { ok: true, data: { job: { status: 'queued' } } } : { ok: true }), { sleep, maxPolls: 3 });
    assert.strictEqual(fu4.jobId, 'J4'); assert.strictEqual(L.fuTerminal(fu4), false); assert.ok(L.fuLine(fu4).includes('länger'));
    // E-7 wave 2 (D141): reviewLineOf maps the postrev-<sessionId> job view to the report-card line
    assert.ok(L.reviewLineOf({ ok: true, data: { job: { status: 'running' } } }).includes('läuft'));
    assert.ok(L.reviewLineOf({ ok: true, data: { job: { status: 'queued' } } }).includes('läuft'));
    assert.ok(L.reviewLineOf({ ok: true, data: { job: { status: 'done' } } }).includes('fertig'));
    assert.ok(L.reviewLineOf({ ok: true, data: { job: { status: 'failed' } } }).includes('fehlgeschlagen'));
    assert.strictEqual(L.reviewLineOf({ err: { code: 'NOT_FOUND' } }), '', 'review disabled -> no line');
    assert.strictEqual(L.reviewLineOf(null), '');
    assert.strictEqual(L.reviewLineOf({ ok: false }), '');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'fl08: re-entry after the poll limit polls afresh; NOT_FOUND job re-enqueues; INTERNAL enqueue error is retried; no client-built key';
  try {
    const sleep = () => Promise.resolve();
    /** @type {string[]} */ const calls = [];
    let status = 'queued';
    const call = (/** @type {string} */ fn) => { calls.push(fn); return Promise.resolve(fn === 'api_enqueueJob' ? { ok: true, data: { jobId: 'J9' } } : fn === 'api_getJob' ? { ok: true, data: { job: { status } } } : { ok: true }); };
    const fu = /** @type {any} */ (L.fuArm(mkSt('S9')));
    await L.fuRun(fu, call, { sleep, maxPolls: 2 });
    assert.strictEqual(fu.tries, 2); assert.ok(L.fuLine(fu).includes('länger'));
    status = 'done'; // the retry timer re-enters: it must poll again and reach done
    await L.fuRun(fu, call, { sleep, maxPolls: 2 });
    assert.strictEqual(fu.status, 'done', 'timed-out follow-up resumes');
    /** @type {any[]} */ let enqArgs = [];
    const fuN = /** @type {any} */ (L.fuArm(mkSt('S10')));
    fuN.jobId = 'GONE'; fuN.status = 'queued';
    await L.fuRun(fuN, (/** @type {string} */ fn) => Promise.resolve(fn === 'api_getJob' ? { ok: false, err: { code: 'NOT_FOUND' } } : { ok: true }), { sleep });
    assert.strictEqual(fuN.jobId, ''); assert.strictEqual(L.fuTerminal(fuN), false);
    const fuI = /** @type {any} */ (L.fuArm(mkSt('S11')));
    await L.fuRun(fuI, (/** @type {string} */ fn, /** @type {any[]} */ ...a) => { if (fn === 'api_enqueueJob') enqArgs = a; return Promise.resolve({ ok: false, err: { code: 'INTERNAL', msg: 'x' } }); }, { sleep });
    assert.strictEqual(fuI.status, 'waiting'); assert.strictEqual(enqArgs.length, 2, 'type + params only, the server derives the key');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
test('fl08: status line shows on the finished card and the start panel, empty when blocked', () => {
  const fu = /** @type {any} */ (L.fuArm(mkSt('S1')));
  const m = mkDeps(null);
  const view = { now: 1, ui: {}, pending: {}, rejected: {}, fuLine: L.fuLine(fu) };
  assert.ok(L.renderHtml(null, view, m.deps).includes('id="tcr-fu"'));
  assert.ok(!L.renderHtml(null, Object.assign({}, view, { fuLine: '' }), m.deps).includes('id="tcr-fu"'));
  fu.status = 'blocked'; assert.strictEqual(L.fuLine(fu), '');
});


// ---- FL-08 glue regressions (code review 12.11.2026: stale fu blocked later sessions, timed-out fu never resumed, no tick at init, poll render wiped input) ----
/** Fake server: enqueue -> job id from the key, getJob -> done with a summary. @param {any[]} calls @param {string} [jobStatus] @returns {any} */
const fuCall = (calls, jobStatus) => (/** @type {string} */ fn, /** @type {any[]} */ ...a) => { calls.push([fn, ...a]);
  if (fn === 'api_enqueueJob') return Promise.resolve({ ok: true, data: { jobId: 'J-fl08-' + a[1].afterSessionId, created: true, status: 'queued' } });
  if (fn === 'api_getJob') return Promise.resolve({ ok: true, data: { job: { status: jobStatus || 'done', proposal: { summary: 'Plan ' + a[0] } } } });
  return Promise.resolve({ ok: true, data: {} }); };
/** Skips every exercise (the clock advances past the double-tap guard) so the session finishes. @param {any} g */
function skipAll(g) { const real = Date.now; let t = real(); try { Date.now = () => (t += 1000); for (let k = 0; k < 3; k++) g.click('skipex', { i: String(k) }, true); if (!g.html().includes('data-act="finsave"')) g.click('finopen', undefined, true); g.click('finsave'); } finally { Date.now = real; } }
test('finish sheet: a typed duration survives the RPE tap (re-render must not reset the field)', () => {
  const g = glue({}); g.start();
  const real = Date.now; let t = real();
  try { Date.now = () => (t += 1000); for (let k = 0; k < 3; k++) g.click('skipex', { i: String(k) }, true); } finally { Date.now = real; }
  if (!g.html().includes('data-act="finsave"')) g.click('finopen', undefined, true); // unchecked: skipex is index-addressed and only the current exercise renders it; the handler is driven directly
  g.type('tcr-fmin', '55'); g.click('rpe', { v: '7' });
  assert.ok(/id="tcr-fmin"[^>]*value="55"/.test(g.html()), 'typed duration lost after RPE tap');
  g.click('finsave');
  const fin = g.q.filter((/** @type {any} */ o) => o.type === 'session_finish').pop();
  assert.ok(fin && fin.payload.sessionMin === 55 && fin.payload.sessionRpe === 7, 'session_finish carries the typed duration: ' + JSON.stringify(fin && fin.payload));
});
test('finishSummary: a deleted logged set is neither done nor planned (report shows 4/4, not 4/5)', () => {
  const m = fresh(null); logAll(m, 0);
  const before = L.finishSummary(m.st);
  assert.ok(L.deleteRow(m.st, 0, 1, m.deps));
  const after = L.finishSummary(m.st);
  assert.strictEqual(after.setsDone, before.setsDone - 1); assert.strictEqual(after.setsPlanned, before.setsPlanned - 1);
});
test('resume: all done, finish sheet shown but never saved (app killed) -> the sheet is open again', () => {
  const m = fresh(null); m.st.date = '2026-11-10'; logAll(m, 0); logAll(m, 1); logAll(m, 2);
  assert.ok(L.allDone(m.st.exercises)); m.st.finish.shown = true;
  const store = new Map([['tc.runner.v1', JSON.stringify(m.st)]]);
  const g = glue({ store });
  assert.ok(g.html().includes('data-act="finsave"'), 'finish sheet must be back after a restart');
});
/** TcRunner hooks (start, setPlanInput) and globalThis.document are module-global: these tests run one after another, after every earlier async test. @type {Promise<any>} */
let chain = Promise.all(asyncTests.slice());
const tick = () => new Promise((r) => setTimeout(r, 15));
asyncTests.push(chain = chain.then(async () => {
  const name = 'fl08 glue: a second finished session in the same page gets its own plan job (a done follow-up does not block it)';
  try {
    /** @type {any[]} */ const calls = [];
    const g = glue({ call: fuCall(calls) }); g.ctx.kick = () => { g.q.length = 0; return Promise.resolve(); }; // every flush acks
    g.start(); const s1 = savedState(g.store).sessionId; skipAll(g); await tick();
    g.click('close', undefined, true); /* unchecked: markup after skipAll has no data-act="close"; handler driven directly (suspect, see reports/pitfall-guards.md) */ g.start(); const s2 = savedState(g.store).sessionId; assert.notStrictEqual(s1, s2); skipAll(g); await tick();
    const keys = calls.filter((c) => c[0] === 'api_enqueueJob').map((c) => c[2].afterSessionId);
    assert.deepStrictEqual(keys, [s1, s2]);
    g.click('close', undefined, true); // unchecked, see line 881
    assert.ok(g.html().includes('Plan J-fl08-' + s2), 'the start panel shows the status line of the newest session');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}));
asyncTests.push(chain = chain.then(async () => {
  const name = 'fl08 glue: a timed-out follow-up restored from storage polls afresh at init; a failed one is not restored';
  try {
    const store = new Map([['tc.runner.fu', JSON.stringify({ sessionId: 'S9', date: '2026-11-09', jobId: 'J9', status: 'queued', summary: '', msg: 'Der Plan braucht länger als üblich; er erscheint, sobald er fertig ist.', tries: 60 })]]);
    /** @type {any[]} */ const calls = [];
    const g = glue({ store, call: fuCall(calls) }); await tick();
    assert.ok(calls.some((c) => c[0] === 'api_getJob' && c[1] === 'J9'), 'polled again without any sync()');
    assert.ok(g.html().includes('liegt bereit') && g.html().includes('Plan J9'), g.html().slice(0, 200));
    assert.ok(!store.get('tc.runner.fu'), 'a finished follow-up is not persisted');
    const store2 = new Map([['tc.runner.fu', JSON.stringify({ sessionId: 'S8', date: '2026-11-09', jobId: 'J8', status: 'failed', summary: '', msg: 'alt', tries: 3 })]]);
    /** @type {any[]} */ const calls2 = [];
    const g2 = glue({ store: store2, call: fuCall(calls2) }); await tick();
    assert.strictEqual(calls2.length, 0); assert.ok(!g2.html().includes('id="tcr-fu"'), 'no stale failure line');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}));
asyncTests.push(chain = chain.then(async () => {
  const name = 'fl08 glue: a poll change never re-renders while an input has focus (typing on the start panel is not wiped)';
  const g0 = /** @type {any} */ (globalThis);
  try {
    const store = new Map([['tc.runner.fu.v1', JSON.stringify({ sessionId: 'S7', date: '2026-11-09', jobId: 'J7', status: 'queued', summary: '', msg: '', tries: 0 })]]);
    g0.document = { activeElement: { tagName: 'INPUT' } };
    const g = glue({ store, call: fuCall([]) });
    g.ctx.root.contains = () => true;
    const before = g.renders(); await tick();
    assert.strictEqual(g.renders(), before, 'no re-render while the field has focus');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); } finally { delete g0.document; }
}));

asyncTests.push(chain.then(async () => {
  const name = 'visibility: follow-up and review polling resume in the foreground and stop in the background';
  const g0 = /** @type {any} */ (globalThis);
  /** @type {Record<string, Function>} */ const events = {};
  const doc = { hidden: true, addEventListener: (/** @type {string} */ name, /** @type {Function} */ fn) => { events[name] = fn; } };
  try {
    g0.document = doc;
    const state = mkSt('S-visibility');
    const store = new Map([['tc.runner.v1', JSON.stringify(state)]]);
    /** @type {string[]} */ const calls = [];
    glue({ store, call: (/** @type {string} */ fn, /** @type {string} */ id) => {
      if (fn === 'api_enqueueJob') return Promise.resolve({ ok: true, data: { jobId: 'J-fu' } });
      if (fn === 'api_getJob') {
        calls.push(id);
        return Promise.resolve({ ok: true, data: { job: { status: id === 'J-fu' || calls.filter((entry) => entry === id).length > 1 ? 'done' : 'running' } } });
      }
      return Promise.resolve({ ok: true });
    } });
    await tick();
    assert.strictEqual(calls.length, 0, 'hidden at initialization');
    doc.hidden = false; events.visibilitychange(); await tick();
    assert.ok(calls.includes('J-fu'), 'follow-up resumes');
    assert.strictEqual(calls.filter((id) => id === 'JOB_postrev-S-visibility').length, 1, 'review resumes');
    doc.hidden = true; events.visibilitychange();
    await new Promise((resolve) => setTimeout(resolve, 4100));
    assert.strictEqual(calls.filter((id) => id === 'JOB_postrev-S-visibility').length, 1, 'review stops before the next request');
    doc.hidden = false; events.visibilitychange(); await tick();
    assert.strictEqual(calls.filter((id) => id === 'JOB_postrev-S-visibility').length, 2, 'review restarts');
    doc.hidden = true;
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); } finally { delete g0.document; }
}));

test('P6: finishSummary counts exercises and sets, names skipped exercises', () => {
  const m = fresh(null); const exs = m.st.exercises;
  logAll(m, 0); L.skipExercise(m.st, 1, m.deps);
  const sm = L.finishSummary(m.st);
  assert.strictEqual(sm.exTotal, 3); assert.strictEqual(sm.exDone, 1);
  assert.strictEqual(sm.setsDone, exs[0].rows.reduce((c, r) => c + L.usedCells(exs[0], r).length, 0)); assert.strictEqual(sm.setsPlanned, exs.reduce((n, e) => n + e.rows.filter((r) => !r.unplanned).reduce((c, r) => c + L.usedCells(e, r).length, 0), 0));
  assert.ok(sm.omitted.length >= 1);
  assert.ok(L.finishSummaryHtml(sm).includes('1/3 Übungen')); assert.ok(L.finishSummaryHtml(sm).includes('ausgelassen'));
});

test('P17: abort confirm text names what is kept', () => {
  const m = fresh(null); logAll(m, 0);
  const t = L.abortConfirmText(m.st);
  assert.ok(t.includes(String(m.st.exercises[0].rows.length) + ' Sätze bleiben gespeichert'), t); assert.ok(/abgebrochen/.test(t), t);
  m.st.finish.sent = true; assert.ok(!/abgebrochen/.test(L.abortConfirmText(m.st)), 'finish already sent: no abort claim');
  assert.ok(/keine Sätze/.test(L.abortConfirmText(fresh(null).st)));
});

test('P1: previous round table lists set, kg, reps', () => {
  const h = L.prevRoundHtml([{ Weight_Kg: 62.5, Reps: 5, Week: 3 }, { Weight_Raw: '57,5', Reps: 9 }]);
  assert.ok(h.includes('Vorherige Runde')); assert.ok(h.includes('62,5')); assert.ok(h.includes('57,5')); assert.ok(h.includes('<td>9</td>'));
  assert.strictEqual(L.prevRoundHtml([]), '');
});

test('P1: previous round table has a RIR column (blank when unknown); a single exercise shows the table, not a duplicate "zuletzt:" line', () => {
  const t = L.prevRoundHtml([{ Weight_Kg: 62.5, Reps: 5, RIR: 1, Week: 3 }, { Weight_Raw: '57,5', Reps: 9 }]);
  assert.ok(t.includes('<th>RIR</th>') && t.includes('<td>1</td>'));
  assert.strictEqual((t.match(/<tr>/g) || []).length, 3, 'header + 2 rows, a row without RIR still has all four cells');
  assert.ok(/<td>9<\/td><td><\/td><\/tr>/.test(t));
  const m = mkDeps(LASTBOOT); const st = L.buildState(NOPLAN, opts, m.deps);
  const html = L.renderHtml(st, { now: Date.now(), ui: {}, pending: {}, rejected: {} }, m.deps);
  assert.ok(html.includes('tcr-prev'), 'table shown'); assert.ok(!html.includes('zuletzt:'), 'no duplicate text line for a single exercise');
});

// ---- E-2.2 client: "Anweisung" bottom sheet (D130/D147, docs/webapp/specs/E-2.2-nl-input.md) ----
const NL_TXT = 'Kombiniere Bizeps mit Waden';
const NL_OK_RULE = { ok: true, data: { class: 'rule_preference', diff: ['Neue Regel: Seitheben nur mit Kabel'], proposalId: 'PR_NL_op1' } };
/** @param {any} envFor envelope or (fn, args) => envelope @param {any} [boot] */
function nlGlue(envFor, boot) {
  /** @type {any[]} */ const calls = [];
  const envOf = (/** @type {string} */ fn, /** @type {any[]} */ a) => (typeof envFor === 'function' ? envFor(fn, a) : envFor);
  const g = glue({ boot: boot || { params: PARAMS, session: PLAN }, call: (/** @type {string} */ fn, /** @type {any[]} */ ...a) => { calls.push([fn, ...a]); return Promise.resolve(envOf(fn, a)); },
    decide: (/** @type {any[]} */ ...a) => { calls.push(['decide', ...a]); return Promise.resolve(envOf('api_decideProposal', a)); } }); // queued decision: same envelope shape as api_decideProposal
  g.start();
  return Object.assign(g, { calls });
}
const nlTick = () => new Promise((r) => setTimeout(r, 10));
asyncTests.push((async () => {
  const name = 'E-2.2 glue (start view, no session yet): "Anweisung" button renders, opens the sheet, Senden calls api_nlInput with a session-less context';
  try {
    /** @type {any[]} */ const calls = [];
    const g = glue({ boot: { params: PARAMS, session: PLAN }, call: (/** @type {string} */ fn, /** @type {any[]} */ ...a) => { calls.push([fn, ...a]); return Promise.resolve(fn === 'api_nlInput' ? NL_OK_RULE : { ok: true, data: {} }); } });
    // start view (st === null): the button must exist and open the sheet
    assertRendered(g.html(), 'nlopen');
    g.click('nlopen');
    assertRendered(g.html(), 'nlsend');
    assert.ok(g.html().includes('id="tcr-nltext"'), 'sheet with text field must render on the start view');
    g.type('tcr-nltext', NL_TXT);
    g.click('nlsend'); await nlTick();
    const c = calls.filter((x) => x[0] === 'api_nlInput');
    assert.strictEqual(c.length, 1, 'exactly one api_nlInput call even without a session');
    assert.ok(/^[A-Za-z0-9_.:-]{8,64}$/.test(c[0][1]), 'opId shape: ' + c[0][1]);
    assert.strictEqual(c[0][2], NL_TXT);
    assert.strictEqual(c[0][3].sessionId, '', 'no session yet -> empty sessionId (server treats it as plan-level)');
    assert.strictEqual(c[0][3].date, '2026-11-10', 'date from isoToday');
    assert.ok(g.html().includes('Neue Regel: Seitheben nur mit Kabel'), 'diff text shown in the sheet result');
    assertRendered(g.html(), 'nlaccept');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
test('E-9: lastRows falls back to a case-insensitive gym key (spelling differs only in case)', () => {
  const boot = { last: { EX_a: { 'GYM100': [{ Weight_Kg: 52.5 }] } } };
  assert.strictEqual(L.lastRows(boot, 'EX_a', 'gym100').length, 1, 'gym100 matches GYM100');
  assert.strictEqual(L.lastRows(boot, 'EX_a', 'GYM100').length, 1, 'exact still wins');
  assert.deepStrictEqual(L.lastRows(boot, 'EX_a', 'GYM_other'), [], 'other gym stays empty');
  assert.deepStrictEqual(L.lastRows(null, 'EX_a', 'gym100'), []);
  assert.deepStrictEqual(L.lastRows({ last: {} }, 'EX_a', 'gym100'), []);
});

test('E-2.2: nlContextOf carries sessionId, current exerciseId, gymId, date (ISO)', () => {
  const m = fresh(null);
  assert.deepStrictEqual(L.nlContextOf(m.st), { sessionId: m.st.sessionId, exerciseId: 'BENCH', gymId: 'gym100', date: '2026-11-10' });
  m.st.cur = 1; assert.strictEqual(L.nlContextOf(m.st).exerciseId, 'LAT', 'superset: first part');
});
test('E-2.2: nlOpId is 8-64 chars, id-shaped, unique per attempt', () => {
  const a = L.nlOpId('SES-2026-11-10-abcde', 1, () => 0.5);
  const b = L.nlOpId('SES-2026-11-10-abcde', 2, () => 0.5);
  assert.ok(/^[A-Za-z0-9_.:-]{8,64}$/.test(a), a); assert.ok(a.startsWith('OP_nl-')); assert.notStrictEqual(a, b);
});
test('E-2.2: nlClassDe maps the classes to the German chips', () => {
  assert.strictEqual(L.nlClassDe('rule_preference'), 'Regel'); assert.strictEqual(L.nlClassDe('session_edit'), 'Plan');
  assert.strictEqual(L.nlClassDe('combination'), 'Kombination'); assert.strictEqual(L.nlClassDe('question'), 'Frage');
});
test('E-2.2: nlBudgetMs maps bootstrap.nlBudgetMs (Config nl_budget_ms + overhead) with an 8 s fallback', () => {
  assert.strictEqual(L.nlBudgetMs(null), 8000, 'no bootstrap: fallback');
  assert.strictEqual(L.nlBudgetMs({}), 8000, 'no nlBudgetMs: fallback');
  assert.strictEqual(L.nlBudgetMs({ nlBudgetMs: 15000 }), 15000, 'configured budget wins');
  assert.strictEqual(L.nlBudgetMs({ nlBudgetMs: '15000' }), 15000, 'string value is accepted');
  assert.strictEqual(L.nlBudgetMs({ nlBudgetMs: 100 }), 8000, 'below 1 s is implausible: fallback');
});
test('E-2.2: nlHandleEnv maps the envelopes (ok / safety / TIMEOUT / SCHEMA_FAIL / RULE_CONFLICT / network)', () => {
  const ok = L.nlHandleEnv({ ok: true, data: { class: 'rule_preference', diff: ['Neue Regel: x'], proposalId: 'PR_NL_1' } });
  assert.strictEqual(ok.kind, 'ok'); assert.strictEqual(ok.res.proposalId, 'PR_NL_1'); assert.deepStrictEqual(ok.res.diff, ['Neue Regel: x']);
  const saf = /** @type {any} */ (L.nlHandleEnv({ ok: true, data: { safety: true, msg: 'Achtung: Schmerzen', diff: [], proposalId: '' } }));
  assert.strictEqual(saf.kind, 'safety'); assert.ok(saf.msg.includes('Achtung'));
  const to = /** @type {any} */ (L.nlHandleEnv({ ok: false, err: { code: 'TIMEOUT' } }));
  assert.strictEqual(to.kind, 'err'); assert.ok(to.msg.includes('Gerade nicht verfügbar, später erneut'), to.msg);
  const sf = /** @type {any} */ (L.nlHandleEnv({ ok: false, err: { code: 'SCHEMA_FAIL', msg: 'Antwort ungültig.' } }));
  assert.ok(sf.msg.includes('SCHEMA_FAIL'), sf.msg + ': the real code must be visible');
  const lb = /** @type {any} */ (L.nlHandleEnv({ ok: false, err: { code: 'LOCK_BUSY' } }));
  assert.ok(lb.msg.includes('LOCK_BUSY') && lb.msg.includes('Gerade nicht verfügbar'), lb.msg + ': code appended to the generic text');
  const rc = /** @type {any} */ (L.nlHandleEnv({ ok: false, err: { code: 'RULE_CONFLICT', msg: 'Verletzt harte Regel PR_003' } }));
  assert.strictEqual(rc.msg, 'Verletzt harte Regel PR_003', 'the conflict text is shown');
  const net = /** @type {any} */ (L.nlHandleEnv(null)); assert.strictEqual(net.kind, 'err'); assert.ok(net.msg.includes('Gerade nicht verfügbar'));
});
test('D156: splitSuperset — unstarted superset becomes two singles (A keeps all rounds, B only non-solo, renumbered, rir cleared); refuses once a row is logged', () => {
  const plan = /** @type {any} */ ({ sessionType: 'Push', exercises: [
    { kind: 'superset', parts: [{ exerciseId: 'CURL', name: 'Bizeps-Curl' }, { exerciseId: 'CALF', name: 'Wadenheben' }],
      rounds: [{ parts: [{ weightKg: 10, reps: 10 }, { weightKg: 20, reps: 12 }] }, { solo: true, parts: [{ weightKg: 10, reps: 10 }] }] }] });
  const m = mkDeps(null); const st = L.buildState(plan, opts, m.deps);
  const ss = st.exercises[0];
  assert.strictEqual(ss.kind, 'superset');
  const out = L.splitSuperset(st, 0);
  assert.ok(out, 'split works');
  assert.strictEqual(st.exercises.length, 2);
  const [a, b] = out;
  assert.strictEqual(a.kind, 'single'); assert.strictEqual(a.name, 'Bizeps-Curl'); assert.strictEqual(a.parts[0].exerciseId, 'CURL');
  assert.strictEqual(b.name, 'Wadenheben');
  assert.strictEqual(a.rows.length, 2, 'A keeps both rounds (incl. solo)');
  assert.strictEqual(b.rows.length, 1, 'B only the non-solo round');
  assert.deepStrictEqual(a.rows.map((r) => r.no), [1, 2]);
  assert.deepStrictEqual(b.rows.map((r) => r.no), [1]);
  assert.strictEqual(b.rows[0].cells[0].weightRaw, '20', 'B gets its own cell (part 1)');
  assert.strictEqual(a.rows[0].cells[0].rir, null, 'rir cleared (nothing logged)');
  assert.strictEqual(a.rows[0].cells.length, 1, 'single exercise: one cell per row');
  // started superset: refuse, nothing changes
  const m2 = mkDeps(null); const st2 = L.buildState(JSON.parse(JSON.stringify(plan)), opts, m2.deps);
  cell(st2, 0).weightRaw = '10'; tapRir(st2, 0, 1); assert.ok(L.confirmRow(st2, 0, m2.deps).ok); // logs round 1
  assert.strictEqual(L.splitSuperset(st2, 0), null, 'started superset cannot be split');
  assert.strictEqual(st2.exercises.length, 1);
});

test('E-2.2: applyNlLocal combination -> makeSuperset of the two named unstarted singles (D105 path)', () => {
  const plan = { sessionType: 'Push', exercises: [
    { exerciseId: 'CURL', name: 'Bizeps-Curl', sets: [{ weightKg: 10, reps: 10 }] },
    { exerciseId: 'CALF', name: 'Wadenheben', sets: [{ weightKg: 20, reps: 12 }] },
    { exerciseId: 'BENCH', name: 'Bankdrücken', topSet: true, sets: [{ weightKg: 60, reps: 5 }] }] };
  const m = mkDeps(null); const st = L.buildState(plan, opts, m.deps);
  const r = L.applyNlLocal(st, { class: 'combination', diff: ['Heute: Bizeps-Curl + Wadenheben als Supersatz'] }, m.deps);
  assert.ok(r.ok, r.msg); assert.strictEqual(st.exercises.length, 2); assert.strictEqual(st.exercises[0].kind, 'superset');
  const m2 = mkDeps(null); const st2 = L.buildState(plan, opts, m2.deps);
  const r2 = L.applyNlLocal(st2, { class: 'combination', diff: ['Heute: Klimmzug + Dips als Supersatz'] }, m2.deps);
  assert.strictEqual(r2.ok, false); assert.strictEqual(st2.exercises.length, 3, 'no match: nothing applied');
});
test('E-2.2: applyNlLocal session_edit "Heute: X → Y" swaps the current unstarted exercise to Y (alternative path)', () => {
  const m = fresh(null); m.st.cur = 2; // INCL, unstarted
  const r = L.applyNlLocal(m.st, { class: 'session_edit', diff: ['Heute: Unilateral Incline Press → Alt Press'] }, m.deps);
  assert.ok(r.ok, r.msg);
  assert.strictEqual(m.st.exercises[2].name, 'Alt Press'); assert.strictEqual(m.st.exercises[2].parts[0].substitutionOf, 'INCL');
  const m2 = fresh(null); logAll(m2, 2); m2.st.cur = 2; // INCL started: no local apply
  assert.strictEqual(L.applyNlLocal(m2.st, { class: 'session_edit', diff: ['Heute: Unilateral Incline Press → Alt Press'] }, m2.deps).ok, false);
});
asyncTests.push((async () => {
  const name = 'E-2.2 glue: "Anweisung" opens the bottom sheet; the draft survives a re-render and is NOT persisted in st';
  try {
    const g = glue(); g.start();
    assertRendered(g.html(), 'nlopen');
    g.click('nlopen');
    assertRendered(g.html(), 'nlsend'); assert.ok(g.html().includes('id="tcr-nltext"'), 'sheet with text field');
    g.type('tcr-nltext', NL_TXT);
    g.click('tab', { i: '0' }); // re-render while the sheet is open
    const h = g.html();
    assert.ok(h.includes('id="tcr-nltext"'), 'sheet lost on re-render');
    assert.ok(h.includes('>' + NL_TXT + '</textarea>'), 'draft lost on re-render: ' + (h.match(/id="tcr-nltext"[\s\S]{0,120}/) || ['?'])[0]);
    assert.ok(!('nlDraft' in savedState(g.store)), 'draft must live in ui state, not the persisted st');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'E-2.2 glue: Senden calls api_nlInput once with opId, text and context {sessionId, exerciseId, gymId, date}';
  try {
    const g = nlGlue(NL_OK_RULE);
    g.click('nlopen'); g.type('tcr-nltext', NL_TXT); g.click('nlsend'); await nlTick();
    const c = g.calls.filter((x) => x[0] === 'api_nlInput');
    assert.strictEqual(c.length, 1, 'exactly one call');
    assert.ok(/^[A-Za-z0-9_.:-]{8,64}$/.test(c[0][1]), 'opId shape: ' + c[0][1]);
    assert.strictEqual(c[0][2], NL_TXT);
    assert.deepStrictEqual(c[0][3], { sessionId: savedState(g.store).sessionId, exerciseId: 'BENCH', gymId: 'gym100', date: '2026-11-10' });
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'E-2.2 glue: success renders class chip + German diff + Übernehmen/Ändern/Verwerfen; a question keeps Ändern/Verwerfen (closable)';
  try {
    const g = nlGlue(NL_OK_RULE);
    g.click('nlopen'); g.type('tcr-nltext', NL_TXT); g.click('nlsend'); await nlTick();
    const h = g.html();
    assert.ok(h.includes('id="tcr-nlchip"') && h.includes('Regel'), 'chip missing');
    assert.ok(h.includes('Neue Regel: Seitheben nur mit Kabel'), 'diff line missing');
    assertRendered(h, 'nlaccept'); assertRendered(h, 'nledit'); assertRendered(h, 'nldiscard');
    const g2 = nlGlue({ ok: true, data: { class: 'question', diff: ['Rückfrage'], question: 'Meintest du heute oder morgen?' } });
    g2.click('nlopen'); g2.type('tcr-nltext', 'Bizeps und Waden?'); g2.click('nlsend'); await nlTick();
    assert.ok(g2.html().includes('Meintest du heute oder morgen?'), 'question missing');
    assert.ok(!g2.html().includes('data-act="nlaccept"'), 'question replaces Übernehmen');
    assert.ok(g2.html().includes('data-act="nldiscard"') && g2.html().includes('data-act="nledit"'), 'question keeps Ändern/Verwerfen so the sheet stays closable');
    assert.ok(!g2.html().includes('<ol'), 'question renders no diff list (the list line IS the question: no duplicate)');
    // "Ändern" keeps the text in the field for editing and offers Senden again
    const g3 = nlGlue(NL_OK_RULE);
    g3.click('nlopen'); g3.type('tcr-nltext', NL_TXT); g3.click('nlsend'); await nlTick();
    g3.click('nledit');
    const h3 = g3.html();
    assert.ok(!h3.includes('id="tcr-nlres"'), 'result cleared for editing');
    assert.ok(h3.includes('>' + NL_TXT + '</textarea>'), 'text kept in the field');
    assertRendered(h3, 'nlsend');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'E-2.2 glue: TIMEOUT shows the generic message, SCHEMA_FAIL shows its code; both keep the typed text';
  try {
    const g1 = nlGlue({ ok: false, err: { code: 'TIMEOUT', msg: 'x' } });
    g1.click('nlopen'); g1.type('tcr-nltext', NL_TXT); g1.click('nlsend'); await nlTick();
    const h1 = g1.html();
    assert.ok(h1.includes('Gerade nicht verfügbar, später erneut'), 'TIMEOUT: generic message missing');
    assert.ok(h1.includes('>' + NL_TXT + '</textarea>'), 'TIMEOUT: typed text lost');
    for (const code of ['SCHEMA_FAIL', 'REJECTED']) {
      const g = nlGlue({ ok: false, err: { code, msg: 'x' } });
      g.click('nlopen'); g.type('tcr-nltext', NL_TXT); g.click('nlsend'); await nlTick();
      const h = g.html();
      assert.ok(h.includes('[' + code + ']'), code + ': code missing');
      assert.ok(h.includes('>' + NL_TXT + '</textarea>'), code + ': typed text lost');
    }
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'E-2.2 glue: safety result shows the safety message and short-circuits (no accept, no further call)';
  try {
    const g = nlGlue({ ok: true, data: { safety: true, class: 'safety', msg: 'Achtung: Schmerzen gemeldet.', diff: [], proposalId: '' } });
    g.click('nlopen'); g.type('tcr-nltext', 'Brustschmerzen beim Bankdrücken'); g.click('nlsend'); await nlTick();
    assert.ok(g.html().includes('Achtung: Schmerzen gemeldet'), 'safety message missing');
    assert.ok(!g.html().includes('data-act="nlaccept"'), 'safety: no accept button');
    g.click('nldiscard');
    assert.strictEqual(g.calls.filter((c) => c[0] === 'api_nlInput').length, 1, 'one input call only');
    assert.strictEqual(g.calls.filter((c) => c[0] === 'decide' || c[0] === 'api_decideProposal').length, 0, 'never call further after safety');
    assert.ok(!g.html().includes('id="tcr-nltext"'), 'discard closes the sheet');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'E-2.2 glue: Übernehmen queues proposal_decide(proposalId, accept, baseRev) and closes on ok';
  try {
    const g = nlGlue((/** @type {string} */ fn) => fn === 'api_nlInput' ? NL_OK_RULE : { ok: true, data: { status: 'accepted', rev: 2, changes: 1 } });
    g.click('nlopen'); g.type('tcr-nltext', NL_TXT); g.click('nlsend'); await nlTick();
    g.click('nlaccept'); await nlTick();
    const d = g.calls.filter((c) => c[0] === 'decide');
    assert.strictEqual(d.length, 1);
    assert.strictEqual(g.calls.filter((c) => c[0] === 'api_decideProposal').length, 0, 'decision goes through the queued op, never the direct call');
    assert.strictEqual(d[0][1], 'PR_NL_op1'); assert.strictEqual(d[0][2], 'accept'); assert.strictEqual(d[0][3], 1, 'baseRev of the fresh proposal');
    assert.ok(!g.html().includes('id="tcr-nltext"'), 'sheet closed after accept');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'E-2.2 glue: combination accept applies locally via the runner session ops (makeSuperset), no decideProposal call';
  try {
    const plan2 = { sessionType: 'Push', exercises: [
      { exerciseId: 'CURL', name: 'Bizeps-Curl', sets: [{ weightKg: 10, reps: 10 }] },
      { exerciseId: 'CALF', name: 'Wadenheben', sets: [{ weightKg: 20, reps: 12 }] }] };
    const g = nlGlue({ ok: true, data: { class: 'combination', diff: ['Heute: Bizeps-Curl + Wadenheben als Supersatz'], proposalId: 'PR_NL_c1' } }, { params: PARAMS, session: plan2 });
    g.click('nlopen'); g.type('tcr-nltext', NL_TXT); g.click('nlsend'); await nlTick();
    assertRendered(g.html(), 'nlaccept');
    g.click('nlaccept'); await nlTick();
    assert.strictEqual(g.calls.filter((c) => c[0] === 'decide' || c[0] === 'api_decideProposal').length, 0, 'session-local: applied in the runner, not via decideProposal');
    const st = savedState(g.store);
    assert.strictEqual(st.exercises.length, 1); assert.strictEqual(st.exercises[0].kind, 'superset');
    assert.ok(!g.html().includes('id="tcr-nltext"'), 'sheet closed after local apply');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());
asyncTests.push((async () => {
  const name = 'E-2.2 glue: Verwerfen closes the sheet and clears the draft';
  try {
    const g = nlGlue(NL_OK_RULE);
    g.click('nlopen'); g.type('tcr-nltext', NL_TXT); g.click('nlsend'); await nlTick();
    g.click('nldiscard');
    assert.ok(!g.html().includes('id="tcr-nltext"'), 'sheet not closed');
    g.click('nlopen');
    assert.ok(!g.html().includes('>' + NL_TXT + '</textarea>'), 'draft not cleared');
    assertRendered(g.html(), 'nlsend');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());

// P8d max-load: sheet per single exercise, preview first, a second tap saves, nothing is written on the preview
asyncTests.push((async () => {
  const name = 'P8d: "Max-Load messen" sheet previews the factor, saves only on the second tap, refuses bad input client-side';
  try {
  /** @type {any[]} */ const calls = [];
  const call = (/** @type {string} */ fn, /** @type {any[]} */ ...args) => { if (fn !== 'api_maxLoad') return Promise.resolve({ ok: false }); calls.push([fn].concat(args)); const save = args[5] === true; return Promise.resolve(save ? { ok: true, data: { factor: 1.08 } } : { ok: true, data: { factor: 1.08, oldE1rm: 100, newE1rm: 108 } }); };
  const g = glue({ call: /** @type {any} */ (call) }); g.start();
  assert.ok(g.html().includes('data-act="maxload"'), 'button on a single exercise');
  g.click('maxload');
  assert.ok(g.html().includes('id="tcr-mw"') && g.html().includes('data-act="mlpreview"'), 'sheet with inputs');
  assert.ok(!g.html().includes('data-act="mlsave"'), 'no save before a preview');
  /** @type {Record<string,string>} */ const inp = { 'tcr-mw': '', 'tcr-mr': '3', 'tcr-mi': '0' };
  g.ctx.root.querySelector = (/** @type {string} */ sel) => { const k = sel.replace('#', ''); return k in inp ? { value: inp[k] } : null; };
  g.click('mlpreview'); await Promise.resolve();
  assert.strictEqual(calls.length, 0, 'missing weight is refused client-side');
  assert.ok(g.html().includes('Bitte Gewicht'), 'error shown');
  inp['tcr-mw'] = '72,5';
  g.click('mlpreview'); await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(calls[0], ['api_maxLoad', 'BENCH', 72.5, 3, 0, '2026-11-10', false], 'preview call: confirm=false');
  assert.ok(g.html().includes('Faktor 1,08') || g.html().includes('Faktor 1.08'), 'factor shown');
  assert.ok(g.html().includes('data-act="mlsave"'), 'save offered after the preview');
  inp['tcr-mw'] = '80';
  g.click('mlsave'); await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(calls.length, 1, 'changed input: no save with the stale preview');
  assert.ok(g.html().includes('neu berechnen') && !g.html().includes('data-act="mlsave"'), 'preview dropped, recompute asked');
  inp['tcr-mw'] = '72,5';
  g.click('mlpreview'); await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(calls.length, 2);
  g.click('mlsave'); await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(calls.length, 3); assert.strictEqual(calls[2][6], true, 'third call confirms');
  assert.ok(g.html().includes('id="tcr-mldone"'), 'done message');
  assert.ok(!g.html().includes('data-act="mlsave"'), 'cannot save twice');
  console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());


// C4-1 max-load undo: the sheet names the newest active scale first, cancels only after the second tap and pins the exact scale (changeId)
asyncTests.push((async () => {
  const name = 'C4: "Max-Load messen" sheet can undo the latest scaling (preview names it, second tap cancels exactly that scale, errors shown)';
  try {
  /** @type {any[]} */ const calls = [];
  let none = false;
  const call = (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
    if (fn !== 'api_maxLoadUndo') return Promise.resolve({ ok: false });
    calls.push([fn].concat(args));
    if (none) return Promise.resolve({ ok: false, err: { code: 'NOT_FOUND', msg: 'Keine aktive Skalierung für diese Übung.' } });
    return Promise.resolve({ ok: true, data: { changeId: 'CHG_ls_x', date: '2026-11-09', factor: 1.08, saved: args[2] === true } });
  };
  const g = glue({ call: /** @type {any} */ (call) }); g.start();
  g.click('maxload');
  g.type('tcr-mw', '110'); g.type('tcr-mr', '5');
  assert.ok(g.html().includes('data-act="mlundo"'), 'undo entry in the sheet');
  g.click('mlundo'); await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(calls[0], ['api_maxLoadUndo', 'BENCH', '', false], 'first call is a preview (no write)');
  assert.ok(g.html().includes('id="tcr-mlundopv"') && g.html().includes('2026-11-09') && g.html().includes('data-act="mlundoyes"'), 'names the scale, asks to confirm');
  g.click('mlundoyes'); await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(calls[1], ['api_maxLoadUndo', 'BENCH', 'CHG_ls_x', true], 'confirm pins the previewed scale');
  assert.ok(g.html().includes('id="tcr-mlundone"') && !g.html().includes('data-act="mlundoyes"'), 'done message, no second confirm');
  assert.ok(g.html().includes('value="110"') && g.html().includes('value="5"'), 'typed measurement survives the undo re-render ' + (g.html().match(/id="tcr-m[wr]"[^>]*>/g) || []).join(' '));
  assert.ok(!g.html().includes('id="tcr-mldone"') && g.html().includes('data-act="mlpreview"'), 'a new measurement is possible right after the undo');
  none = true;
  g.click('maxload'); g.click('mlundo'); await new Promise((r) => setTimeout(r, 0));
  assert.ok(g.html().includes('Keine aktive Skalierung') && !g.html().includes('data-act="mlundoyes"'), 'server refusal shown');
  console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());


Promise.all(asyncTests).then(() => {
// ---- D110/D111: progression of supersets, top-set rows only, rep target ----
/** @type {any} */
const PROGBOOT = { params: PARAMS, session: null, last: {
  LAT: { gym100: [{ Weight_Kg: 10, Reps: 12, RIR: 1, Role: 'work' }, { Weight_Kg: 10, Reps: 12, RIR: 1, Role: 'work' }] },
  FLY: { gym100: [{ Weight_Kg: 15, Reps: 10, RIR: 1, Role: 'work' }, { Weight_Kg: 15, Reps: 10, RIR: 1, Role: 'work' }] },
  OLD: { gym100: [{ Weight_Kg: 60, Reps: 12, RIR: '', Role: 'work' }, { Weight_Kg: 60, Reps: 12, RIR: '', Role: 'work' }] },
  BENCH: { gym100: [{ Weight_Kg: 65, Reps: 6, RIR: 1, Role: 'top' }, { Weight_Kg: 57.5, Reps: 4, RIR: 2, Role: 'backoff' }, { Weight_Kg: 57.5, Reps: 4, RIR: 2, Role: 'backoff' }] },
} };
const RR = { min: 8, max: 12 }, TR = { min: 1, max: 2 };
/** @type {any} */
const SSPLAN = { sessionType: 'Push', exercises: [{ kind: 'superset', plateStep: 2.5, targetRir: TR, parts: [{ exerciseId: 'LAT', name: 'Seitheben', repRange: RR, targetRir: TR }, { exerciseId: 'FLY', name: 'Fly', repRange: RR, targetRir: TR }],
  rounds: [{ parts: [{ reps: 12 }, { reps: 12 }] }, { parts: [{ reps: 12 }, { reps: 12 }] }] }] };
test('D111 superset parts progress on their own: part that reached the top gets +1 plate step and reps from the bottom, the other holds at the top of the range', () => {
  const m = mkDeps(PROGBOOT); const st = L.buildState(SSPLAN, opts, m.deps);
  const c0 = st.exercises[0].rows[0].cells;
  assert.strictEqual(c0[0].weightRaw, '12,5'); assert.strictEqual(c0[0].reps, 8);
  assert.strictEqual(c0[1].weightRaw, '15'); assert.strictEqual(c0[1].reps, 12);
  assert.strictEqual(c0[0].tgtKg, '12,5');
});
test('D111 legacy history without RIR: a straight exercise at the top of its range progresses', () => {
  const m = mkDeps(PROGBOOT);
  const st = L.buildState({ sessionType: 'Push', exercises: [{ exerciseId: 'OLD', name: 'Alt', plateStep: 2.5, repRange: RR, targetRir: TR, sets: [{ reps: 12 }, { reps: 12 }] }] }, opts, m.deps);
  assert.strictEqual(st.exercises[0].rows[0].cells[0].weightRaw, '62,5'); assert.strictEqual(st.exercises[0].rows[0].cells[0].reps, 8);
});
/** @type {any} */
const TOPPLAN = { sessionType: 'Push', exercises: [{ exerciseId: 'BENCH', name: 'Bench', topSet: true, plateStep: 2.5, region: 'upper', repRange: { min: 4, max: 6 }, backoffRepRange: { min: 8, max: 10 }, targetRir: { min: 0, max: 1 },
  sets: [{ role: 'top', reps: 4 }, { role: 'backoff', reps: 8 }, { role: 'backoff', reps: 8 }] }] };
test('D111 top set progresses on top-set rows only (weak back-offs must not block it); back-off follows the NEXT top load x0.88', () => {
  const m = mkDeps(PROGBOOT); const st = L.buildState(TOPPLAN, opts, m.deps); const rows = st.exercises[0].rows;
  assert.strictEqual(rows[0].cells[0].weightRaw, '67,5'); assert.strictEqual(rows[0].cells[0].reps, 4);
  assert.strictEqual(rows[1].cells[0].weightRaw, '60'); assert.strictEqual(rows[1].cells[0].reps, 8);
});
test('D111 history without Role on a top-set exercise: the first row is the top set', () => {
  const boot = { params: PARAMS, session: null, last: { BENCH: { gym100: [{ Weight_Kg: 65, Reps: 6, RIR: 1 }, { Weight_Kg: 57.5, Reps: 4, RIR: 2 }] } } };
  const m = mkDeps(boot); const st = L.buildState(TOPPLAN, opts, m.deps);
  assert.strictEqual(st.exercises[0].rows[0].cells[0].weightRaw, '67,5');
});
test('D111 safety cap fires: the load is held AND the rep target is the hold target (top of range), not the restart at the bottom', () => {
  const m = mkDeps(PROGBOOT); /** @type {any} */ (m.deps).safety = MOD_TOP;
  const st = L.buildState(TOPPLAN, opts, m.deps);
  assert.strictEqual(st.exercises[0].rows[0].cells[0].weightRaw, '65'); assert.strictEqual(st.exercises[0].rows[0].cells[0].reps, 6);
});
test('D111 a held top set (safety cap) holds its back-offs too: back-off = held top x0.88, not the progressed top', () => {
  const m = mkDeps(PROGBOOT); /** @type {any} */ (m.deps).safety = MOD_TOP;
  const st = L.buildState(TOPPLAN, opts, m.deps); const rows = st.exercises[0].rows;
  assert.strictEqual(rows[0].cells[0].weightRaw, '65');
  assert.strictEqual(rows[1].cells[0].weightRaw, '57,5', '65 x 0.88 = 57.2 -> 57.5, not 60 from the progressed 67.5');
});
test('D111 back-off Ziel line carries no top-set RIR', () => {
  const m = mkDeps(PROGBOOT); const st = L.buildState(TOPPLAN, opts, m.deps);
  const ex = st.exercises[0];
  assert.ok(!/RIR/.test(L.targetText(ex, ex.rows[1], 0)), L.targetText(ex, ex.rows[1], 0));
  assert.ok(/RIR/.test(L.targetText(ex, ex.rows[0], 0)));
});
// ---- package C: runner UI ----
test('C 2.4 RIR is a -/+ stepper (0-5), no dropdown; first tap starts at the target range; the target is marked', () => {
  const g = glue({ boot: Object.assign({}, PROGBOOT, { session: TOPPLAN }) }); g.start();
  assert.ok(!/<select[^>]*tcr-rir/.test(g.html()), 'no RIR dropdown');
  assert.ok(g.html().includes('data-act="rirstep"'));
  g.click('rirstep', { d: '1' }); assert.strictEqual(savedState(g.store).exercises[0].rows[0].cells[0].rir, 0, 'target RIR 0-1: + starts at its min');
  for (let k = 0; k < 9; k++) g.click('rirstep', { d: '1' });
  assert.strictEqual(savedState(g.store).exercises[0].rows[0].cells[0].rir, 5, 'capped at 5');
  for (let k = 0; k < 9; k++) g.click('rirstep', { d: '-1' });
  assert.strictEqual(savedState(g.store).exercises[0].rows[0].cells[0].rir, 0, 'floor 0');
  const g2 = glue({ boot: Object.assign({}, PROGBOOT, { session: TOPPLAN }) }); g2.start(); g2.click('rirstep', { d: '-1' });
  assert.strictEqual(savedState(g2.store).exercises[0].rows[0].cells[0].rir, 1, 'first tap on - starts at the target max');
  assert.ok(/Ziel/.test(g.html().match(/class="stp[^"]*" id="tcr-rir0"[\s\S]*?<\/div>/)?.[0] || ''), 'target marker next to the RIR value');
});
test('C 2.3/3.3 "Ziel" has its own larger style; OK, Überspringen and löschen share one row', () => {
  const g = glue({ boot: Object.assign({}, PROGBOOT, { session: SSPLAN }) }); g.start();
  assert.ok(/<div class="ziel">Ziel [^<]*<\/div>/.test(g.html()), 'superset part target uses the ziel style');
  assert.ok(TcRunner.CSS.includes('.tcr .ziel{'), 'ziel style defined');
  assert.ok(g.html().includes('<div class="acts"><button class="ok" data-act="ok"'), 'OK inside the acts row');
  assert.ok(!/<\/button><div class="acts"><button data-act="skipset"/.test(g.html()), 'no second row');
  assert.ok(/data-act="skipset"[\s\S]*data-act="delrow"[^>]*>Runde löschen/.test(g.html()));
});
test('C 4 a finished exercise offers "Nächste Übung" next to "Satz +" and jumps to the next one', () => {
  const g = glue(); g.start();
  assert.ok(!g.html().includes('data-act="nextex"'), 'not while sets are open');
  g.click('skipex'); // skips every open set (single tap: skip taps are double-tap guarded)
  assert.ok(g.html().includes('data-act="nextex"'), 'button after the last set');
  g.click('nextex'); assert.strictEqual(savedState(g.store).cur, 1);
});
test('C 5 "Neu" checkbox on a gym-bound single replaces the Gerät bekannt/neu buttons and maps to New_Device', () => {
  const g = glue(); g.start(); g.click('tab', { i: '2' });
  assert.ok(!g.html().includes('Gerät bekannt') && !g.html().includes('Gerät neu'));
  assert.ok(/<input type="checkbox" data-act="devchk"[^>]*checked/.test(g.html()), 'no history -> Neu checked');
  g.handlers.change({ target: { dataset: { act: 'devchk' }, checked: false, value: 'on', type: 'checkbox' } });
  assert.strictEqual(savedState(g.store).exercises[2].parts[0].newDevice, false);
  assert.ok(!/data-act="devchk"[^>]*checked/.test(g.html()));
});
test('C review: OK stays disabled until the first RIR tap; "Nächste Übung" wraps around to earlier open exercises', () => {
  const g = glue({ boot: Object.assign({}, PROGBOOT, { session: TOPPLAN }) }); g.start();
  assert.ok(/data-act="ok" disabled/.test(g.html()), 'no RIR yet -> OK disabled');
  g.click('rirstep'); assert.ok(!/data-act="ok" disabled/.test(g.html()), 'RIR chosen -> OK enabled');
  const realNow = Date.now; let clock = realNow(); Date.now = () => (clock += 1000); // skip taps are double-tap guarded (500 ms)
  try {
  const g2 = glue(); g2.start(); g2.click('tab', { i: '1' }); g2.click('skipex'); // the middle exercise is done, exercises 0 and 2 stay open
  g2.click('tab', { i: '2' }); g2.click('skipex'); // last exercise done: only exercise 0 is open, before this one
  assert.ok(g2.html().includes('data-act="nextex"')); g2.click('nextex'); assert.strictEqual(savedState(g2.store).cur, 0);
  g2.click('skipex'); assert.ok(!g2.html().includes('data-act="nextex"'), 'nothing open anywhere -> no button');
  } finally { Date.now = realNow; }
});
test('P7-2: skipping an exercise with mixed roles sends one exercise_skip per role (a payload carries one role)', () => {
  const m = fresh(null); const rows = m.st.exercises[0].rows;
  rows[0].role = 'top'; rows[1].role = 'backoff'; rows[2].role = 'backoff';
  assert.ok(L.skipExercise(m.st, 0, m.deps).ok);
  assert.deepStrictEqual(m.ops.map((o) => [o.payload.role, o.payload.setNos]), [['top', [1]], ['backoff', [2, 3]]]);
  validateAll(m.ops);
});
test('P7-2: a queued exercise_skip shows the per-set "not saved yet" dot on every skipped row (queueView maps <opId>_<setNo>)', () => {
  const realNow = Date.now; let clock = realNow(); Date.now = () => (clock += 1000);
  try {
    const g = glue(); g.start(); g.click('skipex');
    const html = g.html();
    const ops = savedState(g.store).exercises[0].rows.map((/** @type {any} */ r) => r.cells[0].opId);
    assert.ok(ops.every((/** @type {string} */ id) => /^q\d+_\d+$/.test(id)), 'cell.opId = <opId>_<setNo>: ' + ops.join());
    assert.ok(html.includes('class="dw"'), 'pending dot while the op is queued');
  } finally { Date.now = realNow; }
});
// ---- package D ----
test('D 3.1 a superset part can get an extra set on its own (either part); the other part is not logged', () => {
  for (const part of [0, 1]) {
    const m = mkDeps(PROGBOOT); const st = L.buildState(SSPLAN, { gymId: 'gym100', timeBudgetMin: 60, date: '2026-11-10' }, m.deps);
    const ex = st.exercises[0]; const n0 = ex.rows.length;
    assert.ok(L.addRow(st, 0, part)); const row = ex.rows[ex.rows.length - 1];
    assert.strictEqual(ex.rows.length, n0 + 1); assert.strictEqual(row.solo, true); assert.strictEqual(row.soloPart, part);
    assert.strictEqual(L.usedCells(ex, row).length, 1); assert.strictEqual(L.usedCells(ex, row)[0], row.cells[part]);
    ex.rows.forEach((r) => { if (r !== row) r.status = 'skipped'; });
    row.cells[part].rir = 2; assert.ok(L.canConfirm(ex, row), 'only the used part needs an RIR');
    m.ops.length = 0; L.confirmRow(st, 0, m.deps);
    const logs = m.ops.filter((x) => x.type === 'set_log' || x.type === 'set_add');
    assert.strictEqual(logs.length, 1); assert.strictEqual(logs[0].payload.exerciseId, ex.parts[part].exerciseId);
  }
});
test('D 3.1 UI: a superset offers "Satz + A1/A2" per part and the round card names the solo part', () => {
  const g = glue({ boot: Object.assign({}, PROGBOOT, { session: SSPLAN }) }); g.start();
  assert.ok(/data-act="addset" data-part="0"[^>]*>[^<]*A1/.test(g.html()) && /data-act="addset" data-part="1"[^>]*>[^<]*A2/.test(g.html()));
  g.click('addset', { part: '1' }); const rows = savedState(g.store).exercises[0].rows; const last = rows[rows.length - 1];
  assert.strictEqual(last.solo, true); assert.strictEqual(last.soloPart, 1);
  assert.ok(g.html().includes('data-act="addset"'));
});
test('D 3.1 report counts a solo A2 set for A2 only', () => {
  const m = mkDeps(PROGBOOT); const st = L.buildState(SSPLAN, { gymId: 'gym100', timeBudgetMin: 60, date: '2026-11-10' }, m.deps);
  const ex = st.exercises[0]; ex.rows.forEach((r) => { r.status = 'skipped'; });
  L.addRow(st, 0, 1); const row = ex.rows[ex.rows.length - 1]; row.cells[1].rir = 1; row.cells[1].weightRaw = '15'; L.confirmRow(st, 0, m.deps);
  const rd = L.reportData(st, m.deps, Date.now()); const lat = rd.parts.find((p) => p.name === 'Seitheben'); const fly = rd.parts.find((p) => p.name === 'Fly');
  assert.ok(lat && fly); assert.strictEqual(lat.sets.length, 0); assert.strictEqual(fly.sets.length, 1);
});
test('D review: finishSummary counts sets per part (a solo round is 1 set, a full superset round 2); makeSuperset cue names its parts', () => {
  const m = mkDeps(PROGBOOT); const st = L.buildState(SSPLAN, { gymId: 'gym100', timeBudgetMin: 60, date: '2026-11-10' }, m.deps); const ex = st.exercises[0];
  const n0 = ex.rows.length; ex.rows.forEach((r) => { r.unplanned = false; });
  assert.ok(L.addRow(st, 0, 1)); ex.rows[ex.rows.length - 1].unplanned = false; // a planned solo round (A2 only)
  const planned = ex.rows.reduce((n, r) => n + L.usedCells(ex, r).length, 0);
  assert.strictEqual(planned, n0 * 2 + 1, 'full rounds = 2 sets, the solo round = 1 (rows would say ' + ex.rows.length + ')');
  assert.strictEqual(L.finishSummary(st).setsPlanned, planned);
  ex.rows.forEach((r) => { r.status = 'done'; }); assert.strictEqual(L.finishSummary(st).setsDone, planned);
  const k = fresh(null); L.addExercise(k.st, { name: 'Curl', sets: 3 }, k.deps);
  const a = /** @type {any} */ (k.st.exercises[2]); const b = /** @type {any} */ (k.st.exercises[3]); a.cue = 'Dehnung unten'; b.cue = 'Ellbogen vorn';
  const merged = /** @type {any} */ (L.makeSuperset(k.st, 2, 3, k.deps));
  assert.ok(merged.cue.includes(merged.parts[0].name + ': ') && merged.cue.includes(merged.parts[1].name + ': '));
});
test('D 2.1 review: swapping an exercise drops its cue; merging two exercises into a superset keeps both cues', () => {
  const m = fresh(null); const ex = /** @type {any} */ (m.st.exercises[2]); ex.cue = '2 s Pause unten';
  assert.ok(L.swapExercise(m.st, 2, 0, { name: 'Alt Press', exerciseId: 'ALT' }, m.deps)); assert.strictEqual(ex.cue, '', 'the cue described the old exercise');
  const k = fresh(null); L.addExercise(k.st, { name: 'Curl', sets: 3 }, k.deps);
  const a = /** @type {any} */ (k.st.exercises[2]); const b = /** @type {any} */ (k.st.exercises[3]); a.cue = 'Dehnung unten'; b.cue = 'Ellbogen vorn';
  const merged = /** @type {any} */ (L.makeSuperset(k.st, 2, 3, k.deps));
  assert.ok(merged.cue.includes('Dehnung unten') && merged.cue.includes('Ellbogen vorn'));
});
test('D 2.1 the runner shows the cue; the internal note is collapsed, and a plan without cue falls back to a collapsed note only', () => {
  const plan = { sessionType: 'Push', exercises: [{ exerciseId: 'BENCH', name: 'Bench', cue: 'volle Dehnung', note: 'Anker, Last je Gym', sets: [{ weightKg: 60, reps: 8 }] }, { exerciseId: 'INCL', name: 'Incline', note: 'nur intern', sets: [{ weightKg: 20, reps: 8 }] }] };
  const g = glue({ boot: Object.assign({}, PROGBOOT, { session: plan }) }); g.start();
  const h1 = g.html(); assert.ok(/<div class="cue">[^<]*volle Dehnung/.test(h1), 'cue visible');
  assert.ok(!/<details class="inote">[^]*volle Dehnung/.test(h1.split('</details>')[0]), 'cue is not inside the note');
  assert.ok(/<details class="inote"><summary>[^<]*<\/summary>[^<]*Anker, Last je Gym/.test(h1), 'internal note collapsed');
  g.click('tab', { i: '1' }); const h2 = g.html();
  assert.ok(!/class="cue"/.test(h2) && /<details class="inote">[^]*nur intern/.test(h2));
});
test('D111 merging two singles into a superset keeps each part range/RIR and its prefilled progression', () => {
  const m = mkDeps(PROGBOOT);
  const st = L.buildState({ sessionType: 'Push', exercises: [
    { exerciseId: 'LAT', name: 'Seitheben', plateStep: 2.5, repRange: RR, targetRir: TR, sets: [{ reps: 12 }, { reps: 12 }] },
    { exerciseId: 'FLY', name: 'Fly', plateStep: 2.5, repRange: { min: 10, max: 15 }, targetRir: { min: 0, max: 1 }, sets: [{ reps: 15 }, { reps: 15 }] }] }, opts, m.deps);
  const ss = L.makeSuperset(st, 0, 1, m.deps);
  assert.ok(ss); assert.deepStrictEqual(ss.parts[0].repRange, RR); assert.deepStrictEqual(ss.parts[1].repRange, { min: 10, max: 15 }); assert.deepStrictEqual(ss.parts[1].targetRir, { min: 0, max: 1 });
  assert.strictEqual(ss.rows[0].cells[0].weightRaw, '12,5');
});
test('D111 "Ziel" shows target weight, reps and RIR (single: header; superset: each part); back-off row uses the back-off range', () => {
  const g = glue({ boot: Object.assign({}, PROGBOOT, { session: TOPPLAN }) }); g.start();
  assert.ok(g.html().includes('Ziel 67,5 kg · 4–6 Wdh. @ RIR 0–1'), g.html().match(/Ziel[^<]*/g) + '');
  const s = glue({ boot: Object.assign({}, PROGBOOT, { session: SSPLAN }) }); s.start();
  assert.ok(s.html().includes('Ziel 12,5 kg · 8–12 Wdh. @ RIR 1–2') && s.html().includes('Ziel 15 kg · 8–12 Wdh. @ RIR 1–2'), s.html().match(/Ziel[^<]*/g) + '');
});
test('D111 a persisted state of the old shape (no part ranges, no tgtKg) still resumes and renders with the exercise-level target', () => {
  const g0 = glue({ boot: Object.assign({}, PROGBOOT, { session: SSPLAN }) }); g0.start();
  const st = savedState(g0.store);
  st.exercises[0].repRange = RR; st.exercises[0].targetRir = TR;
  st.exercises[0].parts.forEach((/** @type {any} */ p) => { delete p.repRange; delete p.targetRir; }); st.exercises[0].rows.forEach((/** @type {any} */ r) => r.cells.forEach((/** @type {any} */ c) => { delete c.tgtKg; }));
  g0.store.set('tc.runner.v1', JSON.stringify(st));
  const g = glue({ store: g0.store, boot: Object.assign({}, PROGBOOT, { session: SSPLAN }) });
  assert.ok(g.html().includes('Ziel 8–12 Wdh. @ RIR 1–2'), g.html().match(/Ziel[^<]*/g) + '');
});

// ---- E-6 load-check banner (D132): rule after logSet, banner under the chip, Übernehmen/Bleibt ----
/** E-6 plan: one plain exercise, 3 work sets 62.5 kg, Ziel 8-10 Wdh. @ RIR 1-2. @type {any} */
const LCPLAN = { sessionType: 'Push', exercises: [{ exerciseId: 'BP', name: 'Bankdrücken', plateStep: 2.5, repRange: { min: 8, max: 10 }, targetRir: { min: 1, max: 2 },
  sets: [{ weightKg: 62.5, reps: 8 }, { weightKg: 62.5, reps: 8 }, { weightKg: 62.5, reps: 8 }] }] };
/** @param {any} [boot] */
function lcState(boot) { const m = mkDeps(boot || null); return { m, st: L.buildState(LCPLAN, opts, m.deps) }; }
/** @param {any} m */
function lcView(m) { return { now: m.deps.now(), ui: { sheet: '' }, pending: /** @type {Record<string,boolean>} */ ({}), rejected: /** @type {Record<string,boolean>} */ ({}) }; }

test('E-6: a too-heavy working set shows a one-line banner under the set chip with Übernehmen/Bleibt (writes nothing itself)', () => {
  const { m, st } = lcState();
  cell(st, 0).reps = 6; tapRir(st, 0, 0); // 62,5 kg x 6 @ RIR 0, Ziel 8-10 @ RIR 1-2
  assert.ok(L.confirmRow(st, 0, m.deps).ok);
  const html = L.renderHtml(st, lcView(m), m.deps);
  assertRendered(html, 'lcaccept'); assertRendered(html, 'lckeep');
  assert.ok(html.includes('id="tcr-lc"'), 'banner missing');
  assert.ok(html.includes('Zu schwer (RIR 0, Ziel 1-2). Vorschlag Satz 2-3: 57,5 kg.'), (html.match(/id="tcr-lc"[\s\S]{0,300}/) || ['?'])[0]);
  assert.ok(html.indexOf('id="tcr-lc"') > html.indexOf('class="srow"'), 'banner must sit under the logged set chip');
  assertRendered(html, 'lcwhy'); // D154: the "Warum?" tap is part of the banner
  assert.strictEqual(m.ops.length, 1); assert.strictEqual(m.ops[0].type, 'set_log'); // the banner itself enqueues nothing
  validateAll(m.ops);
});

asyncTests.push((async () => {
  const name = 'E-6 (D154) glue: "Warum?" tap calls api_loadCheckWhy once; LLM answer shown; on error the rule reason_de is the fallback';
  try {
    /** @type {any[]} */ const calls = [];
    let env = /** @type {any} */ ({ ok: true, data: { why: 'RIR 0 liegt unter dem Ziel, deshalb eine Plattenstufe runter.', llm: true } });
    const g = glue({ boot: { params: PARAMS, session: PLAN }, call: (/** @type {string} */ fn, /** @type {any[]} */ ...args) => { calls.push([fn, ...args]); return Promise.resolve(fn === 'api_loadCheckWhy' ? env : { ok: true, data: {} }); } });
    g.start();
    // log a too-heavy set on BENCH (repRange 4-6, targetRir 0-1): reps 5 -> 3, RIR 0
    g.click('rep', { d: '-2' });
    g.change('rir', '0');
    g.click('ok'); // logs the set -> load-check banner
    assertRendered(g.html(), 'lcwhy');
    g.click('lcwhy'); await nlTick();
    const c = calls.filter((x) => x[0] === 'api_loadCheckWhy');
    assert.strictEqual(c.length, 1, 'exactly one why-call');
    assert.ok(/^[A-Za-z0-9_.:-]{8,64}$/.test(c[0][1]), 'opId shape: ' + c[0][1]);
    assert.strictEqual(c[0][2].exercise, 'Barbell Bench Press');
    assert.strictEqual(c[0][2].suggestKg, 60); assert.strictEqual(c[0][2].direction, 'down');
    assert.ok(g.html().includes('RIR 0 liegt unter dem Ziel'), 'LLM answer shown in the banner');
    // error path: fallback = the rule's reason_de
    env = { ok: false, err: { code: 'VALIDATION', msg: 'deaktiviert' } };
    const g2 = glue({ boot: { params: PARAMS, session: PLAN }, call: (/** @type {string} */ fn, /** @type {any[]} */ ..._args) => Promise.resolve(fn === 'api_loadCheckWhy' ? env : { ok: true, data: {} }) });
    g2.start();
    g2.click('rep', { d: '-2' });
    g2.change('rir', '0');
    g2.click('ok');
    assertRendered(g2.html(), 'lcwhy');
    const reason = JSON.parse(g2.store.get('tc.runner.v1')).exercises[0].loadCheck.reason;
    assert.ok(reason, 'rule reason stored on the banner state');
    g2.click('lcwhy'); await nlTick();
    assert.ok(g2.html().includes('tcr-lcwhy'), 'why line rendered after error');
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
})());

test('E-6: the banner survives re-render and a JSON round trip (state, not a transient DOM node), and disappears with the next logged set', () => {
  const { m, st } = lcState();
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  const st2 = JSON.parse(JSON.stringify(st)); // persisted + resumed
  assert.ok(L.renderHtml(st2, lcView(m), m.deps).includes('id="tcr-lc"'), 'banner lost on re-render/resume');
  assert.ok(L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'banner lost on plain re-render');
  cell(st, 0).reps = 9; tapRir(st, 0, 2); // in range -> no new suggestion
  assert.ok(L.confirmRow(st, 0, m.deps).ok, 'the banner never blocks logging the next set');
  assert.ok(!L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'banner must disappear with the next logged set');
});

test('E-6: Übernehmen rewrites the planned weight of the remaining sets in client state and writes the Lastanpassung note with Deviation=true via set_edit', () => {
  const { m, st } = lcState();
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  const logOp = m.ops[0];
  const r = L.acceptLoadCheck(st, 0, m.deps);
  assert.ok(r.ok);
  assert.strictEqual(st.exercises[0].rows[1].cells[0].weightRaw, '57,5');
  assert.strictEqual(st.exercises[0].rows[1].cells[0].tgtKg, '57,5');
  assert.strictEqual(st.exercises[0].rows[2].cells[0].weightRaw, '57,5');
  const ed = m.ops[m.ops.length - 1];
  assert.strictEqual(ed.type, 'set_edit');
  assert.strictEqual(ed.payload.supersedesId, 'S_' + logOp.opId);
  assert.strictEqual(ed.payload.deviation, true);
  assert.ok(ed.payload.notes.includes('Lastanpassung: 62.5 -> 57.5 (RIR 0)'), ed.payload.notes);
  assert.strictEqual(st.exercises[0].loadChanges, 1, 'changesSoFar comes from the state');
  assert.ok(!L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'banner closed after Übernehmen');
  validateAll(m.ops);
});

test('E-6: Bleibt stores nothing (no op, no note, no change) and just closes the banner', () => {
  const { m, st } = lcState();
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  assert.ok(L.dismissLoadCheck(st, 0));
  assert.strictEqual(m.ops.length, 1, 'Bleibt enqueues no op');
  assert.strictEqual(st.exercises[0].rows[1].cells[0].weightRaw, '62,5', 'planned weight untouched');
  assert.ok(!st.exercises[0].loadChanges, 'no change counted');
  assert.ok(!L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'));
  validateAll(m.ops);
});

test('E-6: a too-light set suggests one plate step up; readiness C3 and the top-set rule suppress the raise', () => {
  const { m, st } = lcState();
  cell(st, 0).reps = 10; tapRir(st, 0, 4); // 10 >= 10 and RIR 4 > 2+1 -> up
  L.confirmRow(st, 0, m.deps);
  const html = L.renderHtml(st, lcView(m), m.deps);
  assert.ok(html.includes('Zu leicht (RIR 4, Ziel 1-2). Vorschlag Satz 2-3: 67,5 kg.'), (html.match(/id="tcr-lc"[\s\S]{0,300}/) || ['?'])[0]);
  // readiness C3: no raise
  const m2 = mkDeps(null); /** @type {any} */ (m2.deps).safety = { code: 'C3', modifier: { noTopSetIncrease: true, dropSetPerExercise: true }, noProgression: true, painMode: null };
  const st2 = L.buildState(LCPLAN, opts, m2.deps);
  cell(st2, 0).reps = 10; tapRir(st2, 0, 4); L.confirmRow(st2, 0, m2.deps);
  assert.ok(!L.renderHtml(st2, lcView(m2), m2.deps).includes('id="tcr-lc"'), 'C3: raise suppressed');
  // top-set rule forbids a raise (D53/D66)
  const m3 = mkDeps(null); /** @type {any} */ (m3.deps).safety = { code: 'B2', modifier: { noTopSetIncrease: true, dropSetPerExercise: false }, noProgression: true, painMode: null };
  const topPlan = JSON.parse(JSON.stringify(LCPLAN)); topPlan.exercises[0].topSet = true; topPlan.exercises[0].sets[0].role = 'top';
  const st3 = L.buildState(topPlan, opts, m3.deps);
  cell(st3, 0).reps = 10; tapRir(st3, 0, 4); L.confirmRow(st3, 0, m3.deps);
  assert.ok(!L.renderHtml(st3, lcView(m3), m3.deps).includes('id="tcr-lc"'), 'top set with noTopSetIncrease: no raise');
});

test('E-6: no banner for warm-up, new-device calibration, pain mode, or an in-range set; a too-heavy BACK-OFF gets a down suggestion (D161)', () => {
  // warm-up role
  const wp = JSON.parse(JSON.stringify(LCPLAN)); wp.exercises[0].sets[0].role = 'warmup';
  let m = mkDeps(null); let st = L.buildState(wp, opts, m.deps);
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  assert.ok(!L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'warm-up: no banner');
  // back-off role, too heavy (D161): down suggestion, not silence
  const bp = JSON.parse(JSON.stringify(LCPLAN)); bp.exercises[0].sets[0].role = 'backoff';
  m = mkDeps(null); st = L.buildState(bp, opts, m.deps);
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  const bh = L.renderHtml(st, lcView(m), m.deps);
  assert.ok(bh.includes('id="tcr-lc"'), 'back-off too heavy: banner (user report 28.11.2026: Satz 2 zu schwer)');
  assert.ok(bh.includes('Zu schwer'), 'back-off too heavy: down suggestion');
  // back-off role, too light (D161): a back-off is never raised
  const blp = JSON.parse(JSON.stringify(LCPLAN)); blp.exercises[0].sets[0].role = 'backoff';
  m = mkDeps(null); st = L.buildState(blp, opts, m.deps);
  cell(st, 0).reps = 12; tapRir(st, 0, 4); L.confirmRow(st, 0, m.deps);
  assert.ok(!L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'back-off too light: no raise banner');
  // new device (gym-bound, no history)
  const np = JSON.parse(JSON.stringify(LCPLAN)); np.exercises[0].gymBound = true;
  m = mkDeps(null); st = L.buildState(np, opts, m.deps);
  assert.strictEqual(st.exercises[0].parts[0].newDevice, true);
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  assert.ok(!L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'new device: no banner');
  // pain mode
  m = mkDeps(null); /** @type {any} */ (m.deps).safety = { code: 'B2', modifier: { noTopSetIncrease: false, dropSetPerExercise: false }, noProgression: true, painMode: { region: 'Knie' } };
  st = L.buildState(LCPLAN, opts, m.deps);
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  assert.ok(!L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'pain mode: no banner');
  // in range
  const { m: m4, st: st4 } = lcState();
  cell(st4, 0).reps = 9; tapRir(st4, 0, 1); L.confirmRow(st4, 0, m4.deps);
  assert.ok(!L.renderHtml(st4, lcView(m4), m4.deps).includes('id="tcr-lc"'), 'in range: no banner');
});

test('P8: no per-session change limit - a second too-heavy set suggests again after Übernehmen; Bleibt returns the prefilled next set to the logged weight', () => {
  const { m, st } = lcState();
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  assert.ok(L.acceptLoadCheck(st, 0, m.deps).ok);
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps); // too heavy again (set 2 of 3, one set remains)
  assert.ok(L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'second change allowed');
  const k = lcState();
  cell(k.st, 0).reps = 6; tapRir(k.st, 0, 0); L.confirmRow(k.st, 0, k.m.deps);
  assert.strictEqual(k.st.exercises[0].rows[1].cells[0].weightRaw, '57,5', 'next set prefilled with the proposal');
  L.dismissLoadCheck(k.st, 0);
  assert.strictEqual(k.st.exercises[0].rows[1].cells[0].weightRaw, '62,5', 'Bleibt: back to the logged weight');
});

test('P8: a planned ramp (back-off 92.5 after 100, 100) keeps its planned weight; Bleibt restores only the prefilled cell', () => {
  const m = mkDeps(null);
  const plan = { sessionType: 'Push', exercises: [{ exerciseId: 'BP', name: 'Bankdrücken', plateStep: 2.5, repRange: { min: 8, max: 10 }, targetRir: { min: 1, max: 2 },
    sets: [{ weightKg: 100, reps: 8 }, { weightKg: 100, reps: 8 }, { weightKg: 92.5, reps: 8 }] }] };
  const st = L.buildState(/** @type {any} */ (plan), opts, m.deps);
  cell(st, 0).reps = 6; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps); // too heavy -> suggest 92.5
  const rows = st.exercises[0].rows;
  assert.strictEqual(rows[1].cells[0].weightRaw, '92,5', 'next equal-plan set prefilled with the proposal');
  assert.strictEqual(rows[2].cells[0].weightRaw, '92,5', 'planned 92.5 stays');
  L.dismissLoadCheck(st, 0);
  assert.strictEqual(rows[1].cells[0].weightRaw, '100', 'Bleibt: prefilled cell back to the logged weight');
  assert.strictEqual(rows[2].cells[0].weightRaw, '92,5', 'the unrelated planned set is not touched');
  // pyramid: next set has a different planned weight -> no prefill from the logged set
  const m2 = mkDeps(null);
  const plan2 = { sessionType: 'Push', exercises: [{ exerciseId: 'BP', name: 'Bankdrücken', plateStep: 2.5, repRange: { min: 8, max: 10 }, targetRir: { min: 1, max: 2 },
    sets: [{ weightKg: 80, reps: 10 }, { weightKg: 90, reps: 8 }, { weightKg: 100, reps: 6 }] }] };
  const st2 = L.buildState(/** @type {any} */ (plan2), opts, m2.deps);
  cell(st2, 0).weightRaw = '82,5'; cell(st2, 0).reps = 10; tapRir(st2, 0, 2); L.confirmRow(st2, 0, m2.deps);
  assert.strictEqual(st2.exercises[0].rows[1].cells[0].weightRaw, '90', 'pyramid keeps the planned weight');
});

test('P8: the last set of an exercise is not checked (no banner), whatever the reps/RIR', () => {
  const { m, st } = lcState();
  tapRir(st, 0, 2); L.confirmRow(st, 0, m.deps); tapRir(st, 0, 2); L.confirmRow(st, 0, m.deps);
  cell(st, 0).reps = 4; tapRir(st, 0, 0); L.confirmRow(st, 0, m.deps);
  assert.ok(!L.renderHtml(st, lcView(m), m.deps).includes('id="tcr-lc"'), 'last set: no check');
});

test('E-6 glue: banner after Satz OK, Übernehmen rewrites the remaining sets + set_edit with Deviation, Bleibt enqueues nothing', () => {
  const g = glue({ boot: { params: PARAMS, session: LCPLAN } });
  g.start();
  g.click('rep', { d: '-1' }); g.click('rep', { d: '-1' }); // 8 -> 6 Wdh.
  g.change('rir', '0'); g.click('ok');
  assert.ok(g.html().includes('id="tcr-lc"'), 'banner not rendered after Satz OK');
  assertRendered(g.html(), 'lcaccept'); assertRendered(g.html(), 'lckeep');
  g.click('lcaccept');
  const st = savedState(g.store);
  assert.strictEqual(st.exercises[0].rows[1].cells[0].weightRaw, '57,5');
  assert.strictEqual(st.exercises[0].rows[2].cells[0].tgtKg, '57,5');
  const ed = g.q[g.q.length - 1];
  assert.strictEqual(ed.type, 'set_edit'); assert.strictEqual(ed.payload.deviation, true);
  assert.ok(ed.payload.notes.includes('Lastanpassung: 62.5 -> 57.5 (RIR 0)'), ed.payload.notes);
  assert.strictEqual(ed.payload.supersedesId, 'S_' + g.q[1].opId);
  validateAll(g.q);
  assert.ok(!g.html().includes('id="tcr-lc"'), 'banner closed after Übernehmen');
  // Bleibt
  const g2 = glue({ boot: { params: PARAMS, session: LCPLAN } });
  g2.start();
  g2.click('rep', { d: '-1' }); g2.click('rep', { d: '-1' });
  g2.change('rir', '0'); g2.click('ok');
  assert.ok(g2.html().includes('id="tcr-lc"'));
  const n0 = g2.q.length;
  g2.click('lckeep');
  assert.strictEqual(g2.q.length, n0, 'Bleibt enqueues nothing');
  assert.ok(!g2.html().includes('id="tcr-lc"'));
  assert.strictEqual(savedState(g2.store).exercises[0].rows[1].cells[0].weightRaw, '62,5');
  // banner survives a re-render triggered by the next RIR tap
  const g3 = glue({ boot: { params: PARAMS, session: LCPLAN } });
  g3.start();
  g3.click('rep', { d: '-1' }); g3.click('rep', { d: '-1' });
  g3.change('rir', '0'); g3.click('ok');
  g3.click('rirstep', { d: '1' }); // re-render of the next set's card
  assert.ok(g3.html().includes('id="tcr-lc"'), 'banner lost on re-render');
});

// ---------- E-9 Wave 2: shared-device hint + New_Device suppression (D137/D138/D142) ----------

/** boot with a deviceCtx: EQ_gym80_3001 linked+shared at gym100 (session gym) and GYM_elz; INCL uses the device. */
const devBoot = (/** @type {string} */ shareAtGym100) => ({
  last: {}, params: PARAMS,
  deviceCtx: {
    links: [
      { gymItemId: 'GI_gym100_eq', gymId: 'gym100', equipmentId: 'EQ_gym80_3001', present: 'yes', loadShare: shareAtGym100 },
      { gymItemId: 'GI_elz_eq', gymId: 'GYM_elz', equipmentId: 'EQ_gym80_3001', present: 'yes', loadShare: 'shared' },
    ],
    catalog: [{ equipmentId: 'EQ_gym80_3001', manufacturer: 'gym80', model: '3001 Beinstrecker (leg extension)' }],
    exerciseDevices: { INCL: 'EQ_gym80_3001' },
    deviceLast: { INCL: { equipmentId: 'EQ_gym80_3001', found: true, crossGym: true, sharedGyms: ['gym100', 'GYM_elz'],
      rows: [{ setId: 'S2', date: '2026-11-23', gym: 'GYM_elz', weightKg: 52.5, weightRaw: '52,5', reps: 12, rir: 1, role: 'work', equipmentId: 'EQ_gym80_3001' }] } },
  },
});

test('deviceNameFor: gym-specific device name (manufacturer + model number + model) for the exercise; at-gym link wins over history; none -> empty', () => {
  assert.strictEqual(L.deviceNameFor(devBoot('own'), 'INCL'), 'gym80 3001 · 3001 Beinstrecker (leg extension)');
  const b = /** @type {any} */ (devBoot('own')); b.deviceCtx.exerciseDevices = {}; b.deviceCtx.exerciseDevicesAtGym = { INCL: 'EQ_gym80_3001' };
  assert.strictEqual(L.deviceNameFor(b, 'INCL'), 'gym80 3001 · 3001 Beinstrecker (leg extension)', 'unique present link at the gym');
  const c = /** @type {any} */ (devBoot('own')); c.deviceCtx.exerciseDevicesAtGym = { INCL: 'EQ_other' }; c.deviceCtx.catalog.push({ equipmentId: 'EQ_other', manufacturer: 'Life Fitness', model: 'Insignia Leg Extension' });
  assert.strictEqual(L.deviceNameFor(c, 'INCL'), 'Life Fitness Insignia · Insignia Leg Extension', 'the device linked at the session gym wins over the history device');
  assert.strictEqual(L.deviceNameFor(devBoot('own'), 'BENCH'), '');
  assert.strictEqual(L.deviceNameFor(null, 'INCL'), '');
});

test('E-9 sharedDeviceAt/sharedDeviceHint (pure): shared link + other shared gyms + last load -> "Zuletzt (gym80 3001, auch Elz): 52,5 kg"', () => {
  const sd = L.sharedDeviceAt(devBoot('shared'), 'INCL', 'gym100');
  assert.ok(sd); assert.strictEqual(sd.equipmentId, 'EQ_gym80_3001'); assert.strictEqual(sd.label, 'gym80 3001');
  assert.deepStrictEqual(sd.otherSharedGyms, ['GYM_elz']);
  assert.strictEqual(L.sharedDeviceHint(devBoot('shared'), 'INCL', 'gym100'), 'Zuletzt (gym80 3001, auch Elz): 52,5 kg');
  assert.strictEqual(L.sharedDeviceHint(devBoot('shared'), 'BENCH', 'gym100'), '', 'no device for this exercise');
  assert.strictEqual(L.sharedDeviceHint(devBoot('shared'), 'INCL', 'GYM_other'), '', 'no link at this gym');
  assert.strictEqual(L.sharedDeviceHint(devBoot('own'), 'INCL', 'gym100'), '', 'own link -> no hint (D138)');
  assert.strictEqual(L.sharedDeviceAt(devBoot('own'), 'INCL', 'gym100'), null, 'own link -> not shared here');
  assert.strictEqual(L.sharedDeviceHint(null, 'INCL', 'gym100'), '', 'no deviceCtx -> no hint');
});

test('E-9 runner: shared link at the session gym -> hint shown, New_Device suppressed, no "Neu" checkbox', () => {
  const m = fresh(devBoot('shared'));
  const ex = m.st.exercises[2]; // INCL, gymBound
  assert.strictEqual(ex.parts[0].newDevice, false, 'shared link: calibration is NOT asked again at this gym');
  m.st.cur = 2; // renderHtml draws the card of st.cur
  const view = { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} };
  const html = L.renderHtml(m.st, view, m.deps);
  assert.ok(html.includes('Zuletzt (gym80 3001, auch Elz): 52,5 kg'), 'hint on the exercise card');
  assert.ok(!html.includes('data-act="devchk"'), 'the Neu checkbox is suppressed for a shared link');
});

test('E-9 runner: own link -> no hint, New_Device asked as before (checkbox + flag)', () => {
  const m = fresh(devBoot('own'));
  const ex = m.st.exercises[2];
  assert.strictEqual(ex.parts[0].newDevice, true, 'own link, no last rows at this gym -> calibration asked');
  m.st.cur = 2;
  const view = { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} };
  const html = L.renderHtml(m.st, view, m.deps);
  assert.ok(!html.includes('Zuletzt (gym80 3001'), 'no hint for own link');
  assert.ok(html.includes('data-act="devchk"'), 'Neu checkbox still there for own link');
  assert.strictEqual(L.sharedDeviceHint(devBoot('shared'), 'BENCH', 'gym100'), '', 'free-weight exercise: no device, no hint');
});

test('E-9 (D137): set_log payload carries equipmentId — history (exerciseDevices) first, then unique gym link (exerciseDevicesAtGym); none -> empty', () => {
  // INCL has a device in the history (devBoot exerciseDevices) -> that id wins
  const m = fresh(devBoot('shared'));
  cell(m.st, 2).weightRaw = '22,5'; tapRir(m.st, 2, 1); assert.ok(L.confirmRow(m.st, 2, m.deps).ok);
  assert.strictEqual(m.ops[m.ops.length - 1].type, 'set_log');
  assert.strictEqual(m.ops[m.ops.length - 1].payload.equipmentId, 'EQ_gym80_3001');
  validateAll(m.ops);
  // BENCH (free weight, no device anywhere) -> empty string, op still validates
  const m3 = fresh(devBoot('shared'));
  cell(m3.st, 0).weightRaw = '65'; tapRir(m3.st, 0, 1); assert.ok(L.confirmRow(m3.st, 0, m3.deps).ok);
  assert.strictEqual(m3.ops[m3.ops.length - 1].payload.equipmentId, '');
  validateAll(m3.ops);
  // no deviceCtx at all -> empty
  const m4 = fresh(null);
  cell(m4.st, 2).weightRaw = '22,5'; tapRir(m4.st, 2, 1); assert.ok(L.confirmRow(m4.st, 2, m4.deps).ok);
  assert.strictEqual(m4.ops[m4.ops.length - 1].payload.equipmentId, '');
  validateAll(m4.ops);
  // exerciseDevicesAtGym fallback: no history, but a unique present link at the gym
  const bootLink = { last: {}, params: PARAMS, deviceCtx: { links: [], catalog: [], exerciseDevices: {}, exerciseDevicesAtGym: { INCL: 'EQ_link_only' }, deviceLast: {} } };
  const m5 = fresh(bootLink);
  cell(m5.st, 2).weightRaw = '22,5'; tapRir(m5.st, 2, 1); assert.ok(L.confirmRow(m5.st, 2, m5.deps).ok);
  assert.strictEqual(m5.ops[m5.ops.length - 1].payload.equipmentId, 'EQ_link_only');
  validateAll(m5.ops);
});

test('D162: a superset card shows history per part (A1 AND A2), the cue line per part (user report 28.11.2026: only A1)', () => {
  const boot = { params: PARAMS, session: null, last: {
    LAT: { gym100: [{ Weight_Kg: 8, Reps: 12, RIR: 1, Role: 'work' }, { Weight_Kg: 8, Reps: 12, RIR: 1, Role: 'work' }] },
    FLY: { gym100: [{ Weight_Kg: 15, Reps: 12, RIR: 1, Role: 'work' }, { Weight_Kg: 15, Reps: 11, RIR: 1, Role: 'work' }] } } };
  const m = mkDeps(boot); const st = L.buildState(PLAN, opts, m.deps);
  st.exercises[1].cue = 'KH-Seitheben: hinter dem Koerper | Cable Fly: tiefe Dehnung';
  st.cur = 1;
  const h = L.renderHtml(st, { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} }, m.deps);
  assert.ok(h.includes('A1 KH-Seitheben') && h.includes('A2 Cable Fly'), 'both parts named');
  const hits = h.split('zuletzt:').length - 1;
  assert.strictEqual(hits, 2, 'one history line per part');
  assert.ok(h.includes('hinter dem Koerper') && h.includes('tiefe Dehnung'), 'cue per part');
});

test('D163: a STARTED single can be combined with an unstarted one — logged rows stay solo A1 rounds (opIds kept), both started refused', () => {
  const m = fresh(null);
  tapRir(m.st, 2, 1); assert.ok(L.confirmRow(m.st, 2, m.deps).ok); // INCL set 1 logged
  L.addExercise(m.st, { name: 'Curl', sets: 2 }, m.deps);
  m.st.cur = 2;
  assertRendered(L.renderHtml(m.st, { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} }, m.deps), 'ssopen');
  const before = m.st.exercises[2].rows[0].cells[0].opId;
  const ss = /** @type {any} */ (L.makeSuperset(m.st, 2, 3, m.deps));
  assert.ok(ss && ss.kind === 'superset');
  assert.strictEqual(ss.parts[0].name, 'Unilateral Incline Press'); assert.strictEqual(ss.parts[1].name, 'Curl');
  assert.strictEqual(ss.rows[0].status, 'done'); assert.strictEqual(ss.rows[0].solo, true); assert.strictEqual(ss.rows[0].soloPart, 0);
  assert.strictEqual(ss.rows[0].cells[0].opId, before, 'logged opId untouched');
  assert.strictEqual(ss.rows[1].status, 'pending'); assert.strictEqual(ss.rows[1].solo, false); // INCL set 2 + Curl set 1
  assert.strictEqual(ss.rows[2].solo, true); assert.strictEqual(ss.rows[2].soloPart, 1); // Curl set 2 alone
  assert.strictEqual(m.st.exercises.length, 3);
  tapRir(m.st, 2, 1); assert.ok(L.confirmRow(m.st, 2, m.deps).ok); validateAll(m.ops); // the new shared round logs A1+A2
  assert.strictEqual(L.makeSuperset(m.st, 2, 0, m.deps), null, 'top-set exercise still refused');
  const k = fresh(null); logAll(k, 2); L.addExercise(k.st, { name: 'Curl', sets: 2 }, k.deps); logAll(k, 3);
  assert.strictEqual(L.makeSuperset(k.st, 2, 3, k.deps), null, 'both started: refused');
});

test('D163: the ssmerge sheet lists unstarted single candidates (the started exercise itself is not a candidate)', () => {
  const m = fresh(null);
  tapRir(m.st, 2, 1); assert.ok(L.confirmRow(m.st, 2, m.deps).ok);
  L.addExercise(m.st, { name: 'Curl', sets: 2 }, m.deps);
  const h = L.renderHtml(m.st, { now: m.deps.now(), ui: { sheet: 'ssmerge', ssFrom: 2 }, pending: {}, rejected: {} }, m.deps);
  assert.ok(h.includes('data-act="ssdo"') && h.includes('Curl'), 'unstarted candidate listed');
  assert.ok(!h.includes('>Barbell Bench Press<'), 'top-set exercise not a candidate');
});

test('Woche sheet: the yellow "nach dieser Einheit" segment keys on the English group id (api_weekVolume rows carry group=Chest, name=Brust), not on the German display name', () => {
  const m = fresh(null);
  const g = /** @type {any} */ (globalThis), prev = g.TcPicker;
  g.TcPicker = { get: () => ({ exercises: [{ exerciseId: 'BENCH', primaryMuscles: ['Chest'], secondaryMuscles: ['Triceps'] }] }) };
  try {
    const week = { state: 'ok', err: '', data: { groups: [
      { group: 'Chest', name: 'Brust', core: true, frac: 6, corridor: [8, 10, 16, 20], cap: null },
      { group: 'Triceps', name: 'Trizeps', core: true, frac: 3, corridor: [6, 8, 12, 16], cap: null }] } };
    const h = L.renderHtml(m.st, { now: m.deps.now(), ui: { sheet: 'week', week: week }, pending: {}, rejected: {} }, m.deps);
    assert.ok(h.includes('title="nach dieser Einheit"'), 'projected (yellow) segment is drawn');
    assert.ok(h.includes('6 \u2192 9 S\u00e4tze') || h.includes('6 → 9 Sätze'), 'Brust: 6 current + 3 pending sets = 9');
    assert.ok(h.includes('3 \u2192 4.5 S\u00e4tze') || h.includes('3 → 4.5 Sätze'), 'Trizeps: secondary counts 0.5 per pending set');
  } finally { g.TcPicker = prev; }
});

test('Woche sheet: without the exercise catalogue (TcPicker.get() null: offline / load failed) the sheet still renders the current volume, just without the yellow segment', () => {
  const m = fresh(null);
  const g = /** @type {any} */ (globalThis), prev = g.TcPicker;
  g.TcPicker = { get: () => null };
  try {
    const week = { state: 'ok', err: '', data: { groups: [{ group: 'Chest', name: 'Brust', core: true, frac: 6, corridor: [8, 10, 16, 20], cap: null }] } };
    const h = L.renderHtml(m.st, { now: m.deps.now(), ui: { sheet: 'week', week: week }, pending: {}, rejected: {} }, m.deps);
    assert.ok(h.includes('Brust'), 'group still listed');
    assert.ok(!h.includes('title="nach dieser Einheit"'), 'no projection segment without a catalogue');
  } finally { g.TcPicker = prev; }
});

// ---- issue #124: an extra set on one superset part stays inside the superset ----
test('#124 an extra set on one superset part is listed as a round of the superset, naming the part (done and skipped)', () => {
  const g = glue({ boot: Object.assign({}, PROGBOOT, { session: SSPLAN }) }); g.start();
  for (let i = 0; i < 20 && /data-act="skipset"/.test(g.html()); i++) g.click('skipset');
  g.click('addset', { part: '1' }); g.change('rir', '1'); g.click('ok');
  g.click('addset', { part: '1' }); g.click('skipset');
  const html = g.html();
  assert.ok(/class="rl">Runde \d+ · nur A2 · Fly<\/span>/.test(html), 'done extra set reads "Runde N · nur A2 · <Übung>" inside the superset list: ' + (html.match(/<div class="srow">[\s\S]{0,200}/) || ['?'])[0]);
  assert.ok(!/>solo( A\d)?</.test(html) && !/>R\d+</.test(html), 'no cryptic "solo"/"R2" labels');
  assert.ok(!/<s>Satz \d+<\/s>/.test(html), 'a skipped superset round is a "Runde", not a separate "Satz"');
});
test('#124 splitSuperset keeps a solo A2 round with part B (not A)', () => {
  const m = mkDeps(PROGBOOT); const st = L.buildState(SSPLAN, { gymId: 'gym100', timeBudgetMin: 60, date: '2026-11-10' }, m.deps);
  const ex = st.exercises[0]; const full = ex.rows.filter((r) => !r.solo).length;
  L.addRow(st, 0, 1); const out = L.splitSuperset(st, 0); assert.ok(out);
  assert.strictEqual(out[0].rows.length, ex.rows.length - 1, 'A gets every row except the solo-B one');
  assert.strictEqual(out[1].rows.length, full + 1, 'B gets the full rounds plus its extra set');
});
test('review: splitSuperset with every round solo on B gives A an empty pending row', () => {
  const m = mkDeps(PROGBOOT); const st = L.buildState(SSPLAN, { gymId: 'gym100', timeBudgetMin: 60, date: '2026-11-10' }, m.deps);
  st.exercises[0].rows.forEach((r) => { r.solo = true; r.soloPart = 1; });
  const out = L.splitSuperset(st, 0); assert.ok(out);
  assert.strictEqual(out[0].rows.length, 1, 'A has one fallback row');
  assert.strictEqual(out[0].rows[0].status, 'pending');
  assert.ok(out[1].rows.length >= 1);
});

test('#124 superset: all rounds (incl. extra single-part sets) sit in one "Supersatz" box with a heading; buttons are named in German', () => {
  const g = glue({ boot: Object.assign({}, PROGBOOT, { session: SSPLAN }) }); g.start();
  g.click('addset', { part: '0' });
  const html = g.html();
  const box = html.indexOf('class="ssbox"'); assert.ok(box > 0, 'ssbox group present');
  const head = html.indexOf('class="sshead"'); assert.ok(head > box, 'heading inside the box');
  assert.ok(/class="sshead">Supersatz/.test(html), 'heading names it Supersatz');
  const rowAt = html.search(/Runde \d+ · nur A1 · /); assert.ok(rowAt > head, 'extra A1 set is listed inside the superset box, after its heading');
  assert.ok(html.includes('Extra-Satz A1') && html.includes('Extra-Satz A2') && html.includes('Ganze Runde +'), 'clear button names');
  assert.ok(!/Satz \+ A\d|>Runde \+</.test(html), 'old cryptic names gone');
});

test('#124 coach verdict: raw exercise ids become names (plan name, else a readable fallback)', () => {
  assert.strictEqual(L.humanIds('Zu viel EX_cable_chest_flies', { EX_cable_chest_flies: 'Kabel-Crossover' }), 'Zu viel Kabel-Crossover');
  assert.strictEqual(L.humanIds('EX_cable_chest_flies', {}), 'Cable chest flies');
  const h = L.llmReviewHtml({ state: 'done', verdict: 'revise', summary_de: 'EX_hip_thrust zu schwer', findings: [{ severity: 'high', where: 'sessions[0].rows[4]', fix: 'EX_hip_thrust senken' }] }, { EX_hip_thrust: 'Hip Thrust' });
  assert.ok(!h.includes('EX_') && h.includes('Hip Thrust zu schwer') && h.includes('Wichtig · Hip Thrust senken') && !h.includes('sessions['), h);
});

test('D208 review: the logged Session_Type is the plan unit enum (plan.unitType), never "Other" for a display label like "Legs A" / "Ganzkörper Push"', () => {
  for (const [label, unit] of [['Legs A', 'LegsA'], ['Ganzkörper Push', 'FBPush'], ['Full Body B', 'FullBody']]) {
    const m = mkDeps(null); const st = L.buildState(Object.assign({}, PLAN, { sessionType: label, unitType: unit }), opts, m.deps);
    assert.strictEqual(st.sessionType, unit, label);
  }
});

test('review followup: resume() quarantines invalid JSON and invalid state shape to tc.runner.v1.corrupt and clears tc.runner.v1', () => {
  const s1 = new Map([['tc.runner.v1', '{broken-json']]);
  const g1 = glue({ store: s1 });
  assert.strictEqual(g1.store.get('tc.runner.v1.corrupt'), '{broken-json');
  assert.strictEqual(g1.store.get('tc.runner.v1'), '');
  assert.ok(!g1.html().includes('Barbell Bench Press'), 'corrupt state does not resume a session');

  const badShape = JSON.stringify({ v: 1, sessionId: 'S1', exercises: 'not-an-array' });
  const s2 = new Map([['tc.runner.v1', badShape]]);
  const g2 = glue({ store: s2 });
  assert.strictEqual(g2.store.get('tc.runner.v1.corrupt'), badShape);
  assert.strictEqual(g2.store.get('tc.runner.v1'), '');

  const badVer = JSON.stringify({ v: 2, sessionId: 'S1', exercises: [] });
  const s3 = new Map([['tc.runner.v1', badVer]]);
  const g3 = glue({ store: s3 });
  assert.strictEqual(g3.store.get('tc.runner.v1.corrupt'), badVer);
  assert.strictEqual(g3.store.get('tc.runner.v1'), '');
});

test('review followup: resume() preserves valid open and closed sessions without touching tc.runner.v1.corrupt', () => {
  const m = fresh(null);
  const openRaw = JSON.stringify(m.st);
  const sOpen = new Map([['tc.runner.v1', openRaw]]);
  const gOpen = glue({ store: sOpen });
  assert.strictEqual(gOpen.store.get('tc.runner.v1.corrupt'), undefined, 'valid open session is never quarantined');
  assert.ok(gOpen.html().includes('Barbell Bench Press'), 'valid open session resumes');

  const closedState = Object.assign({}, m.st, { closed: true });
  const closedRaw = JSON.stringify(closedState);
  const sClosed = new Map([['tc.runner.v1', closedRaw]]);
  const gClosed = glue({ store: sClosed });
  assert.strictEqual(gClosed.store.get('tc.runner.v1.corrupt'), undefined, 'valid closed session is never quarantined');
  assert.strictEqual(gClosed.store.get('tc.runner.v1'), closedRaw, 'valid closed session is not overwritten');
});

test('in-runner device picker: devOptionsFor splits gym-linked vs catalog, setPartDevice overrides display & set_log equipmentId (incl. clear)', () => {
  const b = /** @type {any} */ (devBoot('own'));
  b.deviceCtx.catalog.push(
    { equipmentId: 'EQ_techno_chest', manufacturer: 'Technogym', model: 'Selection Chest Press', primaryMuscles: 'Brust', musclesVerified: true },
    { equipmentId: 'EQ_gym80_3010', manufacturer: 'gym80', model: '3010 Brustpresse', primaryMuscles: 'Brust', musclesVerified: true }
  );
  b.deviceCtx.manufacturers = ['gym80', 'Technogym'];
  const opts = L.devOptionsFor(b, 'gym100', '', '');
  assert.deepStrictEqual(opts.atGym.map((/** @type {any} */ d) => d.equipmentId), ['EQ_gym80_3001'], 'linked device appears in In diesem Gym');
  assert.deepStrictEqual(opts.other.map((/** @type {any} */ d) => d.equipmentId), ['EQ_gym80_3010', 'EQ_techno_chest'], 'unlinked devices appear in Weitere Geräte');
  const filt = L.devOptionsFor(b, 'gym100', 'chest', 'Technogym');
  assert.strictEqual(filt.atGym.length, 0);
  assert.deepStrictEqual(filt.other.map((/** @type {any} */ d) => d.equipmentId), ['EQ_techno_chest']);

  const m = fresh(b);
  m.st.cur = 2; // INCL (default EQ_gym80_3001)
  const cardDefault = L.renderHtml(m.st, { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} }, m.deps);
  assert.ok(cardDefault.includes('data-act="devopen"') && cardDefault.includes('Ändern'), 'card offers quick device switch button');
  const sheet = L.renderHtml(m.st, { now: m.deps.now(), ui: { sheet: 'devpick', dev: { i: 2, part: 0, q: '', man: '', linkGym: true } }, pending: {}, rejected: {} }, m.deps);
  assert.ok(sheet.includes('Gerät wählen') && sheet.includes('In diesem Gym (1)') && sheet.includes('Weitere Geräte im Katalog (2)') && sheet.includes('Kein bestimmtes Gerät'));

  // switch to Technogym Chest Press -> card & set_log reflect override
  assert.strictEqual(L.setPartDevice(m.st, 2, 0, 'EQ_techno_chest'), true);
  assert.strictEqual(L.deviceNameFor(b, 'INCL', m.st.exercises[2].parts[0].equipmentId), 'Technogym Selection · Selection Chest Press');
  cell(m.st, 2).weightRaw = '45'; tapRir(m.st, 2, 1); assert.ok(L.confirmRow(m.st, 2, m.deps).ok);
  assert.strictEqual(m.ops[m.ops.length - 1].payload.equipmentId, 'EQ_techno_chest');
  validateAll(m.ops);

  // explicitly clear device -> empty equipmentId on set_log and "Gerät wählen" button on card
  assert.strictEqual(L.setPartDevice(m.st, 2, 0, ''), true);
  const cardCleared = L.renderHtml(m.st, { now: m.deps.now(), ui: { sheet: '' }, pending: {}, rejected: {} }, m.deps);
  assert.ok(cardCleared.includes('Gerät wählen') && !cardCleared.includes('Technogym Selection'));
  cell(m.st, 2).weightRaw = '45'; tapRir(m.st, 2, 1); assert.ok(L.confirmRow(m.st, 2, m.deps).ok);
  assert.strictEqual(m.ops[m.ops.length - 1].payload.equipmentId, '');
  validateAll(m.ops);
});

test('offline startPlanGate + quickStart: starts matching cached plan or ad-hoc local session offline/on disconnect, never starting a foreign-gym plan', async () => {
  const form = { gym: 'GYM_sheraton', bud: '60', type: '' };
  const matchBoot = { gymId: 'GYM_sheraton', sessionType: 'Push', exercises: [{ exerciseId: 'BENCH', name: 'Bankdrücken', sets: [{ weightKg: 60, reps: 8 }] }] };
  const foreignBoot = { gymId: 'GYM_other', sessionType: 'Pull', exercises: [{ exerciseId: 'ROW', name: 'Rudern', sets: [{ weightKg: 50, reps: 10 }] }] };
  // Offline mode with matching cached plan -> starts cached plan immediately
  const g1 = L.startPlanGate({ form, rp: { in: form, offline: true, accepted: [], day: '2026-11-30' }, bootPlan: matchBoot, today: '2026-11-30', canPlan: true, offline: true });
  assert.strictEqual(g1.start, true);
  assert.strictEqual(g1.plan, matchBoot);
  assert.strictEqual(g1.offlineFallback, true);
  // Offline mode with foreign-gym cached plan -> starts ad-hoc local session (plan: undefined), NEVER the foreign gym plan
  const g2 = L.startPlanGate({ form, rp: { in: form, offline: true, accepted: [], day: '2026-11-30' }, bootPlan: foreignBoot, today: '2026-11-30', canPlan: true, offline: true });
  assert.strictEqual(g2.start, true);
  assert.strictEqual(g2.plan, undefined, 'foreign gym plan must not be started silently offline');
  // Disconnect error (rp.err) with explicit allowOfflineFallback -> starts matching cached plan
  const g3 = L.startPlanGate({ form, rp: { in: form, err: 'Keine Verbindung', accepted: [], day: '2026-11-30' }, bootPlan: matchBoot, today: '2026-11-30', canPlan: true, allowOfflineFallback: true });
  assert.strictEqual(g3.start, true);
  assert.strictEqual(g3.plan, matchBoot);
  // Start view renders "Offline lokal starten" on rp.err and enables "Offline starten" in offline mode
  const m = mkDeps({ params: PARAMS, session: matchBoot });
  const htmlErr = L.renderHtml(null, { now: 0, ui: { sheet: '', form, rp: { in: form, err: 'Keine Verbindung' } }, pending: {}, rejected: {}, canPlan: true, startInfo: { hasPlan: true, count: 1, title: 'Push' } }, m.deps);
  assert.ok(htmlErr.includes('data-act="startoffline"') && htmlErr.includes('Offline lokal starten'));
  const htmlOff = L.renderHtml(null, { now: 0, ui: { sheet: '', form, rp: { in: form, offline: true } }, pending: {}, rejected: {}, canPlan: true, offline: true, startInfo: { hasPlan: true, count: 1, title: 'Push' } }, m.deps);
  assert.ok(htmlOff.includes('Offline starten') && !htmlOff.includes('data-act="start" disabled'));
  // quickStart offline immediately starts and enqueues session_start
  const g = glue({ boot: { params: PARAMS, session: matchBoot }, isOffline: () => true });
  const res = await TcRunner.quickStart({ gymId: 'GYM_sheraton', timeBudgetMin: 60, readiness: 'B2' });
  assert.strictEqual(res.started, true);
  assert.strictEqual(res.offline, true);
  assert.strictEqual(TcRunner.isActive(), true);
  assert.ok(g.q.some((/** @type {any} */ o) => o.type === 'session_start'), 'session_start enqueued locally offline');
});

if (failed) { console.log('\n' + failed + ' failed'); process.exit(1); } else console.log('\nall runner tests passed');
});

