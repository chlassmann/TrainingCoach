// @ts-check
'use strict';
/**
 * WP7/M8 schema check core. PURE: no Sheet, no clock, no network. The adapter (Api_schema_check.gs) reads every tab
 * (header + rows) and the open DataQuality rows, passes them together with the parsed tabs.json (shipped as
 * SCHEMA_TABS_JSON by build.mjs -> dist/Schema_data.gs) and "now"; this module returns the findings and the
 * DataQuality rows to append. Global `SchemaCheckCore` (build.mjs ships server/*_core.js as Schema_checkCore.gs).
 *
 * Checks (review M8, read-only — the sheet is never corrected automatically):
 *   - schema_missing_tab:     a tabs.json tab does not exist in the sheet
 *   - schema_missing_column:  a tabs.json column is absent from the tab's header row (reported once per column)
 *   - schema_enum_violation:  a non-empty cell value is not in the column's enum list (tabs.json)
 *   - schema_empty_required:  a req=true column is empty in a data row
 *   - schema_orphan_tab:      a sheet tab is not defined in tabs.json
 * Fully empty rows are skipped (formatting below the data must not flag every req column). Values are compared
 * trimmed and case-sensitively; 0 and FALSE are values, not empty. Composite keys ("A+B") join the key cell values
 * with '+'; a parenthetical in the key spec ("Set_ID (dedup Op_ID)") is stripped. When a key column is missing or
 * empty, the row key falls back to '#<sheet row number>' (snapshot tabs may carry firstRow = sheet row of rows[0];
 * default 2, because Menu_read_ reads a tail window that need not start at row 2 — review finding #4).
 *
 * Findings carry a stable `key` (type|tab|rowKey|field|rawValue). planAppends dedups against the keys of still-open
 * DataQuality rows (a re-run never duplicates an open finding; a resolved finding may be flagged again; a finding whose row is Status 'ignored' is never flagged again - the owner's "known, leave it") and builds
 * the append rows with a run-unique DQ_ID (hash of key+now+index, so a re-flagged resolved finding never collides
 * with its old DQ_ID; unique within a run, not stable across runs — review finding #7). Findings are capped at MAX_FINDINGS; `total` still counts everything found.
 */
var SchemaCheckCore = (function () {
  var MAX_FINDINGS = 500;
  var TYPES = ['schema_missing_tab', 'schema_missing_column', 'schema_enum_violation', 'schema_empty_required', 'schema_orphan_tab'];

  /** @type {Record<string, string>} */ var HANDLING = {
    schema_missing_tab: 'Tab fehlt im Sheet — Spalten und Zeilen nicht prüfbar',
    schema_missing_column: 'Spalte fehlt im Header — Spalte gemäß tabs.json ergänzen oder Schema anpassen',
    schema_enum_violation: 'Wert steht nicht in der Enum-Liste der Spalte (tabs.json)',
    schema_empty_required: 'Pflichtfeld ist leer',
    schema_orphan_tab: 'Tab ist nicht in tabs.json definiert — prüfen oder ins Schema aufnehmen'
  };

  /** @param {any} v @returns {string} cell text: null/undefined -> '', Date -> ISO, else trimmed string (0/FALSE are values) */
  function cellText(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return isNaN(v.getTime()) ? String(v) : v.toISOString();
    return String(v).trim();
  }

  /**
   * @param {string} type @param {string} tab @param {string} rowKey @param {string} field @param {string} rawValue @returns {string} stable dedup key
   * Leading apostrophes are stripped from rawValue on BOTH sides (finding and read-back row), after trimming like
   * safeText itself trims: every DataQuality append routes each cell through ApiCore.safeText, which trims and
   * prefixes values starting with = + - @ TAB CR with an apostrophe (formula-injection guard). Whether Sheets
   * returns that escape apostrophe on read or consumes it, normalizing both sides keeps the dedup key stable
   * either way (review follow-up to 9c5666b, finding #1).
   */
  function findingKey(type, tab, rowKey, field, rawValue) {
    var raw = String(rawValue == null ? '' : rawValue).trim().replace(/^'+/, '');
    return [type, tab, rowKey, field, raw].join('|');
  }

  /** @param {string} keySpec tabs.json key, e.g. "Exercise_ID+Muscle" or "Set_ID (dedup Op_ID)" @returns {string[]} key column names */
  function keyColumns(keySpec) {
    return String(keySpec || '').replace(/\s*\([^)]*\)/g, '').split('+').map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
  }

  /**
   * @param {any[]} tabs parsed tabs.json `tabs` array
   * @param {{tabNames: string[], tabs: Record<string, {header: string[], rows: any[][], firstRow?: number}>}} sheet sheet snapshot (firstRow = sheet row number of rows[0], default 2)
   * @returns {{findings: any[], total: number, capped: boolean}} findings (<= MAX_FINDINGS), total count, capped flag
   */
  function checkSchema(tabs, sheet) {
    /** @type {any[]} */ var findings = [];
    var total = 0;
    /** @param {string} type @param {string} tab @param {string} rowKey @param {string} field @param {string} rawValue */
    function add(type, tab, rowKey, field, rawValue) {
      total++;
      if (findings.length >= MAX_FINDINGS) return;
      findings.push({
        key: findingKey(type, tab, rowKey, field, rawValue),
        type: type, tab: tab, rowKey: rowKey, field: field, rawValue: rawValue,
        handling: HANDLING[type] || HANDLING.schema_orphan_tab
      });
    }

    /** @type {Record<string, boolean>} */ var schemaNames = {};
    tabs.forEach(function (/** @type {any} */ t) {
      schemaNames[t.tab] = true;
      var snap = sheet.tabs[t.tab];
      // P4: ui/view tabs (kind U/V, no schema columns) are documented only — never checked, never reported as missing (the app creates them on demand)
      if (t.kind === 'U' || t.kind === 'V') return;
      if (!snap || !sheet.tabNames || sheet.tabNames.indexOf(t.tab) < 0) {
        add('schema_missing_tab', t.tab, '-', '-', '(Tab fehlt)');
        return;
      }
      var header = snap.header || [];
      var rows = snap.rows || [];
      var cols = t.columns || [];
      // header-level: every schema column must be present (once per column, not per row)
      cols.forEach(function (/** @type {any} */ c) {
        if (header.indexOf(c.name) < 0) add('schema_missing_column', t.tab, '-', c.name, '(Spalte fehlt)');
      });
      var keyCols = keyColumns(t.key);
      rows.forEach(function (/** @type {any[]} */ row, ri) {
        // skip fully empty rows (formatting below the data)
        var anyValue = false;
        for (var ci = 0; ci < row.length; ci++) { if (cellText(row[ci]) !== '') { anyValue = true; break; } }
        if (!anyValue) return;
        // row key from the key columns; fallback '#<sheet row>' when a key column is missing or empty
        /** @type {string[]} */ var keyParts = [];
        var keyOk = keyCols.length > 0;
        keyCols.forEach(function (k) {
          var ki = header.indexOf(k);
          var kv = ki < 0 ? '' : cellText(row[ki]);
          if (!kv) keyOk = false;
          keyParts.push(kv);
        });
        var rowKey = keyOk ? keyParts.join('+') : '#' + ((snap.firstRow || 2) + ri);
        cols.forEach(function (/** @type {any} */ c) {
          var idx = header.indexOf(c.name);
          if (idx < 0) return; // missing column already reported at header level
          var value = cellText(row[idx]);
          if (c.req === true && value === '') add('schema_empty_required', t.tab, rowKey, c.name, '(leer)');
          if (c.type === 'enum' && Array.isArray(c.enum) && value !== '' && c.enum.indexOf(value) < 0) {
            add('schema_enum_violation', t.tab, rowKey, c.name, value);
          }
        });
      });
    });

    // orphan tabs: in the sheet but not in tabs.json
    (sheet.tabNames || []).forEach(function (name) {
      if (!schemaNames[name]) add('schema_orphan_tab', name, '-', '-', '(Tab nicht in tabs.json)');
    });

    return { findings: findings, total: total, capped: total > findings.length };
  }

  /** @param {string} s @param {number} seed @returns {number} FNV-1a 32-bit */
  function fnv1a(s, seed) {
    var h = seed >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /** @param {string} s @returns {string} 12 hex chars (two FNV-1a rounds with different seeds) */
  function hash12(s) {
    var a = ('00000000' + fnv1a(s, 2166136261).toString(16)).slice(-8);
    var b = ('00000000' + fnv1a(s, 2246822519).toString(16)).slice(-8);
    return a + b.slice(0, 4);
  }

  /**
   * @param {any[]} findings checkSchema findings
   * @param {string[]} existingOpenKeys finding keys of still-open DataQuality rows (dedup)
   * @param {string} nowIso run timestamp for Ts and the DQ_ID hash
   * @param {string[]=} ignoredKeys finding keys of DataQuality rows with Status 'ignored' (never re-flagged)
   * @returns {{rows: any[], skipped: number}} DataQuality rows to append (Status 'open') and how many findings were skipped as already open
   */
  function planAppends(findings, existingOpenKeys, nowIso, ignoredKeys) {
    /** @type {Record<string, boolean>} */ var open = {};
    (existingOpenKeys || []).forEach(function (k) { open[k] = true; });
    (ignoredKeys || []).forEach(function (k) { open[k] = true; }); // Status 'ignored' rows suppress the finding for good
    /** @type {any[]} */ var rows = [];
    var skipped = 0;
    findings.forEach(function (/** @type {any} */ f, i) {
      if (open[f.key]) { skipped++; return; }
      rows.push({
        DQ_ID: 'DQ-' + hash12(f.key + '|' + nowIso + '|' + i),
        Ts: nowIso,
        Tab: f.tab,
        Row_Key: f.rowKey,
        Field: f.field,
        Type: f.type,
        Raw_Value: f.rawValue,
        Handling: f.handling,
        Status: 'open'
      });
    });
    return { rows: rows, skipped: skipped };
  }

  /**
   * P4: self-healing backlog — an open schema_* DataQuality row whose finding no longer reproduces in a fresh (UNCAPPED)
   * run is stale (fixed by a schema extension, a cleaned row, a dropped tab) and is resolved automatically instead of
   * piling up. Capped runs must NOT resolve anything (a finding can be missing only because of the cap), so the caller
   * passes the fresh findings only when res.capped is false.
   * @param {any[]} findings fresh findings of this run (uncapped), each with the stable `key`
   * @param {any[]} openRows open DataQuality rows as objects (Type, Tab, Row_Key, Field, Raw_Value, DQ_ID, Status)
   * @param {string} handlingNote Handling text for the resolved rows
   * @returns {Array<{DQ_ID:string, Handling:string}>} rows to mark Status 'resolved'
   */
  function planResolutions(findings, openRows, handlingNote) {
    /** @type {Record<string, boolean>} */ var fresh = {};
    (findings || []).forEach(function (f) { fresh[f.key] = true; });
    /** @type {Array<{DQ_ID:string, Handling:string}>} */ var out = [];
    (openRows || []).forEach(function (r) {
      if (String(r.Status).trim() !== 'open') return;
      if (TYPES.indexOf(String(r.Type).trim()) < 0) return; // only schema-check findings are provably stale by a re-run
      var key = findingKey(String(r.Type), String(r.Tab), String(r.Row_Key), String(r.Field), String(r.Raw_Value));
      if (fresh[key]) return; // still reproduces -> stays open
      out.push({ DQ_ID: String(r.DQ_ID), Handling: handlingNote });
    });
    return out;
  }

  return {
    MAX_FINDINGS: MAX_FINDINGS,
    TYPES: TYPES,
    cellText: cellText,
    findingKey: findingKey,
    keyColumns: keyColumns,
    checkSchema: checkSchema,
    hash12: hash12,
    planAppends: planAppends,
    planResolutions: planResolutions
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SchemaCheckCore; // Node tests only; inert in Apps Script
