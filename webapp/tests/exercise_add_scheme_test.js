// @ts-check
'use strict';
/** 31.12.2026: "+ Übung" set schemes (Standard, Hypertrophie, Top-Set + Back-Off, Maximalmessung) with configurable ranges. Usage: node tests/exercise_add_scheme_test.js */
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

const PARAMS = { 'weight.range.min': -100, 'weight.range.max': 500, 'backoff.pct.default': 0.88, 'backoff.pct.deviation': 0.85, 'top.reps.min': 4, 'top.reps.max': 6, 'backoff.reps.min': 8, 'backoff.reps.max': 10, 'backoff.sets': 2, 'plate.step.default': 2.5 };
const SCHEMA = { params: PARAMS, rules: { parseWeight }, assistedIds: {} };
/** @param {any} boot */
function mk(boot) {
  /** @type {any[]} */ const ops = []; let n = 0;
  const deps = { enqueue: (/** @type {string} */ type, /** @type {any} */ payload) => { const op = { opId: 'op' + (++n), type, payload }; ops.push(op); return op; },
    now: () => 1000000, random: () => 0.5, rules: { parseWeight, nextLoad, topSetBackoff, loadCheck }, params: PARAMS, boot: boot || null };
  const st = L.buildState({ sessionType: 'Push', exercises: [] }, { gymId: 'gym100', timeBudgetMin: 60, date: '2026-12-31' }, deps);
  return { ops, deps, st };
}
const CFG = { addTypes: { std: { reps: { min: 12, max: 20 } }, hyp: { reps: { min: 6, max: 10 }, rir: { min: 2, max: 3 } }, top: { reps: { min: 3, max: 5 } }, backoff: { reps: { min: 7, max: 9 } }, max: { reps: { min: 1, max: 2 } } } };

test('shapes: std/hyp n work sets, top = 1 top + backoffs, max = warm-ups + 1 measurement', () => {
  const std = L.addSchemeShape('std', 3, null);
  assert.deepStrictEqual(std.rows.map((r) => r.role), ['work', 'work', 'work']); assert.deepStrictEqual(std.repRange, { min: 10, max: 15 }, 'default Standard 10-15 (user)'); assert.strictEqual(std.rows[0].reps, 10);
  const hyp = L.addSchemeShape('hyp', 3, null);
  assert.deepStrictEqual(hyp.repRange, { min: 8, max: 12 }); assert.deepStrictEqual(hyp.targetRir, { min: 1, max: 2 });
  const top = L.addSchemeShape('top', 3, null);
  assert.deepStrictEqual(top.rows.map((r) => r.role), ['top', 'backoff', 'backoff']); assert.strictEqual(top.topSet, true); assert.deepStrictEqual(top.backoffRepRange, { min: 8, max: 10 });
  assert.deepStrictEqual(L.addSchemeShape('top', 1, null).rows.map((r) => r.role), ['top', 'backoff'], 'a top set always gets a back-off');
  const max = L.addSchemeShape('max', 3, null);
  assert.deepStrictEqual(max.rows.map((r) => r.role), ['warmup', 'warmup', 'top']); assert.deepStrictEqual(max.targetRir, { min: 0, max: 0 }); assert.strictEqual(max.topSet, false); assert.strictEqual(max.note, 'Maximalmessung');
});

test('ranges come from bootstrap.addTypes (Config), malformed entries fall back', () => {
  assert.deepStrictEqual(L.addSchemeShape('std', 2, CFG).repRange, { min: 12, max: 20 });
  assert.deepStrictEqual(L.addSchemeShape('hyp', 2, CFG).targetRir, { min: 2, max: 3 });
  assert.strictEqual(L.addSchemeShape('top', 3, CFG).rows[1].reps, 7);
  assert.deepStrictEqual(L.addSchemeShape('std', 2, { addTypes: { std: { reps: { min: 9, max: 3 } } } }).repRange, { min: 10, max: 15 }, 'min > max is ignored');
  assert.ok(L.addSchemeHint('hyp', CFG).includes('6–10') && L.addSchemeHint('hyp', CFG).includes('RIR 2–3'));
});

test('addExercise per scheme: rows, targets, note and an exercise_add op the server accepts (scheme travels along)', () => {
  for (const scheme of ['std', 'hyp', 'top', 'max']) {
    const m = mk(CFG);
    const ex = /** @type {any} */ (L.addExercise(m.st, { name: 'Kabelrudern', sets: 3, scheme }, m.deps));
    assert.ok(ex, scheme);
    const op = m.ops.find((o) => o.type === 'exercise_add');
    assert.strictEqual(op.payload.scheme, scheme);
    assert.strictEqual(op.payload.sets, ex.rows.length);
    const v = ApiCore.validateOp({ opId: op.opId, type: op.type, payload: op.payload }, SCHEMA);
    assert.ok(v.ok, scheme + ': ' + JSON.stringify(v));
    assert.strictEqual(/** @type {any} */ (v).p.scheme, scheme);
    assert.ok(ex.repRange && ex.repRange.min >= 1, scheme + ': never repRange null (top-set back-off reads repRange.min)');
  }
  const m = mk(null);
  const mx = /** @type {any} */ (L.addExercise(m.st, { name: 'Bankdrücken', sets: 3, scheme: 'max', note: 'neues Gerät' }, m.deps));
  assert.strictEqual(mx.note, 'Maximalmessung · neues Gerät');
  const legacy = /** @type {any} */ (L.addExercise(m.st, { name: 'Curls', sets: 2 }, m.deps));
  assert.deepStrictEqual(legacy.rows.map((/** @type {any} */ r) => r.role), ['work', 'work'], 'no scheme = Standard');
});

test('server: unknown scheme refused, missing scheme defaults to std (older clients)', () => {
  const base = { sessionId: 'S1', slotId: 'x1p1', exerciseId: '', exerciseTyped: 'Curls', sets: 3 };
  assert.strictEqual(ApiCore.validateOp({ opId: 'a', type: 'exercise_add', payload: Object.assign({}, base, { scheme: 'evil' }) }, SCHEMA).ok, false);
  const v = /** @type {any} */ (ApiCore.validateOp({ opId: 'b', type: 'exercise_add', payload: base }, SCHEMA));
  assert.ok(v.ok); assert.strictEqual(v.p.scheme, 'std');
});

test('top-set scheme: logging the top set fills the back-off weight via the back-off rule', () => {
  const m = mk(null);
  const ex = /** @type {any} */ (L.addExercise(m.st, { name: 'Kniebeuge', sets: 3, scheme: 'top' }, m.deps));
  ex.rows[0].cells[0].weightRaw = '100'; ex.rows[0].cells[0].rir = 1; ex.rows[0].cells[0].reps = 5;
  L.confirmRow(m.st, m.st.cur, m.deps);
  assert.ok(ex.backoff && ex.backoff.weight > 0 && ex.backoff.weight < 100, JSON.stringify(ex.backoff));
  assert.strictEqual(ex.rows[1].cells[0].weightRaw, String(ex.backoff.weight).replace('.', ','));
});

if (failed) { console.log('\n' + failed + ' failed'); process.exit(1); } else console.log('\nall exercise_add scheme tests passed');
