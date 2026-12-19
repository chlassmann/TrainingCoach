// @ts-check
'use strict';
/**
 * RM-06 estimateMinutes: session duration estimate and over-cap suggestions (D55, D70).
 * All numbers come from `params` (RuleParams): time.cap.weekday/weekend, est.multi.min, est.iso.min,
 * est.superset_round.min, est.overhead.min. Since D189, only the centrally gated
 * `learning.runtime.calibration.min` additive value is applied, clamped to ±10 minutes and ±20 % of the raw estimate.
 */

/**
 * @typedef {{exerciseId:string, kind:'multi'|'iso', sets:number, supersetGroup?:string|null, anchorTopSet?:boolean, group?:string}} PlanExercise
 * @typedef {{type:'pair_isolation'|'drop_set', target:string, with?:string, group?:string}} Suggestion
 */

/** First two letters of an English or German weekday name -> cap kind (CLAUDE.md: Mo-Fr / Sa-So). */
const DAY_KIND = {
  mo: 'weekday', tu: 'weekday', di: 'weekday', we: 'weekday', mi: 'weekday', th: 'weekday', do: 'weekday', fr: 'weekday',
  sa: 'weekend', su: 'weekend', so: 'weekend',
};

/**
 * @param {string} weekday e.g. Sat, Sa, Samstag, Mon, Montag
 * @returns {'weekday'|'weekend'|null} null = not a weekday name
 */
const dayKind = (weekday) => /** @type {Record<string,'weekday'|'weekend'>} */ (DAY_KIND)[String(weekday == null ? '' : weekday).trim().slice(0, 2).toLowerCase()] || null;

/** @param {PlanExercise} ex @param {Record<string, number>} params */
const soloRate = (ex, params) => (ex.kind === 'multi' ? params['est.multi.min'] : params['est.iso.min']);

/**
 * Minutes for a list of exercises. Superset members: paired rounds = smallest set count of the group,
 * surplus sets run solo at the exercise's own rate (D55).
 * @param {PlanExercise[]} exercises @param {Record<string, number>} params
 */
function minutesOf(exercises, params) {
  let minutes = params['est.overhead.min'];
  /** @type {Map<string, PlanExercise[]>} */
  const groups = new Map();
  for (const ex of exercises) {
    if (ex.supersetGroup) {
      const list = groups.get(ex.supersetGroup) || [];
      list.push(ex);
      groups.set(ex.supersetGroup, list);
    }
  }
  for (const ex of exercises) {
    const members = ex.supersetGroup ? groups.get(ex.supersetGroup) || [] : [];
    if (members.length < 2) minutes += ex.sets * soloRate(ex, params);
  }
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const rounds = Math.min(...members.map((m) => m.sets));
    minutes += rounds * params['est.superset_round.min'];
    for (const m of members) minutes += (m.sets - rounds) * soloRate(m, params);
  }
  return minutes;
}

/** @param {PlanExercise[]} exercises @param {Record<string, number>} params */
function calibratedMinutes(exercises, params) {
  const raw = minutesOf(exercises, params);
  const requested = Number(params['learning.runtime.calibration.min']);
  if (!Number.isFinite(requested) || requested === 0) return raw;
  const limit = Math.min(10, Math.abs(raw) * 0.2);
  return Math.max(0, raw + Math.max(-limit, Math.min(limit, requested)));
}

/**
 * Greedy suggestions to get under the cap: first pair unpaired isolation exercises, then drop sets
 * (never the anchor top set; group with the largest week buffer first, else the group with most planned sets).
 * @param {PlanExercise[]} exercises @param {number} cap @param {Record<string, number>} params
 * @param {Record<string, number>|undefined} weekBuffer
 * @returns {Suggestion[]}
 */
function suggest(exercises, cap, params, weekBuffer) {
  /** @type {Suggestion[]} */
  const out = [];
  const work = exercises.map((e) => ({ ...e }));
  const loose = work.filter((e) => e.kind === 'iso' && !e.supersetGroup);
  for (let i = 0; i + 1 < loose.length; i += 2) {
    const tag = 'pair_' + i;
    loose[i].supersetGroup = tag;
    loose[i + 1].supersetGroup = tag;
    out.push({ type: 'pair_isolation', target: loose[i].exerciseId, with: loose[i + 1].exerciseId });
  }
  const groupOf = (/** @type {PlanExercise} */ e) => e.group || e.exerciseId;
  while (calibratedMinutes(work, params) > cap) {
    const droppable = work.filter((e) => e.sets > 1);
    if (!droppable.length) break;
    /** @type {Map<string, number>} */
    const total = new Map();
    for (const e of work) total.set(groupOf(e), (total.get(groupOf(e)) || 0) + e.sets);
    const groupIds = [...new Set(droppable.map(groupOf))];
    const buf = (/** @type {string} */ g) => (weekBuffer && g in weekBuffer ? weekBuffer[g] : 0);
    groupIds.sort((a, b) => (weekBuffer ? buf(b) - buf(a) : 0) || (total.get(b) || 0) - (total.get(a) || 0));
    const g = groupIds[0];
    const pick = droppable.filter((e) => groupOf(e) === g).sort((a, b) => b.sets - a.sets)[0];
    pick.sets -= 1;
    out.push({ type: 'drop_set', target: pick.exerciseId, group: g });
  }
  return out;
}

/**
 * @param {{plan:{exercises:PlanExercise[]}, weekday:string, calibration?:any, weekBuffer?:Record<string, number>}} input
 * @param {Record<string, number>} params
 * @returns {{minutes:number, cap:number, over:boolean, suggestions:Suggestion[]}}
 */
function estimateMinutes(input, params) {
  const exercises = input.plan.exercises;
  const kind = dayKind(input.weekday);
  if (!kind) throw new Error('estimateMinutes: unknown weekday ' + JSON.stringify(input.weekday));
  const cap = kind === 'weekend' ? params['time.cap.weekend'] : params['time.cap.weekday'];
  const minutes = calibratedMinutes(exercises, params);
  const over = minutes > cap;
  return { minutes, cap, over, suggestions: over ? suggest(exercises, cap, params, input.weekBuffer) : [] };
}

if (typeof module !== 'undefined') module.exports = { estimateMinutes, dayKind };
