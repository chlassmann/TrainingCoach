// WP7/M8 schema check adapter (thin I/O, D197: pure logic in cores). Reads every tab (header + rows) and the still-open
// DataQuality rows, runs SchemaCheckCore against the parsed tabs.json and appends new findings to DataQuality.
// SCHEMA_TABS_JSON is shipped by build.mjs as dist/Schema_data.gs (generated from schema/tabs.json every build).
// Entry point is the admin menu item "Schema-Check" (Admin_menu.gs -> menuSchemaCheck_).
//
// Concurrency (review follow-up to 9c5666b, finding #2): the dedup read + append run inside ApiJobs_withLock_, so two
// concurrent checks cannot both append the same finding. All other tabs are read OUTSIDE the lock (long I/O must not
// hold the script lock against the jobs worker); DataQuality is read exactly ONCE, inside the lock, and serves both
// the dedup keys and its own schema check (finding #3). New findings are appended in ONE batch Api_append_ call
// (every cell through ApiCore.safeText, like ApiJobs_appendRow_ does per row) so the lock is held only briefly.
//
// Read window (findings #4/#5): Menu_read_ reads the LAST API_SCHEMA_CHECK_MAX_ROWS rows of a tab. Each snapshot
// carries firstRow (sheet row of rows[0]) so '#'-fallback row keys point at the real sheet row, and tabs whose
// window did not start at row 2 are reported as `truncated` in the result (alert lists them) instead of being
// silently skipped. 200000 rows is far beyond any realistic tab (a spreadsheet is capped at 10M cells total).

var API_SCHEMA_CHECK_MAX_ROWS = 200000;

/**
 * Runs the read-only schema check and writes new findings to DataQuality (Status 'open').
 * Never corrects the sheet. Returns {added, skipped, total, capped, truncated} or {busy:true} when another run
 * holds the script lock, or {writeError:true} when the DataQuality tab itself is missing.
 * @param {any} ss open Spreadsheet
 * @returns {{added?:number, skipped?:number, total?:number, capped?:boolean, truncated?:string[], busy?:boolean, writeError?:boolean}}
 */
function ApiSchemaCheck_run_(ss) {
  var names = ss.getSheets().map(function (sh) { return sh.getName(); });
  if (names.indexOf('DataQuality') < 0) return { writeError: true };

  var schema = JSON.parse(SCHEMA_TABS_JSON);
  var tabs = {};
  var truncated = [];
  names.forEach(function (n) {
    if (n === 'DataQuality') return; // read once, inside the lock (fresh dedup keys + own schema check)
    var sh = ss.getSheetByName(n);
    var t = Menu_read_(ss, n, API_SCHEMA_CHECK_MAX_ROWS);
    var lr = sh ? sh.getLastRow() : 0;
    var firstRow = t.rows.length ? lr - t.rows.length + 1 : 2; // Menu_read_ start = max(2, lr - maxRows + 1)
    tabs[n] = { header: t.header, rows: t.rows, firstRow: firstRow };
    if (firstRow > 2) truncated.push(n);
  });

  var locked = ApiJobs_withLock_(function () {
    var dqSh = ss.getSheetByName('DataQuality');
    var dq = Menu_read_(ss, 'DataQuality', API_SCHEMA_CHECK_MAX_ROWS);
    var dqFirstRow = dq.rows.length && dqSh ? dqSh.getLastRow() - dq.rows.length + 1 : 2;
    tabs['DataQuality'] = { header: dq.header, rows: dq.rows, firstRow: dqFirstRow };
    if (dqFirstRow > 2) truncated.push('DataQuality');

    var res = SchemaCheckCore.checkSchema(schema.tabs, { tabNames: names, tabs: tabs });

    // dedup keys of findings that are still open (a re-run never duplicates them); P4: the open row objects are reused for the stale-resolution pass
    var openKeys = [];
    /** @type {string[]} */ var ignoredKeys = []; // Status 'ignored' rows: the owner said "known, leave it" - never re-flagged
    /** @type {any[]} */ var openRows = [];
    if (dq.header.length) {
      Menu_objects_(dq).forEach(function (r) {
        var st = String(r.Status).trim();
        if (st === 'open') {
          openKeys.push(SchemaCheckCore.findingKey(String(r.Type), String(r.Tab), String(r.Row_Key), String(r.Field), String(r.Raw_Value)));
          openRows.push(r);
        } else if (st === 'ignored') {
          ignoredKeys.push(SchemaCheckCore.findingKey(String(r.Type), String(r.Tab), String(r.Row_Key), String(r.Field), String(r.Raw_Value)));
        }
      });
    }

    var nowIso = Utilities.formatDate(new Date(), 'Europe/Berlin', "yyyy-MM-dd'T'HH:mm:ss");
    var plan = SchemaCheckCore.planAppends(res.findings, openKeys, nowIso, ignoredKeys);
    // one batch append (ApiJobs_appendRow_ maps+safeTexts per row; replicated here for all rows at once)
    var header = Api_header_(dqSh);
    var rows = plan.rows.map(function (row) {
      return header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(row[h]), 50000); });
    });
    Api_append_(dqSh, rows, 'DataQuality', header);
    // P4: self-healing backlog — an open schema_* row whose finding no longer reproduces (enum extended, row cleaned,
    // tab dropped) is resolved in the same locked step. Capped runs resolve nothing: a missing key could be the cap.
    var resolved = 0;
    if (!res.capped && !truncated.length) { /* review follow-up: a truncated read window hides findings just like the cap */
      var stale = SchemaCheckCore.planResolutions(res.findings, openRows, 'Re-Check bestanden (P4): Befund reproduziert sich nicht mehr');
      if (stale.length) {
        var updates = stale.map(function (r) {
          return { tab: 'DataQuality', keyCol: 'DQ_ID', key: r.DQ_ID, all: true, values: { Status: 'resolved', Handling: r.Handling } }; /* review follow-up: resolve every duplicate DQ_ID, not just the last */
        });
        Api_applyUpdates_(ss, updates, { DataQuality: header });
        resolved = updates.length;
      }
    }
    return { added: plan.rows.length, skipped: plan.skipped, resolved: resolved, total: res.total, capped: res.capped };
  });
  if (!locked || locked.busy) return { busy: true };
  locked.truncated = truncated;
  return locked;
}
