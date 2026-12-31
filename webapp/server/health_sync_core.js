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

  /** @param {any} value @returns {boolean} */
  function isIsoDay(value) {
    var iso = String(value == null ? '' : value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    var ms = Date.parse(iso + 'T00:00:00Z');
    return !isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === iso;
  }

  /* Dedup fingerprint of a held day: only the metrics the import validator flags on. Volatile extras (steps, sleep, muscleMass, bodyFat) change
   * between syncs and must not re-flag an already decided anomaly; any change in a core metric does. Days without core metrics use the full hash. */
  var CORE = ['weight', 'kcal', 'protein', 'carbs', 'fat'];

  /** @param {any} values @returns {string} */
  function dedupHash(values) {
    /** @type {Record<string,any>} */
    var core = {};
    CORE.forEach(function (key) { if (values && values[key] !== undefined && values[key] !== null && values[key] !== '') core[key] = values[key]; });
    return valuesHash(Object.keys(core).length ? core : values);
  }

  /** @param {string} date @param {any} values @returns {string} */
  function flagId(date, values) { return 'DQ-HS-' + date + '-' + valuesHash(values); }

  /** @param {any} row @returns {any|null} */
  function parseRow(row) {
    if (!row || String(row.Type || '') !== TYPE || String(row.Tab || '') !== TAB || String(row.Field || '') !== FIELD) return null;
    var date = String(row.Row_Key || '');
    if (!isIsoDay(date)) return null;
    /** @type {any} */
    var values;
    try { values = JSON.parse(String(row.Raw_Value || '')); } catch { return null; }
    if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
    var hash = valuesHash(values);
    return { id: String(row.DQ_ID || flagId(date, values)), date: date, values: values, hash: hash, dkey: dedupHash(values),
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
    existing.forEach(function (flag) { if (DECIDED.indexOf(flag.status) >= 0) seen[flag.date + '|' + flag.dkey] = true; });
    /** @type {any[]} */
    var rows = [];
    var skipped = 0;
    (Array.isArray(held) ? held : []).forEach(function (item) {
      var date = String(item && item.day || '');
      var values = item && item.values;
      if (!isIsoDay(date) || !values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length) return;
      var key = date + '|' + dedupHash(values);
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

  /** @param {any} stored @param {any} values @returns {boolean} */
  function bodyValuesMatch(stored, values) {
    if (!stored || typeof stored !== 'object' || !values || typeof values !== 'object' || Array.isArray(values)) return false;
    var keys = Object.keys(values);
    if (!keys.length) return false;
    return keys.every(function (key) {
      var expected = values[key];
      var actual = stored[key];
      if (expected === null || expected === undefined || expected === '') return actual === null || actual === undefined || actual === '';
      if (typeof expected === 'number') return typeof actual === 'number' && isFinite(actual) && Math.abs(actual - expected) < 1e-9;
      return String(actual) === String(expected);
    });
  }

  /** @param {any[]} rows @param {any} payload @param {(iso:string)=>string} weekOf @param {boolean=} allowResolved @returns {{ok:true, flag:any}|{ok:false, err:{code:string,msg:string}}} */
  function validateBodyDecision(rows, payload, weekOf, allowResolved) {
    var id = String(payload && payload.healthFlagId || '');
    var mode = String(payload && payload.healthFlagMode || '');
    var bad = function (/** @type {string} */ code, /** @type {string} */ msg) { return /** @type {{ok:false, err:{code:string,msg:string}}} */ ({ ok: false, err: { code: code, msg: msg } }); };
    if (!id || (mode !== 'accept' && mode !== 'correct')) return bad('VALIDATION', 'Health-Sync-Entscheidung ungültig.');
    var raw = (Array.isArray(rows) ? rows : []).filter(function (row) { return String(row && row.DQ_ID || '') === id; })[0];
    var flag = parseRow(raw);
    if (!flag) return bad('NOT_FOUND', 'Der Prüf-Eintrag wurde nicht gefunden.');
    if (flag.status !== 'open' && !(allowResolved === true && flag.status === 'resolved')) return bad('VALIDATION', 'Der Prüf-Eintrag ist bereits entschieden.');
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

  /** @param {any} input @param {string} todayIso @returns {any} */
  function normalizeDays(input, todayIso) {
    var source = Array.isArray(input) ? input : String(input == null ? '' : input).split(',');
    /** @type {string[]} */
    var days = [];
    source.forEach(function (value) {
      var iso = String(value == null ? '' : value).trim();
      if (isIsoDay(iso) && days.indexOf(iso) < 0) days.push(iso);
    });
    if (!days.length) return { ok: false, msg: 'Keine gültigen Tage ausgewählt (JJJJ-MM-TT).' };
    if (days.length > 62) return { ok: false, msg: 'Höchstens 62 Tage auf einmal synchronisieren.' };
    days.sort();
    if (todayIso && days[days.length - 1] > todayIso) return { ok: false, msg: 'Es können keine zukünftigen Tage synchronisiert werden.' };
    return { ok: true, days: days };
  }

  /** @param {any} summary @returns {any} */
  function jobResult(summary) {
    var s = summary || {};
    /** @type {any[]} */
    var results = Array.isArray(s.results) ? s.results : [];
    return { days: Number(s.processed != null ? s.processed : s.found != null ? s.found : s.requested) || 0,
      held: Number(s.held) || results.filter(function (r) { return r && r.held === true; }).length,
      skippedDecided: Number(s.skippedDecided) || 0, files: Number(s.files) || 0, ops: Number(s.ops) || 0,
      errors: results.filter(function (r) { return r && (r.status === 'error' || r.status === 'failed' || r.status === 'rejected' && r.held !== true); }).length + (s.error ? 1 : 0),
      deferred: results.filter(function (r) { return r && (r.status === 'deferred' || r.deferred === true); }).length };
  }

  /** @param {string} text @returns {any} */
  function parseJobResult(text) {
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  /** @param {any} job @returns {any|null} */
  function jobStatus(job) {
    if (!job) return null;
    var result = parseJobResult(String(job.Result_Ref || ''));
    return { jobId: String(job.Job_ID || ''), status: String(job.Status || ''), result: result,
      error: String(job.Error || ''), finishedAt: String(job.Finished_At || '') };
  }

  /** @param {any} job @param {any} env @returns {any} */
  function executeJob(job, env) {
    /** @type {any} */
    var params;
    try { params = JSON.parse(String(job.Params_Json || '{}')); } catch { return { ok: false, error: 'BAD_INPUT: Params_Json ist kein JSON', permanent: true }; }
    if (typeof env.healthSyncRun !== 'function') return { ok: false, error: 'NOT_CONFIGURED: Health-Sync-Umgebung fehlt', permanent: true };
    /** @type {any} */
    var request = { runId: String(job.Job_ID || '') };
    if (params.days !== undefined) {
      var normalized = normalizeDays(params.days, typeof env.todayIso === 'function' ? env.todayIso() : '');
      if (!normalized.ok) return { ok: false, error: 'BAD_INPUT: ' + normalized.msg, permanent: true };
      request.days = normalized.days;
    } else {
      var back = Number(params.daysBack == null ? 2 : params.daysBack);
      if (!Number.isInteger(back) || back < 1 || back > 62) return { ok: false, error: 'BAD_INPUT: daysBack muss zwischen 1 und 62 liegen', permanent: true };
      request.daysBack = back;
    }
    var summary = env.healthSyncRun(job, request);
    if (summary && summary.deferred) {
      var retryMs = Number(summary.retryMs);
      if (!isFinite(retryMs) || retryMs <= 0) retryMs = 60000;
      return { ok: false, error: 'LOCK_BUSY: Health Sync läuft bereits', permanent: false, deferred: true, retryMs: Math.min(900000, retryMs) };
    }
    if (!summary || summary.error) return { ok: false, error: 'ERROR: ' + String(summary && summary.error || 'Health Sync fehlgeschlagen').slice(0, 300), permanent: !!(summary && summary.permanent) };
    return { ok: true, resultRef: JSON.stringify(jobResult(summary)) };
  }

  return { TYPE: TYPE, TAB: TAB, FIELD: FIELD, canonical: canonical, canonicalJson: canonicalJson, valuesHash: valuesHash,
    isIsoDay: isIsoDay, flagId: flagId, parseRow: parseRow, parseRows: parseRows, planAppends: planAppends, filterDays: filterDays,
    openFlags: openFlags, openDayCount: openDayCount, bodyValuesMatch: bodyValuesMatch, validateBodyDecision: validateBodyDecision,
    normalizeDays: normalizeDays, jobResult: jobResult, jobStatus: jobStatus, executeJob: executeJob };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = HealthSyncCore;
