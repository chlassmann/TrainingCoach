/**
 * Test runner for MIG-05 on a REAL spreadsheet. Appended to createSchema.js by build_kit.js.
 * Run runEnsureSchemaCheck() from the Apps Script editor; read the result in the execution log.
 * If the log says PARTIAL, simply run it again (idempotent).
 */
var BUDGET_MS = 4.5 * 60 * 1000; // stay below the 6 min Apps Script limit

function runEnsureSchemaCheck() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('TEST_SS_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create('Trainingscoach DB (MIG-05 Test)');
  if (!id) props.setProperty('TEST_SS_ID', ss.getId());
  var schema = JSON.parse(SCHEMA_JSON);
  var t0 = Date.now();

  var first = ensureSchema(ss.getId(), schema, { deadlineMs: t0 + BUDGET_MS });
  var out = { url: ss.getUrl(), first_applied: first.applied, first_planned: first.planned, partial: first.partial,
              errors: first.errors, extra_column_diffs: first.diffs, seconds: Math.round((Date.now() - t0) / 1000) };
  if (first.partial) {
    out.verdict = 'PARTIAL: run runEnsureSchemaCheck again until partial=false';
    Logger.log(JSON.stringify(out, null, 1));
    return;
  }
  // remove the default empty sheet created with the spreadsheet
  var def = ss.getSheetByName('Sheet1') || ss.getSheetByName('Tabellenblatt1');
  if (def && ss.getSheets().length > 1 && def.getLastRow() === 0 && def.getLastColumn() <= 1) ss.deleteSheet(def);

  // second run must plan zero ops
  var second = ensureSchema(ss.getId(), schema, { deadlineMs: Date.now() + BUDGET_MS });
  out.second_planned = second.planned;
  out.second_errors = second.errors.length;

  // independent spot checks (not via the planner)
  var bad = [];
  schema.tabs.forEach(function (t) {
    var sh = ss.getSheetByName(t.tab);
    if (!sh) { bad.push(t.tab + ': missing'); return; }
    var hdr = sh.getRange(1, 1, 1, t.columns.length).getValues()[0];
    if (hdr.join('|') !== t.columns.map(function (c) { return c.name; }).join('|')) bad.push(t.tab + ': header differs');
    if (sh.getFrozenRows() < 1) bad.push(t.tab + ': row 1 not frozen');
  });
  var sets = ss.getSheetByName('Sets');
  out.sets_columns_in_grid = sets ? sets.getMaxColumns() : null;
  var statusIdx = schema.tabs.filter(function (t) { return t.tab === 'Sets'; })[0].columns.map(function (c) { return c.name; }).indexOf('Status') + 1;
  var rule = sets.getRange(2, statusIdx).getDataValidation();
  out.sets_status_dropdown = rule ? rule.getCriteriaValues()[0] : null;
  out.tabs_in_sheet = ss.getSheets().length;
  out.tabs_in_schema = schema.tabs.length;
  out.spot_check_problems = bad;
  out.verdict = (second.planned === 0 && second.errors.length === 0 && bad.length === 0 && out.tabs_in_sheet === out.tabs_in_schema) ? 'PASS' : 'FAIL';
  Logger.log(JSON.stringify(out, null, 1));
}
