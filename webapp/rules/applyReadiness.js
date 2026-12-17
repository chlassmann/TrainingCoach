// @ts-check
'use strict';
/**
 * RM-05 applyReadiness (D51, CLAUDE.md principle 7).
 * Code = sleep letter A/B/C + freshness digit 1/2/3, optional "!" suffix.
 *  - "!" -> gateRequired, plan untouched (the safety gate decides, D7).
 *  - C or 3 -> top set not increased, weekly RIR-0 calibration set dropped.
 *  - C3 -> one set less per exercise (never below 1); on an anchor the top set stays and one back-off goes (D51).
 */

/**
 * @typedef {{slotId?:string, sets:number, roles?:string[], rir0Calibration?:boolean, [k:string]:any}} Exercise
 * @typedef {{noTopSetIncrease:boolean, dropSetPerExercise:boolean}} Modifier
 */

/**
 * @param {Exercise} ex
 * @returns {Exercise}
 */
function dropOneSet(ex) {
  if (!(ex.sets > 1)) return { ...ex };
  const out = { ...ex, sets: ex.sets - 1 };
  if (Array.isArray(ex.roles)) {
    const roles = ex.roles.slice();
    let i = roles.lastIndexOf('backoff');
    if (i < 0) i = roles.length - 1;
    roles.splice(i, 1);
    out.roles = roles;
  }
  return out;
}

/**
 * @param {{code:string, plan:{exercises:Exercise[], [k:string]:any}}} input
 * @param {Record<string, number>} [_params] unused: the readiness table has no tunable numbers
 * @returns {{plan:{exercises:Exercise[]}, modifier:Modifier, gateRequired:boolean}}
 */
function applyReadiness(input, _params) {
  // the energy digit is optional since the Health Connect sync (android/): a letter-only code (e.g. "B") means
  // "sleep measured, energy not rated yet" and counts as neutral ("2"): it never lowers the plan on its own
  const m = /^([ABC])([123]?)(!?)$/.exec(String(input.code).trim().toUpperCase());
  if (!m) throw new Error('invalid readiness code: ' + input.code);
  const sleep = m[1], energy = m[2] || '2', gate = m[3] === '!';
  const exercises = input.plan.exercises;
  if (gate) {
    return {
      plan: { ...input.plan, exercises: exercises.map((e) => ({ ...e })) },
      modifier: { noTopSetIncrease: false, dropSetPerExercise: false },
      gateRequired: true,
    };
  }
  const low = sleep === 'C' || energy === '3';
  const drop = sleep === 'C' && energy === '3';
  let out = exercises.map((e) => {
    let x = { ...e };
    if (low && x.rir0Calibration) x.rir0Calibration = false;
    if (drop) x = dropOneSet(x);
    return x;
  });
  return {
    plan: { ...input.plan, exercises: out },
    modifier: { noTopSetIncrease: low, dropSetPerExercise: drop },
    gateRequired: false,
  };
}

if (typeof module !== 'undefined') module.exports = { applyReadiness };
