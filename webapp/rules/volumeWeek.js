// @ts-check
'use strict';
/**
 * RM-01 volumeWeek: fractional hard sets per muscle group for one training week (Fri-Thu), per session, with
 * cap/corridor flags (D69). Pure: no clock, no I/O. All thresholds come from `params` (RuleParams keys).
 */

const MS_PER_DAY = 86400000;
const DAYS_PER_WEEK = 7;
const FRIDAY = 5; // Date#getUTCDay() of the first day of the training week (calendar fact, CLAUDE.md "Fr-Do")
const WEEK_LAST_OFFSET = DAYS_PER_WEEK - 1;

/** @param {string} iso @returns {number} UTC midnight in ms */
const toMs = (iso) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
/** @param {number} ms @returns {string} */
const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Friday on or before the given ISO date. @param {string} iso */
function weekOf(iso) {
  const ms = toMs(iso);
  const dow = new Date(ms).getUTCDay();
  return toIso(ms - ((dow - FRIDAY + DAYS_PER_WEEK) % DAYS_PER_WEEK) * MS_PER_DAY);
}

/** RuleParams key of the weekly cap of a group (shared with validatePlan). @param {string} g */
const weekCapKey = (g) => 'cap.week.' + g.toLowerCase().replace(/ /g, '_');

/** Alias normalisation (FN-06): lower-case, trimmed, single spaces. */
const norm = (/** @type {any} */ s) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * @typedef {{Set_ID?:string, Granularity?:string, Date:string, Exercise_ID?:string, Exercise_Typed?:string,
 *   Sets_Count?:number, Role?:string, Status?:string, RIR?:number|null, Supersedes_ID?:string|null,
 *   Week_Start?:string|null}} SetRow
 * @param {{rows:SetRow[], aliasMap:Record<string,string>, exerciseMap:Record<string,{direct:string[],indirect:string[]}>,
 *   weekStart:string, asOf?:string}} input asOf = ISO date "today" supplied by the adapter; without it the week counts as running
 * @param {Record<string, any>} params hard_set.max_rir, indirect.weight, session.group_cap, corridor.ok.min/max,
 *   core_groups, cap.week.<group lower-case>
 * @returns {{byGroup:Record<string,number>, bySession:Record<string,Record<string,number>>, unmapped:string[],
 *   flags:Array<Record<string,any>>, partial:boolean}}
 */
function volumeWeek(input, params) {
  const { rows, aliasMap, exerciseMap, weekStart } = input;
  const superseded = new Set(rows.map((r) => r.Supersedes_ID).filter(Boolean));
  /** @type {Record<string,number>} */ const byGroup = {};
  /** @type {Record<string,Record<string,number>>} */ const bySession = {};
  const unmapped = new Set();

  /** @param {Record<string,number>} acc @param {string} g @param {number} v */
  const add = (acc, g, v) => { acc[g] = (acc[g] || 0) + v; };

  for (const r of rows) {
    if (r.Set_ID && superseded.has(r.Set_ID)) continue;
    if (r.Role === 'warmup' || r.Status === 'skipped') continue;
    if ((r.Week_Start || weekOf(r.Date)) !== weekStart) continue;
    const count = r.Granularity === 'legacy_exercise' ? (r.Sets_Count || 0) : 1;
    const id = r.Exercise_ID || aliasMap[norm(r.Exercise_Typed)];
    const ex = id ? exerciseMap[id] : undefined;
    if (!ex) { unmapped.add(r.Exercise_Typed || String(r.Exercise_ID)); continue; } // listed before the hard-set filter, like Python volume()
    if (r.RIR != null && r.RIR > params['hard_set.max_rir']) continue; // null RIR counts as hard (D69e)
    const day = r.Date.slice(0, 10);
    const sess = bySession[day] || (bySession[day] = {});
    for (const g of ex.direct) { add(byGroup, g, count); add(sess, g, count); }
    for (const g of ex.indirect) { add(byGroup, g, count * params['indirect.weight']); add(sess, g, count * params['indirect.weight']); }
  }

  const flags = [];
  // Session cap: core groups only when the adapter passes them (oracle: g in CORE); else every group.
  const capped = Array.isArray(params.core_groups) && params.core_groups.length ? new Set(params.core_groups) : null;
  for (const day of Object.keys(bySession).sort()) {
    for (const [group, value] of Object.entries(bySession[day])) {
      if (capped && !capped.has(group)) continue;
      if (value > params['session.group_cap']) flags.push({ type: 'group_over_session_cap', group, date: day, value, cap: params['session.group_cap'] });
    }
  }
  /** @param {string} g */
  const weekCap = (g) => params[weekCapKey(g)];
  for (const [group, value] of Object.entries(byGroup)) {
    const cap = weekCap(group);
    if (cap != null && value > cap) flags.push({ type: 'group_over_week_cap', group, value, cap });
  }

  const weekEnd = toIso(toMs(weekStart) + WEEK_LAST_OFFSET * MS_PER_DAY);
  const completed = typeof input.asOf === 'string' && input.asOf > weekEnd;
  if (completed) {
    for (const group of params.core_groups || []) {
      if (weekCap(group) != null) continue; // user-capped groups: upper bound only, no corridor (RM-01)
      const value = byGroup[group] || 0;
      if (value < params['corridor.ok.min']) flags.push({ type: 'week_out_of_corridor', group, value, bound: 'below', limit: params['corridor.ok.min'] });
      else if (value > params['corridor.ok.max']) flags.push({ type: 'week_out_of_corridor', group, value, bound: 'above', limit: params['corridor.ok.max'] });
    }
  }
  return { byGroup, bySession, unmapped: [...unmapped].sort(), flags, partial: !completed };
}

if (typeof module !== 'undefined') module.exports = { volumeWeek, weekOf, weekCapKey, MS_PER_DAY };
