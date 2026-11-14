// @ts-check
'use strict';
/**
 * MIG-46 retention core for Drive `screens/` (D32, D108). PURE: no Drive, no clock, no Sheet. The adapter (Api_retention.gs) passes the file list,
 * the confirmations and "today"; this module returns the file IDs to trash. Global `RetentionCore` (build.mjs ships server/*_core.js as RetentionCore.gs).
 *
 * Rule (02 section 5, retention period RETENTION_DAYS = 14 per D108):
 *   - file referenced by a confirmed package (BodyMetrics.Source = screenshot, Source_File_ID): expires RETENTION_DAYS after the confirmation,
 *     but never earlier than RETENTION_DAYS after the upload (anchor = later of confirmation date and upload date);
 *   - every other file (never confirmed, AG-09 result JSON, second/third image of a package): RETENTION_DAYS after the upload.
 * Safety: a missing/invalid/future date keeps the file; a file whose parent is not the screens folder is never selected.
 * Day granularity: dates are yyyy-mm-dd (a longer ISO timestamp is cut to its date). The file is due on day anchor + RETENTION_DAYS (boundary day included).
 */
var RetentionCore = (function () {
  var RETENTION_DAYS = 14;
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
   * @param {{files:ScreenFile[], screensFolderId:string, confirmations?:Confirmation[], todayIso:string, days?:number}} input
   * @returns {{delete:string[], keep:Array<{id:string, reason:string}>, error?:string}}
   */
  function selectExpired(input) {
    /** @type {{delete:string[], keep:Array<{id:string, reason:string}>, error?:string}} */
    var out = { delete: [], keep: [] };
    var days = input && input.days !== undefined ? input.days : RETENTION_DAYS;
    var todayN = dayNumber(input && input.todayIso);
    var files = input && Array.isArray(input.files) ? input.files : [];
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

  /**
   * BodyMetrics.Source_File_ID of MIG-44: `drive:<id>[,<id>[,<id>]]` (all image ids of a package); a bare `<id>` is still accepted.
   * @param {unknown} v @returns {{ids:string[], malformed:boolean}} ids = tokens that look like a Drive id; malformed = any token invalid (empty, odd characters, too long)
   */
  function parseSourceFileIds(v) {
    var s = String(v === undefined || v === null ? '' : v).trim();
    if (s.indexOf('drive:') === 0) s = s.slice(6);
    if (!s) return { ids: [], malformed: false };
    /** @type {string[]} */ var ids = [];
    var malformed = false;
    s.split(',').forEach(function (t) {
      t = t.trim();
      if (/^[A-Za-z0-9_-]{1,128}$/.test(t)) ids.push(t); else malformed = true;
    });
    return { ids: ids, malformed: malformed };
  }

  /**
   * Confirmations from BodyMetrics rows (objects keyed by header): only Source = screenshot with a Source_File_ID count; every listed id is confirmed by that package;
   * the confirmation date is the row's `Date`. Superseded rows still count (the package was confirmed once). A value with an invalid token is counted in `malformed`
   * and its valid-looking ids are NOT released to the upload rule (their confirmation date is withheld, so selectExpired keeps them).
   * @param {Array<Object<string, any>>} rows @returns {{confirmations:Confirmation[], malformed:number}}
   */
  function confirmationsFromBodyRows(rows) {
    /** @type {Confirmation[]} */
    var out = [];
    var malformed = 0;
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (!r || String(r.Source).trim() !== 'screenshot') return;
      var p = parseSourceFileIds(r.Source_File_ID);
      if (p.malformed) malformed++;
      var date = !p.malformed && typeof r.Date === 'string' ? r.Date : null;
      p.ids.forEach(function (id) { out.push({ fileId: id, confirmedIso: date }); });
    });
    return { confirmations: out, malformed: malformed };
  }

  return { RETENTION_DAYS: RETENTION_DAYS, dayNumber: dayNumber, selectExpired: selectExpired, parseSourceFileIds: parseSourceFileIds, confirmationsFromBodyRows: confirmationsFromBodyRows };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = RetentionCore; // Node tests only; inert in Apps Script
