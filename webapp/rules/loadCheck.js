// @ts-check
'use strict';
/**
 * E-6 load check (D132): after a logged working set, compare reps and RIR with the target and suggest a weight
 * for the REMAINING sets of this exercise. Pure rule: no clock, no I/O, every number comes from the input or `params`.
 *
 * Step size (P8): `loadcheck.step_pct` percent of the logged weight (default 8), rounded to the plate step, at least one plate step.
 * The LAST set of an exercise is never checked (remainingSets === 0): it only feeds the next session (nextLoad). There is no per-session
 * change limit any more: every set but the last may adjust the remaining ones.
 *
 * Too heavy: reps < range.min OR RIR < targetRir.min - loadcheck.rir_margin -> one ~8 % step down
 * (assisted: more assistance by `inc.assisted`) — also on back-off sets (D161: a back-off that misses the range is reduced too,
 * it just never gets a raise). Too light: reps >= range.max AND RIR > targetRir.max + margin
 * -> one ~8 % step up (assisted: less assistance), suppressed for back-off sets, readiness C/3 and when the top-set rule
 * (D53/D66, flags.topSetForbidsRaise) forbids a raise. Never negative. Missing RIR or unknown plate step -> no suggestion.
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
 * @param {Record<string, number>} params needs `loadcheck.rir_margin`, `loadcheck.step_pct` (default 8), `inc.assisted`,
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

  if (input.remainingSets === 0) return noSuggest('Letzter Satz: keine Kontrolle, Ergebnis zählt für das nächste Mal');

  const pct = typeof params['loadcheck.step_pct'] === 'number' && params['loadcheck.step_pct'] > 0 ? params['loadcheck.step_pct'] : 8;
  /** @param {number} w @param {1|-1} dir percentage step of the logged weight, snapped to the plate step, never less than one plate step */
  const pctStep = (w, dir) => {
    const snapped = Math.round((w * (1 + dir * pct / 100)) / step) * step;
    const moved = dir > 0 ? Math.max(snapped, w + step) : Math.min(snapped, w - step);
    return Math.round(moved * 1000) / 1000;
  };

  const margin = typeof params['loadcheck.rir_margin'] === 'number' ? params['loadcheck.rir_margin'] : 0;
  const assisted = set.weight < 0;
  const rir = /** @type {number} */ (set.rir);

  const tooHeavy = set.reps < repRange.min || rir < targetRir.min - margin;
  const tooLight = set.reps >= repRange.max && rir > targetRir.max + margin;

  if (tooHeavy) {
    // one step down; assisted: more assistance (more negative); never negative for loaded exercises
    const suggest = assisted ? set.weight - params['inc.assisted'] : Math.max(pctStep(set.weight, -1), 0);
    return { suggest, direction: 'down', reason_de: `Zu schwer (${set.reps} Wdh., RIR ${rir}, Ziel ${repRange.min}-${repRange.max} @ RIR ${targetRir.min}-${targetRir.max}): ${suggest} kg vorschlagen` };
  }
  if (tooLight) {
    if (role === 'backoff' || flags.backoff) return noSuggest('Back-off-Satz: wird nicht erhöht (D161)');
    const readiness = String(input.readiness || '').trim().toUpperCase(); // same normalisation as applyReadiness
    const tired = readiness[0] === 'C' || readiness[1] === '3';
    if (tired) return noSuggest('Readiness C/3: heute keine Hochstufung');
    if (flags.topSetForbidsRaise) return noSuggest('Top-Set-Regel (D53/D66) verbietet eine Erhöhung');
    // one step up; assisted: less assistance, never past bodyweight (0)
    const suggest = assisted ? Math.min(set.weight + params['inc.assisted'], 0) : pctStep(set.weight, 1);
    return { suggest, direction: 'up', reason_de: `Zu leicht (${set.reps} Wdh., RIR ${rir}, Ziel ${repRange.min}-${repRange.max} @ RIR ${targetRir.min}-${targetRir.max}): ${suggest} kg vorschlagen` };
  }
  return noSuggest(`Im Zielbereich (${set.reps} Wdh., RIR ${rir})`);
}

if (typeof module !== 'undefined') module.exports = { loadCheck };
