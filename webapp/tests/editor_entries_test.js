// @ts-check
'use strict';
/**
 * P22 guard: in Apps Script the editor dropdown lists ONLY parameterless functions WITHOUT a trailing underscore
 * (and google.script.run can only call non-underscore functions). A parameterless `function foo_()` is therefore never
 * runnable from the editor — exactly the bug fixed for ApiDriveImport_backfill_/installTrigger_ and jobsInstallTrigger_/
 * jobsStatusLog_/jobsDailyPlanLog_/jobsRemoveTrigger_ (D178 follow-up).
 *
 * This test scans every shipped server module: a parameterless underscore function is only allowed when it is an
 * internal helper, a time-trigger handler (triggers CAN call private functions) or a custom-menu callback — each entry
 * in ALLOW carries the reason. A NEW parameterless `foo_()` fails the test and forces a conscious decision.
 * Known editor entries must stay parameterless and underscore-free. Usage: node tests/editor_entries_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SCAN = ['server', 'schema/migrateLive.js'];

/** Parameterless underscore functions that may stay private, with the reason. */
/** @type {Record<string,string>} */ const ALLOW = {
  // custom-menu callbacks (menu items invoke them like triggers) + internal menu helpers
  'menuClearCache_': 'menu callback (custom menu)', 'Menu_ui_': 'internal menu helper', 'menuStart_': 'menu callback (custom menu)',
  'menuDashboard_': 'menu callback (custom menu)', 'menuSetTarget_': 'menu callback (custom menu)', 'menuCheckRow_': 'menu callback (custom menu)',
  'Api_flushErrorLog_': 'internal: writes the buffered ERROR log entries to AppLog at the end of an execution (error-only sheet log, 24.12.2026)',
  'menuSchemaCheck_': 'menu callback (custom menu; WP7/M8 schema check)',
  'menuSeedConfigDefaults_': 'menu callback (custom menu; P3-2 seeds missing Config default rows)',
  'menuCleanConfigRows_': 'menu callback (custom menu; P3-3 deletes Config rows with an empty Key)',
  'menuDropRemovedTabs_': 'menu callback (custom menu; P4 deletes the retired tabs Profile/Anchors/WeekOverride/PlanHorizon/LLM-Modelle after backup)',
  'menuSeedPrompts_': 'menu callback (custom menu; P4-3 seeds/updates the Prompts tab from the inline prompt constants)',
  'menuMaintenance_': 'menu callback (custom menu; P4-10 deletes Jobs husks, backfills Config Updated_At/Rev, resolves the historical ChangeLog DQ backlog)',
  'menuCatalogSync_': 'menu callback (custom menu; P5 syncs ModelCatalog and runs the price-drift check)',
  'menuMigrateBodyDays_': 'menu callback (custom menu; public wrapper menuMigrateBodyDays is the editor/menu entry)',
  // internal helpers
  'Api_ss_': 'internal', 'Api_dataVersion_': 'internal', 'Api_bumpVersion_': 'internal',
  'ApiLearning_keyVersion_': 'internal (P2-1: data-version key for the learning context key cache)',
  'ApiLearning_keyCacheGet_': 'internal (P2-1: cached learning context key lookup)',
  'ApiDriveImport_folderId_': 'internal', 'ApiDriveImport_removeTrigger_': 'internal (called by ApiDriveImport_installTrigger)',
  'ApiJobs_processNext_': 'internal (worker tick body)', 'ApiJobs_todayIso_': 'internal',
  'ApiJobs_loadEvidencePack_': 'internal (D184: REPORT_DATA read for the proposal retry path; called by the env, never from the editor)',
  'ApiNl_llmSchema_': 'internal',
  'ApiResearch_uaHeaders_': 'internal (WP5: User-Agent-Header-Builder, nur von ApiResearch_fetchText_/fetchAll_ aufgerufen)',
  'ApiRetention_findFolder_': 'internal', 'ApiRetention_confirmations_': 'internal',
  'ApiShot_folder_': 'internal', 'ApiShot_env_': 'internal', 'repairReadinessPlan_': 'internal (called by the public dry-run/apply wrappers)',
  // time-trigger handlers: triggers may call private (underscore) functions; the underscore keeps them off google.script.run
  'jobsTick_': 'time-trigger handler (API_JOBS_TICK_FN)',
  'weekPlanTick_': 'time-trigger handler (API_JOBS_WEEKPLAN_FN, P8 Friday week planning)',
};

/** Editor entries users run from the dropdown: must be parameterless and must NOT end with an underscore. */
const EDITOR_ENTRIES = [
  'ApiDriveImport_backfill', 'ApiDriveImport_backfill40', 'ApiDriveImport_installTrigger', // Drive-CSV import (D177/D178)
  'jobsInstallTrigger', 'jobsRemoveTrigger', 'jobsStatusLog', 'jobsDailyPlanLog', // jobs (MIG-41)
  'weekPlanInstallTrigger', 'weekPlanRemoveTrigger', 'weekPlanRunNow', // P8 Friday week planning
  'planLog', 'screensLog', 'shotSetupLog', 'repairReadinessDryRun', 'repairReadinessApply',
  'installMenuTrigger', 'logRetentionInstallTrigger', 'logRetentionRemoveTrigger', 'logRetentionDryRunLog', 'screensRetentionTestFolderLog',
  'crosscheckVolume', 'catalogReviewLoad', 'migrateLiveDryRun', 'migrateLiveApply',
];

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** @returns {Array<{file:string, name:string}>} all parameterless `function X_()` declarations */
function paramlessUnderscore() {
  /** @type {Array<{file:string, name:string}>} */ const out = [];
  for (const rel of SCAN) {
    const dir = path.join(ROOT, rel);
    const files = fs.statSync(dir).isDirectory() ? fs.readdirSync(dir).filter((f) => f.endsWith('.gs')).map((f) => path.join(rel, f)) : [rel];
    for (const f of files) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      const re = /^function\s+([A-Za-z0-9_]+)\s*\(\s*\)/gm;
      let m; while ((m = re.exec(src))) { if (m[1].endsWith('_')) out.push({ file: f, name: m[1] }); }
    }
  }
  return out;
}

test('every parameterless underscore function is allow-listed (internal / trigger handler / menu callback) — no hidden editor entry', () => {
  const found = paramlessUnderscore();
  const unknown = found.filter((f) => !ALLOW[f.name]);
  assert.deepStrictEqual(unknown, [], 'parameterless functions ending with _ are NOT listed in the editor dropdown; add them to ALLOW with a reason or rename without underscore: ' + JSON.stringify(unknown));
  const missing = Object.keys(ALLOW).filter((n) => !found.some((f) => f.name === n));
  assert.deepStrictEqual(missing, [], 'allow-list entries that no longer exist — clean ALLOW: ' + JSON.stringify(missing));
});

test('all documented editor entries are parameterless and underscore-free (visible in the Apps Script dropdown)', () => {
  for (const rel of SCAN) {
    const dir = path.join(ROOT, rel);
    const files = fs.statSync(dir).isDirectory() ? fs.readdirSync(dir).filter((f) => f.endsWith('.gs')).map((f) => path.join(rel, f)) : [rel];
    for (const f of files) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      for (const name of EDITOR_ENTRIES) {
        const re = new RegExp('^function\\s+' + name + '\\s*\\(\\s*\\)', 'm');
        if (re.test(src)) assert.ok(!name.endsWith('_'), name + ' in ' + f + ' must not end with underscore (editor dropdown rule)');
      }
    }
  }
  // and they really exist somewhere in the scanned modules
  const allSrc = SCAN.map((rel) => {
    const dir = path.join(ROOT, rel);
    const files = fs.statSync(dir).isDirectory() ? fs.readdirSync(dir).filter((f) => f.endsWith('.gs')).map((f) => path.join(rel, f)) : [rel];
    return files.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
  }).join('\n');
  for (const name of EDITOR_ENTRIES) {
    assert.ok(new RegExp('^function\\s+' + name + '\\s*\\(\\s*\\)', 'm').test(allSrc), 'editor entry missing: ' + name);
  }
});

test('trigger handlers referenced by install functions keep their underscore name (triggers may call private functions)', () => {
  const jobs = fs.readFileSync(path.join(ROOT, 'server/Api_jobs.gs'), 'utf8');
  assert.ok(jobs.includes("API_JOBS_TICK_FN = 'jobsTick_'"), 'jobsTick_ stays the (private) trigger handler');
  assert.ok(/^function jobsTick_\(\)/m.test(jobs));
  const drv = fs.readFileSync(path.join(ROOT, 'server/Api_drive_import.gs'), 'utf8');
  assert.ok(drv.includes("API_DRIVE_IMPORT_FN = 'ApiDriveImport_run_'"), 'ApiDriveImport_run_ stays the (private) trigger handler');
});

if (failed) { console.error(failed + ' editor_entries tests FAILED'); process.exit(1); }
console.log('all editor_entries tests passed');
