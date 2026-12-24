// MIG-46 Drive `screens/` retention (D32, D108), Apps Script adapter. I/O ONLY: the selection is RetentionCore (retention_core.js -> dist/RetentionCore.gs).
// Reuses Api.gs helpers (Api_ss_, Api_sheet_, Api_readTail_, Api_log_). One shared global scope: all helpers start with ApiRetention_.
// Files are moved to the Drive trash (recoverable for 30 days by Google), never deleted permanently. Nothing here is client-callable (no api_ function).
// Trigger handler `screensRetentionTick` has no arguments; the editor entries (`screensRetention*Log`) use fixed arguments only.
var API_RETENTION_TICK_FN = 'screensRetentionTick';
var API_RETENTION_BODY_WINDOW_ROWS = 400; // BodyMetrics: one row per day, so the window covers ~a year
var API_RETENTION_MAX_FILES = 2000;       // safety cap per run (screens/ stays small); more files are left for the next run
var API_RETENTION_ROOT_NAME = 'Trainingscoach';
var API_RETENTION_FOLDER_NAME = 'screens';

/** @returns {{folder: any}|{error: string}} screens/ folder: script property SCREENS_FOLDER_ID, else exactly one Trainingscoach/screens in My Drive. */
function ApiRetention_findFolder_() {
  var id = PropertiesService.getScriptProperties().getProperty('SCREENS_FOLDER_ID');
  if (id) {
    try {
      var byId = DriveApp.getFolderById(id);
      if (byId.getName() !== API_RETENTION_FOLDER_NAME) return { error: 'SCREENS_FOLDER_ID zeigt auf "' + byId.getName() + '", erwartet "' + API_RETENTION_FOLDER_NAME + '". Nichts gelöscht.' };
      return { folder: byId };
    } catch (e) { return { error: 'SCREENS_FOLDER_ID nicht lesbar.' }; }
  }
  var roots = DriveApp.getFoldersByName(API_RETENTION_ROOT_NAME);
  var root = null, nRoot = 0;
  while (roots.hasNext()) { root = roots.next(); nRoot++; }
  if (nRoot !== 1) return { error: 'Ordner "' + API_RETENTION_ROOT_NAME + '" ' + (nRoot ? 'nicht eindeutig (' + nRoot + ' Treffer)' : 'nicht gefunden') + '; Script-Property SCREENS_FOLDER_ID setzen.' };
  var subs = root.getFoldersByName(API_RETENTION_FOLDER_NAME);
  var sub = null, nSub = 0;
  while (subs.hasNext()) { sub = subs.next(); nSub++; }
  if (nSub !== 1) return { error: 'Unterordner "' + API_RETENTION_FOLDER_NAME + '" ' + (nSub ? 'nicht eindeutig' : 'nicht gefunden') + '; Script-Property SCREENS_FOLDER_ID setzen.' };
  return { folder: sub };
}

/** @returns {{confirmations:Array<{fileId:string, confirmedIso:string|null}>, malformedRows:any[], blockAll:boolean}} confirmations from BodyMetrics. The reduced tab (ID..Note) has no Source/Source_File_ID columns anymore: then no file is confirmed by BodyMetrics (age-based expiry applies). Throws only when the tab is unreadable: never delete on a guess. */
function ApiRetention_confirmations_() {
  var ss = Api_ss_();
  var tz = ss.getSpreadsheetTimeZone();
  var t = Api_readTail_(Api_sheet_(ss, 'BodyMetrics'), API_RETENTION_BODY_WINDOW_ROWS);
  if (!t.header.length) throw new Error('BodyMetrics-Tab ist nicht lesbar, keine Löschung.');
  if (t.header.indexOf('Source_File_ID') < 0 || t.header.indexOf('Date') < 0) { // no confirmation columns in the reduced schema: nothing is confirmed via BodyMetrics
    Api_log_('INFO', 'screens_retention', 'BodyMetrics ohne Source_File_ID-Spalte: keine Datei wird über BodyMetrics bestätigt.', {});
    return { confirmations: [], malformedRows: [], blockAll: false };
  }
  var rows = t.rows.map(function (r) {
    var o = {};
    t.header.forEach(function (h, i) { o[h] = r[i] instanceof Date ? Utilities.formatDate(r[i], tz, 'yyyy-MM-dd') : r[i]; });
    return o;
  });
  var res = RetentionCore.confirmationsFromBodyRows(rows);
  if (res.malformedRows.length || res.blockAll) {
    var detail = res.malformedRows.map(function (m) { return 'Zeile ' + m.index + ' (' + m.date + ')'; }).join(', ').slice(0, 300);
    console.error('screensRetention: ungültige Source_File_ID-Werte: ' + detail + (res.blockAll ? ' (abgeschnitten, keine Löschung)' : ''));
    Api_log_('WARN', 'screens_retention', 'Ungültige Source_File_ID-Werte, Dateien bleiben erhalten: ' + detail, {});
  }
  return res;
}

/**
 * Applies the retention rule to one folder.
 * @param {any} folder DriveApp folder @param {Array<{fileId:string, confirmedIso:string|null}>} confirmations @param {string} todayIso yyyy-mm-dd @param {boolean} dryRun @param {boolean=} blockAll @param {number=} days retention days (P3-2: Config screens_retention_days; the core constant is the inert fallback)
 * @returns {{scanned:number, due:number, trashed:number, failed:number, error?:string, dueIds:string[], truncated:boolean}}
 */
function ApiRetention_apply_(folder, confirmations, todayIso, dryRun, blockAll, days) {
  var tz = Session.getScriptTimeZone();
  var folderId = folder.getId();
  var files = [];
  var it = folder.getFiles(); // trashed files are not listed
  while (it.hasNext() && files.length < API_RETENTION_MAX_FILES) {
    try {
      var file = it.next();
      var parents = [];
      var pit = file.getParents();
      while (pit.hasNext()) parents.push(pit.next().getId());
      files.push({ id: file.getId(), createdIso: Utilities.formatDate(file.getDateCreated(), tz, 'yyyy-MM-dd'), parentIds: parents });
    } catch (e) { console.error('screensRetention: Datei nicht lesbar: ' + String(e).slice(0, 200)); } // one bad file never aborts the batch
  }
  var sel = RetentionCore.selectExpired({ files: files, screensFolderId: folderId, confirmations: confirmations, todayIso: todayIso, blockAll: blockAll === true, days: days });
  var res = { scanned: files.length, due: sel.delete.length, trashed: 0, failed: 0, dueIds: sel.delete, truncated: files.length >= API_RETENTION_MAX_FILES && it.hasNext() };
  if (sel.error) { res.error = sel.error; return res; }
  if (dryRun) return res;
  sel.delete.forEach(function (id) {
    try { DriveApp.getFileById(id).setTrashed(true); res.trashed++; } catch (e) { res.failed++; console.error('screensRetention: Papierkorb fehlgeschlagen: ' + String(e).slice(0, 200)); }
  });
  return res;
}

/** @param {boolean} dryRun @returns {object} summary (also logged) */
function ApiRetention_run_(dryRun) {
  var found = ApiRetention_findFolder_();
  if (found.error) { Api_log_('WARN', 'screens_retention', found.error, {}); console.error('screensRetention: ' + found.error); return { error: found.error }; }
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var conf = ApiRetention_confirmations_();
  var res = ApiRetention_apply_(found.folder, conf.confirmations, today, dryRun, conf.blockAll, ApiRetention_screensDays_(Api_ss_())); /* P3-2: days from Config screens_retention_days */
  var msg = (dryRun ? 'Probelauf: ' : 'Aufbewahrung: ') + res.scanned + ' Dateien, ' + res.due + ' abgelaufen, ' + res.trashed + ' in den Papierkorb, ' + res.failed + ' Fehler.';
  console.log('screensRetention: ' + msg);
  if (res.truncated) msg += ' Hinweis: Dateilimit erreicht, Rest beim nächsten Lauf.';
  if (!dryRun && (res.trashed || res.failed || res.error || res.truncated)) Api_log_(res.failed || res.error || res.truncated ? 'WARN' : 'INFO', 'screens_retention', msg + (res.error ? ' ' + res.error : ''), { scanned: res.scanned, trashed: res.trashed, failed: res.failed });
  return res;
}

// ---------- trigger ----------

/**
 * AppLog retention days from Config key applog_retention_days (1..365), clamped — never a silent fallback to a default while
 * the user set a value. STRICT (P3-2): a missing key throws CONFIG_MISSING (seed via menuSeedConfigDefaults), the constant in
 * retention_core.js is the pure core's inert default, not the runtime source.
 * @param {any} ss @returns {number}
 */
function ApiRetention_appLogDays_(ss) {
  var n = ApiConfig_requiredNum_(ss, ApiConfig_read_(ss), 'applog_retention_days');
  var clamped = Math.max(1, Math.min(365, n));
  if (clamped !== n) Api_log_('WARN', 'log_retention', 'Config applog_retention_days=' + n + ' ausserhalb 1..365, geklemmt auf ' + clamped, {});
  return clamped;
}

/**
 * OpsDedup retention days from Config key ops_retention_days (P3-2). WARN-defaulted until seeded (the live sheet does not
 * have the key yet): missing -> RetentionCore.OPS_RETENTION_DAYS + WARN, never an outage; after menuSeedConfigDefaults the
 * Config row is authoritative. The clamp keeps the documented invariant: the window must exceed the Sets tail window
 * (800 rows ~ 6-7 weeks), so a deleted op is always outside the replay window. @param {any} ss @returns {number}
 */
function ApiRetention_opsDays_(ss) {
  var n = ApiConfig_defaultedNum_(ApiConfig_read_(ss), 'ops_retention_days', RetentionCore.OPS_RETENTION_DAYS);
  var clamped = Math.max(30, Math.min(365, n));
  if (clamped !== n) Api_log_('WARN', 'ops_retention', 'Config ops_retention_days=' + n + ' ausserhalb 30..365, geklemmt auf ' + clamped, {});
  return clamped;
}

/**
 * ChatLog retention days from Config key chatlog_retention_days (P4-12). STRICT OPT-IN, unlike the other specs: ChatLog is
 * user-visible chat history, so a MISSING key means the retention job never deletes a row (0 = skip) — no WARN-default, no
 * inert fallback deletion. After menuSeedConfigDefaults the Config row is authoritative; values outside 7..365 are clamped.
 * @param {any} ss @returns {number} 0 = ChatLog retention inactive
 */
function ApiRetention_chatLogDays_(ss) {
  var m = ApiConfig_read_(ss);
  var raw = String(ApiConfig_str_(m, 'chatlog_retention_days')).trim();
  if (raw === '') return 0;
  var n = Number(raw);
  if (!isFinite(n) || n <= 0) { /* review follow-up: 0 or a non-numeric value means OFF (never silently delete history), not a clamp to 7 */
    Api_log_('WARN', 'chatlog_retention', 'Config chatlog_retention_days=' + raw + ' ist keine positive Zahl - ChatLog-Retention ist INAKTIV, nichts wird geloescht.', {});
    return 0;
  }
  var clamped = Math.max(7, Math.min(365, n));
  if (clamped !== n) Api_log_('WARN', 'chatlog_retention', 'Config chatlog_retention_days=' + n + ' ausserhalb 7..365, geklemmt auf ' + clamped, {});
  return clamped;
}

/**
 * Drive screens/ retention days from Config key screens_retention_days (P3-2), clamped 1..365. WARN-defaulted until seeded:
 * missing -> RetentionCore.RETENTION_DAYS + WARN, never an outage; after menuSeedConfigDefaults the Config row is authoritative.
 * @param {any} ss @returns {number}
 */
function ApiRetention_screensDays_(ss) {
  var n = ApiConfig_defaultedNum_(ApiConfig_read_(ss), 'screens_retention_days', RetentionCore.RETENTION_DAYS);
  var clamped = Math.max(1, Math.min(365, n));
  if (clamped !== n) Api_log_('WARN', 'screens_retention', 'Config screens_retention_days=' + n + ' ausserhalb 1..365, geklemmt auf ' + clamped, {});
  return clamped;
}

/** Time-trigger handler (daily). Never throws into the trigger log without a trace. */
function screensRetentionTick() {
  try { ApiRetention_run_(false); } catch (e) { console.error('screensRetentionTick: ' + String(e && e.stack ? e.stack : e)); Api_log_('ERROR', 'screens_retention', String(e).slice(0, 200), {}); }
  Api_flushErrorLog_();
}

// ---------- editor entries (the user runs them; read the execution log) ----------

/** Installs the daily trigger (03:00-04:00 script time) once; idempotent. */
function screensRetentionInstallTrigger() {
  screensRetentionRemoveTrigger();
  ScriptApp.newTrigger(API_RETENTION_TICK_FN).timeBased().everyDays(1).atHour(3).create();
  console.log('screensRetentionInstallTrigger: ' + API_RETENTION_TICK_FN + ' täglich installiert');
}

function screensRetentionRemoveTrigger() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === API_RETENTION_TICK_FN) { ScriptApp.deleteTrigger(t); n++; } });
  console.log('screensRetentionRemoveTrigger: ' + n + ' entfernt');
}

/** Dry run on the real screens/ folder: logs how many files are due, deletes nothing. */
function screensRetentionDryRunLog() {
  var res = ApiRetention_run_(true);
  console.log(JSON.stringify({ scanned: res.scanned, due: res.due, error: res.error || null }));
}

// ---------- Sheet log retention (AppLog / OpsDedup), Gemini feedback 26.11.2026, D149 ----------
// Rows are deleted permanently (no trash for Sheet rows): AppLog is a pure debug log, its retention is configurable via Config key
// applog_retention_days (1..365 d, clamped, default 14). OpsDedup is replay protection (60 d, longer
// than the Sets tail window, so a deleted op is always outside the replay window). Fail closed: an unreadable date keeps its row.

var API_LOG_RETENTION_TICK_FN = 'logRetentionTick';
var API_RETENTION_MAX_ROWS_PER_TAB = 500; // safety cap per tab per run; the rest is due on the next run
var API_RETENTION_LOCK_WAIT_MS = typeof API_BACKGROUND_LOCK_WAIT_MS === 'number' ? API_BACKGROUND_LOCK_WAIT_MS : 8000;

/**
 * @param {boolean} dryRun @returns {object} per-tab summary (also logged)
 */
function ApiRetention_logRun_(dryRun) {
  var ss = Api_ss_();
  var tz = Session.getScriptTimeZone();
  var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  /** @type {Record<string, any>} */
  var out = { today: today, tabs: {} };
  var appLogDays = ApiRetention_appLogDays_(ss);
  /** @type {Array<[string, string, number]>} tab, date column, days */
  var specs = [['AppLog', 'Ts', appLogDays], ['OpsDedup', 'Processed_At', ApiRetention_opsDays_(ss)]]; /* P3-2: OpsDedup days from Config ops_retention_days */
  var chatLogDays = ApiRetention_chatLogDays_(ss); /* P4-12: OPT-IN — without the seeded Config key ChatLog is never deleted */
  if (chatLogDays > 0) specs.push(['ChatLog', 'Ts', chatLogDays]);
  else out.tabs.ChatLog = { skipped: 'inaktiv: Config chatlog_retention_days fehlt (Opt-in, Menü Config-Defaults ergänzen)' };
  specs.forEach(function (spec) {
    var name = spec[0], dateCol = spec[1], days = spec[2];
    var lock = dryRun ? null : LockService.getScriptLock();
    if (lock && !lock.tryLock(API_RETENTION_LOCK_WAIT_MS)) { out.tabs[name] = { error: 'Lock busy, nichts gelöscht.' }; return; }
    try {
      var sh = ss.getSheetByName(name);
      if (!sh) { out.tabs[name] = { error: 'Tab fehlt, nichts gelöscht.' }; return; }
      var lr = sh.getLastRow(), lc = sh.getLastColumn();
      if (lr < 2) { out.tabs[name] = { scanned: 0, due: 0, deleted: 0 }; return; }
      var header = sh.getRange(1, 1, 1, lc).getValues()[0].map(function (h) { return String(h).trim(); });
      if (header.indexOf(dateCol) < 0) {
        out.tabs[name] = { error: 'Spalte ' + dateCol + ' fehlt, nichts gelöscht.' };
        Api_log_('WARN', 'log_retention', name + ': Spalte ' + dateCol + ' fehlt, nichts gelöscht.', {});
        return;
      }
      var vals = sh.getRange(2, 1, lr - 1, lc).getValues();
      var rows = vals.map(function (r) {
        var o = {};
        header.forEach(function (h, i) { o[h] = r[i] instanceof Date ? Utilities.formatDate(r[i], tz, 'yyyy-MM-dd') : r[i]; });
        return o;
      });
      var sel = RetentionCore.selectExpiredRows({ rows: rows, dateHeader: dateCol, todayIso: today, days: days });
      var res = { scanned: rows.length, due: sel.deleteIdx.length, deleted: 0 };
      out.tabs[name] = sel.error ? Object.assign(res, { error: sel.error }) : res;
      if (sel.error) { Api_log_('WARN', 'log_retention', name + ': ' + sel.error + ' Nichts gelöscht.', {}); return; }
      if (!dryRun && sel.deleteIdx.length) {
        var indexes = sel.deleteIdx.slice().sort(function (a, b) { return b - a; }).slice(0, API_RETENTION_MAX_ROWS_PER_TAB);
        var blockStart = -1, blockEnd = -1;
        function deleteBlock() {
          if (blockStart < 0) return;
          var count = blockEnd - blockStart + 1;
          try { sh.deleteRows(blockStart + 2, count); res.deleted += count; }
          catch (e) {
            console.error('logRetention: ' + name + ' Zeilenblock ab ' + (blockStart + 2) + ' löschen fehlgeschlagen: ' + String(e).slice(0, 120));
            for (var row = blockEnd + 2; row >= blockStart + 2; row--) {
              try { sh.deleteRows(row, 1); res.deleted++; }
              catch (singleError) { console.error('logRetention: ' + name + ' Zeile ' + row + ' löschen fehlgeschlagen: ' + String(singleError).slice(0, 120)); }
            }
          }
        }
        indexes.forEach(function (i) {
          if (blockStart >= 0 && i === blockStart - 1) { blockStart = i; return; }
          deleteBlock();
          blockStart = blockEnd = i;
        });
        deleteBlock();
      }
    } finally { if (lock) lock.releaseLock(); }
  });
  var msg = (dryRun ? 'Probelauf' : 'Log-Retention') + ' ' + today + ': ' + specs.map(function (s) {
    var t = out.tabs[s[0]];
    return s[0] + ' ' + (t.scanned || 0) + ' Zeilen, ' + (t.due || 0) + ' abgelaufen, ' + (t.deleted || 0) + ' gelöscht' + (t.error ? ' (' + t.error + ')' : '');
  }).join('; ');
  console.log('logRetention: ' + msg);
  if (!dryRun) Api_log_('INFO', 'log_retention', msg, out.tabs);
  return out;
}

/** Time-trigger handler (daily). Never throws into the trigger log without a trace. */
function logRetentionTick() {
  try { ApiRetention_logRun_(false); } catch (e) { console.error('logRetentionTick: ' + String(e && e.stack ? e.stack : e)); Api_log_('ERROR', 'log_retention', String(e).slice(0, 200), {}); }
  Api_flushErrorLog_();
}

/** Installs the daily trigger (04:00-05:00 script time) once; idempotent. */
function logRetentionInstallTrigger() {
  logRetentionRemoveTrigger();
  ScriptApp.newTrigger(API_LOG_RETENTION_TICK_FN).timeBased().everyDays(1).atHour(4).create();
  console.log('logRetentionInstallTrigger: ' + API_LOG_RETENTION_TICK_FN + ' täglich installiert');
}

function logRetentionRemoveTrigger() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === API_LOG_RETENTION_TICK_FN) { ScriptApp.deleteTrigger(t); n++; } });
  console.log('logRetentionRemoveTrigger: ' + n + ' entfernt');
}

/** Dry run on the live AppLog/OpsDedup tabs: logs how many rows are due, deletes nothing. */
function logRetentionDryRunLog() {
  console.log(JSON.stringify(ApiRetention_logRun_(true)));
}

/**
 * Self test with a throw-away folder (My Drive root, deleted at the end): 3 files + a control file outside it. Drive cannot back-date files, so "today" is
 * moved 20 days ahead: all 3 test files must be trashed, the control file must stay. Logs PASS or FAIL.
 */
function screensRetentionTestFolderLog() {
  var tz = Session.getScriptTimeZone();
  var folder = DriveApp.createFolder('screens-retention-test-' + Date.now());
  var control = DriveApp.createFile('retention-control.txt', 'bleibt');
  var ids = ['a', 'b', 'c'].map(function (n) { return folder.createFile('retention-test-' + n + '.txt', n).getId(); });
  try {
    var later = Utilities.formatDate(new Date(Date.now() + 20 * 86400000), tz, 'yyyy-MM-dd');
    var early = Utilities.formatDate(new Date(Date.now() + 5 * 86400000), tz, 'yyyy-MM-dd');
    var young = ApiRetention_apply_(folder, [], early, false); // 5 days: nothing due
    var res = ApiRetention_apply_(folder, [{ fileId: ids[2], confirmedIso: later }], later, false); // c confirmed "today+20": not due yet; a, b due
    var trashed = ids.map(function (id) { return DriveApp.getFileById(id).isTrashed(); });
    var ok = young.due === 0 && res.trashed === 2 && trashed[0] && trashed[1] && !trashed[2] && !control.isTrashed();
    console.log('screensRetentionTestFolderLog: ' + (ok ? 'PASS' : 'FAIL') + ' ' + JSON.stringify({ young: young, res: res, trashed: trashed, controlTrashed: control.isTrashed() }));
  } finally {
    folder.setTrashed(true);
    control.setTrashed(true);
  }
}
