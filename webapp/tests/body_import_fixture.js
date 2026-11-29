// @ts-check
'use strict';
/**
 * Offline fixture for the body import (D120): the model answer (AG-09 result after ShotCore.sanitizeResult) the 10 sample screenshots of 15.11.2026
 * would give: a measurements screen (no date), a weigh-in list with weight and body fat for 07.-14.11., a nutrition tracker (kcal/carbs/protein/fat,
 * year resolved by the server) for 07.-13.11. with TWO readings for 08.11. (plausible 3303 kcal and a data-entry error 9050 kcal / 1187 g protein).
 * The values are a transcription of the screenshots (untrusted data, used only as numbers). Not a live extraction: see docs/webapp/handoff/body-import-user-checks.md.
 */
/** @param {string} field @param {string|null} date @param {number} value @param {string} unit @param {number} confidence @returns {any} */
const v = (field, date, value, unit, confidence) => ({ field, date, value, unit, confidence, raw: String(value).replace('.', ',') + ' ' + unit });

/** @type {any[]} */
const values = [];
// measurements screen (undated)
values.push(v('waist_cm', null, 80, 'cm', 0.95), v('body_fat_pct', null, 7.7, '%', 0.9), v('chest_cm', null, 98, 'cm', 0.95), v('arm_cm', null, 31.5, 'cm', 0.95), v('thigh_cm', null, 48, 'cm', 0.95));
// weigh-in list (weight kg / body fat %)
for (const [d, kg, bf] of /** @type {Array<[string, number, number]>} */ ([['2026-11-14', 69.85, 7.7], ['2026-11-13', 69.5, 7.4], ['2026-11-12', 66.95, 6.0], ['2026-11-10', 68.95, 7.1], ['2026-11-09', 69.35, 7.2], ['2026-11-08', 68.7, 7.4], ['2026-11-07', 67.95, 6.7]])) {
  values.push(v('weight', d, kg, 'kg', 0.95), v('body_fat_pct', d, bf, '%', 0.9));
}
// nutrition tracker: date, kcal, carbs, protein, fat
for (const [d, k, c, p, f] of /** @type {Array<[string, number, number, number, number]>} */ ([['2026-11-13', 3203, 333, 242, 87], ['2026-11-12', 3138, 318, 227, 94], ['2026-11-11', 2871, 263, 192, 110], ['2026-11-10', 3329, 296, 190, 135], ['2026-11-09', 3065, 316, 217, 93], ['2026-11-08', 3303, 309, 216, 120], ['2026-11-07', 3293, 383, 197, 94]])) {
  values.push(v('kcal', d, k, 'kcal', 0.9), v('carbs_g', d, c, 'g', 0.9), v('protein_g', d, p, 'g', 0.9), v('fat_g', d, f, 'g', 0.9));
}
// the same day read twice (a second, wrong entry in the tracker)
values.push(v('kcal', '2026-11-08', 9050, 'kcal', 0.9), v('carbs_g', '2026-11-08', 651, 'g', 0.9), v('protein_g', '2026-11-08', 1187, 'g', 0.9), v('fat_g', '2026-11-08', 176, 'g', 0.9));

module.exports = { result: { source_app: 'Beispiel-Screenshots', unit_weight: 'kg', notes: [], values } };
