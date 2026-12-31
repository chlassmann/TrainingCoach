// MIG-30 Apps Script adapter (05 section 0, FN-01, FN-02). Pure logic lives in ApiCore (api_core.js); this file only does I/O.
// All globals are prefixed Api_/api_ (one shared Apps Script global scope); public client functions are api_*; helpers start with Api_.
var API_BOOTSTRAP_TTL_S = 21600;      // 6 h (CacheService max)
var API_CACHE_CHUNK_CHARS = 30000;    // <= 90 KB UTF-8 worst case (3 bytes/char), key limit is 100 KB
var API_SETS_WINDOW_ROWS = 800;       // MIG-03: never a full-sheet read; ~6 weeks of per-set rows
var API_SESSIONS_WINDOW_ROWS = 200;
var API_READINESS_WINDOW_ROWS = 60;
var API_OUTLOOK_READ_ROWS = 200;      // P2-4: OutlookDays reads are date-filtered (today or a 14-day horizon); 200 rows bound the history growth
var API_OPS_WINDOW_ROWS = 2000;
// Replay protection (OpsDedup opIds, natural keys, Session_ID / Readiness_ID) only covers these tail windows. Replays older than the
// windows are unsupported: queue ops are minutes/days old, not weeks. Natural-key window = Sets bootstrap window (800 rows).
var API_NATKEY_WINDOW_ROWS = API_SETS_WINDOW_ROWS;
var API_READINESS_DEDUP_ROWS = 200;
var API_INTERACTIVE_LOCK_WAIT_MS = 250;
var API_BACKGROUND_LOCK_WAIT_MS = 8000;
var _ssCache = null;
var _errBuf = []; var _errDropped = 0; /* error-only sheet log buffer, see Api_log_ / Api_flushErrorLog_ */
var _ssLegacyWarned = false; // M11: Legacy-Property-Namen (TEST_SS_ID/SHEET_ID) nur einmal pro Execution warnen
var _textFormatStates = [];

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

/**
 * P7-5 read side of pref_save: every Preferences row (active and deactivated) as {Rule_ID, Priority, Scope_Type, Scope_Value, Rule_Type, Rule_Json, Text_DE, Stated_On, Source, Active (boolean), Supersedes, rev}.
 * rev = the Rev column (empty/legacy = 0); the client sends it back as baseRev in pref_save. Read-only, no lock, tail window like the other small tabs.
 */
function api_listPreferences() {
  return Api_guardCall_(function () {
    var rows = ApiJobs_readTable_(Api_sheet_(Api_ss_(), 'Preferences'), API_PROP_WINDOW_ROWS).rows;
    var rules = rows.filter(function (r) { return String(r.Rule_ID || '') !== ''; }).map(function (r) {
      var out = {};
      Object.keys(r).forEach(function (k) { if (k !== 'Rev') out[k] = r[k]; });
      out.Active = r.Active === true || /^(true|yes|ja|1)$/i.test(String(r.Active == null ? '' : r.Active).trim());
      var n = Number(r.Rev);
      out.rev = isFinite(n) && n > 0 ? Math.floor(n) : 0;
      return out;
    });
    return { data: { rules: rules } };
  }, 'listPreferences');
}

function Api_batchLockWaitMs_(ops, lockWaitMs) {
  if (lockWaitMs !== undefined) return lockWaitMs;
  var critical = ops.some(function (op) {
    return op && (op.type === 'session_start' || op.type === 'session_finish' || op.type === 'session_reopen' || op.type === 'readiness' || op.type === 'health_flag_discard');
  });
  return critical ? API_BACKGROUND_LOCK_WAIT_MS : API_INTERACTIVE_LOCK_WAIT_MS;
}

/** Batch-write core, used by api_batchWrite (owner session via Api_guardCall_). */
function Api_batchWriteImpl_(ops, clientVersion, lockWaitMs) {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    if (!Array.isArray(ops) || ops.length === 0) return { err: { code: 'VALIDATION', msg: 'Keine Operationen übergeben.' } };
    if (ops.length > ApiCore.MAX_OPS) return { err: { code: 'VALIDATION', msg: 'Maximal ' + ApiCore.MAX_OPS + ' Operationen pro Aufruf.' } };
    var ss = Api_ss_();
    // outside the lock: params + assisted ids, validation (a batch with nothing writable skips the lock)
    var schema = Api_schema_(ss);
    var anyValid = ops.some(function (op) { return ApiCore.validateOp(op, schema).ok; });
    // P2-1 review: the learning snapshot context is read OUTSIDE the lock (pure read, no flush); a cold key cache must not
    // extend the script-lock hold of every batchWrite with a full learning read.
    var learningContextPre = null;
    if (ops.some(function (op) { return op && op.type === 'session_start' && op.payload && op.payload.planSnapshotId; })) {
      try { learningContextPre = typeof ApiLearning_snapshotContext_ === 'function' ? ApiLearning_snapshotContext_(ss, new Date().toISOString()) : null; }
      catch (e) { learningContextPre = { mode: 'unknown', key: '' }; Api_log_('WARN', 'learning_snapshot', 'Current learning context unavailable; snapshots stay unverified', { error: String(e).slice(0, 120) }); }
    }
    var lock = LockService.getScriptLock();
    var waitMs = Api_batchLockWaitMs_(ops, lockWaitMs);
    if (anyValid && !lock.tryLock(waitMs)) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    var finished = [], startDates = {}, out, learningSnapshots = {};
    var decided = []; // P7-4: successful proposal_decide results; bump + learning follow-up run after the lock is released
    var needsHealthFlags = ops.some(function (op) { return op && (op.type === 'health_flag_discard' || op.type === 'body_week' && op.payload && op.payload.healthFlagId); });
    try {
      var batchNow = new Date().toISOString(), learningContext = null;
      var tabs = ['Sets', 'Sessions', 'Readiness', 'OpsDedup', 'BodyMetrics'];
      if (needsHealthFlags) tabs.push('DataQuality');
      // Op-specific tabs are read only when the batch needs them (test sheets may lack them). ChangeLog is shared by three ops, so no else-if chain.
      var hasOutlookSave = ops.some(function (op) { return op && op.type === 'outlook_save'; });
      var hasPlanOverride = ops.some(function (op) { return op && op.type === 'session_start' && op.payload && op.payload.planOverride === true; });
      var hasExerciseAdd = ops.some(function (op) { return op && op.type === 'exercise_add'; });
      if (hasOutlookSave) tabs.push('OutlookDays'); // E-10 queue op
      // exercise_add degrades per op: a sheet without ChangeLog fails only that op (handler guard), one without ExerciseAlias leaves typed names unmapped
      var addNeedsChangeLog = hasExerciseAdd && !!ss.getSheetByName('ChangeLog');
      var hasPrefSave = ops.some(function (op) { return op && op.type === 'pref_save'; }); // P7-5: needs Preferences (Rev compare, Supersedes) and ChangeLog (audit + crash dedupe); missing tabs fail only that op (handler guard)
      var hasNote = ops.some(function (op) { return op && op.type === 'note'; }); // P7-6: ChatLog Msg_ID tail for the crash-retry check; a sheet without ChatLog fails only that op (handler guard)
      var noteNeedsChatLog = hasNote && !!ss.getSheetByName('ChatLog');
      var prefNeedsTabs = hasPrefSave && !!ss.getSheetByName('Preferences') && !!ss.getSheetByName('ChangeLog');
      var addNeedsAlias = !!ss.getSheetByName('ExerciseAlias') && ops.some(function (op) { return op && op.type === 'exercise_add' && op.payload && !op.payload.exerciseId; }); // P7-3: only typed names need the alias table
      if (hasOutlookSave || hasPlanOverride || addNeedsChangeLog || prefNeedsTabs) tabs.push('ChangeLog');
      if (prefNeedsTabs) tabs.push('Preferences');
      if (noteNeedsChatLog) tabs.push('ChatLog');
      if (addNeedsAlias) tabs.push('ExerciseAlias');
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
      if (noteNeedsChatLog) state.chatMsgIds = Api_columnTail_(Api_sheet_(ss, 'ChatLog'), columns.ChatLog, 'Msg_ID', API_OPS_WINDOW_ROWS);
      if (prefNeedsTabs) state.preferences = ApiJobs_readTable_(Api_sheet_(ss, 'Preferences'), API_PROP_WINDOW_ROWS).rows;
      if (hasPlanOverride || addNeedsChangeLog || prefNeedsTabs) state.changeLog = ApiJobs_readTable_(Api_sheet_(ss, 'ChangeLog'), API_OPS_WINDOW_ROWS).rows;
      if (ops.some(function (op) { return op && /^(set_log|set_add|set_edit|set_skip|exercise_add)$/.test(op.type); })) Object.assign(state, Api_performedState_(ss, state.sessionRows));
      else if (addNeedsAlias) { // Alias_Norm -> Exercise_ID, same normalisation as the bootstrap alias map and ApiOpsCore.aliasNorm
        state.exerciseAlias = {};
        ApiJobs_readTable_(Api_sheet_(ss, 'ExerciseAlias'), 2000).rows.forEach(function (r) { state.exerciseAlias[String(r.Alias_Norm || '').toLowerCase().replace(/\s+/g, ' ').trim()] = String(r.Exercise_ID || ''); });
      }
      if (needsHealthFlags) state.healthFlags = ApiHealthSync_rows_(ss);
      if (ops.some(function (op) { return op && op.type === 'session_start' && op.payload && op.payload.planSnapshotId; })) {
        learningSnapshots = Api_learningSnapshots_(Api_sheet_(ss, 'OpsDedup'));
        learningContext = learningContextPre; // read before the lock (P2-1 review); may be null when no learning module is deployed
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
        decideProposal: function (proposalId, decision, baseRev) { // P7-4 queue op proposal_decide: the decide body without its own lock (this batch holds it; locks are not reentrant)
          var r = ApiProp_decideLocked_(ss, proposalId, decision, baseRev);
          if (!r.err) decided.push(r);
          return r;
        },
        outlook: state.outlook ? { ctx: { todayIso: ApiJobs_todayIso_(), params: schema.params, knownGyms: ApiOut_gyms_(ss), sessionTypes: ApiCore.SESSION_TYPES, maxDays: 31 }, rows: state.outlook.rows } : null });
      var wrote = false;
      Object.keys(plan.appends).forEach(function (tab) { // data first, then OpsDedup: a crash in between is healed by natural key / opId retry
        var rows = plan.appends[tab];
        if (rows.length) { Api_append_(Api_sheet_(ss, tab), rows, tab, columns[tab]); wrote = true; }
      });
      if (Api_applyUpdates_(ss, plan.updates, columns)) wrote = true;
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
      decided.forEach(function (d) { try { ApiProp_afterDecide_(d); } catch (e) { Api_log_('WARN', 'batchWrite', 'proposal follow-up failed: ' + String(e).slice(0, 200), {}); } }); // also after a failed append: the decisions are already written, the cache must not stay stale
    }
    ApiJobs_afterFinish_(finished, startDates); // FL-08: after the lock is released (enqueue takes it); idempotent by opId fl08-<sessionId>, never throws
    return out;
}

// ---------- Api_guardCall_ / envelope ----------

/** Wraps a handler thunk returning {data}|{err:{code,msg?},retryable?}. Owner check, timing, Cloud Logging, never throws. */
function Api_guardCall_(fn, name) {
  return Api_guard_(fn, name);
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
    console.error(name + ': ' + String(e && e.stack ? e.stack : e)); // Executions view works even when the spreadsheet is unreachable (bad TEST_SS_ID, no access)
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
  Api_flushErrorLog_();
  return env;
}

function Api_env_(ok, data, err, retryable) {
  return ApiCore.envelope(ok, data, err, retryable, { schemaV: SCHEMA_V, rulesHash: Rules.RULES_HASH, nowIso: new Date().toISOString() });
}

/**
 * Best effort structured Cloud Logging. info/warn go to Cloud Logging only (D203); ERROR entries are additionally buffered and written to the
 * AppLog sheet by Api_flushErrorLog_() at the end of the execution (24.12.2026: the owner reads failures in the sheet).
 */
function Api_log_(level, fn, message, ctx) {
  try {
    var now = new Date().toISOString();
    var uid = typeof Utilities !== 'undefined' && Utilities.getUuid ? Utilities.getUuid().slice(0, 8) : String(Math.floor(Math.random() * 1e6));
    var normalized = ApiCore.safeText(String(level).toLowerCase(), 20);
    var context = ctx || {};
    var serialized = JSON.stringify(context);
    if (serialized.length > 45000) context = { truncated: true, characters: serialized.length };
    var entry = {
      logId: 'L_' + now + '_' + uid,
      ts: now,
      level: normalized,
      origin: 'server',
      fn: ApiCore.safeText(fn || '', 100),
      message: ApiCore.safeText(message, 2000),
      context: context,
      appVersion: BUILD_ID,
      schemaV: SCHEMA_V
    };
    var method = normalized === 'error' ? 'error' : normalized === 'warn' ? 'warn' : 'info';
    var serializedEntry = JSON.stringify(entry);
    if (typeof console[method] === 'function') console[method](serializedEntry);
    else console.log(serializedEntry);
    if (normalized === 'error') { // error-only sheet log: buffered, written once per execution by Api_flushErrorLog_
      if (_errBuf.length < 100) _errBuf.push(entry); else _errDropped++; // memory cap; the sheet cap (ERRLOG_MAX_ROWS) is applied at flush
    }
  } catch (e) {
    try { console.error('Api_log_ failed: ' + String(e)); } catch (_) {}
  }
}

/**
 * Writes the buffered ERROR entries to the AppLog tab in ONE append (error-only, capped, deduplicated by ApiCore.errorLogRows; AppLog retention
 * applog_retention_days prunes it). Never throws and never logs through Api_log_ (no loop). Skips quietly when the tab is missing or the lock is busy
 * (Cloud Logging has every entry anyway). Call at the end of an execution, outside any lock the caller holds.
 */
function Api_flushErrorLog_() {
  if (!_errBuf.length) return;
  var entries = _errBuf, dropped = _errDropped;
  _errBuf = []; _errDropped = 0;
  try {
    var sh = Api_ss_().getSheetByName('AppLog');
    if (!sh) return;
    var header = Api_header_(sh);
    var rows = ApiCore.errorLogRows(entries, header, dropped);
    if (!rows.length) return;
    var lock = LockService.getScriptLock();
    var held = lock.hasLock();
    if (!held && !lock.tryLock(1000)) { console.warn('Api_flushErrorLog_: lock busy, ' + rows.length + ' error row(s) only in Cloud Logging'); return; }
    try { Api_append_(sh, rows, 'AppLog', header); } finally { if (!held) { try { lock.releaseLock(); } catch (e) { /* not held */ } } }
  } catch (e) {
    try { console.error('Api_flushErrorLog_ failed: ' + String(e)); } catch (_) { /* nothing left to do */ }
  }
}

// ---------- Sheet helpers (bounded reads only) ----------

/** The ONE "today" of the backend: yyyy-mm-dd of the script clock in the SPREADSHEET time zone (never the script zone, never a request date). @param {any} ss @returns {string} */
function Api_todayIso_(ss) { return Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd'); }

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
  Api_ensureTextFormats_(sh, tab, header, start, n);
  sh.getRange(start, 1, n, w).setValues(rows);
}
/** Values of one column over the tail window, as strings (replay protection for Session_ID / Readiness_ID). */
function Api_columnTail_(sh, header, colName, maxRows) {
  var t = Api_readTail_(sh, maxRows), i = t.header.length ? t.header.indexOf(colName) : header.indexOf(colName);
  if (i < 0) return [];
  return t.rows.map(function (r) { return String(r[i]); }).filter(function (v) { return v !== ''; });
}
/**
 * Strict Config read (MIG part 2/4), P3-1: delegates to the ONE Config parser (Api_config.gs). A MISSING key is an error,
 * never a default. Throws an Error with e.code = "CONFIG_MISSING", e.key = key and a German message; Api_guardCall_() passes the code through.
 * @param {any} ss @param {string} key @returns {string} the trimmed raw value
 */
function Api_configRequired_(ss, key) {
  return ApiConfig_requiredStr_(ss, ApiConfig_read_(ss), key);
}

function Api_configNum_(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  var n = Number(String(raw).trim().replace(',', '.'));
  return isFinite(n) ? n : fallback;
}

function Api_knownOps_(sh) {
  var t = Api_readTail_(sh, API_OPS_WINDOW_ROWS), m = {};
  var oi = t.header.indexOf('Op_ID'), ri = t.header.indexOf('Result_Json');
  if (oi < 0 || ri < 0) return m;
  t.rows.forEach(function (r) { if (r[oi] !== '' && r[ri] !== '') m[String(r[oi])] = r[ri]; }); // only ops with a stored result_json count as known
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
    if (op && (op.type === 'set_log' || op.type === 'set_add' || op.type === 'set_skip' || op.type === 'exercise_skip') && op.payload && op.payload.sessionId) sessions[String(op.payload.sessionId)] = true;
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
function Api_cellEqual_(a, b) {
  if (a === b) return true;
  var as = ApiJobs_cell_(a), bs = ApiJobs_cell_(b);
  if (as === bs) return true;
  if ((a instanceof Date || b instanceof Date) && (/^\d{4}-\d{2}-\d{2}$/.test(as) || /^\d{4}-\d{2}-\d{2}$/.test(bs))) return as.slice(0, 10) === bs.slice(0, 10);
  if (typeof a === 'boolean' || typeof b === 'boolean') return as.toLowerCase() === bs.toLowerCase();
  return false;
}

function Api_rowChanged_(header, current, next) {
  for (var i = 0; i < header.length; i++) if (!Api_cellEqual_(current[i], next[i])) return true;
  return false;
}

function Api_mergeRowRanges_(ranges) {
  var sorted = ranges.filter(function (r) { return r && r.start >= 1 && r.end >= r.start; }).map(function (r) { return { start: r.start, end: r.end }; }).sort(function (a, b) { return a.start - b.start || a.end - b.end; });
  var merged = [];
  sorted.forEach(function (r) {
    var last = merged[merged.length - 1];
    if (last && r.start <= last.end + 1) last.end = Math.max(last.end, r.end);
    else merged.push(r);
  });
  return merged;
}

function Api_ensureTextFormatBlocks_(sh, tab, header, blocks) {
  if (!tab || !blocks.length) return;
  header = header || Api_header_(sh);
  var cols = ApiCore.textColumns(tab, header);
  if (!cols.length) return;
  var state = null;
  for (var i = 0; i < _textFormatStates.length; i++) {
    var candidate = _textFormatStates[i];
    if (candidate.sh === sh && candidate.tab === tab && candidate.header.join('\u0000') === header.join('\u0000')) { state = candidate; break; }
  }
  if (!state) {
    state = { sh: sh, tab: tab, header: header.slice(), ranges: [] };
    _textFormatStates.push(state);
  }
  var requested = Api_mergeRowRanges_(blocks), pending = requested.map(function (r) { return { start: r.start, end: r.end }; });
  state.ranges.forEach(function (covered) {
    var next = [];
    pending.forEach(function (segment) {
      if (covered.end < segment.start || covered.start > segment.end) { next.push(segment); return; }
      if (covered.start > segment.start) next.push({ start: segment.start, end: covered.start - 1 });
      if (covered.end < segment.end) next.push({ start: covered.end + 1, end: segment.end });
    });
    pending = next;
  });
  var ranges = [];
  pending.forEach(function (segment) {
    cols.forEach(function (c) { ranges.push(sh.getRange(segment.start, c, segment.end - segment.start + 1, 1).getA1Notation()); });
  });
  if (ranges.length) sh.getRangeList(ranges).setNumberFormat('@');
  state.ranges = Api_mergeRowRanges_(state.ranges.concat(requested));
}

function Api_ensureTextFormats_(sh, tab, header, startRow, rowCount) {
  Api_ensureTextFormatBlocks_(sh, tab, header, [{ start: startRow, end: startRow + rowCount - 1 }]);
}

function Api_writeRowValues_(sh, tab, header, rowIndex, values) {
  Api_ensureTextFormats_(sh, tab, header, rowIndex, 1);
  sh.getRange(rowIndex, 1, 1, header.length).setValues([values]);
}

function Api_writeRowBlocks_(sh, tab, header, byRow) {
  var rowIndexes = Object.keys(byRow).map(Number).sort(function (a, b) { return a - b; });
  if (!rowIndexes.length) return false;
  var blocks = [], start = 0;
  while (start < rowIndexes.length) {
    var end = start + 1;
    while (end < rowIndexes.length && rowIndexes[end] === rowIndexes[end - 1] + 1) end++;
    blocks.push({ start: rowIndexes[start], end: rowIndexes[end - 1], values: rowIndexes.slice(start, end).map(function (rowIndex) { return byRow[rowIndex]; }) });
    start = end;
  }
  Api_ensureTextFormatBlocks_(sh, tab, header, blocks);
  blocks.forEach(function (block) { sh.getRange(block.start, 1, block.values.length, header.length).setValues(block.values); });
  return true;
}

function Api_readRowBlocks_(sh, header, rowIndexes) {
  var byRow = {};
  var sorted = rowIndexes.filter(function (value, index, all) { return all.indexOf(value) === index; }).sort(function (a, b) { return a - b; });
  var start = 0;
  while (start < sorted.length) {
    var end = start + 1;
    while (end < sorted.length && sorted[end] === sorted[end - 1] + 1) end++;
    var values = sh.getRange(sorted[start], 1, end - start, header.length).getValues();
    for (var i = start; i < end; i++) byRow[sorted[i]] = values[i - start];
    start = end;
  }
  return byRow;
}

function Api_applyUpdates_(ss, updates, columns) {
  if (!updates || !updates.length) return false;
  var groups = Object.create(null);
  updates.forEach(function (u) {
    var key = u.tab + '|' + u.keyCol;
    (groups[key] = groups[key] || []).push(u);
  });
  var wrote = false;
  Object.keys(groups).forEach(function (groupKey) {
    var list = groups[groupKey], first = list[0], sh = Api_sheet_(ss, first.tab);
    var header = columns && columns[first.tab] || Api_header_(sh);
    var keyIndex = header.indexOf(first.keyCol), lastRow = sh.getLastRow();
    if (keyIndex < 0 || lastRow < 2) return;
    var keys = sh.getRange(2, keyIndex + 1, lastRow - 1, 1).getValues();
    var byExact = {}, byDate = {}, byExactAll = {}; // P2-3: one pass over the key column instead of a full scan per update
    for (var i = 0; i < keys.length; i++) {
      var cellVal = String(ApiJobs_cell_(keys[i][0]));
      if (!cellVal) continue;
      byExact[cellVal] = i + 2;
      (byExactAll[cellVal] = byExactAll[cellVal] || []).push(i + 2); // P4 review follow-up: `all` updates hit every matching row
      if (/^\d{4}-\d{2}-\d{2}T/.test(cellVal)) byDate[cellVal.slice(0, 10)] = i + 2;
    }
    var placements = [], rowIndexes = [];
    list.forEach(function (u) {
      if (u.all === true) { // E-tab bulk resolve (DataQuality): duplicate keys must not strand the earlier rows
        (byExactAll[String(u.key)] || []).forEach(function (hit) {
          placements.push({ update: u, rowIndex: hit });
          rowIndexes.push(hit);
        });
        return;
      }
      var k = String(u.key), hitEx = byExact[k] || 0, hitDt = byDate[k.slice(0, 10)] || 0;
      var hit = Math.max(hitEx, hitDt); // "last matching row wins" — same row the linear scan picked
      if (hit < 1) return;
      placements.push({ update: u, rowIndex: hit });
      rowIndexes.push(hit);
    });
    if (!placements.length) return;
    var byRow = Api_readRowBlocks_(sh, header, rowIndexes), original = {};
    Object.keys(byRow).forEach(function (rowIndex) { original[rowIndex] = byRow[rowIndex].slice(); });
    placements.forEach(function (placement) {
      var u = placement.update, rowIndex = placement.rowIndex, current = byRow[rowIndex];
      byRow[rowIndex] = header.map(function (h, i) { return Object.prototype.hasOwnProperty.call(u.values, h) ? u.values[h] : current[i]; });
    });
    Object.keys(byRow).forEach(function (rowIndex) {
      if (!Api_rowChanged_(header, original[rowIndex], byRow[rowIndex])) delete byRow[rowIndex];
    });
    if (Api_writeRowBlocks_(sh, first.tab, header, byRow)) wrote = true;
  });
  return wrote;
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
var _versionSeq = 0; // P2-1 review: two bumps in the same millisecond must not produce the same version string (stale caches)
function Api_bumpVersion_() {
  _versionSeq++;
  CacheService.getScriptCache().put('dataVersion', String(Date.now()) + '-' + _versionSeq + '-' + Math.floor(Math.random() * 1000), API_BOOTSTRAP_TTL_S);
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
 * Write-path history for the one-exercise-per-week rule: Session_ID -> date, Exercise_ID -> performed dates (Sets tail) and the alias map.
 * @param {any} ss @returns {{sessionDates:Record<string,string>, weekExerciseDates:Record<string,string[]>, exerciseAlias:Record<string,string>}}
 */
function Api_performedState_(ss, sessionRows) {
  var tz = ss.getSpreadsheetTimeZone();
  var iso = function (v) { try { return Rules.isoDateCell(v, function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); }); } catch (e) { return ''; } };
  var out = { sessionDates: {}, weekExerciseDates: {}, exerciseAlias: {} };
  sessionRows.forEach(function (r) { var d = iso(r.Date); if (d) out.sessionDates[String(r.Session_ID)] = d; });
  var al = ss.getSheetByName('ExerciseAlias');
  if (al) ApiJobs_readTable_(al, 2000).rows.forEach(function (r) { out.exerciseAlias[String(r.Alias_Norm || '').toLowerCase().replace(/\s+/g, ' ').trim()] = String(r.Exercise_ID || ''); });
  out.weekExerciseDates = ApiOpsCore.performedDates(ApiJobs_readTable_(Api_sheet_(ss, 'Sets'), API_SETS_WINDOW_ROWS).rows, out.exerciseAlias, '', iso);
  return out;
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
  if (al.header.length) Rules.tableObjects(al).forEach(function (r) { aliasMap[String(r.Alias_Norm).toLowerCase().replace(/\s+/g, ' ').trim()] = String(r.Exercise_ID); });
  var plateSteps = {}, exMap = {};
  if (ex.header.length) Rules.tableObjects(ex).forEach(function (r) {
    plateSteps[r.Exercise_ID] = r.Plate_Step_Kg === '' ? null : Number(r.Plate_Step_Kg);
    exMap[r.Exercise_ID] = { Equipment_Type: r.Equipment_Type, Gym_Bound: Api_isTrue_(r.Gym_Bound), Movement_Pattern: r.Movement_Pattern || undefined };
  });

  var weekExerciseDates = {};
  try {
    var histSince = new Date(Date.parse(sessionDate + 'T00:00:00Z') - 21 * 86400000).toISOString().slice(0, 10);
    weekExerciseDates = sets.header.length ? ApiOpsCore.performedDates(Rules.tableObjects(sets), aliasMap, histSince, function (v) { try { return Rules.isoDateCell(v, fmt); } catch (e) { return ''; } }) : {};
  } catch (e) { Api_log_('WARN', 'bootstrap', 'weekExerciseDates failed: ' + e, {}); }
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
    rows = Rules.applyLoadScale(rows, ApiScale_load_(ss), { plateStep: plateSteps }); // P8 max-load: earlier weights of a re-measured exercise count on the new basis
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

  // bodyToday: latest BodyMetrics row for sessionDate carrying Sleep (minutes) for Readiness prefill
  var bodyToday = null;
  try {
    var bm = opt('BodyMetrics', 100);
    if (bm.header.length) {
      Rules.tableObjects(bm).forEach(function (r) {
        var d = '';
        try { d = Rules.isoDateCell(r.Date, fmt); } catch (e) { d = ''; }
        if (d === sessionDate && r.Sleep !== '' && r.Sleep != null && isFinite(Number(r.Sleep)) && Number(r.Sleep) > 0) {
          bodyToday = {
            date: sessionDate,
            sleepMin: Number(r.Sleep),
            sleepQuality: r.SleepQuality !== '' && r.SleepQuality != null && isFinite(Number(r.SleepQuality)) ? Number(r.SleepQuality) : null
          };
        }
      });
    }
  } catch (e) { Api_log_('WARN', 'bootstrap', 'bodyToday failed: ' + e, {}); }

  // outlookToday: latest OutlookDays row for sessionDate for Readiness Gym/Zeit prefill
  var outlookToday = null;
  try {
    var ol = opt('OutlookDays', 100);
    if (ol.header.length) {
      Rules.tableObjects(ol).forEach(function (r) {
        var d = '';
        try { d = Rules.isoDateCell(r.Date, fmt); } catch (e) { d = ''; }
        if (d === sessionDate) {
          outlookToday = {
            Date: sessionDate,
            Training: String(r.Training || 'auto'),
            Gym_ID: String(r.Gym_ID == null ? '' : r.Gym_ID),
            Time_Budget_Min: r.Time_Budget_Min === '' || r.Time_Budget_Min == null ? '' : Number(r.Time_Budget_Min),
            Session_Type_Override: String(r.Session_Type_Override == null ? '' : r.Session_Type_Override),
            Note: String(r.Note == null ? '' : r.Note)
          };
        }
      });
    }
  } catch (e) { Api_log_('WARN', 'bootstrap', 'outlookToday failed: ' + e, {}); }

  return {
    session: ApiPlan_baseSession_(sessionDate), // MIG-35: base plan of today (PlanCore, accepted = []); null + Cloud Logging reason if no template matches; never throws
    last: last,
    preferences: null,      // MIG-31/32
    weekVolume: weekVolume,
    readinessState: readinessState,
    bodyToday: bodyToday,
    outlookToday: outlookToday,
    gateState: gateState,
    trainingDays: trainingDays,
    exerciseAlias: aliasMap,
    weekExerciseDates: weekExerciseDates, // B8: Exercise_ID -> performed dates of the last 3 weeks; the client keeps it current after each set
    params: params,
    plateSteps: plateSteps,
    swapCandidates: null,   // MIG-31/32
    unmapped: unmapped,
    proposalsOpen: null,    // MIG-31/32
    budget: null,           // MIG-31/32
    nlBudgetMs: ApiNl_budgetMs_(ss) + API_NL_BUDGET_OVERHEAD_MS, // client budget for one api_nlInput call: Config nl_budget_ms + Apps-Script overhead (E-2.2)
    addTypes: SettingsCore.addTypesFrom(ApiConfig_read_(ss)), // 31.12.2026: rep/RIR ranges of the runner's "+ Übung" set schemes (Config addtype_*)
    timings: (function () { /* P3-2: client poll timings from Config (seeded keys; WARN-defaulted until seeded, never an outage). P3-2 review: poll intervals are floored at 500 ms and maxPolls at 1 — a user-set 0/negative must not become a back-to-back poll burst. */
      var m = ApiConfig_read_(ss);
      var clamped = function (key, dflt, min, max) {
        var n = ApiConfig_defaultedNum_(m, key, dflt);
        var c = Math.max(min, Math.min(max, Math.floor(n)));
        if (c !== n) Api_log_('WARN', 'bootstrap_timings', 'Config ' + key + '=' + n + ' ausserhalb ' + min + '..' + max + ', geklemmt auf ' + c, {});
        return c;
      };
      return {
        followupPollMs: clamped('followup_poll_ms', 3000, 500, 60000),
        followupMaxPolls: clamped('followup_max_polls', 60, 1, 1000),
        screenshotPollMs: clamped('screenshot_poll_ms', 2000, 500, 60000),
        screenshotMaxPolls: clamped('screenshot_max_polls', 100, 1, 1000)
      };
    })()
  };
}
