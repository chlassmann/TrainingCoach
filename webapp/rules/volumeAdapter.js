// @ts-check
'use strict';
/**
 * MIG-22/23 data adapter: Sheet tables (Sets, ExerciseAlias, ExerciseMuscle, RuleParams as header+rows) -> volumeWeek input,
 * and volumeAllWeeks = volumeWeek for every Fri-Thu week found in Sets (cross check against the Python oracle, MIG-23).
 * Pure: no Sheet, no clock (the caller injects `now` for timings). Date cells may be strings or Date objects
 * (Sheets turns "2026-06-19" into a Date); Date objects need `formatDate` (Apps Script: Utilities.formatDate in the sheet time zone).
 */
const { volumeWeek, weekOf } = require('./volumeWeek.js');

/** @typedef {{header: string[], rows: any[][]}|any[][]} Table  2-D array incl. header row, or {header, rows} */

/** @param {Table} t @returns {Record<string, any>[]} rows keyed by header name; blank trailing rows dropped */
function tableObjects(t) {
  const all = Array.isArray(t) ? t : [t.header, ...t.rows];
  const header = all[0].map((/** @type {any} */ h) => String(h).trim());
  return all.slice(1)
    .filter((r) => r.some((/** @type {any} */ c) => c !== '' && c != null))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
}

/**
 * Normalizes any sheet date cell to ISO yyyy-mm-dd. Accepts Date objects (need formatDate for the time zone),
 * ISO text (with or without time part) and German text dates dd.mm.yyyy — a hand-typed "04.12.2026" must not
 * silently drop the row (that is how a whole HorizonTargets week disappeared once). Throws only when the
 * value is no date at all, so callers can skip exactly those rows.
 * @param {any} v @param {(d: any) => string=} formatDate @returns {string} ISO yyyy-mm-dd
 */
function isoDateCell(v, formatDate) {
  if (v != null && typeof v === 'object' && typeof v.getTime === 'function') {
    if (!formatDate) throw new Error('Date cell without formatDate (time zone needed)');
    return formatDate(v);
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (m) {
    const iso = m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
    const d = new Date(Date.parse(iso + 'T00:00:00Z'));
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) throw new Error('not a real date: ' + JSON.stringify(s));
    return iso;
  }
  throw new Error('not an ISO date: ' + JSON.stringify(s));
}

/** @param {any} v @returns {number|null} */
const numOrNull = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

/**
 * @param {{Sets: Table, ExerciseAlias: Table, ExerciseMuscle: Table, RuleParams: Table}} tables
 * @param {{formatDate?: (d: any) => string, useSheetWeekStart?: boolean}=} opts
 *   useSheetWeekStart false (default) = bucket by the natural Fri-Thu week of Date, like the Python oracle (WeekOverride
 *   rows keep their own Sets.Week_Start, reported separately as weekStartMismatch).
 */
function buildVolumeInput(tables, opts) {
  const o = opts || {};
  const params = /** @type {Record<string, any>} */ ({});
  for (const r of tableObjects(tables.RuleParams)) {
    if (r.Status !== '' && r.Status !== 'active') continue;
    params[String(r.Param_ID)] = Number(r.Value);
  }
  const aliasMap = /** @type {Record<string, string>} */ ({});
  for (const r of tableObjects(tables.ExerciseAlias)) aliasMap[String(r.Alias_Norm).trim().toLowerCase()] = String(r.Exercise_ID);
  const exerciseMap = /** @type {Record<string, {direct: string[], indirect: string[]}>} */ ({});
  for (const r of tableObjects(tables.ExerciseMuscle)) {
    const e = exerciseMap[r.Exercise_ID] || (exerciseMap[r.Exercise_ID] = { direct: [], indirect: [] });
    (r.Role === 'indirect' ? e.indirect : e.direct).push(String(r.Muscle));
  }
  let weekStartMismatch = 0;
  const rows = tableObjects(tables.Sets).map((r) => {
    const date = isoDateCell(r.Date, o.formatDate);
    const sheetWeek = r.Week_Start === '' ? null : isoDateCell(r.Week_Start, o.formatDate);
    if (sheetWeek && sheetWeek !== weekOf(date)) weekStartMismatch++;
    return {
      Set_ID: String(r.Set_ID), Granularity: String(r.Granularity), Date: date, Exercise_ID: String(r.Exercise_ID || ''),
      Exercise_Typed: String(r.Exercise_Typed || ''), Sets_Count: numOrNull(r.Sets_Count) || 0, Role: String(r.Role), Status: String(r.Status),
      RIR: numOrNull(r.RIR), Supersedes_ID: r.Supersedes_ID === '' ? null : String(r.Supersedes_ID),
      Week_Start: o.useSheetWeekStart ? sheetWeek : null,
    };
  });
  return { rows, aliasMap, exerciseMap, params, weekStartMismatch };
}

/**
 * Fractional hard sets per muscle group for every week of the history.
 * @param {Parameters<typeof buildVolumeInput>[0]} tables
 * @param {{formatDate?: (d: any) => string, useSheetWeekStart?: boolean, now?: () => number}=} opts
 * @returns {{weeks: Record<string, Record<string, number>>, callMs: Record<string, number>, unmapped: string[], weekStartMismatch: number, sheetRows: number}}
 */
function volumeAllWeeks(tables, opts) {
  const now = (opts && opts.now) || Date.now;
  const { rows, aliasMap, exerciseMap, params, weekStartMismatch } = buildVolumeInput(tables, opts);
  const starts = [...new Set(rows.map((r) => (r.Week_Start || weekOf(r.Date))))].sort();
  const weeks = /** @type {Record<string, Record<string, number>>} */ ({});
  const callMs = /** @type {Record<string, number>} */ ({});
  const unmapped = new Set();
  for (const weekStart of starts) {
    const t0 = now();
    const out = volumeWeek({ rows, aliasMap, exerciseMap, weekStart }, params);
    callMs[weekStart] = now() - t0;
    weeks[weekStart] = Object.fromEntries(Object.entries(out.byGroup).sort(([a], [b]) => (a < b ? -1 : 1)));
    out.unmapped.forEach((u) => unmapped.add(u));
  }
  return { weeks, callMs, unmapped: [...unmapped].sort(), weekStartMismatch, sheetRows: rows.length };
}

if (typeof module !== 'undefined') module.exports = { tableObjects, isoDateCell, buildVolumeInput, volumeAllWeeks };
