// @ts-check
'use strict';
/**
 * Pitfall "Schreibpfad ohne Formel-Guard" (32): every place that writes into a sheet is registered here. A NEW write site (or a new file with
 * writes) fails this test until its author has routed free text through ApiCore.safeText (or documented why the values are machine-made)
 * and bumped the count. List-driven on purpose: a fuzzy "is this value sanitised" check would be flaky.
 * Usage: node tests/write_paths_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'server');
const WRITE_RE = /\.setValues?\(|\bApi_append_\(|\bApiJobs_appendRow_\(|\bApiJobs_appendRows_\(|\bApiLlm_appendRows_\(|\bApi_writeRowValues_\(|\bApi_writeRowBlocks_\(|\bApi_applyUpdates_\(/g;

/** Registered write sites per file (count of matches of WRITE_RE incl. the helper definitions/calls) and the guard that covers them. */
const REGISTERED = {
  'Admin_menu.gs': { count: 10, guard: 'Config/ChangeLog values come from the admin menu (numbers validated by menu_core), not from client free text; the P7 BodyMetrics migration appends machine-made day rows (ids/numbers via ScreensCore.planBodyMigration), the carried-over Note goes through ScreensCore.safeText, the D191 deactivation writes only an empty Date cell (machine-made constant, no free text), the P4 menuDropRemovedTabs_ ChangeLog rows carry machine-made tab names/enum values only; the P4-10 maintenance deletes only Jobs rows whose Status AND Type are both empty (fixed machine predicate, never a cell value), writes machine-made timestamps/counters (Config backfill setValue nowIso/1) and resolves DataQuality rows through Api_applyUpdates_ with fixed German handling notes' },
  'Repair_readiness.gs': { count: 2, guard: 'one-shot D174 repair: Supersedes_ID/Session_ID are ids read from the same sheet (machine-made), never free text' },
  'Api.gs': { count: 12, guard: 'Api_append_ and the central full-row/block writers; planned rows built by ApiCore (safeText), Api_log_ calls safeText and writes to Cloud Logging; Api_flushErrorLog_ appends the error-only AppLog rows built by ApiCore.errorLogRows (safeText on every cell)', needs: 'safeText' },
  'Api_jobs.gs': { count: 7, guard: 'Regular, batched and AG-12 reservation appends use ApiJobs_appendRows_/ApiJobs_appendRow_, which pass every cell through ApiCore.safeText; row updates use the same guarded values; Script Properties are not sheet writes', needs: 'safeText' },
  'Api_learning.gs': { count: 5, guard: 'all LearningExperiments/ChangeLog/Proposals/OpsDedup appends go through ApiJobs_appendRow_ (ApiCore.safeText inside); oversized proposals/artifacts are rejected or reduced to digest summaries' },
  'Api_plan.gs': { count: 5, guard: 'B3 ApiPlan_persistRevision_ (approved revision saved as fixed day: same WeekPlan row via ProposalCore.weekWrite, safeText values, under the script lock) plus D209 WeekPlan upsert (ApiPlan_freezeApply_: Api_writeRowValues_ on safeText values, insert via ApiJobs_appendRows_, machine-made values only: ISO date, hash, JSON of the plan, enum reason; under the script lock) plus plan_day_review, plan_day_planner and plan_day_revision OpsDedup rows use generated ids, fixed types and ApiCore.safeText for Result_Json; payloads over 45000 chars are not cached', needs: 'safeText' },
  'Api_proposals.gs': { count: 6, guard: 'ApiProp_upsertMany_ rewrites every cell via ApiCore.safeText(ApiJobs_cell_(...)); all appends go through ApiJobs_appendRows_/ApiJobs_appendRow_ (safeText inside); api_assignExercise/api_createExercise/api_aliasExercise add append+upsert pairs on the same guarded paths (the typed name is normalised and safeText-neutralised by ApiProp_aliasNorm_)', needs: 'safeText' },
  'Api_params.gs': { count: 3, guard: 'ApiPar_upsert_ rewrites every Config/RuleParams/Principles cell via ApiCore.safeText(ApiJobs_cell_(...), 50000) before Api_writeRowValues_; the new-row append is Api_append_ on the same safeText-mapped values; the ChangeLog row goes through ApiJobs_appendRow_ (safeText inside); values are additionally validated by ParamCore (control chars, date guard, length caps)', needs: 'safeText' },
  'Api_settings.gs': { count: 4, guard: 'ApiSet_upsert_ rewrites every Config cell via ApiCore.safeText(ApiJobs_cell_(...), 50000); Config/ChangeLog appends go through ApiJobs_appendRow_ (safeText inside); P3-2 ApiSet_seedDefaults_ appends the documented default rows (Key/Value/Type/Description from the in-repo table, Rev 0) through the same guarded helper', needs: 'safeText' },
  'Api_outlook.gs': { count: 3, guard: 'ApiOut_upsertMany_ rewrites every OutlookDays cell via ApiCore.safeText(ApiJobs_cell_(...), 50000) (Note free text); OutlookDays/ChangeLog appends go through guarded batch/single helpers', needs: 'safeText' },

  'Api_loadscale.gs': { count: 2, guard: 'two ChangeLog appends (max-load scale, undo) through ApiJobs_appendRow_ (ApiCore.safeText inside); every value is machine-made by LoadScaleCore.changeRow/undoRow from validated ids, numbers, an ISO date and a Change_ID read back from the log' },
  'Api_devices.gs': { count: 3, guard: 'ApiDev_upsert_ rewrites every GymEquipment cell via ApiCore.safeText(ApiJobs_cell_(...), 50000); ChangeLog/GymEquipment appends go through ApiJobs_appendRow_ (safeText inside); ids/enums validated by DevicesCore (idOk/whitelist) before any write', needs: 'safeText' },
  'Api_llm.gs': { count: 7, guard: 'machine-made LlmUsage rows (model, tokens, cost); the P1-1 api_loadCheckWhy dedup claims the opId under the script lock (pending claim row via ApiCore.toRow) and finalizes it in place (setValues of the JSON answer, single writer by construction); the P1-3 lock-busy fallback parks lost usage rows in DataQuality via ApiCore.toRow with a safeText-capped Raw_Value JSON (machine-made ids/enum values only)' },
  'Api_nl.gs': { count: 2, guard: 'ChatLog uses one guarded ApiJobs_appendRows_ batch and OpsDedup uses ApiJobs_appendRow_ (ApiCore.safeText on every cell); the proposal goes through ApiJobs_appendProposalOnce_ (same guard)', needs: 'safeText' },
  'Api_research.gs': { count: 5, guard: 'ApiCore.safeText on text cells', needs: 'safeText' },
  'Api_model_catalog.gs': { count: 3, guard: 'P5 ModelCatalog upsert (inserts via ApiJobs_appendRows_, updates via Api_writeRowValues_ on safeText values) and DataQuality drift rows via ApiJobs_appendRows_; every value is machine-made (provider metadata, CatalogCore rows) and safeText runs per cell' },
  'Api_llm_routing.gs': { count: 2, guard: 'ModelRouting rows are machine-made via ApiCore.toRow(o, header); the ChangeLog append goes through ApiJobs_appendRow_ (safeText inside); free text (task/opId) is id-validated before use' },
  'Api_schema_check.gs': { count: 2, guard: 'WP7/M8: one batch Api_append_ into DataQuality inside ApiJobs_withLock_; every cell is mapped through ApiCore.safeText(ApiJobs_cell_(...), 50000) like ApiJobs_appendRow_ does per row; finding texts are machine-made by SchemaCheckCore from tabs.json/sheet values, never client free text. P4: the stale-resolution updates (Status/Handling for schema_* rows whose finding no longer reproduces) go through Api_applyUpdates_ on machine-made enum values and a fixed German note', },
  'Api_drive_import.gs': { count: 1, guard: 'WP1: held Health Sync days are appended to DataQuality through ApiJobs_appendRow_ (ApiCore.safeText inside); day JSON is canonicalised and hint text is capped by HealthSyncCore' },
  'Api_prompts.gs': { count: 3, guard: 'P4-3 Prompts seed: appends go through ApiJobs_appendRows_ (safeText per cell); updates are written via Api_writeRowValues_ on values already mapped through ApiCore.safeText(ApiJobs_cell_(...), 50000); the ChangeLog summary row carries machine-made counts only — every free text (system prompt, user template, schema JSON) comes from the in-repo PromptCore constants, never from client input', needs: 'safeText' },
};

/** @param {string} src @returns {number} */
const countWrites = (src) => (src.match(WRITE_RE) || []).length;

const files = fs.readdirSync(SERVER).filter((f) => f.endsWith('.gs'));
/** @type {string[]} */ const problems = [];
for (const f of files) {
  const n = countWrites(fs.readFileSync(path.join(SERVER, f), 'utf8'));
  const reg = /** @type {Record<string, {count:number, guard:string, needs?:string}>} */ (REGISTERED)[f];
  if (!reg) { if (n > 0) problems.push(f + ': ' + n + ' sheet write(s) in an unregistered file; route free text through ApiCore.safeText and register it here'); continue; }
  if (n !== reg.count) problems.push(f + ': ' + n + ' write site(s), registered ' + reg.count + '; review the new/removed site for safeText, then update REGISTERED');
  if (reg.needs && !fs.readFileSync(path.join(SERVER, f), 'utf8').includes(reg.needs)) problems.push(f + ' no longer references ' + reg.needs);
}
for (const f of Object.keys(REGISTERED)) if (!files.includes(f)) problems.push(f + ': registered but missing');
assert.deepStrictEqual(problems, [], problems.join('\n'));

// kit writer (schema/migrateLive.js, run by hand in the throwaway Apps Script project): seed-made values, formula characters refused by formulaUnsafe_
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'schema', 'migrateLive.js'), 'utf8');
  assert.strictEqual(countWrites(src), 3, 'schema/migrateLive.js: write sites changed; review formulaUnsafe_ coverage, then update this count');
  assert.ok(src.includes('formulaUnsafe_'), 'schema/migrateLive.js must refuse formula characters');
}

// the detector itself: a planted write site is counted
assert.strictEqual(countWrites('sh.getRange(1,1).setValue(x); Api_append_(sh, rows, "T");'), 2);
assert.strictEqual(countWrites('var y = 1;'), 0);
console.log('write_paths_test: ok (' + files.length + ' .gs files checked)');
