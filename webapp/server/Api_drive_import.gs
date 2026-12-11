// @ts-check
'use strict';
/**
 * D177 Drive-CSV import adapter. The third-party "Health Sync" app keeps writing its Health Connect exports as CSVs into one
 * Drive folder (per-category subfolders); a daily time trigger calls ApiDriveImport_run_, which scans that folder, parses the
 * CSVs with the pure DriveImportCore (DriveImportCore.gs, Node-tested) and feeds the resulting body_week ops through the normal
 * Api_batchWriteImpl_ path — so D121 per-day merge, ShotCore.RANGE validation, plausibility, the script lock and OpsDedup replay
 * all apply unchanged. Source of the rows is the new enum value `healthsync` (TAB-16 Source), Source_File_ID = `drive:<id>...`.
 * The Drive folder id is a script property (like D172(3)): HEALTHSYNC_DRIVE_FOLDER_ID — fail closed with an instruction when unset.
 * Setup (user check, see docs/webapp/handoff/drive-import-user-check.md): set the property, run ApiDriveImport_installTrigger_ once,
 * run ApiDriveImport_run_(40) once for the historical backfill.
 */
var API_DRIVE_IMPORT_PROP = 'HEALTHSYNC_DRIVE_FOLDER_ID';
var API_DRIVE_IMPORT_FN = 'ApiDriveImport_run_';
var API_DRIVE_IMPORT_LOOKBACK_DAYS = 2; // daily run: only files modified in the last 2 days (Health Sync writes daily)

/** @returns {string} the Drive folder id of the Health Sync exports @throws when the script property is unset */
function ApiDriveImport_folderId_() {
  var id = String(PropertiesService.getScriptProperties().getProperty(API_DRIVE_IMPORT_PROP) || '').trim();
  if (!id) throw new Error('Script-Property ' + API_DRIVE_IMPORT_PROP + ' ist nicht gesetzt: Drive-Ordner-ID der Health-Sync-CSVs eintragen.');
  return id;
}

/**
 * Scans the folder: every subfolder is mapped to a category by name (DriveImportCore.categoryOfFolder; Puls/Sauerstoff/
 * Verbrannte Energie have no Days_Json field and are skipped), every CSV modified within the lookback is read.
 * @param {string} rootId @param {number} daysBack @param {number} nowMs @returns {{files:Array<{folder:string,fileId:string,fileName:string,text:string}>, folders:number}}
 */
function ApiDriveImport_collectFiles_(rootId, daysBack, nowMs) {
  var root = DriveApp.getFolderById(rootId);
  var since = nowMs - daysBack * 86400000;
  /** @type {Array<{folder:string,fileId:string,fileName:string,text:string}>} */ var files = [];
  var folders = 0;
  var it = root.getFolders();
  while (it.hasNext()) {
    var sub = it.next();
    folders++;
    var fit = sub.getFiles();
    while (fit.hasNext()) {
      var f = fit.next();
      var name = f.getName();
      if (!/\.csv$/i.test(name)) continue; // .fit exports are binary and redundant next to the CSV
      if (f.getLastUpdated().getTime() < since) continue;
      files.push({ folder: sub.getName(), fileId: f.getId(), fileName: name, text: f.getBlob().getDataAsString() });
    }
  }
  return { files: files, folders: folders };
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
    var results = [];
    if (ops.length) {
      var env = Api_batchWriteImpl_(ops); // no clientVersion: server-side, never CLIENT_STALE
      var rs = (env && env.data && env.data.results) || [];
      results = rs.map(function (r) { return { opId: String(r.opId || ''), status: String(r.status || (r.err ? 'error' : '?')) }; });
      if (env && env.err) Api_log_('WARN', 'driveImport', 'batchWrite error ' + env.err.code, { ops: ops.length });
    }
    var summary = { files: scanned.files.length, folders: scanned.folders, ops: ops.length, results: results, skippedFolders: col.skippedFolders };
    Api_log_('INFO', 'driveImport', 'run done: ' + scanned.files.length + ' CSVs, ' + ops.length + ' ops (' + results.map(function (r) { return r.status; }).join(',') + ')', { ms: Date.now() - t0, skippedFolders: col.skippedFolders });
    return summary;
  } catch (e) {
    console.error('ApiDriveImport_run_: ' + String(e && e.stack ? e.stack : e));
    Api_log_('ERROR', 'driveImport', String(e).slice(0, 300), {});
    return { files: 0, folders: 0, ops: 0, results: [], skippedFolders: [], error: String(e).slice(0, 200) };
  }
}

// ---------- editor entries (the user runs them; the editor shows no return values, read the execution log) ----------

/** Historical backfill, runnable from the editor dropdown (functions WITH parameters are not listed there): imports the last 40 days once. */
function ApiDriveImport_backfill_() {
  var s = ApiDriveImport_run_(40);
  console.log('ApiDriveImport_backfill_: ' + JSON.stringify({ files: s.files, ops: s.ops, error: s.error || '' }));
}

/** Installs the daily trigger once (idempotent: removes an existing ApiDriveImport_run_ trigger first). 06:00 local, after the Health Sync morning export. */
function ApiDriveImport_installTrigger_() {
  ApiDriveImport_removeTrigger_();
  ScriptApp.newTrigger(API_DRIVE_IMPORT_FN).timeBased().everyDays(1).atHour(6).create();
  console.log('ApiDriveImport_installTrigger_: ' + API_DRIVE_IMPORT_FN + ' daily at 06:00 installed');
}

function ApiDriveImport_removeTrigger_() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === API_DRIVE_IMPORT_FN) { ScriptApp.deleteTrigger(t); n++; } });
  console.log('ApiDriveImport_removeTrigger_: removed ' + n);
}
