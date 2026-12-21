// WP7/M8 schema check adapter (thin I/O, D197: pure logic in cores). Reads every tab (header + rows) and the still-open
// DataQuality rows, runs SchemaCheckCore against the parsed tabs.json and appends new findings to DataQuality.
// SCHEMA_TABS_JSON is shipped by build.mjs as dist/Schema_data.gs (generated from schema/tabs.json every build).
// Entry point is the admin menu item "Schema-Check" (Admin_menu.gs -> menuSchemaCheck_).

var API_SCHEMA_CHECK_MAX_ROWS = 200000; // Menu_read_ reads the LAST maxRows rows; a manual check wants whole tabs

/**
 * Runs the read-only schema check and writes new findings to DataQuality (Status 'open').
 * Never corrects the sheet. Returns {added, skipped, total, capped} or {writeError: true} when the DataQuality tab
 * itself is missing (findings could not be written anywhere).
 * @param {any} ss open Spreadsheet
 * @returns {{added?:number, skipped?:number, total?:number, capped?:boolean, writeError?:boolean}}
 */
function ApiSchemaCheck_run_(ss) {
  var names = ss.getSheets().map(function (sh) { return sh.getName(); });
  if (names.indexOf('DataQuality') < 0) return { writeError: true };

  var schema = JSON.parse(SCHEMA_TABS_JSON);
  var tabs = {};
  names.forEach(function (n) { tabs[n] = Menu_read_(ss, n, API_SCHEMA_CHECK_MAX_ROWS); });
  var res = SchemaCheckCore.checkSchema(schema.tabs, { tabNames: names, tabs: tabs });

  // dedup keys of findings that are still open (a re-run never duplicates them)
  var dq = Menu_read_(ss, 'DataQuality', API_SCHEMA_CHECK_MAX_ROWS);
  var openKeys = [];
  if (dq.header.length) {
    Menu_objects_(dq).forEach(function (r) {
      if (String(r.Status).trim() === 'open') {
        openKeys.push(SchemaCheckCore.findingKey(String(r.Type), String(r.Tab), String(r.Row_Key), String(r.Field), String(r.Raw_Value)));
      }
    });
  }

  var nowIso = Utilities.formatDate(new Date(), 'Europe/Berlin', "yyyy-MM-dd'T'HH:mm:ss");
  var plan = SchemaCheckCore.planAppends(res.findings, openKeys, nowIso);
  plan.rows.forEach(function (row) { ApiJobs_appendRow_(ss, 'DataQuality', row); });
  return { added: plan.rows.length, skipped: plan.skipped, total: res.total, capped: res.capped };
}
