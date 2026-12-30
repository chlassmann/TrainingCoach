// @ts-check
'use strict';
/**
 * E-7 (D133/D134): pure code-first facts of one finished session (review_facts.js) — the short-circuit input for post_review:
 * empty facts => no LLM call, 0 EUR. Tests: each fact type + empty session. Usage: node tests/review_facts_test.js
 */
const assert = require('assert');
const ReviewFactsCore = require('../server/review_facts_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const SESSION = { Session_ID: 'S_1', Date: '2026-11-23', Gym_ID: 'GYM_sheraton', Session_Type: 'Push', Status: 'finished', Session_Min: '55', Time_Budget_Min: '60' };
const PLAN = [
  { Plan_Item_ID: 'PI_1', Pos: 1, Exercise_ID: 'EX_bench', Sets: 3, Target_RIR: '2', Status: '' },
  { Plan_Item_ID: 'PI_2', Pos: 2, Exercise_ID: 'EX_row', Sets: 3, Target_RIR: '2', Status: '' }
];
const PARAMS = { 'corridor.ok.min': 12, 'corridor.ok.max': 16, 'time.cap.weekday': 60 };

/** @param {any} o */
function setRow(o) { return Object.assign({ Session_ID: 'S_1', Status: 'done', Set_No: '1', RIR: '2' }, o); }

test('empty session (all sets done, on target, within time) -> hasFindings=false (short-circuit, no LLM)', () => {
  const r = ReviewFactsCore.collectFacts({
    session: SESSION, sets: [setRow({ Exercise_ID: 'EX_bench' }), setRow({ Exercise_ID: 'EX_row', Set_No: '2' })],
    planItems: PLAN, params: PARAMS, safetyKeywords: ['schmerz'], weekVolume: { total: 14, min: 12, max: 16 }
  });
  assert.strictEqual(r.hasFindings, false, JSON.stringify(r));
  assert.strictEqual(r.sessionId, 'S_1');
});

test('skipped / substituted / unplanned exercises are collected with ids', () => {
  const r = ReviewFactsCore.collectFacts({
    session: SESSION,
    sets: [
      setRow({ Exercise_ID: 'EX_bench' }),
      setRow({ Exercise_ID: 'EX_bench', Set_No: '2', Status: 'skipped', Notes: 'zu schwer' }),
      setRow({ Exercise_ID: 'EX_latzug', Substitution_Of: 'EX_row', Notes: 'Rudern statt' }),
      setRow({ Exercise_ID: '', Exercise_Typed: 'Extra Bizeps', Status: 'unplanned' })
    ],
    planItems: PLAN, params: PARAMS, safetyKeywords: [], weekVolume: { total: 14, min: 12, max: 16 }
  });
  assert.strictEqual(r.hasFindings, true);
  assert.deepStrictEqual(r.skipped, [{ exerciseId: 'EX_bench', slotId: '', note: 'zu schwer' }]);
  assert.deepStrictEqual(r.substituted, [{ exerciseId: 'EX_latzug', of: 'EX_row' }]);
  assert.deepStrictEqual(r.unplanned, [{ exerciseId: '', typed: 'Extra Bizeps' }]);
});

test('no plan rows (session not persisted in PlanSessions): only the explicit unplanned status counts, logged sets are NOT all "unplanned"', () => {
  const r = ReviewFactsCore.collectFacts({
    session: SESSION,
    sets: [
      setRow({ Exercise_ID: 'EX_bench' }),
      setRow({ Exercise_ID: 'EX_row', Set_No: '2' }),
      setRow({ Exercise_ID: '', Exercise_Typed: 'Extra Bizeps', Status: 'unplanned' })
    ],
    planItems: [], params: PARAMS, safetyKeywords: [], weekVolume: { total: 14, min: 12, max: 16 }
  });
  assert.deepStrictEqual(r.unplanned, [{ exerciseId: '', typed: 'Extra Bizeps' }], JSON.stringify(r.unplanned));
  /* with plan rows the same logged sets of unknown exercises stay unplanned */
  const r2 = ReviewFactsCore.collectFacts({
    session: SESSION, sets: [setRow({ Exercise_ID: 'EX_other' })],
    planItems: PLAN, params: PARAMS, safetyKeywords: [], weekVolume: { total: 14, min: 12, max: 16 }
  });
  assert.deepStrictEqual(r2.unplanned, [{ exerciseId: 'EX_other', typed: '' }]);
});

test('start snapshot overrides later plan rows, including an empty snapshot', () => {
  const base = { session: SESSION, sets: [setRow({ Exercise_ID: 'EX_bench', RIR: '5' })], planItems: [{ Exercise_ID: 'EX_row', Target_RIR: 2 }], params: PARAMS, safetyKeywords: [] };
  const withPlan = ReviewFactsCore.collectFacts(Object.assign({}, base, { planSnapshot: { date: SESSION.Date, exercises: [{ exerciseId: 'EX_bench', sets: 2, targetRir: 2 }] } }));
  assert.deepStrictEqual(withPlan.unplanned, []);
  assert.strictEqual(withPlan.rirOutliers.length, 1);
  const empty = ReviewFactsCore.collectFacts(Object.assign({}, base, { planSnapshot: { date: SESSION.Date, exercises: [] } }));
  assert.deepStrictEqual(empty.unplanned, [{ exerciseId: 'EX_bench', typed: '' }]);
});

test('RIR outliers: |RIR - Target_RIR| > 2 flagged; missing target defaults to 2; missing RIR is unknown, see next test', () => {
  const r = ReviewFactsCore.collectFacts({
    session: SESSION,
    sets: [
      setRow({ Exercise_ID: 'EX_bench', RIR: '0' }),   // target 2 -> |0-2|=2, not >2 -> ok? no: RIR 0 means hard... spec: >2 off target. 0 vs 2 = 2 -> not flagged
      setRow({ Exercise_ID: 'EX_bench', Set_No: '2', RIR: '5' }), // |5-2|=3 -> outlier
      setRow({ Exercise_ID: 'EX_free', RIR: '' }) // no plan target -> default 2; missing RIR is unknown -> not flagged
    ],
    planItems: PLAN, params: PARAMS, safetyKeywords: [], weekVolume: { total: 14, min: 12, max: 16 }
  });
  assert.deepStrictEqual(r.rirOutliers, [{ exerciseId: 'EX_bench', setNo: '2', rir: 5, target: 2 }]);
  const r2 = ReviewFactsCore.collectFacts({
    session: SESSION, sets: [setRow({ Exercise_ID: 'EX_bench', RIR: '-1' })],
    planItems: PLAN, params: PARAMS, safetyKeywords: [], weekVolume: { total: 14, min: 12, max: 16 }
  });
  assert.strictEqual(r2.rirOutliers.length, 1); // -1 vs 2 -> 3 off
});

test('missing RIR (null / "" / undefined / whitespace) is unknown: never 0, never an outlier (D211, aligns with nextLoad)', () => {
  /** @param {any} rir @returns {any} */
  const run = (rir) => ReviewFactsCore.collectFacts({
    session: SESSION,
    sets: [setRow({ Exercise_ID: 'EX_bench', RIR: rir })],
    planItems: [{ Plan_Item_ID: 'PI_1', Pos: 1, Exercise_ID: 'EX_bench', Sets: 3, Target_RIR: '5', Status: '' }], // target 5: a fake 0 would be |0-5|=5 -> outlier
    params: PARAMS, safetyKeywords: [], weekVolume: { total: 14, min: 12, max: 16 }
  });
  [null, '', undefined, '  '].forEach((rir) => assert.deepStrictEqual(run(rir).rirOutliers, [], 'RIR ' + JSON.stringify(rir) + ' must not be an outlier'));
  assert.strictEqual(run('0').rirOutliers.length, 1); // a real 0 is still hard evidence
});

test('new device + deviation flags collected; safety keyword in notes -> code-only safety hit (German text, no LLM wording)', () => {
  const r = ReviewFactsCore.collectFacts({
    session: SESSION,
    sets: [
      setRow({ Exercise_ID: 'EX_bench', New_Device: 'TRUE', Weight_Kg: '80' }),
      setRow({ Exercise_ID: 'EX_row', Deviation: 'TRUE', Notes: 'Technik unsauber' }),
      setRow({ Exercise_ID: 'EX_bench', Set_No: '3', Notes: ' leichter Schmerz in der Schulter' })
    ],
    planItems: PLAN, params: PARAMS, safetyKeywords: ['schmerz'], weekVolume: { total: 14, min: 12, max: 16 }
  });
  assert.deepStrictEqual(r.newDevices, [{ exerciseId: 'EX_bench', gymId: 'GYM_sheraton' }]);
  assert.strictEqual(r.deviations.length, 1);
  assert.strictEqual(r.safetyHits.length, 1);
  assert.ok(/[Ss]chmerz/.test(r.safetyHits[0].keyword));
  const txt = ReviewFactsCore.safetyText(r.safetyHits);
  assert.ok(/Sicherheitshinweis/.test(txt) && !/\\u/.test(txt), 'code-only German safety text');
});

test('over time: Session_Min > Time_Budget_Min + 10 flagged with minutes over; week volume outside corridor flagged', () => {
  const over = ReviewFactsCore.collectFacts({
    session: Object.assign({}, SESSION, { Session_Min: '80', Time_Budget_Min: '60' }),
    sets: [setRow({ Exercise_ID: 'EX_bench' })], planItems: PLAN, params: PARAMS, safetyKeywords: [],
    weekVolume: { total: 14, min: 12, max: 16 }
  });
  assert.strictEqual(over.overTime, true);
  assert.strictEqual(over.minutesOver, 20);
  const vol = ReviewFactsCore.collectFacts({
    session: SESSION, sets: [setRow({ Exercise_ID: 'EX_bench' })], planItems: PLAN, params: PARAMS, safetyKeywords: [],
    weekVolume: { total: 20, min: 12, max: 16 }
  });
  assert.deepStrictEqual(vol.weekVolumeFlags, [{ group: 'gesamt', value: 20, min: 12, max: 16 }]);
  assert.strictEqual(ReviewFactsCore.collectFacts({
    session: SESSION, sets: [setRow({ Exercise_ID: 'EX_bench' })], planItems: PLAN, params: PARAMS, safetyKeywords: [],
    weekVolume: { total: 14, min: 12, max: 16 }
  }).weekVolumeFlags.length, 0);
});

test('WP3 plan override is an AG-11 finding even when every set is otherwise unremarkable', () => {
  const session = Object.assign({}, SESSION, { Summary_Json: JSON.stringify({ learning: { verified: false }, planOverride: { active: true, reason: 'Die Coach-Prüfung ist offen.', revisionCode: 'coach_rejected', changeId: 'CHG_override-start' } }) });
  const r = ReviewFactsCore.collectFacts({ session, sets: [setRow({ Exercise_ID: 'EX_bench' })], planItems: PLAN, params: PARAMS, safetyKeywords: [], weekVolume: { total: 14, min: 12, max: 16 } });
  assert.strictEqual(r.hasFindings, true);
  assert.deepStrictEqual(r.planOverride, { reason: 'Die Coach-Prüfung ist offen.', revisionCode: 'coach_rejected', changeId: 'CHG_override-start' });
  assert.deepStrictEqual(r.factsJson.planOverride, r.planOverride);
  const inactive = ReviewFactsCore.collectFacts({ session: Object.assign({}, SESSION, { Summary_Json: '{"planOverride":{"active":false}}' }), sets: [setRow({ Exercise_ID: 'EX_bench' })], planItems: PLAN, params: PARAMS, safetyKeywords: [], weekVolume: { total: 14, min: 12, max: 16 } });
  assert.strictEqual(inactive.hasFindings, false);
  assert.strictEqual(inactive.factsJson.planOverride, null);
});

test('facts JSON is compact and stable (sorted keys, no undefined) — feeds the LLM prompt (~1k tokens)', () => {
  const r = ReviewFactsCore.collectFacts({
    session: SESSION,
    sets: [setRow({ Exercise_ID: 'EX_bench', Set_No: '2', Status: 'skipped' })],
    planItems: PLAN, params: PARAMS, safetyKeywords: ['schmerz'], weekVolume: { total: 14, min: 12, max: 16 }
  });
  const j = JSON.stringify(r.factsJson);
  assert.ok(j.length < 3000, 'compact facts JSON, got ' + j.length);
  assert.ok(!/undefined/.test(j));
});

test('REVIEW F1: factsJson (the AG-11 LLM payload) never contains a safety keyword — keyword notes redacted in notes/skipped/deviations', () => {
  const r = ReviewFactsCore.collectFacts({
    session: SESSION,
    sets: [
      setRow({ Exercise_ID: 'EX_bench', Notes: ' leichter Schmerz in der Schulter' }),
      setRow({ Exercise_ID: 'EX_row', Status: 'skipped', Notes: 'Schmerz im Knie, Satz abgebrochen' }),
      setRow({ Exercise_ID: 'EX_row', Set_No: '2', Deviation: 'TRUE', Notes: 'leichter schmerz, pausiert' }),
      setRow({ Exercise_ID: 'EX_bench', Set_No: '2', Notes: 'Technik unsauber' })
    ],
    planItems: PLAN, params: PARAMS, safetyKeywords: ['schmerz'], weekVolume: { total: 14, min: 12, max: 16 }
  });
  const j = JSON.stringify(r.factsJson).toLowerCase();
  assert.ok(j.indexOf('schmerz') === -1, 'keyword must not reach the gateway payload: ' + j);
  assert.ok(j.indexOf('technik unsauber') !== -1, 'harmless note stays');
  assert.strictEqual(r.safetyHits.length, 1, 'code-only safety hit still recorded');
  assert.strictEqual(r.skipped.length, 1);
  assert.strictEqual(r.deviations.length, 1);
});

if (failed) { console.log('review_facts_test: ' + failed + ' FAILED'); process.exit(1); }
console.log('review_facts_test: all ok');
