// @ts-check
'use strict';
/**
 * D177/D178 Drive-CSV import core (pure, Node-tested).
 * Reads Health Sync CSV exports from Google Drive (Gewicht, Ernährung, Schritte) and maps all mappable
 * per-day metrics onto the flat per-day BodyMetrics columns (`body_week` ops with `source: 'healthsync'`).
 * Schlaf maps to sleep/sleepQuality; Puls, Sauerstoffsättigung, Verbrannte Energie have no BodyMetrics field and are skipped.
 * D195: records are consolidated across overlapping exports (daily/weekly/monthly), never summed per file.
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

  // ---------- D195: two stages. (1) extract normalised records per file (header-aware), (2) consolidate ACROSS files per category ----------
  // Health Sync writes overlapping exports (daily, weekly "51-2026", monthly "2026_11_20-2026_12_20"), with and without a Datenquelle
  // column. Summing per file double-counted every overlapping day; consolidation therefore works on records, never on files.

  /** a Health Sync day snapshot in Ernährung: at least this many rows share one timestamp */
  var BATCH_MIN_ROWS = 3;
  /** sleep stages starting at or after this time belong to the night that ends next morning (sleep date = wake-up date) */
  var NIGHT_START = '18:00';
  var ASLEEP_STAGES = ['light', 'deep', 'rem'];

  /** @param {string[]} row @param {number} cD @param {number} cT @returns {string} hh:mm[:ss] from Zeit, else from the Datum cell */
  function timeOf(row, cD, cT) {
    var t = cT >= 0 ? String(row[cT] || '').trim() : '';
    if (!t) { var m = /\d{2}:\d{2}(:\d{2})?/.exec(String(row[cD] || '')); t = m ? m[0] : ''; }
    return t;
  }
  /** @param {string} iso @returns {string} */
  function nextIso(iso) { var d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }
  /** @param {Record<string, Record<string, number>>} days @param {string} iso @returns {Record<string, number>} */
  function day(days, iso) { return days[iso] || (days[iso] = {}); }

  /** Gewicht -> one record per row. @param {string[][]} rows @returns {Array<any>|null} null = not a Gewicht CSV */
  function extractGewicht(rows) {
    var cD = col(rows, 'Datum'), cT = col(rows, 'Zeit'), cG = col(rows, 'Gewicht');
    var cF = col(rows, 'Körperfettanteil'), cM = col(rows, 'Muskelmasse'), cSm = col(rows, 'Skelettmuskelmasse');
    if (cD < 0 || cG < 0) return null;
    var out = [];
    for (var i = 1; i < rows.length; i++) {
      var iso = dateIso(rows[i][cD]), w = num(rows[i][cG]);
      if (!iso || w === null) continue;
      var bf = cF >= 0 ? num(rows[i][cF]) : null;
      var mm = cM >= 0 ? num(rows[i][cM]) : null;
      if ((mm === null || mm <= 0) && cSm >= 0) mm = num(rows[i][cSm]);
      out.push({ iso: iso, t: timeOf(rows[i], cD, cT), weight: w, bodyFat: bf !== null && bf > 0 ? bf : null, muscleMass: mm !== null && mm > 0 ? mm : null });
    }
    return out;
  }
  /** Latest Zeit per day wins (ties: the later row), across all files; 0.0 readings were already dropped. */
  function consolidateGewicht(/** @type {any[][]} */ perFile, /** @type {Record<string, Record<string, number>>} */ days) {
    /** @type {Record<string, any>} */ var best = {};
    perFile.forEach(function (recs) { recs.forEach(function (r) { if (!best[r.iso] || r.t >= best[r.iso].t) best[r.iso] = r; }); });
    Object.keys(best).forEach(function (iso) {
      var r = best[iso], d = day(days, iso);
      d.weight = r.weight;
      if (r.bodyFat !== null) d.bodyFat = r.bodyFat;
      if (r.muscleMass !== null) d.muscleMass = r.muscleMass;
    });
  }

  /** Ernährung -> one record per food row; key = every column except Datum/Zeit (by NAME). @param {string[][]} rows @returns {Array<any>|null} */
  function extractErnaehrung(rows) {
    var cD = col(rows, 'Datum'), cT = col(rows, 'Zeit'), cK = col(rows, 'kcal');
    var cP = col(rows, 'Protein (g)'), cC = col(rows, 'Kohlenhydrate (Gramm)'), cF = col(rows, 'Fett (Gramm)');
    if (cD < 0 || cK < 0) return null;
    var out = [];
    for (var i = 1; i < rows.length; i++) {
      var iso = dateIso(rows[i][cD]);
      if (!iso) continue;
      var rest = [];
      for (var j = 0; j < rows[i].length; j++) { if (j !== cD && j !== cT) rest.push(String(rows[i][j]).trim()); }
      out.push({ iso: iso, ts: iso + ' ' + timeOf(rows[i], cD, cT), key: JSON.stringify(rest), kcal: num(rows[i][cK]),
        protein: cP >= 0 ? num(rows[i][cP]) : null, carbs: cC >= 0 ? num(rows[i][cC]) : null, fat: cF >= 0 ? num(rows[i][cF]) : null });
    }
    return out;
  }
  /**
   * Per day: Health Sync writes each food as a single row at its own minute (re-synced singles get fresh minutes) AND as part of a day
   * snapshot (many rows sharing one timestamp). In the real exports (19.11. to 19.12.2026) every snapshot holds exactly its own
   * calendar day, even when stamped 03:39 before the meals, so the snapshot time says nothing about completeness. Rule: a day with a
   * snapshot = its LATEST snapshot only; a day without one = singles counted once per food key. Identical rows in overlapping files
   * count once (max multiplicity per file, so a food eaten twice inside one snapshot stays twice).
   */
  function consolidateErnaehrung(/** @type {any[][]} */ perFile, /** @type {Record<string, Record<string, number>>} */ days) {
    /** @type {Record<string, {rec:any, n:number}>} */ var merged = {};
    perFile.forEach(function (recs) {
      /** @type {Record<string, number>} */ var cnt = {};
      recs.forEach(function (r) {
        var id = r.ts + '|' + r.key;
        cnt[id] = (cnt[id] || 0) + 1;
        if (!merged[id]) merged[id] = { rec: r, n: 0 };
        if (cnt[id] > merged[id].n) merged[id].n = cnt[id];
      });
    });
    /** @type {Record<string, Record<string, Array<{rec:any, n:number}>>>} */ var byDay = {};
    Object.keys(merged).forEach(function (id) {
      var e = merged[id], g = byDay[e.rec.iso] || (byDay[e.rec.iso] = {});
      (g[e.rec.ts] = g[e.rec.ts] || []).push(e);
    });
    Object.keys(byDay).forEach(function (iso) {
      var g = byDay[iso], tss = Object.keys(g).sort();
      var size = function (/** @type {string} */ ts) { return g[ts].reduce(function (a, e) { return a + e.n; }, 0); };
      var batches = tss.filter(function (ts) { return size(ts) >= BATCH_MIN_ROWS; });
      /** @type {Array<{rec:any, n:number}>} */ var items = [];
      /** @type {Record<string, boolean>} */ var have = {};
      if (batches.length) g[batches[batches.length - 1]].forEach(function (e) { items.push(e); });
      else tss.forEach(function (ts) {
        g[ts].forEach(function (e) { if (!have[e.rec.key]) { have[e.rec.key] = true; items.push({ rec: e.rec, n: 1 }); } });
      });
      /** @type {Record<string, number|null>} */ var sum = { kcal: null, protein: null, carbs: null, fat: null };
      items.forEach(function (e) {
        ['kcal', 'protein', 'carbs', 'fat'].forEach(function (k) { var v = e.rec[k]; if (v !== null) sum[k] = (sum[k] || 0) + v * e.n; });
      });
      if (sum.kcal === null && sum.protein === null && sum.carbs === null && sum.fat === null) return;
      var d = day(days, iso);
      Object.keys(sum).forEach(function (k) { var v = sum[k]; if (v !== null) d[k] = round0(v); });
    });
  }

  /** Schlaf -> one record per stage, dated to the WAKE-UP day. @param {string[][]} rows @returns {Array<any>|null} */
  function extractSchlaf(rows) {
    var cD = col(rows, 'Datum'), cT = col(rows, 'Zeit'), cS = col(rows, 'Durée en secondes'), cSt = col(rows, 'Schlafstadium');
    if (cD < 0 || cS < 0 || cSt < 0) return null;
    var out = [];
    for (var i = 1; i < rows.length; i++) {
      var iso = dateIso(rows[i][cD]), sec = num(rows[i][cS]);
      if (!iso || sec === null) continue;
      var t = timeOf(rows[i], cD, cT);
      out.push({ raw: iso + ' ' + t, iso: t >= NIGHT_START ? nextIso(iso) : iso, sec: sec, stage: String(rows[i][cSt] || '').trim().toLowerCase() });
    }
    return out;
  }
  /** sleep = asleep minutes (light+deep+REM, awake excluded); sleepQuality = (deep+REM) share of asleep, 0-100. Stage rows deduped across files. */
  function consolidateSchlaf(/** @type {any[][]} */ perFile, /** @type {Record<string, Record<string, number>>} */ days) {
    /** @type {Record<string, boolean>} */ var seen = {};
    /** @type {Record<string, {asleep:number, deep:number, rem:number}>} */ var acc = {};
    perFile.forEach(function (recs) {
      recs.forEach(function (r) {
        var id = r.raw + '|' + r.stage;
        if (seen[id]) return;
        seen[id] = true;
        if (ASLEEP_STAGES.indexOf(r.stage) < 0) return;
        var a = acc[r.iso] || (acc[r.iso] = { asleep: 0, deep: 0, rem: 0 });
        a.asleep += r.sec;
        if (r.stage === 'deep') a.deep += r.sec;
        if (r.stage === 'rem') a.rem += r.sec;
      });
    });
    Object.keys(acc).forEach(function (iso) {
      var a = acc[iso];
      if (a.asleep <= 0) return;
      var d = day(days, iso);
      d.sleep = round0(a.asleep / 60);
      d.sleepQuality = round0((a.deep + a.rem) * 100 / a.asleep);
    });
  }

  /** Schritte -> one record per minute row. @param {string[][]} rows @returns {Array<any>|null} */
  function extractSchritte(rows) {
    var cD = col(rows, 'Datum'), cT = col(rows, 'Zeit'), cS = col(rows, 'Schritte');
    if (cD < 0 || cS < 0) return null;
    var out = [];
    for (var i = 1; i < rows.length; i++) {
      var iso = dateIso(rows[i][cD]), n = num(rows[i][cS]);
      if (!iso || n === null) continue;
      out.push({ iso: iso, t: timeOf(rows[i], cD, cT), steps: n });
    }
    return out;
  }
  /** One value per minute across all files and sources: the MAX (an overlapping export or a second source never adds steps), then the day sum. */
  function consolidateSchritte(/** @type {any[][]} */ perFile, /** @type {Record<string, Record<string, number>>} */ days) {
    /** @type {Record<string, number>} */ var perMin = {};
    perFile.forEach(function (recs) {
      recs.forEach(function (r) { var id = r.iso + ' ' + r.t; if (perMin[id] === undefined || r.steps > perMin[id]) perMin[id] = r.steps; });
    });
    /** @type {Record<string, number>} */ var sum = {};
    Object.keys(perMin).forEach(function (id) { var iso = id.slice(0, 10); sum[iso] = (sum[iso] || 0) + perMin[id]; });
    Object.keys(sum).forEach(function (iso) { day(days, iso).steps = round0(sum[iso]); });
  }

  var EXTRACT = { gewicht: extractGewicht, ernaehrung: extractErnaehrung, schlaf: extractSchlaf, schritte: extractSchritte };
  var CONSOLIDATE = { gewicht: consolidateGewicht, ernaehrung: consolidateErnaehrung, schlaf: consolidateSchlaf, schritte: consolidateSchritte };

  /**
   * @param {'gewicht'|'ernaehrung'|'schlaf'|'schritte'} cat
   * @param {Array<{fileId:string, fileName?:string, text:string}>} files
   * @returns {{days:Record<string, Record<string, number>>, fileIds:string[]}}
   */
  function parseCategory(cat, files) {
    /** @type {Record<string, Record<string, number>>} */ var days = {};
    /** @type {string[]} */ var fileIds = [];
    /** @type {any[][]} */ var perFile = [];
    files.forEach(function (f) {
      var rows = parseCsv(f.text);
      if (rows.length < 2) return;
      var recs = EXTRACT[cat](rows);
      if (!recs || !recs.length) return;
      perFile.push(recs);
      if (f.fileId) fileIds.push(f.fileId);
    });
    CONSOLIDATE[cat](perFile, days);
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

  /** Cumulative per-day values: incomplete until the day is over. */
  var PARTIAL_DAY_KEYS = ['kcal', 'protein', 'carbs', 'fat', 'steps'];

  /**
   * D194 (review H6): import hygiene before buildOps. Today's cumulative values are dropped (the next run brings the full day), and a value
   * outside the hard app range (ShotCore.RANGE via ScreensCore.DAY_RANGE_KEY, keyed here by day key) is dropped per FIELD instead of
   * rejecting the whole week op. Pure; the input is not mutated.
   * @param {Record<string, Record<string, number>>} days @param {string} todayIso @param {Record<string, number[]>=} ranges dayKey -> [min, max]
   * @returns {{days: Record<string, Record<string, number>>, dropped: string[]}} dropped = 'iso:key=value (reason)'
   */
  function prepareDays(days, todayIso, ranges) {
    /** @type {Record<string, Record<string, number>>} */ var out = {};
    /** @type {string[]} */ var dropped = [];
    Object.keys(days || {}).sort().forEach(function (iso) {
      /** @type {Record<string, number>} */ var o = {};
      Object.keys(days[iso] || {}).forEach(function (k) {
        var v = days[iso][k];
        if (iso === todayIso && PARTIAL_DAY_KEYS.indexOf(k) >= 0) { dropped.push(iso + ':' + k + '=' + v + ' (Tag unvollständig)'); return; }
        var rg = ranges && ranges[k];
        if (rg && typeof v === 'number' && (v < rg[0] || v > rg[1])) { dropped.push(iso + ':' + k + '=' + v + ' (außerhalb ' + rg[0] + '..' + rg[1] + ')'); return; }
        o[k] = v;
      });
      if (Object.keys(o).length) out[iso] = o;
    });
    return { days: out, dropped: dropped };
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

  /**
   * D197 (grilling R2-Q1, replaces the automatic confirm of D194/H6): a week op rejected with a soft hint is split into one op per day,
   * so clean days land and only the hinted days are held back for the user's check. Deterministic opIds (content hash per day).
   * @param {{opId:string, type:string, payload:any}} op @returns {Array<{opId:string, type:string, payload:any}>}
   */
  function splitWeekOp(op) {
    var days = (op && op.payload && op.payload.days) || {};
    return Object.keys(days).sort().map(function (iso) {
      /** @type {Record<string, any>} */ var one = {};
      one[iso] = days[iso];
      return { opId: OP_PREFIX + 'd-' + iso + '-' + hash8(JSON.stringify(days[iso])), type: op.type, payload: Object.assign({}, op.payload, { days: one }) };
    });
  }

  /** True when a batchWrite result is a soft plausibility rejection (err may arrive as object or JSON string). @param {any} r @returns {boolean} */
  function isConfirmable(r) {
    if (!r || r.status !== 'rejected' || !r.err) return false;
    var e = r.err;
    if (typeof e === 'string') { try { e = JSON.parse(e); } catch { return false; } }
    return !!(e && e.confirmable === true);
  }

  return {
    SOURCE: SOURCE, MAX_SOURCE_IDS: MAX_SOURCE_IDS, OP_PREFIX: OP_PREFIX,
    parseCsv: parseCsv, dateIso: dateIso, num: num, categoryOfFolder: categoryOfFolder,
    BATCH_MIN_ROWS: BATCH_MIN_ROWS, NIGHT_START: NIGHT_START, parseCategory: parseCategory, collect: collect, prepareDays: prepareDays, PARTIAL_DAY_KEYS: PARTIAL_DAY_KEYS, buildOps: buildOps, splitWeekOp: splitWeekOp, isConfirmable: isConfirmable, hash8: hash8
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DriveImportCore;