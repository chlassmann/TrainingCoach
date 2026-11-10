/**
 * MIG-08 import side: appends migration/out/<Tab>.csv rows to the Sheet tabs. Idempotent: rows whose key already exists are skipped.
 * Pure parts (parseCsv, planImport) run in Node; admin_importCsv needs Apps Script (DriveApp, SpreadsheetApp, LockService).
 */
var IMPORT_ORDER = ['Gyms', 'Exercises', 'ExerciseMuscle', 'ExerciseAlias', 'EquipmentCatalog', 'GymEquipment', 'Principles', 'RuleParams',
  'WeekOverride', 'Sessions', 'Readiness', 'Sets', 'BodyMetrics'];

/** RFC 4180 CSV parser (quotes, doubled quotes, CRLF, embedded newlines); strips a BOM. */
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  var rows = [], row = [], f = '', q = false;
  for (var i = 0; i < text.length; i++) {
    var c = text.charAt(i);
    if (q) {
      if (c === '"') { if (text.charAt(i + 1) === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text.charAt(i + 1) === '\n') i++;
      row.push(f); f = ''; rows.push(row); row = [];
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}

var KEY_SEP_ = String.fromCharCode(1);
var NUM_RE_ = /^-?\d+(\.\d+)?$/;

/** Key part normalized the same way for CSV strings and Sheet cell values (numbers: 1, "1", "1.0", "01" all become "1"). */
function normKey_(v, type) {
  var t = String(v).trim();
  return (type === 'int' || type === 'num') && NUM_RE_.test(t) ? String(Number(t)) : t;
}

/** Typed value to write: num/int -> Number, bool -> true/false (independent of the sheet locale); everything else stays a string. */
function coerce_(v, type) {
  if (v === '') return '';
  if ((type === 'int' || type === 'num') && NUM_RE_.test(v)) return Number(v);
  if (type === 'bool' && /^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return v;
}

/** key spec "A+B" or "Set_ID (dedup Op_ID)" -> ['A','B'] / ['Set_ID'] */
function keyColumns_(key) { return String(key).replace(/\s*\(.*\)\s*$/, '').split('+').map(function (s) { return s.trim(); }); }

/**
 * @param {{tab: string, key: string, columns: Array<{name: string}>}} spec
 * @param {string} csvText
 * @param {Object<string, boolean>} existing set of keys already in the tab (keys joined with '|')
 * @return {{rows: string[][], skipped: number, errors: string[], keys: string[]}} rows to append, in spec column order
 */
function planImport(spec, csvText, existing) {
  var parsed = parseCsv(csvText), errors = [];
  var names = spec.columns.map(function (c) { return c.name; });
  if (!parsed.length || parsed[0].join('|') !== names.join('|')) return { rows: [], skipped: 0, errors: [spec.tab + ': CSV header differs from spec'], keys: [] };
  var kc = keyColumns_(spec.key).map(function (k) { return names.indexOf(k); });
  var opIx = /dedup Op_ID/.test(spec.key) ? names.indexOf('Op_ID') : -1; // second uniqueness key (Sets)
  if (kc.indexOf(-1) >= 0) return { rows: [], skipped: 0, errors: [spec.tab + ': key column not in spec'], keys: [] };
  var seen = {}, rows = [], keys = [], skipped = 0;
  for (var i = 1; i < parsed.length; i++) {
    var r = parsed[i];
    if (r.length === 1 && r[0] === '') continue; // blank line
    if (r.length !== names.length) { errors.push(spec.tab + ' line ' + (i + 1) + ': ' + r.length + ' fields, expected ' + names.length); continue; }
    var bad = null;
    spec.columns.forEach(function (c, ix) { if (!bad && c.type === 'enum' && c.enum && r[ix] !== '' && c.enum.indexOf(r[ix]) < 0) bad = c.name + '=' + r[ix]; });
    if (bad) { errors.push(spec.tab + ' line ' + (i + 1) + ': value not in enum (' + bad + ')'); continue; }
    var parts = kc.map(function (ix) { return normKey_(r[ix], spec.columns[ix].type); });
    if (parts.indexOf('') >= 0) { errors.push(spec.tab + ' line ' + (i + 1) + ': empty key part'); continue; }
    var k = parts.join(KEY_SEP_), ok = opIx >= 0 && r[opIx] !== '' ? 'op' + KEY_SEP_ + r[opIx] : null;
    if (seen[k] || (ok && seen[ok])) { errors.push(spec.tab + ' line ' + (i + 1) + ': duplicate key ' + parts.join('|')); continue; }
    seen[k] = true; if (ok) seen[ok] = true;
    if (existing[k] || (ok && existing[ok])) { skipped++; continue; }
    rows.push(r.map(function (v, ix) { return coerce_(v, spec.columns[ix].type); })); keys.push(k); if (ok) keys.push(ok);
  }
  return { rows: rows, skipped: skipped, errors: errors, keys: keys };
}

/**
 * Apps Script entry. Reads <tab>.csv for every tab in IMPORT_ORDER from the Drive folder and appends new rows under ScriptLock.
 * Never writes if any CSV has an error (all-or-nothing check first). opts.dryRun plans only.
 * @param {string} folderId Drive folder holding the CSVs
 * @param {{dryRun: (boolean|undefined)}=} opts
 */
function admin_importCsv(folderId, opts) {
  var schema = JSON.parse(SCHEMA_JSON);
  var ssId = PropertiesService.getScriptProperties().getProperty('TEST_SS_ID');
  if (!ssId) throw new Error('No sheet: run applySchema first');
  var ss = SpreadsheetApp.openById(ssId), folder = DriveApp.getFolderById(folderId);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var plans = [], errors = [];
    IMPORT_ORDER.forEach(function (tab) {
      var spec = schema.tabs.filter(function (t) { return t.tab === tab; })[0];
      var it = folder.getFilesByName(tab + '.csv');
      if (!it.hasNext()) { errors.push(tab + '.csv missing in folder'); return; }
      var sh = ss.getSheetByName(tab);
      var names = spec.columns.map(function (c) { return c.name; });
      var existing = {}, last = sh.getLastRow();
      if (last > 1) {
        var kcols = keyColumns_(spec.key).map(function (k) { return names.indexOf(k); });
        var opIx = /dedup Op_ID/.test(spec.key) ? names.indexOf('Op_ID') : -1;
        sh.getRange(2, 1, last - 1, names.length).getValues().forEach(function (r) {
          existing[kcols.map(function (ix) { return normKey_(r[ix], spec.columns[ix].type); }).join(KEY_SEP_)] = true;
          if (opIx >= 0 && r[opIx] !== '') existing['op' + KEY_SEP_ + r[opIx]] = true;
        });
      }
      var p = planImport(spec, it.next().getBlob().getDataAsString('UTF-8'), existing);
      errors = errors.concat(p.errors);
      plans.push({ tab: tab, sh: sh, spec: spec, plan: p });
    });
    var report = { errors: errors, tabs: {} };
    if (!errors.length && !(opts && opts.dryRun)) {
      plans.forEach(function (x) {
        var n = x.plan.rows.length;
        if (n) {
          var start = x.sh.getLastRow() + 1;
          ensureGrid_(x.sh, x.spec.columns.length, start + n);
          x.sh.getRange(start, 1, n, x.spec.columns.length).setValues(x.plan.rows);
        }
      });
      SpreadsheetApp.flush();
    }
    plans.forEach(function (x) { report.tabs[x.tab] = { new_rows: x.plan.rows.length, skipped_existing: x.plan.skipped }; });
    Logger.log(JSON.stringify(report, null, 1));
    return report;
  } finally { lock.releaseLock(); }
}

/** Editor entry points (the editor cannot pass arguments): set IMPORT_FOLDER_ID, then run importDryRun, then importApply, then importApply again (must report 0 new rows). */
var IMPORT_FOLDER_ID = 'PASTE_FOLDER_ID_HERE';
function importDryRun() { return admin_importCsv(IMPORT_FOLDER_ID, { dryRun: true }); }
function importApply() { return admin_importCsv(IMPORT_FOLDER_ID); }

if (typeof module !== 'undefined' && module.exports) module.exports = { parseCsv: parseCsv, planImport: planImport, IMPORT_ORDER: IMPORT_ORDER };
