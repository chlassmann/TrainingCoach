// Regression (31.12.2026): the Körper-tab "Jetzt synchronisieren" button queued a health_sync job. Under Node no Google
// Drive is mounted for a job (only the /api/db/drive-import route mounts the folder tree with the user's Drive token), and the
// emulated DriveApp.getFolderById then returned its empty in-memory root: the job finished "done" with 0 files.
// A health-sync run without a mounted Drive must fail loudly and permanently; with a mounted tree it must import.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleDist } from '../webapp/build.mjs';
import { createGasRuntimeFromSnapshot } from '../gas_runtime.mjs';
import { buildDefaultSeedTabs } from '../firestore_store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schemaTabs = JSON.parse(fs.readFileSync(path.join(ROOT, 'webapp', 'schema', 'tabs.json'), 'utf8')).tabs;
const dist = assembleDist();

function runtime() {
  const tabs = buildDefaultSeedTabs(schemaTabs).map((t, i) => ({ sheetId: i + 1, title: t.title, rowCount: 1000, colCount: 60, values: t.values }));
  const rt = createGasRuntimeFromSnapshot(dist.files, { meta: { spreadsheetId: 'firestore:u1', title: 'T', timeZone: 'Europe/Berlin' }, tabs, system: {} }, 'me@example.com');
  rt.setScriptProperty('HEALTHSYNC_DRIVE_FOLDER_ID', 'hsRootFolder1');
  return rt;
}

/** @param {string} iso */
const dotted = (iso) => iso.replace(/-/g, '.');

test('health_sync job without a mounted Drive fails permanently with DRIVE_NOT_MOUNTED (no silent "done", no retry burn)', () => {
  const rt = runtime();
  const g = rt.context;
  const today = g.ApiJobs_todayIso_();
  const enq = g.api_enqueueJob('health_sync', { days: [today] }, 'OP_hs_nomount_1');
  assert.ok(enq.ok, JSON.stringify(enq.err));
  const realRun = g.ApiDriveImport_runExclusive_;
  let runs = 0;
  g.ApiDriveImport_runExclusive_ = (/** @type {any} */ req) => { runs++; return realRun(req); };
  g.ApiJobs_drain_(5);
  const job = g.ApiJobs_readJobs_(rt.spreadsheet).find((/** @type {any} */ j) => j.Type === 'health_sync');
  assert.equal(job.Status, 'failed', 'status ' + job.Status + ' / ' + job.Error);
  assert.match(String(job.Error), /DRIVE_NOT_MOUNTED/);
  assert.equal(runs, 1, 'a missing Drive mount is not transient: one run, no retries');
  assert.equal(Number(job.Attempts), Number(job.Max_Attempts), 'permanent failure uses up the attempts (agents_core)');
});

test('with the folder tree mounted, a day-list run imports the CSVs of that day', () => {
  const rt = runtime();
  const g = rt.context;
  const today = g.ApiJobs_todayIso_();
  const now = new Date().toISOString();
  rt.mountDriveTree({
    id: 'hsRootFolder1', name: 'Health Sync', files: [],
    folders: [{
      id: 'hsSteps1', name: 'Health Sync Schritte', folders: [],
      files: [{ id: 'f1', name: 'Schritte ' + dotted(today) + '.csv', mimeType: 'text/csv', modifiedTime: now, createdTime: now,
        text: 'Datum,Zeit,Schritte\n' + dotted(today) + ' 06:15:00,06:15:00,124\n' + dotted(today) + ' 06:16:00,06:16:00,118\n' }],
    }],
  });
  try {
    const out = g.ApiDriveImport_runExclusive_({ runId: 'drive-days-test', days: [today] });
    assert.ok(!out.error, String(out.error));
    assert.ok(Number(out.files) >= 1, JSON.stringify(out).slice(0, 300));
  } finally {
    rt.resetDriveMount();
  }
});
