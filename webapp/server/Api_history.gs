// Verlauf (past sessions) read op. Pure logic: HistoryCore (history_core.js). Reuses Api.gs helpers (one shared Apps Script global scope). Client function: api_weekHistory.
var API_HISTORY_SETS_WINDOW_ROWS = 4000; // ~6 months of per-set rows; older weeks are not offered for editing (a bounded read, never the full sheet)

/**
 * Sessions of one training week (Fri-Thu) with their current (non-superseded) sets, for the Verlauf screen. Read live from the Sheet.
 * @param {string} weekStart any ISO date of the wanted week (normalised to its Friday)
 */
function api_weekHistory(weekStart) {
  return Api_guardCall_(function () {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart))) return { err: { code: 'VALIDATION', msg: 'Datum muss JJJJ-MM-TT sein.' } };
    var ss = Api_ss_();
    var tz = ss.getSpreadsheetTimeZone();
    var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
    var ws = Rules.weekOf(weekStart);
    var norm = function (t) { // a row with an unreadable date is skipped, never fails the whole read
      var out = [];
      if (!t.header.length) return out;
      Rules.tableObjects(t).forEach(function (r) {
        try {
          r.Date = Rules.isoDateCell(r.Date, fmt);
          if (r.Week_Start !== undefined) r.Week_Start = r.Week_Start === '' ? Rules.weekOf(r.Date) : Rules.isoDateCell(r.Week_Start, fmt);
          out.push(r);
        } catch (e) { /* skip */ }
      });
      return out;
    };
    var sets = norm(Api_readTail_(Api_sheet_(ss, 'Sets'), API_HISTORY_SETS_WINDOW_ROWS));
    var sessions = norm(Api_readTail_(Api_sheet_(ss, 'Sessions'), API_SESSIONS_WINDOW_ROWS));
    var fb = HistoryCore.weekHistoryFallback(sets, sessions, ws, Rules.weekOf); // D126: empty asked week -> newest week with sets, flagged on data
    return { data: fb.data };
  }, 'weekHistory');
}

/**
 * e1RM trend of one exercise (Woche > Tabelle/Trend): best e1RM per gym and Fri-Thu week over the same bounded Sets window as api_weekHistory.
 * Pure logic: HistoryCore.e1rmTrend. UNVERIFIED in Apps Script (user check: column names Weight_Kg, Role, Status, Week_Start).
 * @param {string} exerciseId '' = the most used exercise
 */
function api_e1rmTrend(exerciseId) {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    var tz = ss.getSpreadsheetTimeZone();
    var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
    var norm = function (t) {
      var out = [];
      if (!t.header.length) return out;
      Rules.tableObjects(t).forEach(function (r) {
        try {
          r.Date = Rules.isoDateCell(r.Date, fmt);
          r.Week_Start = r.Week_Start === undefined || r.Week_Start === '' ? Rules.weekOf(r.Date) : Rules.isoDateCell(r.Week_Start, fmt);
          out.push(r);
        } catch (e) { /* skip */ }
      });
      return out;
    };
    var params = Api_params_(Api_readTail_(Api_sheet_(ss, 'RuleParams'), 500));
    var sets = ApiScale_apply_(ss, norm(Api_readTail_(Api_sheet_(ss, 'Sets'), API_HISTORY_SETS_WINDOW_ROWS))); // P8 max-load: one trend line across a re-measured baseline
    var sessions = Api_readTail_(Api_sheet_(ss, 'Sessions'), API_SESSIONS_WINDOW_ROWS);
    var sess = sessions.header.length ? Rules.tableObjects(sessions) : [];
    var exTab = Api_readTail_(Api_sheet_(ss, 'Exercises'), 1000);
    var anchors = HistoryCore.anchorIds(exTab.header.length ? Rules.tableObjects(exTab) : []); // anchors only (Exercises.Is_Anchor)
    var id = String(exerciseId || '');
    if (!id) id = (HistoryCore.e1rmTrend(sets, sess, '', Rules.e1rm, params, anchors).exercises[0] || { id: '' }).id;
    return { data: HistoryCore.e1rmTrend(sets, sess, id, Rules.e1rm, params, anchors) };
  }, 'e1rmTrend');
}
