// @ts-check
'use strict';
/**
 * RM-02 lastLoad (D68, D25): all non-superseded sets of the most recent qualifying session.
 * Gym_Bound exercises (machine/cable) count only for the asked gym (gym-less rows are no anchor);
 * free-weight exercises count for any gym, including rows without Gym (those are cross-gym).
 * An exercise missing from exerciseMap counts as gym-bound.
 * Calibration rows (New_Device) carry `calibration:true` per row. No params needed.
 */

/**
 * @typedef {{Set_ID:string, Granularity?:string, Date:string, Gym?:string, Exercise_ID:string, Set_No:number,
 *   New_Device?:boolean, Supersedes_ID?:string, Status?:string, Role?:string}} SetRow
 */

/**
 * @param {{rows:SetRow[], exerciseKey:string, gym:string, exerciseMap:Record<string,{Equipment_Type?:string, Gym_Bound:boolean}>}} input
 * @param {Record<string, number>} [_params] unused (RM-02 has no params)
 * @returns {{rows:Array<SetRow & {calibration:boolean}>, crossGym:boolean, found:boolean}}
 */
function lastLoad(input, _params) {
  const { rows, exerciseKey, gym, exerciseMap } = input;
  // Unknown exercise (no map entry) is treated as gym-bound: the safe default for machines/cables (D68).
  const entry = exerciseMap[exerciseKey];
  const gymBound = entry ? !!entry.Gym_Bound : true;
  const superseded = new Set(rows.filter((r) => r.Supersedes_ID).map((r) => r.Supersedes_ID));
  const qualifying = rows.filter((r) =>
    r.Exercise_ID === exerciseKey &&
    (r.Granularity === undefined || r.Granularity === 'set') &&
    r.Status !== 'skipped' && r.Role !== 'warmup' && // only performed work sets can be the last load (D78)
    !superseded.has(r.Set_ID) &&
    (!gymBound || r.Gym === gym));
  if (!qualifying.length) return { rows: [], crossGym: false, found: false };
  const latest = qualifying.reduce((d, r) => (r.Date > d ? r.Date : d), qualifying[0].Date);
  const session = qualifying
    .filter((r) => r.Date === latest)
    .sort((a, b) => a.Set_No - b.Set_No)
    .map((r) => ({ ...r, calibration: r.New_Device === true }));
  return { rows: session, crossGym: session.some((r) => r.Gym !== gym), found: true };
}

if (typeof module !== 'undefined') module.exports = { lastLoad };
