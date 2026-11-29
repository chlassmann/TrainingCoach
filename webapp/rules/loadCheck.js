// @ts-check
'use strict';
/**
 * E-6 load check (D132): after a logged working set, compare reps and RIR with the target and suggest a weight
 * for the REMAINING sets of this exercise. Pure rule: no clock, no I/O, every number comes from the input or `params`.
 *
 * Too heavy: reps < range.min OR RIR < targetRir.min - loadcheck.rir_margin -> one plate step down
 * (assisted: more assistance by `inc.assisted`) — also on back-off sets (D161: a back-off that misses the range is reduced too,
 * it just never gets a raise). Too light: reps >= range.max AND RIR > targetRir.max + margin
 * -> one plate step up (assisted: less assistance), suppressed for back-off sets, readiness C/3 and when the top-set rule
 * (D53/D66, flags.topSetForbidsRaise) forbids a raise. At most `loadcheck.max_changes` change per exercise+session,
 * at most one plate step, never negative. Missing RIR or unknown plate step -> no suggestion.
 */

/**
 * @typedef {{weight:number, reps:number, rir:number|null|undefined, role?:string, newDevice?:boolean}} LoadCheckSet
 * @typedef {{set:LoadCheckSet, repRange:{min:number, max:number}, targetRir:{min:number, max:number},
 *   equipment?:string, remainingSets?:number, changesThisSession?:number,
 *   flags?:{warmup?:boolean, newDevice?:boolean, backoff?:boolean, topSetForbidsRaise?:boolean},
 *   readiness?:string}} LoadCheckInput
 */

/**
 * @param {LoadCheckInput} input
 * @param {Record<string, number>} params needs `loadcheck.rir_margin`, `loadcheck.max_changes`, `inc.assisted`,
 *   and the plate step as `plate.step.<equipment>` (fallback `plate.step.default`)
 * @returns {{suggest:number|null, direction:'up'|'down'|null, reason_de:string}}
 */
function loadCheck(input, params) {
  const { set, repRange, targetRir } = input;
  const flags = input.flags || {};
  const noSuggest = (/** @type {string} */ reason_de) => ({ suggest: null, direction: null, reason_de });

  const role = String(set.role || '');
  if (role === 'warmup' || flags.warmup) return noSuggest('Aufwärmsatz: keine Lastanpassung');
  if (set.newDevice || flags.newDevice) return noSuggest('Kalibrierung am neuen Gerät: keine Lastanpassung');
  if (set.rir == null) return noSuggest('RIR fehlt: keine Empfehlung');

  // Plate step: this gym's step for the equipment, else the default; unknown -> no suggestion.
  const eqKey = input.equipment ? 'plate.step.' + input.equipment : null;
  const stepRaw = eqKey != null && typeof params[eqKey] === 'number' ? params[eqKey] : params['plate.step.default'];
  if (typeof stepRaw !== 'number' || !(stepRaw > 0)) return noSuggest('Plattenstufe unbekannt: keine Empfehlung');
  const step = stepRaw;

  const maxChanges = typeof params['loadcheck.max_changes'] === 'number' ? params['loadcheck.max_changes'] : 1;
  if ((input.changesThisSession || 0) >= maxChanges) return noSuggest('Diese Übung wurde heute schon angepasst');

  const margin = typeof params['loadcheck.rir_margin'] === 'number' ? params['loadcheck.rir_margin'] : 0;
  const assisted = set.weight < 0;
  const rir = /** @type {number} */ (set.rir);

  const tooHeavy = set.reps < repRange.min || rir < targetRir.min - margin;
  const tooLight = set.reps >= repRange.max && rir > targetRir.max + margin;

  if (tooHeavy) {
    // one step down; assisted: more assistance (more negative); never negative for loaded exercises
    const suggest = assisted ? set.weight - params['inc.assisted'] : Math.max(set.weight - step, 0);
    return { suggest, direction: 'down', reason_de: `Zu schwer (${set.reps} Wdh., RIR ${rir}, Ziel ${repRange.min}-${repRange.max} @ RIR ${targetRir.min}-${targetRir.max}): ${suggest} kg vorschlagen` };
  }
  if (tooLight) {
    if (role === 'backoff' || flags.backoff) return noSuggest('Back-off-Satz: wird nicht erhöht (D161)');
    const readiness = String(input.readiness || '').trim().toUpperCase(); // same normalisation as applyReadiness
    const tired = readiness[0] === 'C' || readiness[1] === '3';
    if (tired) return noSuggest('Readiness C/3: heute keine Hochstufung');
    if (flags.topSetForbidsRaise) return noSuggest('Top-Set-Regel (D53/D66) verbietet eine Erhöhung');
    // one step up; assisted: less assistance, never past bodyweight (0)
    const suggest = assisted ? Math.min(set.weight + params['inc.assisted'], 0) : set.weight + step;
    return { suggest, direction: 'up', reason_de: `Zu leicht (${set.reps} Wdh., RIR ${rir}, Ziel ${repRange.min}-${repRange.max} @ RIR ${targetRir.min}-${targetRir.max}): ${suggest} kg vorschlagen` };
  }
  return noSuggest(`Im Zielbereich (${set.reps} Wdh., RIR ${rir})`);
}

if (typeof module !== 'undefined') module.exports = { loadCheck };
