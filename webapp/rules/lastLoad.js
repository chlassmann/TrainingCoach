// @ts-check
'use strict';
/**
 * RM-02 lastLoad (D68, D25): all non-superseded sets of the most recent qualifying session.
 * Gym_Bound exercises (machine/cable) count only for the asked gym (gym-less rows are no anchor);
 * free-weight exercises count for any gym, including rows without Gym (those are cross-gym).
 * An exercise missing from exerciseMap counts as gym-bound.
 * E-9 (D137/D138/D142): with `equipmentId` + `deviceLinks` (GymEquipment rows) the lookup key becomes
 * (Exercise_ID, Equipment_ID) over all gyms whose link for that Equipment_ID is Load_Share=shared AND the
 * current gym is also shared; otherwise (Exercise_ID, Gym_ID) as before. Dumbbells/barbells/bodyweight keep
 * the always-shared rule regardless of Load_Share (pitfall "Filter blendet geteilte Ressourcen aus").
 * Historic rows without Equipment_ID fall back to gym-only (no guessing).
 * Calibration rows (New_Device) carry `calibration:true` per row. No params needed.
 */

/**
 * @typedef {{Set_ID:string, Granularity?:string, Date:string, Gym?:string, Exercise_ID:string, Set_No:number,
 *   Equipment_ID?:string, New_Device?:boolean, Supersedes_ID?:string, Status?:string, Role?:string}} SetRow
 */

/**
 * @param {{rows:SetRow[], exerciseKey:string, gym:string, exerciseMap:Record<string,{Equipment_Type?:string, Gym_Bound:boolean}>,
 *   equipmentId?:string, deviceLinks?:Array<{Gym_ID:string, Equipment_ID:string, Load_Share?:string}>}} input
 * @param {Record<string, number>} [_params] unused (RM-02 has no params)
 * @returns {{rows:Array<SetRow & {calibration:boolean}>, crossGym:boolean, found:boolean}}
 */
function lastLoad(input, _params) {
  const { rows, exerciseKey, gym, exerciseMap, equipmentId, deviceLinks } = input;
  // Unknown exercise (no map entry) is treated as gym-bound: the safe default for machines/cables (D68).
  const entry = exerciseMap[exerciseKey];
  const gymBound = entry ? !!entry.Gym_Bound : true;
  // E-9: dumbbells/barbells/bodyweight are always shared across gyms (KH/LH rule), independent of Load_Share.
  const type = entry && entry.Equipment_Type ? String(entry.Equipment_Type).toLowerCase() : '';
  const alwaysShared = !gymBound || type === 'dumbbell' || type === 'barbell' || type === 'bodyweight';
  // Shared-device lookup (D138/D142): only when the caller names the device AND the current gym's link for it
  // is confirmed `shared`; never inferred from manufacturer/model/presence.
  const eq = equipmentId ? String(equipmentId) : '';
  /** @type {Set<string>|null} */ let sharedGyms = null;
  if (eq && Array.isArray(deviceLinks)) {
    const mine = deviceLinks.find((l) => l.Equipment_ID === eq && l.Gym_ID === gym);
    if (mine && String(mine.Load_Share || '').toLowerCase() === 'shared') {
      sharedGyms = new Set(deviceLinks.filter((l) => l.Equipment_ID === eq && String(l.Load_Share || '').toLowerCase() === 'shared').map((l) => l.Gym_ID));
    }
  }
  const superseded = new Set(rows.filter((r) => r.Supersedes_ID).map((r) => r.Supersedes_ID));
  const qualifying = rows.filter((r) => {
    if (r.Exercise_ID !== exerciseKey ||
        (r.Granularity !== undefined && r.Granularity !== 'set') ||
        r.Status === 'skipped' || r.Role === 'warmup' || // only performed work sets can be the last load (D78)
        superseded.has(r.Set_ID)) return false;
    if (alwaysShared) return true; // free weights count for any gym, incl. rows without Gym
    if (sharedGyms) {
      // (Exercise_ID, Equipment_ID) over the shared gyms; historic rows without Equipment_ID stay gym-only (no guessing)
      return (r.Equipment_ID === eq && sharedGyms.has(r.Gym || '')) || (!r.Equipment_ID && r.Gym === gym);
    }
    return r.Gym === gym;
  });
  if (!qualifying.length) return { rows: [], crossGym: false, found: false };
  const latest = qualifying.reduce((d, r) => (r.Date > d ? r.Date : d), qualifying[0].Date);
  const session = qualifying
    .filter((r) => r.Date === latest)
    .sort((a, b) => a.Set_No - b.Set_No)
    .map((r) => ({ ...r, calibration: r.New_Device === true }));
  return { rows: session, crossGym: session.some((r) => r.Gym !== gym), found: true };
}

if (typeof module !== 'undefined') module.exports = { lastLoad };
