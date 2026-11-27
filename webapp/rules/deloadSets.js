// @ts-check
'use strict';
/**
 * RM-07 deloadSets + checkDeload (D74, overrides D56/D73).
 * A deload does NOT cut sets. It lowers the weight and raises the repetitions:
 *   weight = nearest plate step of (weight x (1 - deload.load.pct)), step = exercise.plateStep, else RuleParams plate.step.default;
 *   assisted exercises (negative weight = assistance, D66) get MORE assistance: weight x (1 + deload.load.pct);
 *   reps   = reps + deload.reps.add.min, never above deload.reps.cap (a repRange raises both ends); an exercise already
 *            at or above the cap keeps its reps. checkDeload accepts +add.min .. +add.max (same cap).
 * A planned top weight above lastTopWeight is capped at lastTopWeight first. Sets stay unchanged.
 * checkDeload compares before/after per exercise (matched by exerciseId): sets_cut (also when the exercise is gone),
 * load_not_reduced, reps_not_raised, reps_too_high. A repRange at the cap collapses (12-15 -> 15-15: both ends are capped).
 */

/**
 * @typedef {{exerciseId?:string, group:string, sets:number, weight?:number, reps?:number, repRange?:{min:number,max:number}, plateStep?:number, lastTopWeight?:number, anchorTopSet?:boolean, [k:string]:any}} Exercise
 */

/** @param {number} n */
const clean = (n) => Number(n.toFixed(6));

/**
 * Plate step of an exercise, else the RuleParams default (no numeric constant in code, MIG-12).
 * @param {{plateStep?:number}} e @param {Record<string, number>} params
 */
function stepOf(e, params) {
  if (typeof e.plateStep === 'number' && e.plateStep > 0) return e.plateStep;
  const d = params['plate.step.default'];
  if (typeof d !== 'number' || !(d > 0)) throw new Error('RuleParams plate.step.default missing');
  return d;
}

/**
 * Deload weight: nearest plate step of weight x (1 - pct); assisted (negative) weight x (1 + pct): more assistance.
 * A load that would round to 0 (below one plate step) is kept; a load that rounds back to itself (e.g. 2.5 at step 2.5) stays.
 * @param {number} weight @param {number} step @param {Record<string, number>} params
 */
function deloadWeight(weight, step, params) {
  const pct = params['deload.load.pct'];
  const w = clean(Math.round((weight * (weight < 0 ? 1 + pct : 1 - pct)) / step) * step);
  return weight > 0 && w <= 0 ? weight : w; // below one plate step: keep the load, never turn a loaded exercise into 0 kg
}

/**
 * Allowed rep window of a deload for planned reps `r`: [r + add.min, r + add.max], both capped at deload.reps.cap, never below r.
 * @param {number} r @param {Record<string, number>} params @returns {{lo:number, hi:number}}
 */
function repWindow(r, params) {
  const cap = params['deload.reps.cap'];
  return { lo: Math.max(r, Math.min(r + params['deload.reps.add.min'], cap)), hi: Math.max(r, Math.min(r + params['deload.reps.add.max'], cap)) };
}

/**
 * Per-exercise deload issues of `after` against `before` (shared with validatePlan).
 * @param {{sets?:any, weight?:number, reps?:number, repRange?:{min:number,max:number}, plateStep?:number}} b
 * @param {{sets?:any, weight?:number, reps?:number, repRange?:{min:number,max:number}, plateStep?:number}} a
 * @param {Record<string, number>} params
 * @returns {string[]} codes: sets_cut | load_not_reduced | reps_not_raised | reps_too_high
 */
function exerciseIssues(b, a, params) {
  /** @type {string[]} */
  const codes = [];
  if (typeof b.sets === 'number' && typeof a.sets === 'number' && a.sets < b.sets) codes.push('sets_cut');
  if (typeof b.weight === 'number' && typeof a.weight === 'number') {
    const step = typeof b.plateStep === 'number' ? stepOf(b, params) : stepOf(a, params);
    if (a.weight > deloadWeight(b.weight, step, params) + 1e-9) codes.push('load_not_reduced');
  }
  /** @type {[number, number][]} pairs of [before, after] reps to compare */
  let pairs = [];
  if (b.repRange && a.repRange) pairs = [[b.repRange.min, a.repRange.min], [b.repRange.max, a.repRange.max]];
  else if (typeof b.reps === 'number' && typeof a.reps === 'number') pairs = [[b.reps, a.reps]];
  if (pairs.some(([x, y]) => y < repWindow(x, params).lo)) codes.push('reps_not_raised');
  if (pairs.some(([x, y]) => y > repWindow(x, params).hi)) codes.push('reps_too_high');
  return codes;
}

/**
 * @param {{before:Exercise[], after:Exercise[]}} input
 * @param {Record<string, number>} params needs deload.load.pct / deload.reps.add.min/max/cap
 * @returns {{ok:boolean, issues:{code:string, exerciseId:string}[]}}
 */
function checkDeload(input, params) {
  /** @type {{code:string, exerciseId:string}[]} */
  const issues = [];
  for (const b of input.before) {
    const a = input.after.find((x) => x.exerciseId === b.exerciseId);
    if (!a) { issues.push({ code: 'sets_cut', exerciseId: String(b.exerciseId) }); continue; } // dropped = all sets cut
    for (const code of exerciseIssues(b, a, params)) issues.push({ code, exerciseId: String(b.exerciseId) });
  }
  return { ok: issues.length === 0, issues };
}

/**
 * @param {{plan:{exercises:Exercise[]}, weekVolume?:Record<string, number>}} input
 * @param {Record<string, number>} params needs deload.load.pct / deload.reps.add.min/max/cap
 * @returns {{plan:{exercises:Exercise[]}, group_sets:Record<string, number>, before:Record<string, number>, capped:Exercise[]}}
 */
function deloadSets(input, params) {
  const capped = input.plan.exercises.map((e) => {
    const x = { ...e };
    if (typeof x.lastTopWeight === 'number' && typeof x.weight === 'number' && x.weight > x.lastTopWeight) x.weight = x.lastTopWeight;
    return x;
  });
  /** @type {Record<string, number>} */
  const before = {};
  for (const e of capped) before[e.group] = (before[e.group] || 0) + e.sets;
  const exs = capped.map((x) => {
    const e = { ...x };
    if (typeof e.weight === 'number') e.weight = deloadWeight(e.weight, stepOf(e, params), params);
    if (typeof e.reps === 'number') e.reps = repWindow(e.reps, params).lo;
    if (e.repRange) e.repRange = { min: repWindow(e.repRange.min, params).lo, max: repWindow(e.repRange.max, params).lo };
    return e;
  });
  /** @type {Record<string, number>} */
  const group_sets = {};
  for (const e of exs) group_sets[e.group] = (group_sets[e.group] || 0) + e.sets;
  return { plan: { ...input.plan, exercises: exs }, group_sets, before, capped };
}

if (typeof module !== 'undefined') module.exports = { deloadSets, checkDeload, exerciseIssues };
