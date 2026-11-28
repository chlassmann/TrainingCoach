// @ts-check
'use strict';
/**
 * RM-04 topSetBackoff: back-off load from the ACTUAL top load, deviation rule, next-top hint (D54, D65, D66).
 * No numeric constants: every number comes from the input or `params`.
 */

/**
 * @param {{topSet:{weight:number,reps:number,rir:number}, anchorCfg:{plateStep:number, region:'upper'|'lower'},
 *   readiness?:string}} input
 * @param {Record<string, number>} params
 * @returns {{backoff:{weight:number, reps:string, sets:number, rir:string},
 *   nextTopHint:string|{kind:string, delta:number}|null, flag:'rir0'|'reps_low'|null}}
 */
function topSetBackoff(input, params) {
  const { topSet, anchorCfg } = input;
  const readiness = String(input.readiness || '').trim().toUpperCase(); // same normalisation as applyReadiness
  const assisted = topSet.weight < 0;
  /** @type {'rir0'|'reps_low'|null} */
  let flag = null;
  if (topSet.rir === 0) flag = 'rir0'; // rir0 wins over reps_low (D54)
  else if (topSet.reps < params['top.reps.min']) flag = 'reps_low';
  const pct = flag ? params['backoff.pct.deviation'] : params['backoff.pct.default'];

  // Assisted: back-offs keep the top-set assistance (never less assistance). Otherwise nearest plate step.
  const weight = assisted ? topSet.weight : Math.round((topSet.weight * pct) / anchorCfg.plateStep) * anchorCfg.plateStep;

  const range = (/** @type {string} */ a, /** @type {string} */ b) => `${params[a]}-${params[b]}`;
  const backoff = {
    weight,
    reps: range('backoff.reps.min', 'backoff.reps.max'),
    sets: params['backoff.sets'],
    rir: range('rir.multi.min', 'rir.multi.max'),
  };

  // Increase hint: top of the rep range reached at RIR above 0 (no deviation) and not a tired day (readiness C or 3).
  const tired = readiness[0] === 'C' || readiness[1] === '3';
  const trigger = !flag && topSet.reps >= params['top.reps.max'] && !tired;
  /** @type {string|{kind:string, delta:number}|null} */
  let nextTopHint = null;
  if (trigger) {
    if (assisted) nextTopHint = { kind: 'assist_delta', delta: -params['inc.assisted'] };
    else if (anchorCfg.region === 'lower') nextTopHint = `+${params['inc.top.lower.min']}-${params['inc.top.lower.max']} kg`;
    else nextTopHint = `+${params['inc.top.upper']} kg`;
  }
  return { backoff, nextTopHint, flag };
}

if (typeof module !== 'undefined') module.exports = { topSetBackoff };
