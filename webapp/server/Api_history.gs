// Verlauf (past sessions) read op. Pure logic: HistoryCore (history_core.js). Reuses Api.gs helpers (one shared Apps Script global scope). Client function: api_weekHistory.
var API_HISTORY_SETS_WINDOW_ROWS = 4000; // ~6 months of per-set rows; older weeks are not offered for editing (a bounded read, never the full sheet)

/**
 * Sessions of one training week (Fri-Thu) with their current (non-superseded) sets, for the Verlauf screen. Read live from the Sheet.
 * @param {string} weekStart any ISO date of the wanted week (normalised to its Friday)
 */
function api_weekHistory(weekStart) {
  return guard(function () {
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
    return { data: HistoryCore.weekHistory(sets, sessions, ws) };
  }, 'weekHistory');
}
