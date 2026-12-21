# Review Phase 0 (D194), 21.12.2026: code tested, NOT live

## What changed

| ID | Fix | Files |
|---|---|---|
| H2 | Post-session review reads the `safety_keywords` object (was silently `[]`) | `server/review_facts_core.js`, `server/Api_jobs.gs` |
| H3 | `api_enqueueJob(type, params, opId)` argument order at 3 client sites; `session_assess` allow-listed | `client/runner.js`, `client/screens.js`, `server/review_core.js` |
| H6 / D197 | Health Sync: today's cumulative values and out-of-range fields dropped per field (logged); soft hints hold back only their day (day split, no automatic confirm) | `server/drive_import_core.js`, `server/Api_drive_import.gs`, `server/screens_core.js` |
| H6 / D195 | Health Sync consolidation across overlapping exports: steps max per minute, nutrition latest day snapshot, sleep on the wake-up day (asleep minutes) | `server/drive_import_core.js`, `tests/drive_import_consolidate_test.js` |
| M1 | OpsDedup remember re-checks and appends under the script lock | `server/Api_plan.gs` |
| H5 (partial) | `llmLog` / `llmFallbackLog` respect the monthly budget | `server/Api_llm.gs` |
| Tests | `tests/review_phase0_test.js` (9 cases, red on the old code); vm context of `drive_import_test.js` extended | `tests/`, `package.json` |

## Verified (sandbox, Node 22)

- All Node test files that do not need `fixtures/legacy-snapshot` or `migration/out`: 66 of 72 pass; the 6 remaining failures are the same fixture-only failures as before the patch.
- `node build.mjs` OK. `tsc` and `eslint` NOT run (no `node_modules`): run `npm run check` locally before commit.

## User checks after deploy

1. `node build.mjs`, `npx @google/clasp push -f` from `webapp/`, new deployment version.
2. D195 changes stored values: steps 14.-20.12. halve (were doubled), kcal per day rises to the app snapshot (about 2,350 to 3,780), sleep moves to the wake-up day without awake time. Run `ApiDriveImport_backfill40` once so every week is re-sent with the corrected values (new content = new opId, D121 merge per day).
3. Run `ApiDriveImport_backfill` (or wait for the 05:45 trigger): AppLog `driveImport run done` shows `acked` for clean weeks and days; INFO rows list the dropped values and the held-back days ("Tage zurückgehalten").
4. In the app, Woche: tap "KI-Prüfung" on a pending plan proposal: a job is created (no "Job-Typ nicht erlaubt" in AppLog).
5. Adjust a plan proposal with an instruction: a `daily_plan` job with `revisionOf` appears in Jobs.
6. AG-12: the ModelRouting row is keyed `AG12` with no model. Rename the key to `AG-12` and fill Model, Prices, Active, or the runner keeps the rule-based fallback text (no error).
7. Finish a session with a note containing "Schmerz": the post-review proposal starts with the safety line.

## Access (D197)

`appsscript.json` is `"access": "MYSELF"` (script owner = `OWNER_EMAIL`, user-confirmed 21.12.2026). After the new deployment version, open the app once with the owner account and once with the second account: the second one must see Google's access page.
