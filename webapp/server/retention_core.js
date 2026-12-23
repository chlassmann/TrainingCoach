// @ts-check
'use strict';
/**
 * MIG-46 retention core for Drive `screens/` (D32, D108). PURE: no Drive, no clock, no Sheet. The adapter (Api_retention.gs) passes the file list,
 * the confirmations and "today"; this module returns the file IDs to trash. Global `RetentionCore` (build.mjs ships server/*_core.js as RetentionCore.gs).
 *
 * Rule (02 section 5, retention period RETENTION_DAYS = 14 per D108):
 *   - file referenced by a confirmed package (BodyMetrics.Source = screenshot, Source_File_ID): expires RETENTION_DAYS after the confirmation,
 *     but never earlier than RETENTION_DAYS after the upload (anchor = later of confirmation date and upload date);
 *   - every id listed in a confirmed package counts (MIG-44 writes `drive:<id>[,<id>]`); every other file (never confirmed, orphan of an upload race,
 *     AG-09 result JSON): RETENTION_DAYS after the upload.
 *   - fail closed: a package row whose Source_File_ID or Date cannot be read holds every id-like substring of that row; a value as long as the writer's
 *     200-character cap may be cut mid-id, so the whole run deletes nothing (`blockAll`).
 * Safety: a missing/invalid/future date keeps the file; a file whose parent is not the screens folder is never selected.
 * Day granularity: dates are yyyy-mm-dd (a longer ISO timestamp is cut to its date). The file is due on day anchor + RETENTION_DAYS (boundary day included).
 */
var RetentionCore = (function () {
  var RETENTION_DAYS = 14;
  var LOG_RETENTION_DAYS = 14;  // AppLog: pure debug log (Gemini feedback 26.11.2026)
  var OPS_RETENTION_DAYS = 60;  // OpsDedup: replay protection; 60 d > Sets window (800 rows ~ 6-7 weeks), so a deleted op is always outside the replay window
  var CHATLOG_RETENTION_DAYS = 90; // ChatLog (P4-12): inert core default — the runtime source is Config chatlog_retention_days, and WITHOUT that key the adapter deletes nothing (opt-in)
  var DAY_MS = 86400000;

  /** @param {unknown} v @returns {number|null} UTC day number of a yyyy-mm-dd prefix, null if not a real calendar date */
  function dayNumber(v) {
    if (typeof v !== 'string') return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(v);
    if (!m) return null;
    var t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    var d = new Date(t);
    if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
    return Math.round(t / DAY_MS);
  }

  /**
   * @typedef {{id:string, createdIso?:string|null, parentIds?:string[]}} ScreenFile
   * @typedef {{fileId:string, confirmedIso?:string|null}} Confirmation
   * @param {{files:ScreenFile[], screensFolderId:string, confirmations?:Confirmation[], todayIso:string, days?:number, blockAll?:boolean}} input
   * @returns {{delete:string[], keep:Array<{id:string, reason:string}>, error?:string}}
   */
  function selectExpired(input) {
    /** @type {{delete:string[], keep:Array<{id:string, reason:string}>, error?:string}} */
    var out = { delete: [], keep: [] };
    var days = input && input.days !== undefined ? input.days : RETENTION_DAYS;
    var todayN = dayNumber(input && input.todayIso);
    var files = input && Array.isArray(input.files) ? input.files : [];
    if (input && input.blockAll) {
      out.error = 'Gesperrt: ein Source_File_ID-Wert ist möglicherweise abgeschnitten.';
      files.forEach(function (f) { out.keep.push({ id: String(f && f.id), reason: 'blocked' }); });
      return out;
    }
    if (todayN === null || !input.screensFolderId || typeof days !== 'number' || !isFinite(days) || days < 1 || Math.floor(days) !== days) {
      out.error = 'Eingabe ungültig (Datum, Ordner oder Frist).';
      files.forEach(function (f) { out.keep.push({ id: String(f && f.id), reason: 'input_invalid' }); });
      return out;
    }
    var today = /** @type {number} */ (todayN);
    /** @type {Object<string, number>} latest valid confirmation day per file id (own-property map; ids are not trusted as keys) */
    var conf = Object.create(null);
    var badConf = Object.create(null); // confirmed file whose confirmation date is unreadable: keep it (never fall back to the earlier upload anchor)
    (Array.isArray(input.confirmations) ? input.confirmations : []).forEach(function (c) {
      var d = c && c.fileId ? dayNumber(c.confirmedIso) : null;
      if (d === null) { if (c && c.fileId) badConf[c.fileId] = true; return; }
      if (conf[c.fileId] === undefined || d > conf[c.fileId]) conf[c.fileId] = d;
    });
    files.forEach(function (f) {
      try {
        var id = f && typeof f.id === 'string' ? f.id : '';
        if (!id) return;
        if (!Array.isArray(f.parentIds) || f.parentIds.indexOf(input.screensFolderId) < 0) { out.keep.push({ id: id, reason: 'not_in_screens' }); return; }
        if (f.parentIds.length !== 1) { out.keep.push({ id: id, reason: 'shared' }); return; } // trashing a multi-parent file would remove it from the other folders too
        if (badConf[id]) { out.keep.push({ id: id, reason: 'confirmation_date_invalid' }); return; }
        var up = dayNumber(f.createdIso);
        if (up === null) { out.keep.push({ id: id, reason: 'no_date' }); return; }
        var anchor = conf[id] !== undefined ? Math.max(conf[id], up) : up;
        if (anchor > today) { out.keep.push({ id: id, reason: 'future_date' }); return; }
        if (today - anchor >= days) out.delete.push(id);
        else out.keep.push({ id: id, reason: conf[id] !== undefined ? 'confirmed_not_due' : 'not_due' });
      } catch { out.keep.push({ id: String(f && f.id), reason: 'bad_row' }); } // one bad row never aborts the batch
    });
    return out;
  }

  var ID_TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
  var VALUE_CAP = 200; // ApiCore.safeText cap of the writer (screens_core.js): a value this long may have lost the end of its last id

  /**
   * BodyMetrics.Source_File_ID of MIG-44: `drive:<id>[,<id>[,<id>]]` (all image ids of a package); a bare `<id>` is still accepted.
   * Strict: ids separated by commas only, one optional `drive:` prefix (any case). Anything else is `malformed`; then `held` lists every id-like substring
   * (maximal run of [A-Za-z0-9_-], without the word "drive") so a pasted URL or a mangled list still protects its files.
   * @param {unknown} v @returns {{ids:string[], malformed:boolean, truncated:boolean, held:string[]}}
   */
  function parseSourceFileIds(v) {
    var raw = String(v === undefined || v === null ? '' : v);
    var s = raw.trim();
    var truncated = raw.length >= VALUE_CAP;
    /** @type {string[]} */ var held = [];
    (s.match(/[A-Za-z0-9_-]+/g) || []).forEach(function (t) { if (t.toLowerCase() !== 'drive' && held.indexOf(t) < 0) held.push(t); });
    if (/^drive:/i.test(s)) s = s.slice(6);
    if (!s) return { ids: [], malformed: false, truncated: false, held: [] };
    /** @type {string[]} */ var ids = [];
    var malformed = truncated;
    s.split(',').forEach(function (t) {
      t = t.trim();
      if (ID_TOKEN.test(t) && t.toLowerCase() !== 'drive') { if (ids.indexOf(t) < 0) ids.push(t); } else malformed = true;
    });
    return { ids: ids, malformed: malformed, truncated: truncated, held: held };
  }

  /**
   * Confirmations from BodyMetrics rows (objects keyed by header): every row with a Source_File_ID counts (whatever its Source); every listed id is confirmed by that package;
   * the confirmation date is the row's `Date`. Superseded rows still count (the package was confirmed once). A malformed value is reported in `malformedRows`
   * (row index in `rows` and its Date) and ALL its id-like substrings are held (confirmedIso null, so selectExpired keeps them); `blockAll` when a value looks truncated.
   * @param {Array<Object<string, any>>} rows @returns {{confirmations:Confirmation[], malformedRows:Array<{index:number, date:string}>, blockAll:boolean}}
   */
  function confirmationsFromBodyRows(rows) {
    /** @type {Confirmation[]} */
    var out = [];
    /** @type {Array<{index:number, date:string}>} */
    var bad = [];
    var blockAll = false;
    (Array.isArray(rows) ? rows : []).forEach(function (r, index) {
      if (!r) return;
      var p = parseSourceFileIds(r.Source_File_ID); // any row with an id counts, whatever its Source says (the writer does not tie them together)
      if (typeof r.Source_File_ID === 'number') blockAll = true; // a numeric cell lost its exact digits
      if (p.truncated) blockAll = true;
      if (p.malformed || (p.ids.length && dayNumber(r.Date) === null)) bad.push({ index: index, date: typeof r.Date === 'string' ? r.Date : '?' }); // unreadable Date: files stay held, but the adapter logs why
      var date = !p.malformed && typeof r.Date === 'string' ? r.Date : null;
      (p.malformed ? p.held : p.ids).forEach(function (id) { out.push({ fileId: id, confirmedIso: date }); });
    });
    return { confirmations: out, malformedRows: bad, blockAll: blockAll };
  }

  /**
   * Sheet-row retention (AppLog Ts, OpsDedup Processed_At): a row is due when its date is >= days before today (boundary day included).
   * Completely empty rows are deleted; otherwise unreadable, missing or future dates are kept. Invalid input keeps every row and reports an error.
   * @param {{rows:Array<Record<string, any>>, dateHeader:string, todayIso:string, days:number}} input
   * @returns {{deleteIdx:number[], keepCount:number, error?:string}} deleteIdx = 0-based indexes into `rows` (the caller maps them to sheet rows: +2 for header + 1-based)
   */
  function selectExpiredRows(input) {
    /** @type {{deleteIdx:number[], keepCount:number, error?:string}} */
    var out = { deleteIdx: [], keepCount: 0 };
    var rows = input && Array.isArray(input.rows) ? input.rows : [];
    var todayN = dayNumber(input && input.todayIso);
    var days = input && input.days;
    if (todayN === null || typeof input.dateHeader !== 'string' || !input.dateHeader || typeof days !== 'number' || !isFinite(days) || days < 1 || Math.floor(days) !== days) {
      out.error = 'Eingabe ungültig (Datum, Spalte oder Frist).';
      out.keepCount = rows.length;
      return out;
    }
    var today = /** @type {number} */ (todayN);
    rows.forEach(function (r, i) {
      var row = r || {}, keys = Object.keys(row);
      if (keys.length > 0 && keys.every(function (k) { return row[k] === '' || row[k] === null || row[k] === undefined; })) {
        out.deleteIdx.push(i);
        return;
      }
      var d = dayNumber(row[/** @type {string} */ (input.dateHeader)]);
      if (d === null || d > today) { out.keepCount++; return; } // fail closed: never delete on an unreadable or future date
      if (today - d >= /** @type {number} */ (days)) out.deleteIdx.push(i);
      else out.keepCount++;
    });
    return out;
  }

  return { RETENTION_DAYS: RETENTION_DAYS, LOG_RETENTION_DAYS: LOG_RETENTION_DAYS, OPS_RETENTION_DAYS: OPS_RETENTION_DAYS, CHATLOG_RETENTION_DAYS: CHATLOG_RETENTION_DAYS, /* P4-12: inert core default, the adapter deletes nothing without the Config key */ dayNumber: dayNumber, selectExpired: selectExpired, selectExpiredRows: selectExpiredRows, parseSourceFileIds: parseSourceFileIds, confirmationsFromBodyRows: confirmationsFromBodyRows };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = RetentionCore; // Node tests only; inert in Apps Script
