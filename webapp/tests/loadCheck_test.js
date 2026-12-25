// @ts-check
'use strict';

/** E-6 load check (D132): pure rule tests for rules/loadCheck.js. Usage: node tests/loadCheck_test.js */
const assert = require('assert');

const { loadCheck } = require('../rules/loadCheck.js');
const { looksEnglish } = require('./german_scan.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); }
}

const PARAMS = {
  'loadcheck.rir_margin': 1,
  'loadcheck.step_pct': 8,
  'inc.assisted': 2.5,
  'plate.step.default': 2.5,
  'plate.step.Barbell': 2.5,
  'plate.step.Machine': 5,
};

/** Base input: bench 100 kg, target 8-10 reps @ RIR 1-2. @param {Record<string, unknown>} [over] */
function base(over) {
  return Object.assign({
    set: { weight: 100, reps: 9, rir: 1 },
    repRange: { min: 8, max: 10 },
    targetRir: { min: 1, max: 2 },
    equipment: 'Barbell',
    remainingSets: 2,
    changesThisSession: 0,
    flags: {},
    readiness: 'B2',
  }, over);
}

test('output shape: {suggest, direction, reason_de}, in range -> null', () => {
  const r = loadCheck(base(), PARAMS);
  assert.deepStrictEqual(Object.keys(r).sort(), ['direction', 'reason_de', 'suggest']);
  assert.strictEqual(r.suggest, null);
  assert.strictEqual(r.direction, null);
  assert.strictEqual(typeof r.reason_de, 'string');
});

test('too heavy by reps (reps < range.min) -> one plate step down', () => {
  const r = loadCheck(base({ set: { weight: 100, reps: 6, rir: 2 } }), PARAMS);
  assert.strictEqual(r.suggest, 92.5);
  assert.strictEqual(r.direction, 'down');
});

test('too heavy by RIR (RIR < targetRir.min - margin) -> one plate step down', () => {
  // targetRir.min 2, margin 1 -> RIR 0 < 1 triggers
  const r = loadCheck(base({ set: { weight: 100, reps: 8, rir: 0 }, targetRir: { min: 2, max: 3 } }), PARAMS);
  assert.strictEqual(r.suggest, 92.5);
  assert.strictEqual(r.direction, 'down');
});

test('RIR exactly at targetRir.min - margin is NOT too heavy', () => {
  // targetRir.min 2, margin 1 -> RIR 1 is not < 1
  const r = loadCheck(base({ set: { weight: 100, reps: 9, rir: 1 }, targetRir: { min: 2, max: 3 } }), PARAMS);
  assert.strictEqual(r.suggest, null);
});

test('too light (reps >= range.max AND RIR > targetRir.max + margin) -> one plate step up', () => {
  // targetRir.max 2, margin 1 -> RIR 4 > 3 triggers; reps 10 >= max 10
  const r = loadCheck(base({ set: { weight: 100, reps: 10, rir: 4 } }), PARAMS);
  assert.strictEqual(r.suggest, 107.5);
  assert.strictEqual(r.direction, 'up');
});

test('reps at range.max but RIR within margin -> no suggestion', () => {
  const r = loadCheck(base({ set: { weight: 100, reps: 10, rir: 3 } }), PARAMS);
  assert.strictEqual(r.suggest, null);
});

test('RIR above margin but reps below range.max -> no suggestion (both conditions needed)', () => {
  const r = loadCheck(base({ set: { weight: 100, reps: 9, rir: 4 } }), PARAMS);
  assert.strictEqual(r.suggest, null);
});

test('assisted too heavy -> more assistance by inc.assisted (weight -20 -> -22.5)', () => {
  const r = loadCheck(base({ set: { weight: -20, reps: 6, rir: 2 } }), PARAMS);
  assert.strictEqual(r.suggest, -22.5);
  assert.strictEqual(r.direction, 'down');
});

test('assisted too light -> less assistance by inc.assisted (weight -20 -> -17.5)', () => {
  const r = loadCheck(base({ set: { weight: -20, reps: 10, rir: 4 } }), PARAMS);
  assert.strictEqual(r.suggest, -17.5);
  assert.strictEqual(r.direction, 'up');
});

test('assisted raise never goes past 0 (bodyweight)', () => {
  const r = loadCheck(base({ set: { weight: -1, reps: 10, rir: 4 } }), PARAMS);
  assert.strictEqual(r.suggest, 0);
  assert.strictEqual(r.direction, 'up');
});

test('missing RIR -> no suggestion', () => {
  const r = loadCheck(base({ set: { weight: 100, reps: 6, rir: null } }), PARAMS);
  assert.strictEqual(r.suggest, null);
  assert.strictEqual(r.direction, null);
  const r2 = loadCheck(base({ set: { weight: 100, reps: 6, rir: undefined } }), PARAMS);
  assert.strictEqual(r2.suggest, null);
});

test('warmup set -> no suggestion', () => {
  const r = loadCheck(base({ set: { weight: 40, reps: 6, rir: 0, role: 'warmup' } }), PARAMS);
  assert.strictEqual(r.suggest, null);
  const r2 = loadCheck(base({ flags: { warmup: true } }), PARAMS);
  assert.strictEqual(r2.suggest, null);
});

test('New_Device calibration set -> no suggestion', () => {
  const r = loadCheck(base({ set: { weight: 100, reps: 6, rir: 0, newDevice: true } }), PARAMS);
  assert.strictEqual(r.suggest, null);
  const r2 = loadCheck(base({ flags: { newDevice: true } }), PARAMS);
  assert.strictEqual(r2.suggest, null);
});

test('D161: a too-heavy back-off set gets a DOWN suggestion; a too-light back-off never gets a raise', () => {
  const r = loadCheck(base({ set: { weight: 100, reps: 6, rir: 0, role: 'backoff' }, flags: { backoff: true } }), PARAMS);
  assert.strictEqual(r.direction, 'down', 'user report 28.11.2026: Satz 2 (Back-off) zu schwer -> Reduktionsvorschlag');
  assert.strictEqual(r.suggest, 92.5);
  const up = loadCheck(base({ set: { weight: 100, reps: 11, rir: 4, role: 'backoff' }, flags: { backoff: true } }), PARAMS);
  assert.strictEqual(up.suggest, null, 'a back-off is never raised');
});

test('readiness C or 3 suppresses the raise (too light), not the drop', () => {
  for (const readiness of ['C2', 'B3', 'C3']) {
    const r = loadCheck(base({ readiness, set: { weight: 100, reps: 10, rir: 4 } }), PARAMS);
    assert.strictEqual(r.suggest, null, readiness);
  }
  const ok = loadCheck(base({ readiness: 'B2', set: { weight: 100, reps: 10, rir: 4 } }), PARAMS);
  assert.strictEqual(ok.suggest, 107.5);
  const down = loadCheck(base({ readiness: 'C3', set: { weight: 100, reps: 6, rir: 2 } }), PARAMS);
  assert.strictEqual(down.suggest, 92.5);
});

test('top-set rule flag (D53/D66) forbids a raise -> no suggestion on too light', () => {
  const r = loadCheck(base({ flags: { topSetForbidsRaise: true }, set: { weight: 100, reps: 10, rir: 4 } }), PARAMS);
  assert.strictEqual(r.suggest, null);
  // a drop is still allowed
  const down = loadCheck(base({ flags: { topSetForbidsRaise: true }, set: { weight: 100, reps: 6, rir: 2 } }), PARAMS);
  assert.strictEqual(down.suggest, 92.5);
});

test('P8: no per-session change limit (changesThisSession ignored) — every set but the last may adjust', () => {
  const r = loadCheck(base({ changesThisSession: 3, set: { weight: 100, reps: 6, rir: 2 } }), PARAMS);
  assert.strictEqual(r.suggest, 92.5);
});

test('P8: the LAST set (remainingSets 0) is never checked; it only feeds the next session', () => {
  const r = loadCheck(base({ remainingSets: 0, set: { weight: 100, reps: 6, rir: 2 } }), PARAMS);
  assert.strictEqual(r.suggest, null);
  const r2 = loadCheck(base({ remainingSets: 0, set: { weight: 100, reps: 10, rir: 4 } }), PARAMS);
  assert.strictEqual(r2.suggest, null);
});

test('P8: step is loadcheck.step_pct (default 8 %) of the logged weight, snapped to the plate step, never less than one plate step', () => {
  const p = (/** @type {number} */ pct) => Object.assign({}, PARAMS, { 'loadcheck.step_pct': pct });
  assert.strictEqual(loadCheck(base({ set: { weight: 60, reps: 6, rir: 2 } }), PARAMS).suggest, 55); // 60 * 0.92 = 55.2 -> 55
  assert.strictEqual(loadCheck(base({ set: { weight: 20, reps: 10, rir: 4 } }), PARAMS).suggest, 22.5); // 20 * 1.08 = 21.6 -> 22.5 (nearest 2.5)
  assert.strictEqual(loadCheck(base({ set: { weight: 10, reps: 10, rir: 4 } }), PARAMS).suggest, 12.5); // 8 % = 0.8 -> snapped to 10, so at least one plate step
  assert.strictEqual(loadCheck(base({ set: { weight: 100, reps: 6, rir: 2 } }), p(4)).suggest, 95); // configurable
  const noPct = /** @type {Record<string,number>} */ (Object.assign({}, PARAMS)); delete noPct['loadcheck.step_pct'];
  assert.strictEqual(loadCheck(base({ set: { weight: 100, reps: 6, rir: 2 } }), noPct).suggest, 92.5, 'default 8 % when the param is not seeded');
});

test('unknown plate step (no equipment key, no default) -> no suggestion', () => {
  const params = { 'loadcheck.rir_margin': 1, 'inc.assisted': 2.5 };
  const r = loadCheck(base({ equipment: 'Cable' }), params);
  assert.strictEqual(r.suggest, null);
});

test('equipment-specific plate step wins over default (Machine step 5: 100 -> 110, 8 % = 108 snapped to the nearest 5)', () => {
  const r = loadCheck(base({ equipment: 'Machine', set: { weight: 100, reps: 10, rir: 4 } }), PARAMS);
  assert.strictEqual(r.suggest, 110);
  const down = loadCheck(base({ equipment: 'Machine', set: { weight: 100, reps: 6, rir: 2 } }), PARAMS);
  assert.strictEqual(down.suggest, 90); // 92 snapped to the nearest 5
});

test('never negative: drop below one plate step clamps at 0', () => {
  const r = loadCheck(base({ set: { weight: 1, reps: 6, rir: 2 } }), PARAMS);
  assert.strictEqual(r.suggest, 0);
  assert.strictEqual(r.direction, 'down');
});

test('P8: change stays within step_pct plus one plate step', () => {
  const cases = [
    base({ set: { weight: 100, reps: 6, rir: 0, }, targetRir: { min: 2, max: 3 } }),
    base({ set: { weight: 100, reps: 12, rir: 5 } }),
    base({ equipment: 'Machine', set: { weight: 80, reps: 10, rir: 4 } }),
  ];
  for (const c of cases) {
    const r = loadCheck(c, PARAMS);
    assert.ok(r.suggest === null || Math.abs(r.suggest - c.set.weight) <= c.set.weight * 0.08 + 5, JSON.stringify(r));
  }
});

test('reason_de is a non-empty German string for every outcome', () => {
  const outs = [
    loadCheck(base(), PARAMS),
    loadCheck(base({ set: { weight: 100, reps: 6, rir: 2 } }), PARAMS),
    loadCheck(base({ set: { weight: 100, reps: 10, rir: 4 } }), PARAMS),
    loadCheck(base({ set: { weight: 100, reps: 6, rir: null } }), PARAMS),
  ];
  for (const o of outs) {
    assert.strictEqual(typeof o.reason_de, 'string');
    assert.ok(o.reason_de.length > 0);
    assert.ok(!looksEnglish(o.reason_de), 'looks English: ' + o.reason_de);
  }
});

process.exitCode = failed ? 1 : 0;
