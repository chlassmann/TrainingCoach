/**
 * MIG-05: create the "Trainingscoach DB" tabs from webapp/schema/tabs.json (spec: docs/webapp/02-data-model.md).
 *
 * ensureSchema(spreadsheetId, schemaJson) is idempotent: a second run plans zero operations.
 * Rules:
 *  - missing tab: created, header written, row 1 frozen, enum validation, plain-text format, header protection (warning only)
 *  - header present and equal to the spec: nothing to do
 *  - header present and different from the spec: ERROR, never overwritten
 *    (extra columns after the spec columns are allowed, additive migrations, reported as a diff only)
 *
 * The planning logic (planSchema) is pure and runs in Node without Apps Script globals.
 * schemaJson is the parsed or stringified content of tabs.json (Apps Script cannot read repo files,
 * so the caller embeds it, for example as a const generated at deploy time).
 */

var HEADER_PROTECTION_DESC = 'header row (schema)';
var TEXT_FORMAT_TYPES = ['text', 'id', 'json', 'date', 'ts']; // date/ts stay ISO strings (Sheets would parse them into Date objects)

function normalizeState_(st) {
  st = st || {};
  var headers = (st.headers || []).slice();
  while (headers.length && (headers[headers.length - 1] === '' || headers[headers.length - 1] == null)) headers.pop();
  return {
    exists: !!st.exists,
    headers: headers.map(String),
    frozenRows: st.frozenRows || 0,
    validations: st.validations || {},
    textCols: st.textCols || [],
    headerProtected: !!st.headerProtected
  };
}

/** 1 -> A, 26 -> Z, 27 -> AA (A1 notation for open-ended column ranges). */
function colLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function sameList_(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Pure planner.
 * @param {{tabs: Array}} schema parsed tabs.json
 * @param {Object<string, Object|null>} existing map tab name -> state
 *   state = {exists, headers[], frozenRows, validations{col: [values]}, textCols[], headerProtected}
 * @return {{ops: Array, errors: Array, diffs: Array}}
 *   ops: {op: create_tab|write_headers|freeze|validation|text_format|protect_header, tab, ...}
 */
function planSchema(schema, existing) {
  var ops = [], errors = [], diffs = [];
  existing = existing || {};
  schema.tabs.forEach(function (t) {
    if (t.kind === 'U' || t.kind === 'V') return; // P4: ui/view tabs are app- or user-managed (no headers, no validation) — the kit never creates or touches them
    var st = normalizeState_(existing[t.tab]);
    var expected = t.columns.map(function (c) { return c.name; });
    var tabOps = [];
    if (!st.exists) tabOps.push({ op: 'create_tab', tab: t.tab });
    if (st.headers.length === 0) {
      tabOps.push({ op: 'write_headers', tab: t.tab, headers: expected });
    } else {
      var prefix = st.headers.slice(0, expected.length);
      if (!sameList_(prefix, expected)) {
        errors.push({
          tab: t.tab, type: 'header_mismatch', expected: expected, actual: st.headers,
          message: 'Header of ' + t.tab + ' differs from the spec; not overwritten'
        });
        return; // never touch a tab with a foreign header
      }
      if (st.headers.length > expected.length) {
        diffs.push({ tab: t.tab, type: 'extra_columns', columns: st.headers.slice(expected.length) });
      }
    }
    if (st.frozenRows < 1) tabOps.push({ op: 'freeze', tab: t.tab, rows: 1 });
    t.columns.forEach(function (c, i) {
      if (c.type === 'enum') {
        if (!sameList_(st.validations[c.name], c.enum)) {
          tabOps.push({ op: 'validation', tab: t.tab, column: c.name, index: i + 1, values: c.enum.slice() });
        }
      } else if (TEXT_FORMAT_TYPES.indexOf(c.type) >= 0) {
        if (st.textCols.indexOf(c.name) < 0) {
          tabOps.push({ op: 'text_format', tab: t.tab, column: c.name, index: i + 1 });
        }
      }
    });
    if (!st.headerProtected) tabOps.push({ op: 'protect_header', tab: t.tab, columns: expected.length });
    tabOps.forEach(function (o) { ops.push(o); });
  });
  return { ops: ops, errors: errors, diffs: diffs };
}

/** Reads the current state of every schema tab from a Spreadsheet (Apps Script only). */
function readState_(ss, schema) {
  var out = {};
  schema.tabs.forEach(function (t) {
    var sh = ss.getSheetByName(t.tab);
    if (!sh) { out[t.tab] = { exists: false }; return; }
    var lastCol = sh.getLastColumn();
    var headers = lastCol > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0] : [];
    var st = { exists: true, headers: headers, frozenRows: sh.getFrozenRows(), validations: {}, textCols: [], headerProtected: false };
    var hasRow2 = sh.getMaxRows() >= 2;
    t.columns.forEach(function (c) {
      var idx = headers.indexOf(c.name);
      if (idx < 0 || !hasRow2) return;
      var cell = sh.getRange(2, idx + 1);
      if (c.type === 'enum') {
        var rule = cell.getDataValidation();
        if (rule && rule.getCriteriaType() === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) {
          st.validations[c.name] = rule.getCriteriaValues()[0].map(String);
        }
      } else if (TEXT_FORMAT_TYPES.indexOf(c.type) >= 0 && cell.getNumberFormat() === '@') {
        st.textCols.push(c.name);
      }
    });
    st.headerProtected = sh.getProtections(SpreadsheetApp.ProtectionType.RANGE).some(function (p) {
      return p.getDescription() === HEADER_PROTECTION_DESC;
    });
    out[t.tab] = st;
  });
  return out;
}

/**
 * New sheets have a 26 x 1000 grid; Sets has 42 columns. Grow the grid before any range write.
 * Works on any sheet-like object (testable with a fake).
 */
function ensureGrid_(sh, minCols, minRows) {
  var c = sh.getMaxColumns();
  if (c < minCols) sh.insertColumnsAfter(c, minCols - c);
  var r = sh.getMaxRows();
  if (r < minRows) sh.insertRowsAfter(r, minRows - r);
}

/**
 * Applies planned ops to a Spreadsheet (Apps Script only).
 * deadlineMs (optional, epoch ms): stop before the next op once passed; returns the number applied.
 * Safe because every op is idempotent and the planner re-plans from the sheet state on the next run.
 */
function applyOps_(ss, ops, deadlineMs) {
  var applied = 0;
  for (var k = 0; k < ops.length; k++) {
    if (deadlineMs && Date.now() > deadlineMs) break;
    var o = ops[k];
    var sh = o.op === 'create_tab' ? null : ss.getSheetByName(o.tab);
    switch (o.op) {
      case 'create_tab':
        if (!ss.getSheetByName(o.tab)) ss.insertSheet(o.tab);
        break;
      case 'write_headers':
        ensureGrid_(sh, o.headers.length, 2);
        sh.getRange(1, 1, 1, o.headers.length).setValues([o.headers]).setFontWeight('bold');
        break;
      case 'freeze':
        sh.setFrozenRows(o.rows);
        break;
      case 'validation':
        ensureGrid_(sh, o.index, 2);
        {
          var rule = SpreadsheetApp.newDataValidation().requireValueInList(o.values, true).setAllowInvalid(false).build();
          // open-ended A1 range (C2:C): covers rows added later, not only the current grid
          sh.getRange(colLetter_(o.index) + '2:' + colLetter_(o.index)).setDataValidation(rule);
        }
        break;
      case 'text_format':
        ensureGrid_(sh, o.index, 2);
        sh.getRange(colLetter_(o.index) + '2:' + colLetter_(o.index)).setNumberFormat('@');
        break;
      case 'protect_header':
        ensureGrid_(sh, o.columns, 2);
        sh.getRange(1, 1, 1, o.columns).protect().setDescription(HEADER_PROTECTION_DESC).setWarningOnly(true);
        break;
      default:
        throw new Error('unknown op ' + o.op);
    }
    applied++;
  }
  return applied;
}

/**
 * Entry point (Apps Script).
 * @param {string} spreadsheetId
 * @param {Object|string} schemaJson tabs.json content
 * @param {{deadlineMs: (number|undefined), dryRun: (boolean|undefined)}=} opts deadlineMs: epoch ms after which no new op starts
 *   (Apps Script 6 min limit); dryRun: plan only, apply nothing (used for verification)
 * @return {{ok: boolean, applied: number, planned: number, partial: boolean, ops: Array, errors: Array, diffs: Array}}
 */
function ensureSchema(spreadsheetId, schemaJson, opts) {
  var schema = typeof schemaJson === 'string' ? JSON.parse(schemaJson) : schemaJson;
  var ss = SpreadsheetApp.openById(spreadsheetId);
  var plan = planSchema(schema, readState_(ss, schema));
  var applied = (opts && opts.dryRun) ? 0 : applyOps_(ss, plan.ops, opts && opts.deadlineMs);
  var report = { ok: plan.errors.length === 0, applied: applied, planned: plan.ops.length, partial: !(opts && opts.dryRun) && applied < plan.ops.length,
                 ops: plan.ops, errors: plan.errors, diffs: plan.diffs };
  if (typeof Logger !== 'undefined') Logger.log(JSON.stringify({ ok: report.ok, applied: applied, planned: report.planned, partial: report.partial, errors: report.errors, diffs: report.diffs }));
  return report;
}

/**
 * Spot check for verifySchema: header + frozen row per schema tab. U/V tabs (app-/user-managed, no columns) are skipped like in planSchema.
 * @param {{tabs: Array<any>}} schema @param {function(string): any} getSheet tab name -> sheet or null
 * @return {{bad: string[], tabsInSchema: number}}
 */
function spotCheck_(schema, getSheet) {
  var bad = [];
  var tabs = schema.tabs.filter(function (t) { return t.kind !== 'U' && t.kind !== 'V'; });
  tabs.forEach(function (t) {
    var sh = getSheet(t.tab);
    if (!sh) { bad.push(t.tab + ': missing'); return; }
    var hdr = sh.getRange(1, 1, 1, t.columns.length).getValues()[0];
    if (hdr.join('|') !== t.columns.map(function (c) { return c.name; }).join('|')) bad.push(t.tab + ': header differs');
    if (sh.getFrozenRows() < 1) bad.push(t.tab + ': row 1 not frozen');
  });
  return { bad: bad, tabsInSchema: tabs.length };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { planSchema: planSchema, HEADER_PROTECTION_DESC: HEADER_PROTECTION_DESC, ensureGrid_: ensureGrid_, colLetter_: colLetter_, spotCheck_: spotCheck_, TEXT_FORMAT_TYPES: TEXT_FORMAT_TYPES };
}
