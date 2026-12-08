// MIG-23 cross check, Apps Script entry. Ships next to rules.gs (build.mjs copies this file to dist/Crosscheck.gs).
// Run `crosscheckVolume` in the editor (no arguments), copy the ONE log line starting with {"kind":"volume_crosscheck" into a file.
// Sheet: script properties CROSSCHECK_SS_ID or TEST_SS_ID of THIS project (no code edit needed).

function crosscheckVolume() {
  var t0 = Date.now();
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('CROSSCHECK_SS_ID') || props.getProperty('TEST_SS_ID');
  if (!id) throw new Error('No sheet id: set script property CROSSCHECK_SS_ID oder TEST_SS_ID');
  var ss = SpreadsheetApp.openById(id);
  var tz = ss.getSpreadsheetTimeZone();
  var tables = {};
  ['Sets', 'ExerciseAlias', 'ExerciseMuscle', 'RuleParams'].forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) throw new Error('tab missing: ' + name);
    tables[name] = sh.getDataRange().getValues();
  });
  var readMs = Date.now() - t0;
  var r = Rules.volumeAllWeeks(tables, {
    formatDate: function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); },
    now: Date.now
  });
  var total = 0, max = 0;
  Object.keys(r.callMs).forEach(function (k) { total += r.callMs[k]; if (r.callMs[k] > max) max = r.callMs[k]; });
  Logger.log(JSON.stringify({
    kind: 'volume_crosscheck', rules_hash: Rules.RULES_HASH, weeks: r.weeks, call_ms: r.callMs, unmapped: r.unmapped,
    week_start_mismatch: r.weekStartMismatch, sets_rows: r.sheetRows, read_ms: readMs, volume_ms_total: total, volume_ms_max: max,
    n_weeks: Object.keys(r.weeks).length, total_ms: Date.now() - t0
  }));
}
