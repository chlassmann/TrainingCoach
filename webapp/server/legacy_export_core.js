// @ts-check
'use strict';
/**
 * P5 one-way export (docs/webapp/08-migration-plan.md P5, MIG-50/51): PURE core (no Sheet, no Drive, no clock), global `LegacyExportCore`
 * (build.mjs ships it as dist/Legacy_exportCore.gs). Api_export.gs does the I/O.
 * legacyExport: live Sets rows (Granularity 'set') + Sessions/Exercises/Gyms/Readiness rows -> CSV in the shape of data/training_log.csv
 * (columns Week..Readiness, one row per exercise and session, per-set lists joined with ';', decimal comma, RFC-4180 quoting) so
 * tools/training_tools.py volume/last/validate run on the union of the log and this file. It never replaces training_log.csv.
 * Live = not superseded by another row and not a deleted set (skipped row WITH Supersedes_ID, D106); same rule as HistoryCore.weekHistory.
 * Legacy rows (Granularity 'legacy_exercise') are skipped: they came from training_log.csv and are already there.
 * Warmups and plain skips are not logged in the legacy file (the legacy log never carries them); Sets = number of logged work sets.
 */
var LegacyExportCore = (function () {
  var COLUMNS = ['Week', 'Day', 'Training_Phase', 'Session_Type', 'Exercise', 'Sets', 'Reps', 'Weight', 'Intensity', 'Rest_Period', 'Notes', 'RPE', 'Datum', 'Gym', 'New_Device', 'Session_Min', 'Readiness'];
  var DAYS_DE = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  var TYPE_LEGACY = { Pull: 'Pull', Push: 'Push', LegsA: 'Legs A', Upper: 'Upper', FullBody: 'Full Body' };
  /** @param {any} v @returns {string} */
  var str = function (v) { return v == null ? '' : String(v).trim(); };
  /** @param {any} v @returns {number|null} */
  var numOrNull = function (v) { if (v === '' || v == null) return null; var n = Number(v); return isFinite(n) ? n : null; };
  /** @param {number} n @returns {string} decimal comma, no trailing zeros */
  var fmtNum = function (n) { return String(Math.round(n * 1000) / 1000).replace('.', ','); };

  /** @param {string} iso @returns {string} TT.MM.JJJJ */
  function deDate(iso) { return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4); }
  /** @param {string} iso @returns {string} German weekday (legacy Day column) */
  function dayName(iso) { return DAYS_DE[new Date(iso.slice(0, 10) + 'T12:00:00Z').getUTCDay()]; }

  /** One CSV cell, quoted when it holds a comma, quote or line break (what Python csv.writer does; a decimal comma therefore gets quoted). @param {string} v */
  function cell(v) { return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }

  /** Weight of one set as the legacy log writes it: decimal comma, free text verbatim. @param {Record<string,any>} r */
  function weightText(r) {
    var raw = str(r.Weight_Raw);
    if (raw === '') { var kg = numOrNull(r.Weight_Kg); return kg === null ? '' : fmtNum(kg); }
    return /^-?\d+\.\d+$/.test(raw) ? raw.replace('.', ',') : raw;
  }

  /**
   * @param {{sets:Array<Record<string,any>>, sessions?:Array<Record<string,any>>, exercises?:Array<Record<string,any>>, gyms?:Array<Record<string,any>>, readiness?:Array<Record<string,any>>,
   *   keywords?:string[], trainingPhase?:string, since?:string}} p
   *   keywords: lowercase keywords of data/exercise_map.csv (a name containing one is a name tools/training_tools.py maps); omitted = no mapping check.
   *   since: ISO date, only sessions on/after it. Dates in all rows are ISO strings.
   * @returns {{csv:string, rows:string[][], warnings:string[], count:number}}
   */
  function legacyExport(p) {
    var warnings = /** @type {string[]} */ ([]);
    var sets = p.sets || [];
    var superseded = /** @type {Record<string,boolean>} */ ({});
    sets.forEach(function (r) { if (str(r.Supersedes_ID)) superseded[str(r.Supersedes_ID)] = true; });
    var isDeleted = function (/** @type {Record<string,any>} */ r) { return str(r.Status) === 'skipped' && !!str(r.Supersedes_ID); };
    var live = sets.filter(function (r) {
      if (str(r.Granularity) !== '' && str(r.Granularity) !== 'set') return false;
      if (superseded[str(r.Set_ID)] || isDeleted(r)) return false;
      if (str(r.Role) === 'warmup' || (str(r.Status) !== 'done' && str(r.Status) !== 'unplanned')) return false; // only logged sets (planned/open rows carry no values)
      return true;
    });
    var byId = function (/** @type {Array<Record<string,any>>|undefined} */ rows, /** @type {string} */ key) {
      var o = /** @type {Record<string, Record<string,any>>} */ ({});
      (rows || []).forEach(function (r) { if (str(r[key])) o[str(r[key])] = r; });
      return o;
    };
    var sessions = byId(p.sessions, 'Session_ID'), gyms = byId(p.gyms, 'Gym_ID'), exercises = byId(p.exercises, 'Exercise_ID');
    // readiness: latest row per session that no other readiness row supersedes
    var rdSuperseded = /** @type {Record<string,boolean>} */ ({});
    (p.readiness || []).forEach(function (r) { if (str(r.Supersedes_ID)) rdSuperseded[str(r.Supersedes_ID)] = true; });
    var rdBySession = /** @type {Record<string,string>} */ ({}), rdById = /** @type {Record<string,string>} */ ({});
    (p.readiness || []).forEach(function (r) {
      if (rdSuperseded[str(r.Readiness_ID)]) return;
      if (str(r.Session_ID)) rdBySession[str(r.Session_ID)] = str(r.Code);
      if (str(r.Readiness_ID)) rdById[str(r.Readiness_ID)] = str(r.Code);
    });
    var keywords = p.keywords;
    var mapped = function (/** @type {string} */ n) {
      if (!n) return false;
      if (!keywords) return true;
      var low = n.toLowerCase();
      return keywords.some(function (k) { return k && low.indexOf(k) >= 0; });
    };

    /** @type {Record<string, {key:string, rows:Array<Record<string,any>>}>} */ var groups = {};
    /** @type {string[]} */ var order = [];
    live.forEach(function (r) {
      var date = str(r.Date);
      if (!/^\d{4}-\d{2}-\d{2}/.test(date)) { warnings.push('Satz ' + str(r.Set_ID) + ': Datum "' + date + '" nicht JJJJ-MM-TT, übersprungen'); return; }
      if (p.since && date.slice(0, 10) < p.since) return;
      var key = str(r.Session_ID) + '|' + str(r.Slot_ID) + '|' + (str(r.Exercise_ID) || str(r.Exercise_Typed)); // a substitution or two unmapped names in one slot stay separate rows
      if (!groups[key]) { groups[key] = { key: key, rows: [] }; order.push(key); }
      groups[key].rows.push(r);
    });

    var out = order.map(function (k) {
      var g = groups[k].rows.sort(function (a, b) { return (numOrNull(a.Set_No) || 0) - (numOrNull(b.Set_No) || 0); });
      var first = g[0];
      var sess = sessions[str(first.Session_ID)] || {};
      if (!sessions[str(first.Session_ID)]) warnings.push(str(first.Date).slice(0, 10) + ' ' + str(first.Exercise_Typed) + ': keine Sessions-Zeile (Gym, Session_Min, Readiness leer; Sessions-Fenster zu klein?)');
      var ex = exercises[str(first.Exercise_ID)] || {};
      var iso = str(first.Date).slice(0, 10);
      var candidates = [str(first.Exercise_Typed), str(ex.Name_Canonical), str(ex.Name_DE)];
      var name = candidates.filter(mapped)[0];
      if (name === undefined) {
        name = candidates.filter(Boolean)[0] || str(first.Exercise_ID);
        warnings.push(iso + ' ' + name + ': Name nicht in data/exercise_map.csv (tools/training_tools.py zählt die Übung nicht, "unmapped")');
      }
      var rirs = g.map(function (r) { return numOrNull(r.RIR); });
      var anyRir = rirs.some(function (v) { return v !== null; });
      var rpes = g.map(function (r, i) { var own = str(r.RPE); return own !== '' ? own : (rirs[i] === null ? '-' : fmtNum(10 - /** @type {number} */ (rirs[i]))); });
      var bw = numOrNull(first.Block_Week);
      if (bw === null) bw = numOrNull(sess.Block_Week);
      if (bw === null) warnings.push(iso + ' ' + name + ': Block_Week fehlt, Week = 0.0');
      var notes = /** @type {string[]} */ ([]);
      var roleNote = g.map(function (r, i) { var role = str(r.Role); return role === 'top' ? 'Top-Set Satz ' + (i + 1) : role === 'backoff' ? 'Back-off Satz ' + (i + 1) : ''; }).filter(Boolean).join(', ');
      if (roleNote) notes.push(roleNote);
      g.forEach(function (r) { var n = str(r.Notes); if (n && notes.indexOf(n) < 0) notes.push(n); });
      var sm = numOrNull(sess.Session_Min);
      var gymId = str(sess.Gym_ID);
      var type = str(sess.Session_Type);
      var legacyType = /** @type {any} */ (TYPE_LEGACY)[type] || (type === 'Other' ? (str(sess.Session_Type_Raw) || 'Other') : type);
      var rest = g.map(function (r) { return str(r.Rest_Raw); }).filter(Boolean)[0] || '';
      var rd = rdById[str(sess.Readiness_ID)] || rdBySession[str(first.Session_ID)] || '';
      var rec = {
        Week: (bw === null ? 0 : Math.floor(bw)) + '.0', Day: dayName(iso), Training_Phase: str(p.trainingPhase) || 'Block 1', Session_Type: legacyType, Exercise: name,
        Sets: String(g.length), Reps: g.map(function (r) { return str(r.Reps); }).join(';'), Weight: g.map(weightText).join(';'),
        Intensity: anyRir ? 'RIR ' + rirs.map(function (v) { return v === null ? '-' : fmtNum(v); }).join(';') : '', Rest_Period: rest, Notes: notes.join('; '),
        RPE: (anyRir || g.some(function (r) { return str(r.RPE) !== ''; })) ? rpes.join(';') : '', Datum: deDate(iso), Gym: gymId ? (str((gyms[gymId] || {}).Name) || gymId) : '',
        New_Device: g.some(function (r) { return r.New_Device === true || str(r.New_Device).toUpperCase() === 'TRUE'; }) ? 'ja' : 'nein',
        Session_Min: sm === null ? '' : String(Math.round(sm)), Readiness: rd,
      };
      return { iso: iso, order: numOrNull(first.Exercise_Order), rec: /** @type {Record<string,string>} */ (rec), set0: str(first.Set_ID) };
    });
    out.sort(function (a, b) {
      if (a.iso !== b.iso) return a.iso < b.iso ? -1 : 1;
      var ao = a.order == null ? 99 : a.order, bo = b.order == null ? 99 : b.order;
      if (ao !== bo) return ao - bo;
      return a.rec.Exercise < b.rec.Exercise ? -1 : a.rec.Exercise > b.rec.Exercise ? 1 : a.set0 < b.set0 ? -1 : a.set0 > b.set0 ? 1 : 0;
    });
    var rows = out.map(function (o) { return COLUMNS.map(function (c) { return o.rec[c]; }); });
    var csv = [COLUMNS].concat(rows).map(function (r) { return r.map(cell).join(','); }).join('\n') + '\n';
    return { csv: csv, rows: rows, warnings: warnings, count: rows.length };
  }

  /** @param {string} isoDate ISO date of the export run @returns {string} */
  function fileName(isoDate) { return 'app_export_' + isoDate + '.csv'; }

  return { COLUMNS: COLUMNS, legacyExport: legacyExport, fileName: fileName };
})();

if (typeof module !== 'undefined') module.exports = LegacyExportCore;
