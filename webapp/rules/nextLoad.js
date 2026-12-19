// @ts-check
'use strict';
/**
 * RM-03 nextLoad: double progression for the next session of one exercise (D53, D66, D67, D167).
 * Upper end of the rep range in all usable sets at or easier than target RIR -> one plate step more (assisted: less
 * assistance by `inc.assisted`), reps restart at the bottom. A set without a logged RIR (legacy history) does not block (D110); a known RIR below target does.
 * D167 (learning): a clearly too-heavy last session (any usable set below the lower rep bound, or a known RIR below
 * `targetRir.min - loadcheck.rir_margin`) -> one plate step DOWN (assisted: more assistance), reps restart at the
 * bottom; a miss is never answered with the same load again. No numeric constants: all numbers come from the input or `params`.
 */

/**
 * @typedef {{Set_ID?:string, Weight_Kg:number|null, Weight_Parse:string, Reps:number, RIR:number|null|undefined,
 *   Role?:string, New_Device?:boolean, Deviation?:boolean, Feedback_Source?:string}} LastSet
 * @typedef {{lastSets:LastSet[], repRange:{min:number,max:number}, targetRir:{min:number,max:number},
 *   plateStep:number, flags?:{painMode?:boolean}}} NextLoadInput
 */

/**
 * @param {NextLoadInput} input
 * @param {Record<string, number>} params needs `inc.assisted` for assisted exercises
 * @returns {{weight:number|null, repTarget:number|null, basis:string, note:string}}
 */
function nextLoad(input, params) {
  const { repRange, targetRir, plateStep } = input;
  const flags = input.flags || {};
  const all = (input.lastSets || []).filter((s) => s.Role !== 'warmup');
  const calibration = all.filter((s) => s.New_Device);
  // Calibration (New_Device) and deviation rows never feed a progression judgement.
  const usable = all.filter((s) => !s.New_Device && !s.Deviation);

  if (usable.length === 0) {
    if (calibration.length > 0 && calibration.every((s) => s.Weight_Kg != null)) {
      const w = Math.max(...calibration.map((s) => /** @type {number} */ (s.Weight_Kg)));
      return { weight: w, repTarget: repRange.min, basis: 'calibration', note: 'new device: calibration session, load held' };
    }
    return { weight: null, repTarget: null, basis: 'unparsed', note: 'no usable sets' };
  }
  if (usable.some((s) => s.Weight_Kg == null || !['ok', 'negative'].includes(s.Weight_Parse))) {
    return { weight: null, repTarget: null, basis: 'unparsed', note: 'weight not numeric, no progression' };
  }

  const weights = usable.map((s) => /** @type {number} */ (s.Weight_Kg));
  const load = Math.max(...weights); // assisted: -17.5 > -20 = less assistance, so max is the heaviest effective load
  const assisted = usable.some((s) => s.Weight_Parse === 'negative' || (s.Weight_Kg != null && s.Weight_Kg < 0));
  const margin = typeof params['loadcheck.rir_margin'] === 'number' ? params['loadcheck.rir_margin'] : 0;
  const atTop = usable.every((s) => s.Reps >= repRange.max && (s.RIR == null || s.RIR >= targetRir.min));
  // D167: clearly too heavy = a set below the lower rep bound, or a known RIR below target minus the loadcheck margin
  const tooHeavy = usable.some((s) => s.Reps < repRange.min || (s.RIR != null && s.RIR < targetRir.min - margin));
  const hold = (/** @type {string} */ note) => ({ weight: load, repTarget: repRange.max, basis: 'hold', note });

  if (tooHeavy) {
    // one plate step down (assisted: more assistance); never negative for loaded exercises; a reduction is no progression, so pain mode does not block it
    const down = assisted ? load - params['inc.assisted'] : Math.max(load - plateStep, 0);
    return { weight: down, repTarget: repRange.min, basis: 'too_heavy', note: 'last session clearly too heavy: one plate step down, reps from bottom' };
  }
  if (!atTop) return hold('upper end not reached at target RIR in all sets');
  if (flags.painMode) return hold('pain mode: no increase');

  if (assisted) {
    const next = Math.min(load + params['inc.assisted'], 0 /* assistance cannot go past bodyweight */);
    return { weight: next, repTarget: repRange.min, basis: 'assisted', note: 'assistance reduced' };
  }
  return { weight: load + plateStep, repTarget: repRange.min, basis: 'double_progression', note: 'upper end reached: one plate step up, reps from bottom' };
}

if (typeof module !== 'undefined') module.exports = { nextLoad };
