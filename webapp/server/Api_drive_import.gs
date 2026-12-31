// @ts-check
'use strict';
/**
 * Drive-CSV import adapter (Health Sync -> BodyMetrics via Api_batchWriteImpl_).
 * Updates in small chunks with a safe execution budget so runs do not hit the
 * Google Apps Script execution timeout.
 */
var API_DRIVE_IMPORT_PROP = 'HEALTHSYNC_DRIVE_FOLDER_ID';
var API_DRIVE_IMPORT_FN = 'ApiDriveImport_run_';
var API_DRIVE_IMPORT_LOOKBACK_DAYS = 2;
var API_DRIVE_IMPORT_OPS_PER_BATCH = 2;
var API_DRIVE_IMPORT_BUDGET_MS = 180000; // 3 min safety budget well below 6 min Apps Script limit
var API_DRIVE_IMPORT_RUN_FLAG = 'HEALTHSYNC_RUN_LEASE';
var API_DRIVE_IMPORT_RUN_LEASE_MS = 360000;
var API_DRIVE_IMPORT_LOCK_WAIT_MS = typeof API_BACKGROUND_LOCK_WAIT_MS === 'number' ? API_BACKGROUND_LOCK_WAIT_MS : 8000;

function ApiDriveImport_folderId_() {
  var id = String(PropertiesService.getScriptProperties().getProperty(API_DRIVE_IMPORT_PROP) || '').trim();
  if (!id) throw new Error('Script-Property ' + API_DRIVE_IMPORT_PROP + ' ist nicht gesetzt: Drive-Ordner-ID der Health-Sync-CSVs eintragen.');
  return id;
}

function ApiDriveImport_collectFiles_(rootId, daysBack, nowMs) {
  var root = DriveApp.getFolderById(rootId);
  var since = nowMs - daysBack * 86400000;
  var files = [];
  var folders = 0;

  function scanFolder(folder, folderName, allowRootFallback) {
    if (!allowRootFallback && !DriveImportCore.categoryOfFolder(folderName)) return;
    var fit = folder.getFiles();
    while (fit.hasNext()) {
      var f = fit.next();
      var name = f.getName();
      if (!/\.csv$/i.test(name)) continue;
      if (f.getLastUpdated().getTime() < since) continue;
      files.push({
        folder: folderName,
        fileId: f.getId(),
        fileName: name,
        text: f.getBlob().getDataAsString('UTF-8')
      });
    }
  }

  scanFolder(root, root.getName(), true);
  var sit = root.getFolders();
  while (sit.hasNext()) {
    var sub = sit.next();
    folders++;
    scanFolder(sub, sub.getName(), false);
  }
  return { files: files, folders: folders };
}

function ApiDriveImport_writeOpsChunked_(ops, logName, startMs, budgetMs) {
  var results = [];
  var batchSize = (typeof API_DRIVE_IMPORT_OPS_PER_BATCH !== 'undefined' && API_DRIVE_IMPORT_OPS_PER_BATCH > 0) ? API_DRIVE_IMPORT_OPS_PER_BATCH : 2;
  var tStart = typeof startMs === 'number' ? startMs : Date.now();
  var maxMs = typeof budgetMs === 'number' && budgetMs > 0 ? budgetMs : API_DRIVE_IMPORT_BUDGET_MS;

  for (var i = 0; i < ops.length; i += batchSize) {
    if (i > 0 && (Date.now() - tStart) >= maxMs) {
      ops.slice(i).forEach(function (o) { results.push({ opId: o.opId, status: 'deferred' }); });
      Api_log_('WARN', logName, 'chunk budget reached, remaining ops deferred', { completedOps: results.filter(function (r) { return r.status !== 'deferred'; }).length, totalOps: ops.length });
      break;
    }
    var chunk = ops.slice(i, i + batchSize);
    try {
      var env = Api_batchWriteImpl_(chunk, undefined, API_DRIVE_IMPORT_LOCK_WAIT_MS);
      var rs = (env && env.data && env.data.results) || [];
      var failedDetails = [];
      rs.forEach(function (r) {
        var st = String(r.status || (r.err ? 'error' : '?'));
        var errMsg = r.err ? (typeof r.err === 'string' ? r.err : JSON.stringify(r.err)) : '';
        var result = { opId: String(r.opId || ''), status: st, err: errMsg || undefined };
        results.push(result);
        if (errMsg || st === 'failed' || st === 'error' || st === 'rejected') {
          failedDetails.push({ opId: String(r.opId || ''), status: st, err: errMsg.slice(0, 200) });
        }
      });
      if (failedDetails.length) Api_log_('WARN', logName, 'chunk had failed ops', { from: i, failed: failedDetails.slice(0, 5) });
      if (env && env.err) {
        Api_log_('WARN', logName, 'batchWrite error ' + env.err.code, { chunk: chunk.length, from: i, msg: String(env.err.msg || '').slice(0, 200) });
        chunk.forEach(function (o) {
          if (!rs.some(function (r) { return String(r.opId || '') === o.opId; })) {
            results.push({ opId: o.opId, status: 'error', err: String(env.err.code || 'INTERNAL') });
          }
        });
      }
    } catch (e) {
      Api_log_('WARN', logName, 'chunk failed: ' + String(e).slice(0, 200), { from: i });
      chunk.forEach(function (o) { results.push({ opId: o.opId, status: 'error', err: String(e).slice(0, 120) }); });
    }
  }
  return results;
}

function ApiDriveImport_run_(daysBack) {
  var back = Number(daysBack) > 0 ? Number(daysBack) : API_DRIVE_IMPORT_LOOKBACK_DAYS;
  var out = ApiDriveImport_runExclusive_({ daysBack: back, runId: 'drive-' + Date.now() });
  if (out.deferred) {
    var enq = ApiJobs_enqueue_('health_sync', { daysBack: back, nightly: true }, 'healthsync-nightly-' + ApiJobs_todayIso_(), false, undefined, API_DRIVE_IMPORT_LOCK_WAIT_MS);
    out.jobId = enq.jobId || '';
  }
  return out;
}

/** D194/H6: hard ranges per day key (one table: ShotCore.RANGE) + DriveImportCore.prepareDays; dropped values are logged, never silent. */
function ApiDriveImport_prepare_(days, todayIso, fn) {
  var ranges = {};
  ScreensCore.DAY_KEYS.forEach(function (k) { var rk = ScreensCore.DAY_RANGE_KEY[k]; if (rk && ShotCore.RANGE[rk]) ranges[k] = ShotCore.RANGE[rk]; });
  var prep = DriveImportCore.prepareDays(days, todayIso, ranges);
  if (prep.dropped.length) Api_log_('INFO', fn, prep.dropped.length + ' Werte nicht importiert (unvollständiger Tag oder außerhalb des App-Bereichs)', { dropped: prep.dropped.slice(0, 20) });
  return prep;
}

/**
 * D197: writes the week ops; a week rejected with a soft hint ("Bitte prüfen") is re-sent day by day, so clean days land and only the
 * hinted days are held back (logged; release 2026.12.x parks them in DataQuality for Körper). Returns the final result per op.
 */
function ApiDriveImport_writeWithSplit_(ops, logName, startMs, budgetMs, parkHeld) {
  var results = ApiDriveImport_writeOpsChunked_(ops, logName, startMs, budgetMs);
  var soft = {};
  results.forEach(function (r) { if (DriveImportCore.isConfirmable(r)) soft[r.opId] = true; });
  var dayOps = [];
  ops.forEach(function (o) { if (soft[o.opId]) dayOps = dayOps.concat(DriveImportCore.splitWeekOp(o)); });
  if (!dayOps.length) return results;
  var dayResults = ApiDriveImport_writeOpsChunked_(dayOps, logName, startMs, budgetMs);
  var held = [];
  var heldByOp = {};
  dayResults.forEach(function (r, i) {
    if (!DriveImportCore.isConfirmable(r)) return;
    var e = r.err; try { e = typeof e === 'string' ? JSON.parse(e) : e; } catch (x) { e = {}; }
    var day = Object.keys(dayOps[i].payload.days)[0];
    var item = { day: day, values: dayOps[i].payload.days[day], hint: String((e && e.msg) || '').slice(0, 200) };
    held.push(item);
    heldByOp[r.opId] = item;
  });
  var parked = { rows: [], skipped: 0 };
  if (held.length && typeof parkHeld === 'function') parked = parkHeld(held) || parked;
  dayResults.forEach(function (r) { if (heldByOp[r.opId]) r.held = true; });
  if (held.length) Api_log_('INFO', logName, held.length + ' Tage zurückgehalten (Bitte prüfen) und in DataQuality geparkt', { held: held.slice(0, 20), parked: parked.rows.length, skipped: parked.skipped });
  return results.filter(function (r) { return !soft[r.opId]; }).concat(dayResults);
}

function ApiDriveImport_flagRows_(ss) {
  return typeof ApiHealthSync_rows_ === 'function' ? ApiHealthSync_rows_(ss) : [];
}

function ApiDriveImport_parkHeld_(held, existingRows, nowIso) {
  var plan = HealthSyncCore.planAppends(held, existingRows, nowIso);
  var ss = Api_ss_();
  ApiJobs_appendRows_(ss, 'DataQuality', plan.rows);
  return plan;
}

function ApiDriveImport_withoutDecided_(days, flagRows, logName) {
  var filtered = HealthSyncCore.filterDays(days, flagRows);
  if (filtered.skipped.length) Api_log_('INFO', logName, filtered.skipped.length + ' Tage mit bereits entschiedenem Werte-Hash übersprungen', { skipped: filtered.skipped.slice(0, 20) });
  return filtered;
}

function ApiDriveImport_runImpl_(daysBack) {
  var t0 = Date.now();
  try {
    var back = Number(daysBack) > 0 ? Number(daysBack) : API_DRIVE_IMPORT_LOOKBACK_DAYS;
    var scanned = ApiDriveImport_collectFiles_(ApiDriveImport_folderId_(), back, t0);
    var todayIso = ApiJobs_todayIso_();
    var col = DriveImportCore.collect(scanned.files);
    var prep = ApiDriveImport_prepare_(col.days, todayIso, 'driveImport');
    var flagRows = ApiDriveImport_flagRows_(Api_ss_());
    var filtered = ApiDriveImport_withoutDecided_(prep.days, flagRows, 'driveImport');
    var ops = DriveImportCore.buildOps(filtered.days, col.fileIdsByIso, Rules.weekOf, todayIso);
    var results = ApiDriveImport_writeWithSplit_(ops, 'driveImport', t0, API_DRIVE_IMPORT_BUDGET_MS, function (held) {
      return ApiDriveImport_parkHeld_(held, flagRows, new Date().toISOString());
    });
    var summary = {
      files: scanned.files.length,
      folders: scanned.folders,
      ops: ops.length,
      processed: Object.keys(filtered.days).length,
      results: results,
      held: results.filter(function (r) { return r.held === true; }).length,
      skippedDecided: filtered.skipped.length,
      skippedFolders: col.skippedFolders
    };
    Api_log_('INFO', 'driveImport', 'run done: ' + scanned.files.length + ' CSVs, ' + ops.length + ' ops (' + results.map(function (r) { return r.status; }).join(',') + ')', {
      ms: Date.now() - t0,
      skippedFolders: col.skippedFolders,
      errors: results.filter(function (r) { return !!r.err; }).slice(0, 5)
    });
    return summary;
  } catch (e) {
    console.error('ApiDriveImport_run_: ' + String(e && e.stack ? e.stack : e));
    Api_log_('ERROR', 'driveImport', String(e).slice(0, 300), {});
    Api_flushErrorLog_();
    return { files: 0, folders: 0, ops: 0, processed: 0, results: [], held: 0, skippedDecided: 0, skippedFolders: [], error: String(e).slice(0, 200) };
  }
}

function ApiDriveImport_runExclusive_(request) {
  // Node host: a job has no Google Drive (the Drive token stays in the browser; only /api/db/drive-import mounts the folder tree).
  // Without this guard the emulated DriveApp served an empty folder and the run reported success with 0 files.
  if (typeof TcHost_driveMounted === 'function' && !TcHost_driveMounted()) {
    return { error: 'DRIVE_NOT_MOUNTED: Health Sync braucht Google-Drive-Zugriff – bitte über „Jetzt synchronisieren“ in Körper starten.', permanent: true };
  }
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  var owner = String(request.runId || 'health-sync-' + Date.now());
  if (!lock.tryLock(API_DRIVE_IMPORT_LOCK_WAIT_MS)) return { deferred: true };
  var active = null;
  try { active = JSON.parse(String(props.getProperty(API_DRIVE_IMPORT_RUN_FLAG) || '')); } catch { active = null; }
  if (active && Number(active.startedAt) > 0 && Date.now() - Number(active.startedAt) < API_DRIVE_IMPORT_RUN_LEASE_MS) {
    lock.releaseLock();
    return { deferred: true, owner: String(active.owner || '') };
  }
  props.setProperty(API_DRIVE_IMPORT_RUN_FLAG, JSON.stringify({ owner: owner, startedAt: Date.now() }));
  lock.releaseLock();
  try {
    return Array.isArray(request.days) ? ApiDriveImport_runDaysImpl_(request.days) : ApiDriveImport_runImpl_(request.daysBack);
  } finally {
    if (lock.tryLock(API_DRIVE_IMPORT_LOCK_WAIT_MS)) {
      try {
        var current = null;
        try { current = JSON.parse(String(props.getProperty(API_DRIVE_IMPORT_RUN_FLAG) || '')); } catch { current = null; }
        if (current && String(current.owner || '') === owner) props.deleteProperty(API_DRIVE_IMPORT_RUN_FLAG);
      } finally { lock.releaseLock(); }
    }
    Api_flushErrorLog_(); // error-only sheet log: ERROR entries of a successful run too (afterFinish, usage writes); runs after the lock is released, never throws
  }
}

function ApiDriveImport_runDaysImpl_(isos) {
  var t0 = Date.now();
  var todayIso = ApiJobs_todayIso_();
  var oldestMs = Date.parse(isos[0] + 'T00:00:00Z');
  var daysBack = Math.max(API_DRIVE_IMPORT_LOOKBACK_DAYS, Math.ceil((t0 - oldestMs) / 86400000) + 2);
  var scanned = ApiDriveImport_collectFiles_(ApiDriveImport_folderId_(), daysBack, t0);
  var col = DriveImportCore.collect(scanned.files);
  var sel = {};
  isos.forEach(function (iso) { sel[iso] = true; });
  var daysSel = {};
  var idsSel = {};
  var found = 0;
  Object.keys(col.days).forEach(function (iso) {
    if (!sel[iso]) return;
    daysSel[iso] = col.days[iso];
    idsSel[iso] = col.fileIdsByIso[iso] || [];
    found++;
  });
  var prepSel = ApiDriveImport_prepare_(daysSel, todayIso, 'healthSyncDays');
  var flagRows = ApiDriveImport_flagRows_(Api_ss_());
  var filtered = ApiDriveImport_withoutDecided_(prepSel.days, flagRows, 'healthSyncDays');
  var ops = DriveImportCore.buildOps(filtered.days, idsSel, Rules.weekOf, todayIso, isos);
  var results = ApiDriveImport_writeWithSplit_(ops, 'healthSyncDays', t0, API_DRIVE_IMPORT_BUDGET_MS, function (held) {
    return ApiDriveImport_parkHeld_(held, flagRows, new Date().toISOString());
  });
  Api_log_('INFO', 'healthSyncDays', 'manual sync: ' + isos.length + ' Tage angefragt, ' + found + ' mit Daten, ' + ops.length + ' ops (' + results.map(function (r) { return r.status; }).join(',') + ')', {
    ms: Date.now() - t0,
    skippedFolders: col.skippedFolders,
    errors: results.filter(function (r) { return !!r.err; }).slice(0, 5)
  });
  return {
    requested: isos.length,
    found: found,
    files: scanned.files.length,
    folders: scanned.folders,
    ops: ops.length,
    processed: Object.keys(filtered.days).length,
    results: results,
    held: results.filter(function (r) { return r.held === true; }).length,
    skippedDecided: filtered.skipped.length,
    skippedFolders: col.skippedFolders
  };
}

/* P1-8: api_healthSyncDays REMOVED — the endpoint was reachable only from the deprecated Android app; the web client
   syncs via api_enqueueJob('health_sync', ...), the Drive trigger imports daily on its own. */

function ApiDriveImport_backfill() {
  var s = ApiDriveImport_run_(7);
  console.log('ApiDriveImport_backfill (7d): ' + JSON.stringify({ files: s.files, ops: s.ops, error: s.error || '' }));
}

function ApiDriveImport_backfill40() {
  var s = ApiDriveImport_run_(21);
  console.log('ApiDriveImport_backfill40 (21d): ' + JSON.stringify({ files: s.files, ops: s.ops, results: (s.results || []).length, error: s.error || '' }));
}

function ApiDriveImport_installTrigger() {
  ApiDriveImport_removeTrigger_();
  ScriptApp.newTrigger(API_DRIVE_IMPORT_FN).timeBased().everyDays(1).atHour(5).nearMinute(45).create();
  console.log('ApiDriveImport_installTrigger: ' + API_DRIVE_IMPORT_FN + ' daily at 05:45 installed');
}

function ApiDriveImport_removeTrigger_() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === API_DRIVE_IMPORT_FN) { ScriptApp.deleteTrigger(t); n++; }
  });
  console.log('ApiDriveImport_removeTrigger_: removed ' + n);
}
