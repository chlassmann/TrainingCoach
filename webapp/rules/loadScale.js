// @ts-check
'use strict';
/**
 * P8 max-load mode (RM-17 applyLoadScale): after a measured new baseline of an exercise, every EARLIER working weight of that
 * exercise counts as weight x (new e1RM / old e1RM), so lastLoad, progression and e1RM trends continue on the new basis.
 * A scale is an event {exerciseId, date, factor}; it applies to rows dated strictly before `date` (the event day is already the new basis).
 * Several scales compound. Scaled weights round to the plate step (default 0.5 kg; opts.plateStep maps Exercise_ID -> step).
 * PURE: returns copies, never mutates the input rows. Weight_Raw of a scaled row becomes the scaled number (the text of an
 * old load no longer says what the load counts as today); rows without Weight_Kg are left alone.
 */

/**
 * @typedef {{exerciseId:string, date:string, factor:number}} LoadScale
 */

/**
 * @template {{Date?:string, Exercise_ID?:string, Weight_Kg?:number|null, Weight_Raw?:string}} R
 * @param {R[]} rows
 * @param {LoadScale[]} scales
 * @param {{plateStep?:Record<string, number>}} [opts]
 * @returns {R[]}
 */
function applyLoadScale(rows, scales, opts) {
  const valid = (scales || []).filter((s) => s && s.exerciseId && /^\d{4}-\d{2}-\d{2}$/.test(String(s.date)) && Number.isFinite(s.factor) && s.factor > 0);
  if (!valid.length) return rows;
  const steps = (opts && opts.plateStep) || {};
  return rows.map((r) => {
    if (typeof r.Weight_Kg !== 'number' || !Number.isFinite(r.Weight_Kg)) return r;
    let factor = 1;
    for (const s of valid) if (s.exerciseId === r.Exercise_ID && String(r.Date || '') < s.date) factor *= s.factor;
    if (factor === 1) return r;
    const step = steps[String(r.Exercise_ID)] > 0 ? steps[String(r.Exercise_ID)] : 0.5;
    const w = Math.round((r.Weight_Kg * factor) / step) * step;
    const scaled = Math.round(w * 1000) / 1000;
    return Object.assign({}, r, { Weight_Kg: scaled, Weight_Raw: String(scaled) });
  });
}

if (typeof module !== 'undefined') module.exports = { applyLoadScale };
