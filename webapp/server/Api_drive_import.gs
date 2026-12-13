// @ts-check
'use strict';
/**
 * D177 Drive-CSV import adapter. The third-party "Health Sync" app keeps writing its Health Connect exports as CSVs into one
 * Drive folder (per-category subfolders); a daily time trigger calls ApiDriveImport_run_, which scans that folder, parses the
 * CSVs with the pure DriveImportCore (DriveImportCore.gs, Node-tested) and feeds the resulting body_week ops through the normal
 * Api_batchWriteImpl_ path — so D121 per-day merge, ShotCore.RANGE validation, plausibility, the script lock and OpsDedup replay
 * all apply unchanged. Source of the rows is the new enum value `healthsync` (TAB-16 Source), Source_File_ID = `drive:<id>...`.
 * The Drive folder id is a script property (like D172(3)): HEALTHSYNC_DRIVE_FOLDER_ID — fail closed with an instruction when unset.
 * Setup (user check, see docs/webapp/handoff/drive-import-user-check.md): set the property, run ApiDriveImport_installTrigger once,
 * run ApiDriveImport_run_(40) once for the historical backfill.
 */
var API_DRIVE_IMPORT_PROP = 'HEALTHSYNC_DRIVE_FOLDER_ID';
var API_DRIVE_IMPORT_FN = 'ApiDriveImport_run_';
var API_DRIVE_IMPORT_LOOKBACK_DAYS = 2; // daily run: only files modified in the last 2 days (Health Sync writes daily)
var API_DRIVE_IMPORT_OPS_PER_BATCH = 5; // D178: ops are written in chunks of whole weeks, so a timeout mid-run leaves the rest re-runnable (opIds dedup) instead of losing everything

/** @returns {string} the Drive folder id of the Health Sync exports @throws when the script property is unset */
function ApiDriveImport_folderId_() {
  var id = String(PropertiesService.getScriptProperties().getProperty(API_DRIVE_IMPORT_PROP) || '').trim();
  if (!id) throw new Error('Script-Property ' + API_DRIVE_IMPORT_PROP + ' ist nicht gesetzt: Drive-Ordner-ID der Health-Sync-CSVs eintragen.');
  return id;
}

/**
 * Scans the folder: every subfolder is mapped to a category by name (DriveImportCore.categoryOfFolder; Puls/Sauerstoff/
 * Verbrannte Energie have no Days_Json field and are skipped), every CSV modified within the lookback is read.
 * CSVs directly in the root folder are read too (folder = root name), so a flattened export is not silently lost.
 * @param {string} rootId @param {number} daysBack @param {number} nowMs @returns {{files:Array<{folder:string,fileId:string,fileName:string,text:string}>, folders:number}}
 */
function ApiDriveImport_collectFiles_(rootId, daysBack, nowMs) {
  var root = DriveApp.getFolderById(rootId);
  var since = nowMs - daysBack * 86400000;
  /** @type {Array<{folder:string,fileId:string,fileName:string,text:string}>} */ var files = [];
  var folders = 0;
  /** @param {any} folder @param {string} folderName */
  var scan = function (folder, folderName) {
    var fit = folder.getFiles();
    while (fit.hasNext()) {
      var f = fit.next();
      var name = f.getName();
      if (!/\.csv$/i.test(name)) continue; // .fit exports are binary and redundant next to the CSV
      if (f.getLastUpdated().getTime() < since) continue;
      files.push({ folder: folderName, fileId: f.getId(), fileName: name, text: f.getBlob().getDataAsString() });
    }
  };
  scan(root, root.getName());
  var it = root.getFolders();
  while (it.hasNext()) {
    var sub = it.next();
    folders++;
    scan(sub, sub.getName());
  }
  return { files: files, folders: folders };
}

/**
 * Writes the body_week ops in chunks of API_DRIVE_IMPORT_OPS_PER_BATCH whole weeks per Api_batchWriteImpl_ call, so one big
 * import (40-day backfill, 62-day manual sync) cannot hit the 6-minute Apps Script limit in a single unwritable batch: a timeout
 * mid-run simply leaves the remaining weeks for the next run (content-hash opIds dedup, nothing is written twice). A failing
 * chunk is logged and reported as status 'error', never aborts the other chunks.
 * @param {Array<{opId:string, type:string, payload:any}>} ops @param {string} logName @returns {Array<{opId:string, status:string}>}
 */
function ApiDriveImport_writeOpsChunked_(ops, logName) {
  /** @type {Array<{opId:string, status:string}>} */ var results = [];
  for (var i = 0; i < ops.length; i += API_DRIVE_IMPORT_OPS_PER_BATCH) {
    var chunk = ops.slice(i, i + API_DRIVE_IMPORT_OPS_PER_BATCH);
    try {
      var env = Api_batchWriteImpl_(chunk); // no clientVersion: server-side, never CLIENT_STALE
      var rs = (env && env.data && env.data.results) || [];
      rs.forEach(function (r) { results.push({ opId: String(r.opId || ''), status: String(r.status || (r.err ? 'error' : '?')) }); });
      if (env && env.err) {
        Api_log_('WARN', logName, 'batchWrite error ' + env.err.code, { chunk: chunk.length, from: i });
        chunk.forEach(function (o) { if (!rs.some(function (r) { return String(r.opId || '') === o.opId; })) results.push({ opId: o.opId, status: 'error' }); });
      }
    } catch (e) {
      Api_log_('WARN', logName, 'chunk failed: ' + String(e).slice(0, 200), { from: i });
      chunk.forEach(function (o) { results.push({ opId: o.opId, status: 'error' }); });
    }
  }
  return results;
}

/**
 * One import run. Trigger handler (daily) and manual backfill: call with no arg for the daily lookback, or e.g.
 * ApiDriveImport_run_(40) once to import the whole history. Never throws; the summary lands in AppLog.
 * @param {number=} daysBack lookback in days, default API_DRIVE_IMPORT_LOOKBACK_DAYS @returns {{files:number, folders:number, ops:number, results:Array<{opId:string, status:string}>, skippedFolders:string[]}}
 */
function ApiDriveImport_run_(daysBack) {
  var t0 = Date.now();
  try {
    var back = Number(daysBack) > 0 ? Number(daysBack) : API_DRIVE_IMPORT_LOOKBACK_DAYS;
    var scanned = ApiDriveImport_collectFiles_(ApiDriveImport_folderId_(), back, t0);
    var todayIso = ApiJobs_todayIso_();
    var col = DriveImportCore.collect(scanned.files);
    var ops = DriveImportCore.buildOps(col.days, col.fileIdsByIso, Rules.weekOf, todayIso);
    var results = ApiDriveImport_writeOpsChunked_(ops, 'driveImport');
    var summary = { files: scanned.files.length, folders: scanned.folders, ops: ops.length, results: results, skippedFolders: col.skippedFolders };
    Api_log_('INFO', 'driveImport', 'run done: ' + scanned.files.length + ' CSVs, ' + ops.length + ' ops (' + results.map(function (r) { return r.status; }).join(',') + ')', { ms: Date.now() - t0, skippedFolders: col.skippedFolders });
    return summary;
  } catch (e) {
    console.error('ApiDriveImport_run_: ' + String(e && e.stack ? e.stack : e));
    Api_log_('ERROR', 'driveImport', String(e).slice(0, 300), {});
    return { files: 0, folders: 0, ops: 0, results: [], skippedFolders: [], error: String(e).slice(0, 200) };
  }
}

/**
 * D178 manual sync from the web app (Heute/Tag view): imports ONLY the selected days, regardless of the daily lookback window —
 * the escape hatch when the 06:00 trigger run missed or failed on a day. Public client function (google.script.run).
 * @param {string|string[]} days ISO days (array or comma-separated), max 62, no future days beyond tomorrow
 * @returns {{data:{requested:number, found:number, files:number, ops:number, results:Array<{opId:string, status:string}>, skippedFolders:string[]}}|{err:object}}
 */
function api_healthSyncDays(days) {
  return guard(function () {
    /** @type {string[]} */ var isos = [];
    (Array.isArray(days) ? days : String(days || '').split(',')).forEach(function (d) {
      var s = String(d || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && isos.indexOf(s) < 0) isos.push(s);
    });
    if (!isos.length) return { err: { code: 'VALIDATION', msg: 'Keine gültigen Tage ausgewählt (JJJJ-MM-TT).' } };
    if (isos.length > 62) return { err: { code: 'VALIDATION', msg: 'Höchstens 62 Tage auf einmal synchronisieren.' } };
    var t0 = Date.now();
    var todayIso = ApiJobs_todayIso_();
    var tomorrowMs = Date.parse(todayIso + 'T00:00:00Z') + 86400000;
    isos.sort();
    if (Date.parse(isos[isos.length - 1] + 'T00:00:00Z') > tomorrowMs) return { err: { code: 'VALIDATION', msg: 'Es können keine zukünftigen Tage synchronisiert werden.' } };
    var oldestMs = Date.parse(isos[0] + 'T00:00:00Z');
    var daysBack = Math.max(API_DRIVE_IMPORT_LOOKBACK_DAYS, Math.ceil((t0 - oldestMs) / 86400000) + 2); // the lookback must cover the oldest selected day
    var scanned = ApiDriveImport_collectFiles_(ApiDriveImport_folderId_(), daysBack, t0);
    var col = DriveImportCore.collect(scanned.files);
    /** @type {Record<string, boolean>} */ var sel = {};
    isos.forEach(function (iso) { sel[iso] = true; });
    /** @type {Record<string, Record<string, number>>} */ var daysSel = {};
    /** @type {Record<string, string[]>} */ var idsSel = {};
    var found = 0;
    Object.keys(col.days).forEach(function (iso) {
      if (!sel[iso]) return;
      daysSel[iso] = col.days[iso];
      idsSel[iso] = col.fileIdsByIso[iso] || [];
      found++;
    });
    var ops = DriveImportCore.buildOps(daysSel, idsSel, Rules.weekOf, todayIso, isos);
    var results = ApiDriveImport_writeOpsChunked_(ops, 'healthSyncDays');
    Api_log_('INFO', 'healthSyncDays', 'manual sync: ' + isos.length + ' Tage angefragt, ' + found + ' mit Daten, ' + ops.length + ' ops (' + results.map(function (r) { return r.status; }).join(',') + ')', { ms: Date.now() - t0, skippedFolders: col.skippedFolders });
    return { data: { requested: isos.length, found: found, files: scanned.files.length, ops: ops.length, results: results, skippedFolders: col.skippedFolders } };
  }, 'healthSyncDays');
}

// ---------- editor entries (the user runs them; the editor shows no return values, read the execution log) ----------

/** Historical backfill, runnable from the editor dropdown: parameterless AND no trailing underscore (Apps Script lists only
 * such functions; `ApiDriveImport_run_(40)` is NOT selectable there). Imports the last 40 days once. Public on purpose (P22):
 * the deployment is owner-only, and the opIds dedup, so re-running is harmless. */
function ApiDriveImport_backfill() {
  var s = ApiDriveImport_run_(14); // quick default: the last 14 days in one safe run (D178 timeout fix)
  console.log('ApiDriveImport_backfill (14d): ' + JSON.stringify({ files: s.files, ops: s.ops, error: s.error || '' }));
}

/** Full-history backfill (last 40 days). Runs chunked (whole weeks per batch), so it survives the 6-minute limit; re-run continues
 * where a timeout stopped (opIds dedup). Editor entry: parameterless, no trailing underscore. */
function ApiDriveImport_backfill40() {
  var s = ApiDriveImport_run_(40);
  console.log('ApiDriveImport_backfill40: ' + JSON.stringify({ files: s.files, ops: s.ops, results: (s.results || []).length, error: s.error || '' }));
}

/** Installs the daily trigger once (idempotent: removes an existing ApiDriveImport_run_ trigger first). 06:00 local, after the
 * Health Sync morning export. Editor entry: parameterless, no trailing underscore, so it appears in the dropdown. */
function ApiDriveImport_installTrigger() {
  ApiDriveImport_removeTrigger_();
  ScriptApp.newTrigger(API_DRIVE_IMPORT_FN).timeBased().everyDays(1).atHour(6).create();
  console.log('ApiDriveImport_installTrigger: ' + API_DRIVE_IMPORT_FN + ' daily at 06:00 installed');
}

function ApiDriveImport_removeTrigger_() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === API_DRIVE_IMPORT_FN) { ScriptApp.deleteTrigger(t); n++; } });
  console.log('ApiDriveImport_removeTrigger_: removed ' + n);
}
