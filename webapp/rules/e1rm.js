// @ts-check
'use strict';
/** RM-08 e1RM: Epley with RIR correction, weight x (1 + (reps + rir) / 30). Null RIR counts as 0 (D50). */

/**
 * @param {{weight:number, reps:number, rir:number|null|undefined}} input
 * @param {Record<string, number>} params needs `e1rm.max_reps_rir` (D65)
 * @returns {number|null} null when the set is not usable (reps + RIR above the limit, or no load/reps)
 */
function e1rm(input, params) {
  const { weight, reps } = input;
  const rir = input.rir == null ? 0 : input.rir;
  if (!(weight > 0) || !(reps > 0)) return null;
  if (reps + rir > params['e1rm.max_reps_rir']) return null;
  return weight * (1 + (reps + rir) / 30);
}

if (typeof module !== 'undefined') module.exports = { e1rm };
