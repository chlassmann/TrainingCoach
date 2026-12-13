// @ts-check
'use strict';
/**
 * D177 Drive-CSV import core (pure, Node-tested). The third-party "Health Sync" app keeps writing its Health Connect exports
 * as CSVs into one Drive folder (per-category subfolders); this module parses those CSVs and maps them onto the D120/D121
 * per-day body_week payload (BodyMetrics.Days_Json keys), so the web app reads the data FROM Drive instead of relying on a
 * phone-side sync. The Apps Script adapter (Api_drive_import.gs) scans the folder and feeds collect()/buildOps(); the ops go
 * through the normal Api_batchWriteImpl_ path, so D121 per-day merge, RANGE validation, plausibility, lock and OpsDedup
 * replay all apply unchanged. Categories without a Days_Json field (Puls, Sauerstoffsättigung, Verbrannte Energie) are
 * counted and skipped, never imported.
 * Global `DriveImportCore` (build.mjs ships server/drive_import_core.js as DriveImportCore.gs).
 */
var DriveImportCore = (function () {
  /** Source value for body_week ops built from Drive CSVs (enum in schema/tabs.json TAB-16 Source, validated in ScreensCore). */
  var SOURCE = 'healthsync';
  /** Max Drive file ids per op (ShotCore.MAX_SOURCE_IDS = 5: retention blocks deletion at 200 chars). */
  var MAX_SOURCE_IDS = 5;
  var OP_PREFIX = 'drivehs-';

  /**
   * Minimal RFC-4180 CSV parser (quoted fields, "" escape, CRLF/LF). Pure so the Node tests need no Utilities.parseCsv.
   * @param {string} text @returns {string[][]} rows of raw fields (header first)
   */
  function parseCsv(text) {
    /** @type {string[][]} */ var rows = [];
    /** @type {string[]} */ var row = [];
    var field = '', inQ = false, i = 0;
    var s = String(text == null ? '' : text).replace(/^\uFEFF/, ''); // strip BOM
    function endField() { row.push(field); field = ''; }
    function endRow() { endField(); rows.push(row); row = []; }
    while (i < s.length) {
      var c = s[i];
      if (inQ) {
        if (c === '"') { if (s[i + 1] === '"') { field += '"'; i += 2; continue; } inQ = false; i++; continue; }
        field += c; i++; continue;
      }
      if (c === '"') { inQ = true; i++; continue; }
      if (c === ',') { endField(); i++; continue; }
      if (c === '\n') { endRow(); i++; continue; }
      if (c === '\r') { i++; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length) endRow();
    return rows;
  }

  /**
   * Health Sync date cell: "2026.12.10 05:54:50", "2026-12-10 05:54:50" or "2026.12.10 00.00" -> ISO day.
   * Both separators occur in the exports (dot in older Health Sync builds, dash in newer Health Connect ones);
   * an unknown format returns '' so the row is skipped, never misread. @param {string} s @returns {string} yyyy-mm-dd or ''
   */
  function dateIso(s) {
    var m = /^(\d{4})[.-](\d{2})[.-](\d{2})/.exec(String(s || '').trim());
    if (!m) return '';
    return m[1] + '-' + m[2] + '-' + m[3];
  }

  /**
   * Health Sync number cell: decimal point ("69.65", "293.2799987792969") or German decimal comma; quoted values arrive unquoted from
   * parseCsv. @param {string} s @returns {number|null}
   */
  function num(s) {
    if (s == null) return null;
    var t = String(s).trim();
    if (t === '' || t.toLowerCase() === 'null') return null;
    if (t.indexOf(',') >= 0 && t.indexOf('.') < 0) t = t.replace(',', '.');
    var n = Number(t);
    return isFinite(n) ? n : null;
  }

  /** @param {string} folderName @returns {'gewicht'|'ernaehrung'|'schlaf'|'schritte'|null} the importable category, null = no Days_Json field */
  function categoryOfFolder(folderName) {
    var n = String(folderName || '').toLowerCase();
    if (n.indexOf('gewicht') >= 0) return 'gewicht';
    if (n.indexOf('ernährung') >= 0 || n.indexOf('ernaehrung') >= 0) return 'ernaehrung';
    if (n.indexOf('schlaf') >= 0) return 'schlaf';
    if (n.indexOf('schritte') >= 0) return 'schritte';
    return null; // Puls, Sauerstoffsättigung, Verbrannte Energie: no BodyMetrics field, skipped on purpose
  }

  /**
   * @param {string[][]} rows parsed CSV @param {string} colName header name @returns {number} column index or -1
   */
  function col(rows, colName) { return rows.length ? rows[0].indexOf(colName) : -1; }

  /**
   * Parses one category's files into per-day values.
   * @param {'gewicht'|'ernaehrung'|'schlaf'|'schritte'} cat
   * @param {Array<{fileId:string, fileName?:string, text:string}>} files
   * @returns {{days:Record<string, Record<string, number>>, fileIds:string[]}} fileIds = the files that contributed a value
   */
  function parseCategory(cat, files) {
    /** @type {Record<string, Record<string, number>>} */ var days = {};
    /** @type {string[]} */ var fileIds = [];
    files.forEach(function (f) {
      var rows = parseCsv(f.text);
      if (rows.length < 2) return;
      var used = false;
      if (cat === 'gewicht') used = parseGewicht(rows, f.fileId, days);
      else if (cat === 'ernaehrung') used = parseErnaehrung(rows, f.fileId, days);
      else if (cat === 'schlaf') used = parseSchlaf(rows, f.fileId, days);
      else if (cat === 'schritte') used = parseSchritte(rows, f.fileId, days);
      if (used) fileIds.push(f.fileId);
    });
    return { days: days, fileIds: fileIds };
  }

  /** Gewicht CSV: one weighing per row; Datum/Zeit, Gewicht, Körperfettanteil, Muskelmasse. Several rows a day: the latest Zeit wins
   * (row order in the file is not guaranteed to be chronological). @param {string[][]} rows @param {string} fileId @param {Record<string, Record<string, number>>} days @returns {boolean} */
  function parseGewicht(rows, fileId, days) {
    var cD = col(rows, 'Datum'), cT = col(rows, 'Zeit'), cG = col(rows, 'Gewicht'), cF = col(rows, 'Körperfettanteil'), cM = col(rows, 'Muskelmasse');
    if (cD < 0 || cG < 0) return false;
    /** @type {Record<string, string>} latest Zeit seen per day */
    var lastT = {};
    var used = false;
    for (var i = 1; i < rows.length; i++) {
      var iso = dateIso(rows[i][cD]);
      var w = num(rows[i][cG]);
      if (!iso || w === null) continue;
      var t = cT >= 0 ? String(rows[i][cT] || '') : '';
      if (lastT[iso] != null && t < lastT[iso]) continue; // an earlier row for a day we already saw later
      lastT[iso] = t;
      var d = days[iso] || (days[iso] = {});
      d.weight = w; // range check happens server-side (ShotCore.RANGE)
      if (cF >= 0) { var bf = num(rows[i][cF]); if (bf !== null && bf > 0) d.bodyFat = bf; } // 0.0 = no scale body-fat reading
      if (cM >= 0) { var mm = num(rows[i][cM]); if (mm !== null && mm > 0) d.muscleMass = mm; } // 0.0 = scale without muscle-mass reading
      used = true;
    }
    return used;
  }

  /**
   * Ernährung CSV: one row per food; sum per day -> kcal/protein/carbs/fat. Health Sync sometimes re-syncs a whole day under a
   * new timestamp (same meals, new Zeit): dedupe key = all columns except Datum/Zeit, so the re-synced rows are dropped before
   * summing, otherwise kcal doubles.
   * @param {string[][]} rows @param {string} fileId @param {Record<string, Record<string, number>>} days @returns {boolean} */
  function parseErnaehrung(rows, fileId, days) {
    var cD = col(rows, 'Datum'), cT = col(rows, 'Zeit'), cK = col(rows, 'kcal'), cP = col(rows, 'Protein (g)'), cC = col(rows, 'Kohlenhydrate (Gramm)'), cF = col(rows, 'Fett (Gramm)');
    if (cD < 0 || cK < 0) return false;
    /** @type {Record<string, true>} */ var seen = {};
    var used = false;
    for (var i = 1; i < rows.length; i++) {
      // dedupe key = all columns EXCEPT Datum/Zeit by column index (not slice(2): the export column order is not fixed);
      // a re-sync rewrites the day with new timestamps, those rows must not be summed twice
      var rest = [];
      for (var j = 0; j < rows[i].length; j++) { if (j !== cD && j !== cT) rest.push(rows[i][j]); }
      var key = JSON.stringify(rest);
      if (seen[key]) continue;
      seen[key] = true;
      var iso = dateIso(rows[i][cD]);
      if (!iso) continue;
      var d = days[iso] || (days[iso] = {});
      var k = num(rows[i][cK]); if (k !== null) d.kcal = round0((d.kcal || 0) + k);
      var p = cP >= 0 ? num(rows[i][cP]) : null; if (p !== null) d.protein = round0((d.protein || 0) + p);
      var c = cC >= 0 ? num(rows[i][cC]) : null; if (c !== null) d.carbs = round0((d.carbs || 0) + c);
      var f = cF >= 0 ? num(rows[i][cF]) : null; if (f !== null) d.fat = round0((d.fat || 0) + f);
      used = true;
    }
    return used;
  }

  /**
   * Schlaf CSV: segment rows (Datum, Durée en secondes, Schlafstadium awake|light|deep|rem) -> minutes per stage per day.
   * Mirrors the Android sync: sleep = all segments of the night, quality = deep+REM share of asleep time (0-100).
   * @param {string[][]} rows @param {string} fileId @param {Record<string, Record<string, number>>} days @returns {boolean} */
  function parseSchlaf(rows, fileId, days) {
    var cD = col(rows, 'Datum'), cS = col(rows, 'Durée en secondes'), cT = col(rows, 'Schlafstadium');
    if (cD < 0 || cS < 0 || cT < 0) return false;
    /** @type {Record<string, {sec:number, deep:number, rem:number, light:number, awake:number}>} */
    var acc = {};
    var used = false;
    for (var i = 1; i < rows.length; i++) {
      var iso = dateIso(rows[i][cD]);
      var sec = num(rows[i][cS]);
      var stage = String(rows[i][cT] || '').trim().toLowerCase();
      if (!iso || sec === null) continue;
      var a = acc[iso] || (acc[iso] = { sec: 0, deep: 0, rem: 0, light: 0, awake: 0 });
      a.sec += sec;
      if (stage === 'deep') a.deep += sec; else if (stage === 'rem') a.rem += sec;
      else if (stage === 'light') a.light += sec; else a.awake += sec; // awake + unknown stages count as awake
      used = true;
    }
    Object.keys(acc).forEach(function (iso) {
      var a = acc[iso];
      var d = days[iso] || (days[iso] = {});
      var deep = Math.round(a.deep / 60), rem = Math.round(a.rem / 60), light = Math.round(a.light / 60), awake = Math.round(a.awake / 60);
      d.sleep = Math.round(a.sec / 60);
      if (deep) d.sleepDeep = deep;
      if (rem) d.sleepRem = rem;
      if (light) d.sleepLight = light;
      if (awake) d.sleepAwake = awake;
      var asleep = deep + rem + light;
      if (asleep > 0) d.sleepQuality = Math.round((deep + rem) * 100 / asleep);
    });
    return used;
  }

  /** Schritte CSV: per-minute counts -> daily sum. Identical duplicate rows inside one file are dropped before summing.
   * @param {string[][]} rows @param {string} fileId @param {Record<string, Record<string, number>>} days @returns {boolean} */
  function parseSchritte(rows, fileId, days) {
    var cD = col(rows, 'Datum'), cS = col(rows, 'Schritte');
    if (cD < 0 || cS < 0) return false;
    /** @type {Record<string, true>} */ var seen = {};
    var used = false;
    for (var i = 1; i < rows.length; i++) {
      var key = JSON.stringify(rows[i]);
      if (seen[key]) continue;
      seen[key] = true;
      var iso = dateIso(rows[i][cD]);
      var s = num(rows[i][cS]);
      if (!iso || s === null) continue;
      var d = days[iso] || (days[iso] = {});
      d.steps = (d.steps || 0) + Math.round(s);
      used = true;
    }
    return used;
  }

  /** @param {number} n @returns {number} */
  function round0(n) { return Math.round(n); }

  /**
   * FNV-1a 32-bit over a string, hex — portable (no crypto in GAS), used for the opId content hash so a re-run over unchanged
   * CSVs dedups via OpsDedup while a changed file produces a new op that merges (D121).
   * @param {string} s @returns {string} 8 hex chars
   */
  function hash8(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  /**
   * Collects all category folders into one days map.
   * @param {Array<{folder:string, fileId:string, fileName:string, text:string}>} files (already filtered to CSVs)
   * @returns {{days:Record<string, Record<string, number>>, fileIdsByIso:Record<string, string[]>, skippedFolders:string[]}}
   */
  function collect(files) {
    /** @type {Record<string, Record<string, number>>} */ var days = {};
    /** @type {Record<string, string[]>} */ var fileIdsByIso = {};
    /** @type {string[]} */ var skipped = [];
    /** @type {Record<string, Array<{fileId:string, fileName:string, text:string}>>} */ var byCat = {};
    /** @type {Record<string, boolean>} */ var skipSeen = {};
    files.forEach(function (f) {
      var cat = categoryOfFolder(f.folder);
      if (!cat) { if (!skipSeen[f.folder]) { skipSeen[f.folder] = true; skipped.push(f.folder); } return; }
      (byCat[cat] = byCat[cat] || []).push({ fileId: f.fileId, fileName: f.fileName, text: f.text });
    });
    // Schritte exist as Health Connect AND Huawei Health copies of the same day in one folder: summing both would double the
    // steps, so Health Connect wins whenever at least one Health Connect file is present.
    if (byCat['schritte']) {
      var hc = byCat['schritte'].filter(function (f) { return /health connect/i.test(f.fileName); });
      if (hc.length) byCat['schritte'] = hc;
    }
    Object.keys(byCat).forEach(function (cat) {
      var r = parseCategory(/** @type {'gewicht'|'ernaehrung'|'schlaf'|'schritte'} */ (cat), byCat[cat]);
      Object.keys(r.days).forEach(function (iso) {
        days[iso] = Object.assign(days[iso] || {}, r.days[iso]);
        fileIdsByIso[iso] = (fileIdsByIso[iso] || []).concat(r.fileIds);
      });
    });
    return { days: days, fileIdsByIso: fileIdsByIso, skippedFolders: skipped };
  }

  /**
   * Groups the days into training weeks (Fr-Do, weekOf injected) and builds one body_week op per week.
   * Days in the future are dropped (validateBodyDays would reject the whole op otherwise). The opId carries a content hash:
   * unchanged CSVs -> same opId -> OpsDedup duplicate (no write); changed CSV -> new opId -> D121 merge.
   * @param {Record<string, Record<string, number>>} days @param {Record<string, string[]>} fileIdsByIso
   * @param {(iso:string)=>string} weekOf @param {string} todayIso yyyy-mm-dd
   * @param {string[]=} onlyIsos manual sync (D178): restrict the import to these days (all days when absent)
   * @returns {Array<{opId:string, type:string, payload:any}>}
   */
  function buildOps(days, fileIdsByIso, weekOf, todayIso, onlyIsos) {
    /** @type {Record<string, Record<string, Record<string, number>>>} */ var weeks = {};
    /** @type {Record<string, boolean>|null} */ var sel = null;
    if (Array.isArray(onlyIsos) && onlyIsos.length) { sel = {}; onlyIsos.forEach(function (iso) { /** @type {Record<string, boolean>} */ (sel)[iso] = true; }); }
    Object.keys(days).sort().forEach(function (iso) {
      if (iso > todayIso) return; // future day: skip, never abort the batch
      if (sel !== null && !sel[iso]) return; // manual day selection: only the chosen days
      if (!Object.keys(days[iso]).length) return;
      var ws = weekOf(iso);
      (weeks[ws] = weeks[ws] || {})[iso] = days[iso];
    });
    return Object.keys(weeks).sort().map(function (ws) {
      /** @type {string[]} */ var ids = [];
      Object.keys(weeks[ws]).forEach(function (iso) { (fileIdsByIso[iso] || []).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); }); });
      var payload = { weekStart: ws, days: weeks[ws], source: SOURCE, note: 'Health Sync CSV-Import aus Google Drive',
        sourceFileId: 'drive:' + ids.slice(0, MAX_SOURCE_IDS).join(',') };
      var opId = OP_PREFIX + ws + '-' + hash8(JSON.stringify(weeks[ws]));
      return { opId: opId, type: 'body_week', payload: payload };
    });
  }

  return { SOURCE: SOURCE, MAX_SOURCE_IDS: MAX_SOURCE_IDS, OP_PREFIX: OP_PREFIX, parseCsv: parseCsv, dateIso: dateIso, num: num, categoryOfFolder: categoryOfFolder,
    parseCategory: parseCategory, collect: collect, buildOps: buildOps, hash8: hash8 };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DriveImportCore;
