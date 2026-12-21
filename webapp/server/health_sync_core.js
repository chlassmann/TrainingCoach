'use strict';
var HealthSyncCore = (function () {
  var TYPE = 'import_flag';
  var TAB = 'BodyMetrics';
  var FIELD = 'day';
  var DECIDED = ['open', 'resolved', 'ignored'];

  /** @param {any} value @returns {any} */
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== 'object') return value;
    /** @type {Record<string,any>} */
    var out = {};
    Object.keys(value).sort().forEach(function (key) { out[key] = canonical(value[key]); });
    return out;
  }

  /** @param {any} value @returns {string} */
  function canonicalJson(value) { return JSON.stringify(canonical(value)); }

  /** @param {string} text @returns {string} */
  function hash8(text) {
    var g = /** @type {any} */ (globalThis);
    var core = g.DriveImportCore || require('./drive_import_core.js');
    return core.hash8(text);
  }

  /** @param {any} values @returns {string} */
  function valuesHash(values) { return hash8(canonicalJson(values)); }

  /** @param {string} date @param {any} values @returns {string} */
  function flagId(date, values) { return 'DQ-HS-' + date + '-' + valuesHash(values); }

  /** @param {any} row @returns {any|null} */
  function parseRow(row) {
    if (!row || String(row.Type || '') !== TYPE || String(row.Tab || '') !== TAB || String(row.Field || '') !== FIELD) return null;
    var date = String(row.Row_Key || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    /** @type {any} */
    var values;
    try { values = JSON.parse(String(row.Raw_Value || '')); } catch { return null; }
    if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
    var hash = valuesHash(values);
    return { id: String(row.DQ_ID || flagId(date, values)), date: date, values: values, hash: hash,
      status: String(row.Status || ''), hint: String(row.Handling || ''), ts: String(row.Ts || '') };
  }

  /** @param {any[]} rows @returns {any[]} */
  function parseRows(rows) {
    return (Array.isArray(rows) ? rows : []).map(parseRow).filter(function (row) { return row !== null; });
  }

  /** @param {any[]} held @param {any[]} existingRows @param {string} nowIso @returns {{rows:any[], skipped:number}} */
  function planAppends(held, existingRows, nowIso) {
    var existing = parseRows(existingRows);
    /** @type {Record<string,boolean>} */
    var seen = {};
    existing.forEach(function (flag) { if (DECIDED.indexOf(flag.status) >= 0) seen[flag.date + '|' + flag.hash] = true; });
    /** @type {any[]} */
    var rows = [];
    var skipped = 0;
    (Array.isArray(held) ? held : []).forEach(function (item) {
      var date = String(item && item.day || '');
      var values = item && item.values;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length) return;
      var hash = valuesHash(values);
      var key = date + '|' + hash;
      if (seen[key]) { skipped++; return; }
      seen[key] = true;
      rows.push({ DQ_ID: flagId(date, values), Ts: nowIso, Tab: TAB, Row_Key: date, Field: FIELD, Type: TYPE,
        Raw_Value: canonicalJson(values), Handling: String(item.hint || 'Bitte prüfen'), Status: 'open' });
    });
    return { rows: rows, skipped: skipped };
  }

  /** @param {Record<string,Record<string,number>>} days @param {any[]} existingRows @returns {{days:Record<string,Record<string,number>>, skipped:any[]}} */
  function filterDays(days, existingRows) {
    var existing = parseRows(existingRows).filter(function (flag) { return DECIDED.indexOf(flag.status) >= 0; });
    /** @type {Record<string,Record<string,number>>} */
    var out = {};
    /** @type {any[]} */
    var skipped = [];
    Object.keys(days || {}).sort().forEach(function (date) {
      var hash = valuesHash(days[date]);
      var match = existing.filter(function (flag) { return flag.date === date && flag.hash === hash; })[0];
      if (match) { skipped.push({ day: date, hash: hash, status: match.status, flagId: match.id }); return; }
      out[date] = days[date];
    });
    return { days: out, skipped: skipped };
  }

  /** @param {any[]} rows @returns {any[]} */
  function openFlags(rows) {
    return parseRows(rows).filter(function (flag) { return flag.status === 'open'; }).sort(function (a, b) {
      return a.date < b.date ? 1 : a.date > b.date ? -1 : a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  /** @param {any[]} rows @returns {number} */
  function openDayCount(rows) {
    /** @type {Record<string,boolean>} */
    var days = {};
    openFlags(rows).forEach(function (flag) { days[flag.date] = true; });
    return Object.keys(days).length;
  }

  /** @param {any[]} rows @param {any} payload @param {(iso:string)=>string} weekOf @returns {{ok:true, flag:any}|{ok:false, err:{code:string,msg:string}}} */
  function validateBodyDecision(rows, payload, weekOf) {
    var id = String(payload && payload.healthFlagId || '');
    var mode = String(payload && payload.healthFlagMode || '');
    var bad = function (/** @type {string} */ code, /** @type {string} */ msg) { return /** @type {{ok:false, err:{code:string,msg:string}}} */ ({ ok: false, err: { code: code, msg: msg } }); };
    if (!id || (mode !== 'accept' && mode !== 'correct')) return bad('VALIDATION', 'Health-Sync-Entscheidung ungültig.');
    var raw = (Array.isArray(rows) ? rows : []).filter(function (row) { return String(row && row.DQ_ID || '') === id; })[0];
    var flag = parseRow(raw);
    if (!flag) return bad('NOT_FOUND', 'Der Prüf-Eintrag wurde nicht gefunden.');
    if (flag.status !== 'open') return bad('VALIDATION', 'Der Prüf-Eintrag ist bereits entschieden.');
    var days = payload && payload.days;
    var isos = days && typeof days === 'object' && !Array.isArray(days) ? Object.keys(days) : [];
    if (isos.length !== 1 || isos[0] !== flag.date) return bad('VALIDATION', 'Die Entscheidung muss genau den zurückgehaltenen Tag enthalten.');
    if (payload.weekStart !== weekOf(flag.date)) return bad('VALIDATION', 'Der Wochenbeginn passt nicht zum zurückgehaltenen Tag.');
    var values = days[flag.date];
    if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length) return bad('VALIDATION', 'Keine Tageswerte übergeben.');
    if (mode === 'accept' && valuesHash(values) !== flag.hash) return bad('VALIDATION', 'Die Werte wurden verändert. Bitte „Korrigieren“ verwenden.');
    if (mode === 'correct' && !Object.keys(values).some(function (key) { return values[key] !== null && values[key] !== ''; })) return bad('VALIDATION', 'Bitte mindestens einen Wert eintragen oder den Tag verwerfen.');
    return { ok: true, flag: flag };
  }

  return { TYPE: TYPE, TAB: TAB, FIELD: FIELD, canonical: canonical, canonicalJson: canonicalJson, valuesHash: valuesHash,
    flagId: flagId, parseRow: parseRow, parseRows: parseRows, planAppends: planAppends, filterDays: filterDays,
    openFlags: openFlags, openDayCount: openDayCount, validateBodyDecision: validateBodyDecision };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = HealthSyncCore;
