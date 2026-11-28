/**
 * Test runner for MIG-05 on a REAL spreadsheet. Appended to createSchema.js by build_kit.js.
 * Step 1: run applySchema() until the log says partial=false. Step 2: run verifySchema() (own execution, 6 min limit).
 */
var BUDGET_MS = 4.5 * 60 * 1000; // stay below the 6 min Apps Script limit

function openTestSheet_(createIfMissing) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('TEST_SS_ID');
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (e) {
      if (!/not found|no item|permission|access/i.test(String(e))) throw e; // transient errors: rerun, do not orphan a half-built sheet
      Logger.log('stored test sheet gone (' + e + '), creating a new one');
    }
  }
  if (!createIfMissing) throw new Error('No test sheet yet: run applySchema first');
  var ss = SpreadsheetApp.create('Trainingscoach DB (MIG-05 Test)');
  props.setProperty('TEST_SS_ID', ss.getId());
  return ss;
}

function applySchema() {
  var ss = openTestSheet_(true);
  var schema = JSON.parse(SCHEMA_JSON);
  var t0 = Date.now();
  var r = ensureSchema(ss.getId(), schema, { deadlineMs: t0 + BUDGET_MS });
  if (!r.partial) {
    var names = schema.tabs.map(function (t) { return t.tab; });
    ss.getSheets().forEach(function (sh) { // default tab in any UI locale: first empty sheet that is not in the schema
      if (names.indexOf(sh.getName()) < 0 && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
    });
  }
  Logger.log(JSON.stringify({ url: ss.getUrl(), applied: r.applied, planned: r.planned, partial: r.partial, errors: r.errors,
    extra_column_diffs: r.diffs, seconds: Math.round((Date.now() - t0) / 1000),
    next: r.partial ? 'PARTIAL: run applySchema again' : 'done: now run verifySchema' }, null, 1));
}

function verifySchema() {
  var ss = openTestSheet_(false);
  var schema = JSON.parse(SCHEMA_JSON);
  var t0 = Date.now();
  var second = ensureSchema(ss.getId(), schema, { dryRun: true }); // plan only, never mutates
  var bad = [];
  schema.tabs.forEach(function (t) {
    var sh = ss.getSheetByName(t.tab);
    if (!sh) { bad.push(t.tab + ': missing'); return; }
    var hdr = sh.getRange(1, 1, 1, t.columns.length).getValues()[0];
    if (hdr.join('|') !== t.columns.map(function (c) { return c.name; }).join('|')) bad.push(t.tab + ': header differs');
    if (sh.getFrozenRows() < 1) bad.push(t.tab + ': row 1 not frozen');
  });
  var out = { url: ss.getUrl(), second_planned: second.planned, second_errors: second.errors.length };
  var setsSpec = schema.tabs.filter(function (t) { return t.tab === 'Sets'; })[0];
  var sets = ss.getSheetByName('Sets');
  if (sets) {
    out.sets_columns_in_grid = sets.getMaxColumns();
    out.sets_columns_in_spec = setsSpec.columns.length;
    var statusIdx = setsSpec.columns.map(function (c) { return c.name; }).indexOf('Status') + 1;
    var rule = sets.getRange(2, statusIdx).getDataValidation();
    out.sets_status_dropdown = rule ? rule.getCriteriaValues()[0] : null;
  }
  out.tabs_in_sheet = ss.getSheets().length;
  out.tabs_in_schema = schema.tabs.length;
  out.spot_check_problems = bad;
  out.seconds = Math.round((Date.now() - t0) / 1000);
  out.verdict = (!second.partial && second.planned === 0 && second.errors.length === 0 && bad.length === 0 &&
    out.tabs_in_sheet === out.tabs_in_schema && out.sets_status_dropdown) ? 'PASS' : 'FAIL';
  Logger.log(JSON.stringify(out, null, 1));
}
