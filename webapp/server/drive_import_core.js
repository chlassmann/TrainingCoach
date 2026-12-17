// @ts-check
'use strict';
/**
 * D177/D178 Drive-CSV import core (pure, Node-tested).
 * Reads Health Sync CSV exports from Google Drive (Gewicht, Ernährung, Schlaf, Schritte) and maps all mappable
 * per-day metrics onto the flat per-day BodyMetrics columns (`body_week` ops with `source: 'healthsync'`).
 * Categories without a BodyMetrics field (Puls, Sauerstoffsättigung, Verbrannte Energie) are counted and skipped.
 * Global `DriveImportCore` (build.mjs ships server/drive_import_core.js as DriveImportCore.gs).
 */
var DriveImportCore = (function () {
  var SOURCE = 'healthsync';
  var MAX_SOURCE_IDS = 5;
  var OP_PREFIX = 'OP_drivehs-';

  /** @param {string} text @returns {string[][]} */
  function parseCsv(text) {
    /** @type {string[][]} */ var rows = [];
    /** @type {string[]} */ var row = [];
    var field = '', inQ = false, i = 0;
    var s = String(text == null ? '' : text).replace(/^\uFEFF/, '');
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

  /** @param {string} s @returns {string} yyyy-mm-dd or '' */
  function dateIso(s) {
    var m = /^(\d{4})[.-](\d{2})[.-](\d{2})/.exec(String(s || '').trim());
    return m ? (m[1] + '-' + m[2] + '-' + m[3]) : '';
  }

  /** @param {string} s @returns {number|null} */
  function num(s) {
    if (s == null) return null;
    var t = String(s).trim();
    if (!t || t.toLowerCase() === 'null') return null;
    if (t.indexOf(',') >= 0 && t.indexOf('.') < 0) t = t.replace(',', '.');
    var n = Number(t);
    return isFinite(n) ? n : null;
  }

  /** @param {string} folderName @returns {'gewicht'|'ernaehrung'|'schlaf'|'schritte'|null} */
  function categoryOfFolder(folderName) {
    var n = String(folderName || '').toLowerCase();
    if (n.indexOf('gewicht') >= 0) return 'gewicht';
    if (n.indexOf('ernährung') >= 0 || n.indexOf('ernaehrung') >= 0) return 'ernaehrung';
    if (n.indexOf('schlaf') >= 0) return 'schlaf';
    if (n.indexOf('schritte') >= 0) return 'schritte';
    return null;
  }

  /** @param {string[][]} rows @param {string} colName @returns {number} */
  function col(rows, colName) { return rows.length ? rows[0].indexOf(colName) : -1; }

  /** @param {number} n @returns {number} */
  function round0(n) { return Math.round(n); }

  /**
   * Gewicht CSV -> weight, bodyFat, muscleMass (latest Zeit per day wins; 0.0 values skipped; Skelettmuskelmasse as fallback).
   * @param {string[][]} rows @param {Record<string, Record<string, number>>} days @returns {boolean}
   */
  function parseGewicht(rows, days) {
    var cD = col(rows, 'Datum'), cT = col(rows, 'Zeit'), cG = col(rows, 'Gewicht');
    var cF = col(rows, 'Körperfettanteil'), cM = col(rows, 'Muskelmasse'), cSm = col(rows, 'Skelettmuskelmasse');
    if (cD < 0 || cG < 0) return false;
    /** @type {Record<string, string>} */ var lastT = {};
    var used = false;
    for (var i = 1; i < rows.length; i++) {
      var iso = dateIso(rows[i][cD]);
      var w = num(rows[i][cG]);
      if (!iso || w === null) continue;
      var t = cT >= 0 ? String(rows[i][cT] || '') : '';
      if (lastT[iso] != null && t < lastT[iso]) continue;
      lastT[iso] = t;
      var d = days[iso] || (days[iso] = {});
      d.weight = w;
      if (cF >= 0) { var bf = num(rows[i][cF]); if (bf !== null && bf > 0) d.bodyFat = bf; }
      var mm = cM >= 0 ? num(rows[i][cM]) : null;
      if ((mm === null || mm <= 0) && cSm >= 0) mm = num(rows[i][cSm]);
      if (mm !== null && mm > 0) d.muscleMass = mm;
      used = true;
    }
    return used;
  }

  /**
   * Ernährung CSV -> daily sums kcal, protein, carbs, fat (re-synced rows with new Zeit deduped by value columns).
   * @param {string[][]} rows @param {Record<string, Record<string, number>>} days @returns {boolean}
   */
  function parseErnaehrung(rows, days) {
    var cD = col(rows, 'Datum'), cT = col(rows, 'Zeit'), cK = col(rows, 'kcal');
    var cP = col(rows, 'Protein (g)'), cC = col(rows, 'Kohlenhydrate (Gramm)'), cF = col(rows, 'Fett (Gramm)');
    if (cD < 0 || cK < 0) return false;
    /** @type {Record<string, true>} */ var seen = {};
    var used = false;
    for (var i = 1; i < rows.length; i++) {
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
   * Schlaf CSV -> sleep, sleepDeep, sleepRem, sleepLight, sleepAwake (minutes) + sleepQuality (0-100).
   * @param {string[][]} rows @param {Record<string, Record<string, number>>} days @returns {boolean}
   */
  function parseSchlaf(rows, days) {
    var cD = col(rows, 'Datum'), cS = col(rows, 'Durée en secondes'), cT = col(rows, 'Schlafstadium');
    if (cD < 0 || cS < 0 || cT < 0) return false;
    /** @type {Record<string, {sec:number, deep:number, rem:number, light:number, awake:number}>} */ var acc = {};
    var used = false;
    for (var i = 1; i < rows.length; i++) {
      var iso = dateIso(rows[i][cD]);
      var sec = num(rows[i][cS]);
      if (!iso || sec === null) continue;
      var stage = String(rows[i][cT] || '').trim().toLowerCase();
      var a = acc[iso] || (acc[iso] = { sec: 0, deep: 0, rem: 0, light: 0, awake: 0 });
      a.sec += sec;
      if (stage === 'deep') a.deep += sec;
      else if (stage === 'rem') a.rem += sec;
      else if (stage === 'light') a.light += sec;
      else a.awake += sec;
      used = true;
    }
    Object.keys(acc).forEach(function (iso) {
      var a = acc[iso];
      var d = days[iso] || (days[iso] = {});
      var deep = round0(a.deep / 60), rem = round0(a.rem / 60), light = round0(a.light / 60), awake = round0(a.awake / 60);
      d.sleep = round0(a.sec / 60);
      if (deep) d.sleepDeep = deep;
      if (rem) d.sleepRem = rem;
      if (light) d.sleepLight = light;
      if (awake) d.sleepAwake = awake;
      var asleep = deep + rem + light;
      if (asleep > 0) d.sleepQuality = round0((deep + rem) * 100 / asleep);
    });
    return used;
  }

  /**
   * Schritte CSV -> daily steps sum (exact duplicate rows dropped).
   * @param {string[][]} rows @param {Record<string, Record<string, number>>} days @returns {boolean}
   */
  function parseSchritte(rows, days) {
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
      d.steps = (d.steps || 0) + round0(s);
      used = true;
    }
    return used;
  }

  /**
   * @param {'gewicht'|'ernaehrung'|'schlaf'|'schritte'} cat
   * @param {Array<{fileId:string, fileName?:string, text:string}>} files
   * @returns {{days:Record<string, Record<string, number>>, fileIds:string[]}}
   */
  function parseCategory(cat, files) {
    /** @type {Record<string, Record<string, number>>} */ var days = {};
    /** @type {string[]} */ var fileIds = [];
    files.forEach(function (f) {
      var rows = parseCsv(f.text);
      if (rows.length < 2) return;
      var used = false;
      if (cat === 'gewicht') used = parseGewicht(rows, days);
      else if (cat === 'ernaehrung') used = parseErnaehrung(rows, days);
      else if (cat === 'schlaf') used = parseSchlaf(rows, days);
      else if (cat === 'schritte') used = parseSchritte(rows, days);
      if (used && f.fileId) fileIds.push(f.fileId);
    });
    return { days: days, fileIds: fileIds };
  }

  /** FNV-1a 32-bit hex hash for deterministic OpsDedup opIds. @param {string} s @returns {string} */
  function hash8(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  /**
   * Collects all mappable CSV categories into a per-day map.
   * @param {Array<{folder:string, fileId:string, fileName:string, text:string}>} files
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
   * Groups days into Friday weeks and creates one `body_week` op per week.
   * @param {Record<string, Record<string, number>>} days @param {Record<string, string[]>} fileIdsByIso
   * @param {(iso:string)=>string} weekOf @param {string} todayIso @param {string[]=} onlyIsos
   * @returns {Array<{opId:string, type:string, payload:any}>}
   */
  function buildOps(days, fileIdsByIso, weekOf, todayIso, onlyIsos) {
    /** @type {Record<string, Record<string, Record<string, number>>>} */ var weeks = {};
    /** @type {Record<string, boolean>|null} */ var sel = null;
    if (Array.isArray(onlyIsos) && onlyIsos.length) {
      sel = {};
      onlyIsos.forEach(function (iso) { /** @type {Record<string, boolean>} */ (sel)[iso] = true; });
    }
    Object.keys(days).sort().forEach(function (iso) {
      if (iso > todayIso) return;
      if (sel !== null && !sel[iso]) return;
      if (!Object.keys(days[iso]).length) return;
      var ws = weekOf(iso);
      (weeks[ws] = weeks[ws] || {})[iso] = days[iso];
    });
    return Object.keys(weeks).sort().map(function (ws) {
      /** @type {string[]} */ var ids = [];
      Object.keys(weeks[ws]).forEach(function (iso) {
        (fileIdsByIso[iso] || []).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
      });
      return {
        opId: OP_PREFIX + ws + '-' + hash8(JSON.stringify(weeks[ws])),
        type: 'body_week',
        payload: {
          weekStart: ws,
          days: weeks[ws],
          source: SOURCE,
          note: 'Health Sync CSV-Import aus Google Drive',
          sourceFileId: 'drive:' + ids.slice(0, MAX_SOURCE_IDS).join(',')
        }
      };
    });
  }

  return {
    SOURCE: SOURCE, MAX_SOURCE_IDS: MAX_SOURCE_IDS, OP_PREFIX: OP_PREFIX,
    parseCsv: parseCsv, dateIso: dateIso, num: num, categoryOfFolder: categoryOfFolder,
    parseCategory: parseCategory, collect: collect, buildOps: buildOps, hash8: hash8
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DriveImportCore;