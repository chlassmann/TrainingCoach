// MIG-30 Apps Script adapter (05 section 0, FN-01, FN-02). Pure logic lives in ApiCore (api_core.js); this file only does I/O.
// All globals are prefixed Api_/api_ (one shared Apps Script global scope); public client functions are api_*; helpers start with Api_.
var API_BOOTSTRAP_TTL_S = 21600;      // 6 h (CacheService max)
var API_CACHE_CHUNK_CHARS = 30000;    // <= 90 KB UTF-8 worst case (3 bytes/char), key limit is 100 KB
var API_SETS_WINDOW_ROWS = 800;       // MIG-03: never a full-sheet read; ~6 weeks of per-set rows
var API_SESSIONS_WINDOW_ROWS = 200;
var API_READINESS_WINDOW_ROWS = 60;
var API_OPS_WINDOW_ROWS = 2000;
// Replay protection (OpsDedup opIds, natural keys, Session_ID / Readiness_ID) only covers these tail windows. Replays older than the
// windows are unsupported: queue ops are minutes/days old, not weeks. Natural-key window = Sets bootstrap window (800 rows).
var API_NATKEY_WINDOW_ROWS = API_SETS_WINDOW_ROWS;
var API_READINESS_DEDUP_ROWS = 200;
var _ssCache = null;
var _ssLegacyWarned = false; // M11: Legacy-Property-Namen (TEST_SS_ID/SHEET_ID) nur einmal pro Execution warnen
var _logBuf = null;

function doGet(e) {
  var t = HtmlService.createTemplateFromFile('Index');
  t.deep = JSON.stringify(ApiCore.deepLink(e && e.parameter)); // whitelisted tab/view/period (P11), safe to print unescaped
  // Apps Script drops a <meta viewport> written in the template body; it must be added server-side or phones render a ~980px layout.
  return t.evaluate().setTitle('Training Coach').addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/** Template helper: <?!= include_('js/rules') ?> — trailing underscore keeps it off the public google.script.run surface (P22). */
function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

// ---------- public API (callable via google.script.run) ----------

/** @param {string} sessionDate ISO yyyy-mm-dd @param {{buildId:string, schemaV:number}} clientVersion */
function api_bootstrap(sessionDate, clientVersion) {
  return Api_guardCall_(function () {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(sessionDate))) return { err: { code: 'VALIDATION', msg: 'Datum muss JJJJ-MM-TT sein.' } };
    var learningKey = typeof ApiLearning_cacheKey_ === 'function' ? ApiLearning_cacheKey_(Api_ss_()) : 'off';
    var key = 'bs:' + BUILD_ID + ':' + Api_dataVersion_() + ':' + learningKey + ':' + sessionDate; // BUILD_ID and the derived learning gate: a new deploy or expiry never serves an old payload shape
    var data = Api_cacheGet_(key);
    if (!data) {
      data = Api_buildBootstrap_(sessionDate);
      Api_cachePut_(key, data);
    }
    data.serverBuildId = BUILD_ID;
    data.minClientSchemaV = MIN_CLIENT_SCHEMA_V;
    data.rulesHash = Rules.RULES_HASH;
    data.schemaV = SCHEMA_V;
    return { data: data };
  }, 'bootstrap');
}

/** @param {Array<{opId:string,type:string,payload:object,createdAt?:string,baseRev?:number}>} ops max 20 @param {{buildId:string, schemaV:number}=} clientVersion optional; too old -> CLIENT_STALE, nothing is written */
function api_batchWrite(ops, clientVersion) {
  return Api_guardCall_(function () {
    return Api_batchWriteImpl_(ops, clientVersion);
  }, 'batchWrite');
}

/** Batch-write core, used by api_batchWrite (owner session via Api_guardCall_). */
function Api_batchWriteImpl_(ops, clientVersion) {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    if (!Array.isArray(ops) || ops.length === 0) return { err: { code: 'VALIDATION', msg: 'Keine Operationen übergeben.' } };
    if (ops.length > ApiCore.MAX_OPS) return { err: { code: 'VALIDATION', msg: 'Maximal ' + ApiCore.MAX_OPS + ' Operationen pro Aufruf.' } };
    var ss = Api_ss_();
    // outside the lock: params + assisted ids, validation (a batch with nothing writable skips the lock)
    var schema = Api_schema_(ss);
    var anyValid = ops.some(function (op) { return ApiCore.validateOp(op, schema).ok; });
    var lock = LockService.getScriptLock();
    if (anyValid && !lock.tryLock(8000)) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    var finished = [], startDates = {}, out, learningSnapshots = {};
    var needsHealthFlags = ops.some(function (op) { return op && (op.type === 'health_flag_discard' || op.type === 'body_week' && op.payload && op.payload.healthFlagId); });
    try {
      var batchNow = new Date().toISOString(), learningContext = null;
      var tabs = ['Sets', 'Sessions', 'Readiness', 'OpsDedup', 'BodyMetrics'];
      if (needsHealthFlags) tabs.push('DataQuality');
      if (ops.some(function (op) { return op && op.type === 'outlook_save'; })) tabs.push('OutlookDays', 'ChangeLog'); // E-10 queue op: read only when needed (test sheets may lack the tabs)
      else if (ops.some(function (op) { return op && op.type === 'session_start' && op.payload && op.payload.planOverride === true; })) tabs.push('ChangeLog');
      var columns = {};
      tabs.forEach(function (n) { columns[n] = Api_header_(Api_sheet_(ss, n)); });
      var state = {
        opIds: Api_knownOps_(Api_sheet_(ss, 'OpsDedup')),
        naturalKeys: Api_naturalKeys_(Api_sheet_(ss, 'Sets'), columns.Sets, ops),
        sessionIds: Api_columnTail_(Api_sheet_(ss, 'Sessions'), columns.Sessions, 'Session_ID', API_SESSIONS_WINDOW_ROWS),
        readinessIds: Api_columnTail_(Api_sheet_(ss, 'Readiness'), columns.Readiness, 'Readiness_ID', API_READINESS_DEDUP_ROWS),
        readiness: Api_readinessTail_(ss), // D174: Supersedes_ID chain + Session_ID backfill of the day's readiness rows
        sessionRows: ApiJobs_readTable_(Api_sheet_(ss, 'Sessions'), API_SESSIONS_WINDOW_ROWS).rows
      };
      if (ops.some(function (op) { return op && op.type === 'session_start' && op.payload && op.payload.planOverride === true; })) state.changeLog = ApiJobs_readTable_(Api_sheet_(ss, 'ChangeLog'), API_OPS_WINDOW_ROWS).rows;
      if (needsHealthFlags) state.healthFlags = ApiHealthSync_rows_(ss);
      if (ops.some(function (op) { return op && op.type === 'session_start' && op.payload && op.payload.planSnapshotId; })) {
        learningSnapshots = Api_learningSnapshots_(Api_sheet_(ss, 'OpsDedup'));
        try { learningContext = typeof ApiLearning_snapshotContext_ === 'function' ? ApiLearning_snapshotContext_(ss, batchNow) : null; }
        catch (e) { learningContext = { mode: 'unknown', key: '' }; Api_log_('WARN', 'learning_snapshot', 'Current learning context unavailable; snapshots stay unverified', { error: String(e).slice(0, 120) }); }
      }
      if (ops.some(function (op) { return op && op.type === 'outlook_save'; })) { // E-10 queue op: existing rows for the by-Date upsert (read inside the lock, like the body weeks)
        state.outlook = { rows: ApiJobs_readTable_(Api_sheet_(ss, 'OutlookDays'), 800).rows };
      }
      state.body = {};
      state.bodyFailed = {};
      ApiCore.bodyWeekStarts(ops, Rules.weekOf).forEach(function (ws) { // body_week needs the current/previous week rows; a failed read leaves the week unset and only that op is rejected
        try { state.body[ws] = ApiScreens_bodyState_(ss, ws); } catch (e) { state.bodyFailed[ws] = true; Api_log_('WARN', 'batchWrite', 'bodyState read failed: ' + String(e), { weekStart: ws }); }
      });
      var plan = ApiCore.planBatch(ops, state, { columns: columns, schema: schema, nowIso: batchNow, screensCore: ScreensCore, healthFlags: state.healthFlags || [], learningSnapshots: learningSnapshots, learningContext: learningContext,
        outlookCore: typeof OutlookCore !== 'undefined' ? OutlookCore : null, // E-10 queue op outlook_save (D152)
        outlook: state.outlook ? { ctx: { todayIso: ApiJobs_todayIso_(), params: schema.params, knownGyms: ApiOut_gyms_(ss), sessionTypes: ApiCore.SESSION_TYPES, maxDays: 31 }, rows: state.outlook.rows } : null });
      var wrote = false;
      Object.keys(plan.appends).forEach(function (tab) { // data first, then OpsDedup: a crash in between is healed by natural key / opId retry
        var rows = plan.appends[tab];
        if (rows.length) { Api_append_(Api_sheet_(ss, tab), rows, tab, columns[tab]); wrote = true; }
      });
      plan.updates.forEach(function (u) { if (Api_applyUpdate_(Api_sheet_(ss, u.tab), columns[u.tab] || Api_header_(Api_sheet_(ss, u.tab)), u)) wrote = true; });
      if (plan.dedupRows.length) { Api_append_(Api_sheet_(ss, 'OpsDedup'), plan.dedupRows, 'OpsDedup', columns.OpsDedup); wrote = true; }
      if (wrote) { Api_bumpVersion_(); SpreadsheetApp.flush(); }
      finished = ApiCore.finishedSessionIds(ops, plan.results);
      startDates = ApiCore.sessionStartDates(ops);
      (plan.results || []).forEach(function (r) { // per-op rejects must not be invisible: the client only sees the envelope, and a rejected body_week op means a missing week row
        if (r && (r.status === 'rejected' || r.status === 'failed')) Api_log_('WARN', 'batchWrite', 'op ' + String(r.opId) + ' ' + String(r.status) + ': ' + String(r.err && (r.err.msg || r.err.code) || ''), { opId: String(r.opId), status: String(r.status) });
      });
      var learningWarnings = [];
      plan.results.forEach(function (result) { if (result.stored && Array.isArray(result.stored.warnings)) learningWarnings = learningWarnings.concat(result.stored.warnings); });
      if (learningWarnings.length) Api_log_('WARN', 'learning_provenance', learningWarnings.length + ' Learning-Hinweise; betroffene Zeilen sind vom Lernen ausgeschlossen', { codes: learningWarnings.map(function (w) { return w.code; }).slice(0, 20) });
      out = { data: { results: plan.results, warnings: learningWarnings, dataVersion: Api_dataVersion_(), serverBuildId: BUILD_ID } };
    } finally {
      if (anyValid) { try { lock.releaseLock(); } catch (e) { /* not held */ } }
    }
    ApiJobs_afterFinish_(finished, startDates); // FL-08: after the lock is released (enqueue takes it); idempotent by opId fl08-<sessionId>, never throws
    return out;
}

// ---------- Api_guardCall_ / envelope ----------

/** Wraps a handler thunk returning {data}|{err:{code,msg?},retryable?}. Owner check, timing, AppLog, never throws. */
function Api_guardCall_(fn, name) {
  return Api_logBatch_(function () { return Api_guard_(fn, name); });
}

function Api_guard_(fn, name) {
  var t0 = Date.now();
  var env;
  try {
    var owner = PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL');
    var email = '';
    try { email = Session.getActiveUser().getEmail() || ''; } catch (e) { email = ''; }
    if (!owner && name !== 'ping') { // fail closed; ping stays open so a missing setup can be diagnosed (ownerConfigured:false)
      env = Api_env_(false, null, { code: 'FORBIDDEN', msg: 'Kein Zugriff: Die Script-Property OWNER_EMAIL ist nicht gesetzt. Bitte in den Projekteinstellungen setzen.' }, false);
      Api_log_('WARN', name, 'OWNER_EMAIL not set, call refused', {});
    } else if (owner && String(owner).toLowerCase() !== email.toLowerCase()) {
      env = Api_env_(false, null, { code: 'FORBIDDEN' }, false);
      Api_log_('WARN', name, 'forbidden call', {});
    } else {
      var r = fn() || {};
      env = r.err ? Api_env_(false, null, r.err, !!r.retryable) : Api_env_(true, r.data, null, false);
      if (r.err && r.err.code !== 'LOCK_BUSY' && !r.quiet) Api_log_('WARN', name, 'error ' + r.err.code + (r.err.msg ? ' — ' + String(r.err.msg).slice(0, 300) : ''), {});
    }
  } catch (e) {
    console.error(name + ': ' + String(e && e.stack ? e.stack : e)); // Executions view works even when AppLog is unreachable (bad TEST_SS_ID, no access)
    if (e && e.code === 'CONFIG_MISSING') { // strict Config read failed: pass the code + German message through instead of INTERNAL
      Api_log_('WARN', name, 'error CONFIG_MISSING: ' + String(e && e.message ? e.message : e), { key: e.key });
      env = Api_env_(false, null, { code: 'CONFIG_MISSING', msg: String(e && e.message ? e.message : e) }, false);
    } else {
      Api_log_('ERROR', name, String(e && e.stack ? e.stack : e), {});
      env = Api_env_(false, null, { code: 'INTERNAL' }, true);
    }
  }
  var ms = Date.now() - t0;
  if (ms > 2000) Api_log_('INFO', name, 'slow call', { ms: ms });
  return env;
}

function Api_env_(ok, data, err, retryable) {
  return ApiCore.envelope(ok, data, err, retryable, { schemaV: SCHEMA_V, rulesHash: Rules.RULES_HASH, nowIso: new Date().toISOString() });
}

/** Best effort; every free-text cell goes through ApiCore.safeText (formula guard, same as client input). AppLog columns Log_ID, Ts, Level, Origin, Fn, Message, Context_Json, App_Version, Schema_V. */
function Api_log_(level, fn, message, ctx) {
  try {
    var now = new Date().toISOString();
    var uid = typeof Utilities !== 'undefined' && Utilities.getUuid ? Utilities.getUuid().slice(0, 8) : String(Math.floor(Math.random() * 1e6)); // D196/L5
    var row = ['L_' + now + '_' + uid, now, ApiCore.safeText(String(level).toLowerCase(), 20), 'server', ApiCore.safeText(fn || '', 100), ApiCore.safeText(message, 2000), JSON.stringify(ctx || {}), BUILD_ID, SCHEMA_V];
    if (_logBuf) { _logBuf.push(row); return; }
    Api_writeLogs_([row]);
  } catch (e) { /* logging never breaks a call */ }
}

function Api_logBatch_(fn) {
  var previous = _logBuf;
  _logBuf = [];
  try { return fn(); }
  finally {
    try { Api_flushLogs_(); } finally { _logBuf = previous; }
  }
}

function Api_flushLogs_() {
  if (!_logBuf || !_logBuf.length) return;
  Api_writeLogs_(_logBuf.splice(0, _logBuf.length));
}

function Api_writeLogs_(rows) {
  var lock = null, release = false;
  try {
    var sh = Api_ss_().getSheetByName('AppLog');
    if (!sh) return;
    lock = LockService.getScriptLock();
    var held = typeof lock.hasLock === 'function' && lock.hasLock();
    if (!held) {
      if (!lock.tryLock(5000)) { console.warn('Api_writeLogs_: lock busy, ' + rows.length + ' log rows dropped'); return; }
      release = true;
    }
    Api_append_(sh, rows);
  } catch (e) { console.error('Api_writeLogs_ failed: ' + String(e)); }
  finally { if (release) { try { lock.releaseLock(); } catch (e) {} } }
}

// ---------- Sheet helpers (bounded reads only) ----------

function Api_ss_() {
  if (_ssCache) return _ssCache;
  var props = PropertiesService.getScriptProperties();
  // M11: Lesereihenfolge SPREADSHEET_ID, TEST_SS_ID, SHEET_ID. TEST_SS_ID/SHEET_ID sind Legacy-Namen
  // (kit, import und crosscheck nutzen sie weiter; CROSSCHECK_SS_ID bleibt unveraendert) und werden
  // einmal pro Execution gewarnt. Bewusst console.warn statt Api_log_: Api_log_ ruft selbst Api_ss_ auf.
  var id = props.getProperty('SPREADSHEET_ID') || props.getProperty('TEST_SS_ID') || props.getProperty('SHEET_ID');
  if (id && !props.getProperty('SPREADSHEET_ID') && !_ssLegacyWarned) {
    _ssLegacyWarned = true;
    console.warn('Api_ss_: Legacy-Script-Property TEST_SS_ID/SHEET_ID verwendet — bitte auf SPREADSHEET_ID umstellen.');
  }
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive(); // getActive() is null in a standalone script
  if (!ss) throw new Error('No sheet: set script property SPREADSHEET_ID (Legacy: TEST_SS_ID/SHEET_ID)');
  _ssCache = ss;
  return ss;
}
function Api_sheet_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) throw new Error('tab missing: ' + name);
  return sh;
}
function Api_header_(sh) {
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
}
/** Header row + the last maxRows data rows in one getRangeList call. Returns {header, rows}. */
/** Tail of the Readiness tab as planBatch state: {id, date ISO, sessionId, sup}. A row with an unreadable date keeps date '' (never matches, never aborts the batch). */
function Api_readinessTail_(ss) {
  var out = [];
  try {
    var tz = ss.getSpreadsheetTimeZone();
    var fmtD = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
    var rows = ApiJobs_readTable_(Api_sheet_(ss, 'Readiness'), API_READINESS_DEDUP_ROWS).rows;
    rows.forEach(function (r) {
      var d = '';
      try { d = Rules.isoDateCell(r.Date, fmtD); } catch (e) { d = ''; }
      out.push({ id: String(r.Readiness_ID || ''), date: d, sessionId: String(r.Session_ID || ''), sup: String(r.Supersedes_ID || '') });
    });
  } catch (e) {
    Api_log_('WARN', 'batchWrite', 'readiness tail unreadable: ' + e, {});
  }
  return out;
}

function Api_readTail_(sh, maxRows) {
  var lr = sh.getLastRow(), lc = sh.getLastColumn();
  if (lr < 1 || lc < 1) return { header: [], rows: [] };
  if (lr < 2) return { header: Api_header_(sh), rows: [] };
  var start = Math.max(2, lr - maxRows + 1);
  var rl = sh.getRangeList([sh.getRange(1, 1, 1, lc).getA1Notation(), sh.getRange(start, 1, lr - start + 1, lc).getA1Notation()]).getRanges();
  return { header: rl[0].getValues()[0].map(function (h) { return String(h).trim(); }), rows: rl[1].getValues() };
}
/**
 * Appends rows after the last data row. Grows the grid first (setValues beyond getMaxRows() throws)
 * and formats the string-like columns (ApiCore.textColumns, from tabs.json types) as plain text BEFORE setValues, so "52,5", "1/2" or "007" are stored raw.
 * @param {string=} tab tab name (selects the text columns; omitted = no formatting) @param {string[]=} header header row (read from the sheet when omitted)
 */
function Api_append_(sh, rows, tab, header) {
  if (!rows.length) return;
  var start = sh.getLastRow() + 1, n = rows.length, w = rows[0].length;
  var maxR = sh.getMaxRows(), maxC = sh.getMaxColumns();
  if (maxC < w) sh.insertColumnsAfter(maxC, w - maxC);
  if (maxR < start + n - 1) sh.insertRowsAfter(maxR, start + n - 1 - maxR);
  if (tab) {
    var cols = ApiCore.textColumns(tab, header || Api_header_(sh)).filter(function (c) { return c <= w; });
    if (cols.length) sh.getRangeList(cols.map(function (c) { return sh.getRange(start, c, n, 1).getA1Notation(); })).setNumberFormat('@');
  }
  sh.getRange(start, 1, n, w).setValues(rows);
}
/** Values of one column over the tail window, as strings (replay protection for Session_ID / Readiness_ID). */
function Api_columnTail_(sh, header, colName, maxRows) {
  var t = Api_readTail_(sh, maxRows), i = t.header.length ? t.header.indexOf(colName) : header.indexOf(colName);
  if (i < 0) return [];
  return t.rows.map(function (r) { return String(r[i]); }).filter(function (v) { return v !== ''; });
}
/**
 * Strict Config read (MIG part 2/4): reads the Config tab (Key, Value) like ApiJobs_configValue_, but a MISSING key is an error,
 * never a default. Throws an Error with e.code = "CONFIG_MISSING", e.key = key and a German message; Api_guardCall_() passes the code through.
 * @param {any} ss @param {string} key @returns {string} the trimmed raw value
 */
function Api_configRequired_(ss, key) {
  var t = Api_readTail_(Api_sheet_(ss, 'Config'), 200);
  var ki = t.header.indexOf('Key'), vi = t.header.indexOf('Value');
  var found = false, out = '';
  t.rows.forEach(function (r) {
    if (ki >= 0 && String(r[ki]).trim() === key) { found = true; out = String(r[vi]).trim(); }
  });
  if (!found || out === '') {
    var e = new Error('Config-Key "' + key + '" fehlt im Config-Tab (kein Default im Code). Bitte in den Config-Einstellungen eintragen.');
    e.code = 'CONFIG_MISSING';
    e.key = key;
    throw e;
  }
  return out;
}

function Api_configNum_(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  var n = Number(String(raw).trim().replace(',', '.'));
  return isFinite(n) ? n : fallback;
}

function Api_knownOps_(sh) {
  var t = Api_readTail_(sh, API_OPS_WINDOW_ROWS);
  var m = {};
  t.rows.forEach(function (r) { if (r[0] !== '' && r[2] !== '') m[String(r[0])] = r[2]; }); // only ops with a stored result_json count as known
  return m;
}

/** Server-created plan snapshots by Op_ID; client-supplied estimates are never read here. @param {any} sh @returns {Record<string,any>} */
function Api_learningSnapshots_(sh) {
  var t = Api_readTail_(sh, API_OPS_WINDOW_ROWS), out = {};
  var oi = t.header.indexOf('Op_ID'), ti = t.header.indexOf('Op_Type'), ri = t.header.indexOf('Result_Json');
  if (oi < 0 || ti < 0 || ri < 0) return out;
  t.rows.forEach(function (r) {
    if (String(r[ti]) !== 'plan_snapshot' || !r[ri]) return;
    try { out[String(r[oi])] = JSON.parse(String(r[ri])); } catch (e) { /* invalid snapshots stay unverified */ }
  });
  return out;
}
/** Natural keys of the sessions touched by set_log/set_add/set_skip ops, from the tail window of Sets (API_NATKEY_WINDOW_ROWS). */
function Api_naturalKeys_(sh, header, ops) {
  var sessions = {};
  ops.forEach(function (op) {
    if (op && (op.type === 'set_log' || op.type === 'set_add' || op.type === 'set_skip') && op.payload && op.payload.sessionId) sessions[String(op.payload.sessionId)] = true;
  });
  if (!Object.keys(sessions).length) return [];
  var t = Api_readTail_(sh, API_NATKEY_WINDOW_ROWS);
  var iS = header.indexOf('Session_ID'), iSl = header.indexOf('Slot_ID'), iN = header.indexOf('Set_No'), iSt = header.indexOf('Status');
  var keys = [];
  t.rows.forEach(function (r) {
    if (sessions[String(r[iS])] && r[iN] !== '') keys.push((r[iSt] === 'skipped' ? 'skip:' : '') + r[iS] + '|' + r[iSl] + '|' + r[iN]); // skip: namespace = ApiCore.skipKey
  });
  return keys;
}
function Api_applyUpdate_(sh, header, u) {
  var lr = sh.getLastRow();
  if (lr < 2) return false;
  var kc = header.indexOf(u.keyCol) + 1;
  var col = sh.getRange(2, kc, lr - 1, 1).getValues();
  var hit = -1;
  for (var i = 0; i < col.length; i++) {
    var cellVal = String(ApiJobs_cell_(col[i][0])); // cell_: Date cells arrive as Date objects -> full ISO timestamp, keys are date-only (OutlookDays.Date)
    if (cellVal === u.key || (/^\d{4}-\d{2}-\d{2}T/.test(cellVal) && cellVal.slice(0, 10) === String(u.key).slice(0, 10))) hit = i; // D191: the LAST matching row wins - exactly the row the readers (latestBodyWeeks) use, so update and read address the same record
  }
  if (hit < 0) return false; // row not found: nothing to update (client retries stay idempotent)
  Object.keys(u.values).forEach(function (k) {
    var c = header.indexOf(k) + 1;
    if (c > 0) sh.getRange(hit + 2, c).setValue(u.values[k]);
  });
  return true;
}
function Api_schema_(ss) {
  var rp = Api_readTail_(Api_sheet_(ss, 'RuleParams'), 500);
  var params = Api_params_(rp);
  var ex = Api_readTail_(Api_sheet_(ss, 'Exercises'), 1000);
  var assisted = {};
  Rules.tableObjects({ header: ex.header, rows: ex.rows }).forEach(function (r) {
    if (r.Assisted_OK === true || String(r.Assisted_OK).toUpperCase() === 'TRUE') assisted[String(r.Exercise_ID)] = true;
  });
  return { params: params, rules: { parseWeight: Rules.parseWeight, applyReadiness: Rules.applyReadiness, weekOf: Rules.weekOf }, assistedIds: assisted };
}
function Api_params_(table) {
  var p = {};
  if (!table.header.length) return p;
  Rules.tableObjects(table).forEach(function (r) {
    if (r.Status !== '' && r.Status !== 'active') return;
    var n = Number(r.Value);
    p[String(r.Param_ID)] = isNaN(n) ? r.Value : n;
  });
  return p;
}

// ---------- data version + chunked cache ----------

function Api_dataVersion_() {
  var c = CacheService.getScriptCache();
  var v = c.get('dataVersion');
  if (!v) { v = String(Date.now()); c.put('dataVersion', v, API_BOOTSTRAP_TTL_S); }
  return v;
}
function Api_bumpVersion_() {
  CacheService.getScriptCache().put('dataVersion', String(Date.now()) + Math.floor(Math.random() * 1000), API_BOOTSTRAP_TTL_S);
}
function Api_cachePut_(key, obj) {
  try {
    var s = JSON.stringify(obj), n = Math.ceil(s.length / API_CACHE_CHUNK_CHARS), all = {};
    if (n > 40) return; // too big to be worth caching; skip rather than fail
    for (var i = 0; i < n; i++) all[key + ':' + i] = s.slice(i * API_CACHE_CHUNK_CHARS, (i + 1) * API_CACHE_CHUNK_CHARS);
    all[key + ':n'] = String(n);
    CacheService.getScriptCache().putAll(all, API_BOOTSTRAP_TTL_S);
  } catch (e) { /* cache is best effort */ }
}
function Api_cacheGet_(key) {
  try {
    var c = CacheService.getScriptCache(), n = Number(c.get(key + ':n'));
    if (!n) return null;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(key + ':' + i);
    var got = c.getAll(keys), s = '';
    for (var j = 0; j < n; j++) { if (got[keys[j]] == null) return null; s += got[keys[j]]; }
    return JSON.parse(s);
  } catch (e) { return null; }
}

// ---------- bootstrap (FN-01) ----------

function Api_isTrue_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

/**
 * Cycle.split_json -> {Date#getUTCDay: Session_Type} via PlanCore.weekdaySplitFromCycle. The Sheet is the only source of the weekly split;
 * null when the tab/key is missing or unparsable (callers decide: CONFIG_MISSING, never a code fallback).
 */
function Api_cycleSplit_(ss) {
  var cy = Api_readTail_(Api_sheet_(ss, 'Cycle'), 100);
  if (!cy.header.length) return null;
  var v = '';
  Rules.tableObjects(cy).forEach(function (r) { if (String(r.Key) === 'split_json') v = String(r.Value); });
  if (!v) return null;
  try { return PlanCore.weekdaySplitFromCycle(JSON.parse(v)); } catch (e) { return null; }
}

function Api_buildBootstrap_(sessionDate) {
  var ss = Api_ss_();
  var tz = ss.getSpreadsheetTimeZone();
  var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? Api_readTail_(sh, n) : { header: [], rows: [] }; };
  var rp = opt('RuleParams', 500), gyms = opt('Gyms', 50), ex = opt('Exercises', 1000), al = opt('ExerciseAlias', 2000), em = opt('ExerciseMuscle', 3000);
  var sets = opt('Sets', API_SETS_WINDOW_ROWS), sess = opt('Sessions', API_SESSIONS_WINDOW_ROWS), rd = opt('Readiness', API_READINESS_WINDOW_ROWS), cy = opt('Cycle', 100);
  var params = Api_params_(rp);
  var cycle = {};
  if (cy.header.length) Rules.tableObjects(cy).forEach(function (r) { cycle[String(r.Key)] = r.Value; });
  var aliasMap = {};
  if (al.header.length) Rules.tableObjects(al).forEach(function (r) { aliasMap[String(r.Alias_Norm).trim().toLowerCase()] = String(r.Exercise_ID); });
  var plateSteps = {}, exMap = {};
  if (ex.header.length) Rules.tableObjects(ex).forEach(function (r) {
    plateSteps[r.Exercise_ID] = r.Plate_Step_Kg === '' ? null : Number(r.Plate_Step_Kg);
    exMap[r.Exercise_ID] = { Equipment_Type: r.Equipment_Type, Gym_Bound: Api_isTrue_(r.Gym_Bound), Movement_Pattern: r.Movement_Pattern || undefined };
  });

  var weekVolume = null, unmapped = [];
  try {
    var vi = Rules.buildVolumeInput({ Sets: sets, ExerciseAlias: al, ExerciseMuscle: em, RuleParams: rp }, { formatDate: fmt });
    var vw = Rules.volumeWeek({ rows: vi.rows, aliasMap: vi.aliasMap, exerciseMap: vi.exerciseMap, weekStart: Rules.weekOf(sessionDate) }, vi.params);
    weekVolume = vw.byGroup;
    unmapped = vw.unmapped;
  } catch (e) { Api_log_('WARN', 'bootstrap', 'weekVolume failed: ' + e, {}); }

  // last: per exercise and gym, lastLoad over the Sets window joined with Sessions.Gym_ID (Sets has no gym column)
  var last = {};
  try {
    var gymOf = {};
    if (sess.header.length) Rules.tableObjects(sess).forEach(function (r) { gymOf[String(r.Session_ID)] = String(r.Gym_ID); });
    var rows = sets.header.length ? Rules.tableObjects(sets).map(function (r) {
      return { Set_ID: String(r.Set_ID), Granularity: String(r.Granularity), Date: Rules.isoDateCell(r.Date, fmt), Gym: gymOf[String(r.Session_ID)] || '', Exercise_ID: String(r.Exercise_ID),
        Set_No: Number(r.Set_No) || 0, New_Device: Api_isTrue_(r.New_Device), Supersedes_ID: r.Supersedes_ID === '' ? undefined : String(r.Supersedes_ID),
        Status: String(r.Status), Role: String(r.Role), Weight_Raw: String(r.Weight_Raw), Weight_Kg: r.Weight_Kg === '' ? null : Number(r.Weight_Kg), Reps: r.Reps, RIR: r.RIR === '' ? null : Number(r.RIR),
        Deviation: Api_isTrue_(r.Deviation), Feedback_Source: String(r.Feedback_Source || 'unknown'), Substitution_Reason: String(r.Substitution_Reason || 'unknown') };
    }) : [];
    var exIds = {};
    rows.forEach(function (r) { if (r.Exercise_ID) exIds[r.Exercise_ID] = true; });
    // key `last` by every gym id that actually occurs (Gyms tab AND Sessions.Gym_ID): a spelling mismatch between the tabs
    // would otherwise leave lastRows empty -> every gym-bound exercise looks "new" (calibration asked again)
    var gymIds = gyms.header.length ? Rules.tableObjects(gyms).map(function (g) { return String(g.Gym_ID); }) : [];
    Object.keys(gymOf).forEach(function (sid) { var g = gymOf[sid]; if (g && gymIds.indexOf(g) < 0) gymIds.push(g); });
    Object.keys(exIds).forEach(function (id) {
      gymIds.forEach(function (g) {
        var l = Rules.lastLoad({ rows: rows, exerciseKey: id, gym: g, exerciseMap: exMap });
        if (l.found) { (last[id] = last[id] || {})[g] = l.rows; }
      });
    });
  } catch (e) { Api_log_('WARN', 'bootstrap', 'last failed: ' + e, {}); }

  // readinessState: latest non-superseded readiness row of sessionDate
  var readinessState = null;
  if (rd.header.length) {
    var rdRows = Rules.tableObjects(rd), sup = {};
    rdRows.forEach(function (r) { if (r.Supersedes_ID !== '') sup[String(r.Supersedes_ID)] = true; });
    rdRows.forEach(function (r) {
      if (!sup[String(r.Readiness_ID)] && Rules.isoDateCell(r.Date, fmt) === sessionDate) {
        readinessState = { code: r.Code, sleep: r.Sleep, energy: r.Energy, flag: Api_isTrue_(r.Flag), sessionId: r.Session_ID };
      }
    });
  }

  var gateState = null;
  if (cycle.Gate_State) { try { gateState = JSON.parse(cycle.Gate_State); } catch (e) { gateState = { mode: String(cycle.Gate_State) }; } }
  var trainingDays = null;
  if (cycle.Training_Days) { try { trainingDays = JSON.parse(cycle.Training_Days); } catch (e) { trainingDays = String(cycle.Training_Days); } }

  return {
    session: ApiPlan_baseSession_(sessionDate), // MIG-35: base plan of today (PlanCore, accepted = []); null + AppLog reason if no template matches; never throws
    last: last,
    preferences: null,      // MIG-31/32
    weekVolume: weekVolume,
    readinessState: readinessState,
    gateState: gateState,
    trainingDays: trainingDays,
    exerciseAlias: aliasMap,
    params: params,
    plateSteps: plateSteps,
    swapCandidates: null,   // MIG-31/32
    unmapped: unmapped,
    proposalsOpen: null,    // MIG-31/32
    budget: null,           // MIG-31/32
    nlBudgetMs: ApiNl_budgetMs_(ss) + API_NL_BUDGET_OVERHEAD_MS // client budget for one api_nlInput call: Config nl_budget_ms + Apps-Script overhead (E-2.2)
  };
}
