# Handoff index

## Known pitfalls (check new changes against these; added 2026-12-24 after D204)

- **Display label vs canonical id as a lookup key.** The week sheet looked up volume projections by the German label (`g.name`) while the catalogue keys on the English muscle id (`g.group`), so the yellow "after this session" bar never showed. Look up by the id; use the label only for display. Test with data where label and id differ.
- **A UI prefill must never lower a value the user set.** The routing-editor prefill overwrote AG-02's Timeout 80 s with 16 s. A suggestion may only raise a value or fill an empty cell.
- **Dedup keys must honour every terminal status.** The schema check deduplicated only against `open` DataQuality rows, so `resolved` findings re-opened on every run. Statuses are `open|resolved|ignored`; a finding the owner decided on (`ignored`) must be skipped, not re-appended.
- **A required column must be required for every seeded row.** `Prompts.Output_Schema_Json` was `req:true` although the free-text prompt `loadcheck_why` is seeded empty on purpose, so the schema check kept flagging it. Check each seeded row against `schema/tabs.json` `req` flags.
- **Error messages quoting a provider response must be redacted and capped.** A 4xx `error.message` can echo API keys or request fragments; it ends up in `Jobs.Error`, AppLog (retained) and Cloud Logging. Redact tokens, cap the length, never quote plain-text bodies.
- **Tool-managed config files can lose keys on regeneration (added 2026-12-31).** An AI Studio OAuth setup rewrote `firebase-applet-config.json` without `firestoreDatabaseId`; server and client then silently used the `(default)` database. Pin ids that select a resource in a file no setup flow touches (`firestore-database.json`), merge both sources in one resolver (`firebase_config.mjs`) and fail closed on missing or conflicting values — never fall back to a default resource. Test: `tests/firebase_config_test.mjs`.
- **Emulated platform services are per-runtime memory (added 2026-12-31).** The Node GAS emulator rebuilds `PropertiesService`/Drive on every rehydrate (120 s TTL, restart, write error); what Apps Script persists (LLM keys/base URLs, watermarks) vanished. Anything persistent on the real platform must be written explicitly (`_sys_*` system tables). Screenshot uploads/results in the emulated Drive are still memory-only.
- **An emulated platform API must do the real thing or fail loudly (added 2026-12-31).** The Node `UrlFetchApp` answered every non-prefetched URL with a fake 503, so all LLM jobs, research fetches and catalog jobs failed under Node with zero network requests, and it looked like a provider outage. Now a synchronous worker bridge (`http_bridge.mjs`). Test an emulated service end-to-end against a real endpoint (`tests/http_bridge_test.mjs`), never only via the prefetch/stub path. Same class: the emulated `DriveApp` served an empty folder to a `health_sync` job (no Drive token on the server), so the Körper sync reported "done" with 0 files; now the button imports via `/api/db/drive-import` and an unmounted run fails with `DRIVE_NOT_MOUNTED` (`tests/health_sync_drive_test.mjs`).
- **A periodic action keyed to "today is day X" is lost when nothing runs that day (added 2026-12-31).** Under Node the week plan fired only from the app-start hook on `week_start_day`; not opening the app that day left the week unplanned. Key it to "no record for this period yet" (`ApiJobs_weekPlanRun_('catchup')`: job of this week missing → plan once; existing, even failed → stay quiet, no paid retries per start). Test: `webapp/tests/api_model_catalog_test.js` catch-up case.
- **A build that only writes outputs keeps the outputs of deleted sources (added 2026-12-31).** `webapp/build.mjs` copied `server/*.gs` to the gitignored `dist/` and never removed anything, and the Node runtime loads every `dist/*.gs`: files deleted in WP6 (`Api_export.gs`, `Api_health.gs`, ...) still ran locally, and tests reading removed files passed only on a dirty `dist/`. The build now deletes every `dist/` file it did not produce. Test: `webapp/tests/client_build_test.js` stale-file case.
- **A cache in front of a service must not inherit that service's auth check (added 2026-12-31).** The server only base64-decoded the Firebase ID token "because Firestore checks the signature", but the 120 s per-user runtime cache answers RPCs without any Firestore call: a self-made token with someone's uid read their cached data. Verify credentials where the request is answered (`firebase_auth.mjs`, RS256 against Google's JWKs). Test: `tests/firebase_auth_test.mjs`.
- **Unmeasured database cost (added 2026-12-31).** Tens of thousands of Firestore reads came from full re-hydrates (120 s TTL, cache drop on write error) kept alive by 5 s client pollers. Measure before optimising: `FS_USAGE_LOG=1` logs reads/writes per call and per full hydrate, `GET /api/db/usage` returns the counters.
- **User progress must not live only in one browser (added 2026-12-31).** The runner session sat only in localStorage. Mirror it server-side with Rev-based conflict detection and ship the still-queued ops of that session with the snapshot (re-queued with original opIds; OpsDedup keeps the re-send idempotent).


## Latest: D209 + learning gaps A-I merged, #141 mobile resume PR #157 open (28.12.2026) -> `docs/webapp/handoff/learn-gaps-2026-12-28.md`

## Previous: Wochenplan-Generator D207/D208 (28.12.2026) -> `docs/webapp/handoff/weekgen-2026-12-28.md`

## Current status — 2026-12-22 (full review + refactoring plan)

- **State:** Review and refactoring plan complete; Phase 0 (hygiene) in progress. Everything below is the historical index.
- **Read first:** `docs/webapp/reviews/full-review-2026-12-22.md` (verified findings: bugs B1-B13, latency L1-L10, config sprawl, schema drift, workbook signals) and `docs/webapp/reviews/refactoring-plan-2026-12-22.md` (phases 0-7 with user decisions of 2026-12-22).
- **Decisions (2026-12-22, binding):** WeekOverride remove · Prompts tab seed · Profile+Anchors remove · SafetyEvents gate-read remove (stays manual log) · HorizonTargets keep as optional prior · OP_TYPES: implement all 8 (Phase 7 roadmap, per-type confirmation before build).
- **Known stale references in this index:** MIG-11 manifest tools (verify_manifest.py is at `migration/verify_manifest.py`; several `reports/*.md` and `webapp/schema/test_import.js`/`importCsv.js` no longer exist) — historical, do not follow.
- **Phase 0 changes 2026-12-22:** clasp workflow script-id literal removed (fails without the `CLASP_SCRIPT_ID` repo variable), importer-test skips made visible in CI, root `.gitignore` added (dist, migration/out, fixtures/, .clasp.json, android build outputs, bundle).

- **Release 2026.12.21 incl. Nachtrag 1 (D194-D197, code tested, NOT live)**: review fixes H2/H3/H6/M1, Health-Sync-Konsolidierung D195, CI-Haertung M10, AppLog-IDs L5; D197: no automatic confirm (day split, held days logged), access MYSELF. Session handoff: `docs/webapp/handoff/review-session-2026-12-21.md`. Next: release 2026.12.x per `docs/webapp/plans/release-2026.12.x-plan.md`. Release notes, runbook and rollback: `docs/webapp/releases/release-2026.12.21.md`; user checks: `docs/webapp/handoff/review-phase0-2026-12-21.md`.

- **Review-Fixes 20.12.2026 (D192/D193, Code getestet, NOT live)**: AppLog-Locking/Batching, Request-Cache, Retention-Lock, Drive-/Job-Fehlerlogs, Config-Parser, echter 1RM und präzisere Safety-Phrasen. Deployment und manuelle Live-Schritte: `docs/webapp/handoff/review-runtime-fixes-2026-12-20.md`.

- **Session-Feedback 28.11.2026 (D159-D166, implemented, NOT live)**: 8 Punkte aus der Gym-Session umgesetzt (Plan-Accept-Payload-Unwrap, Alias-Create fehlender Übungen, Back-off-Reduktionsvorschlag, Supersatz-Historie je Teil, Supersatz mit laufender Übung, Vorschlags-Inhalt + Prompt-Anpassung, manueller KI-Prüf-Trigger, Schlaf-Prefill im Gate). Nutzer-Checks + Deploy-Schritt: `docs/webapp/handoff/session-feedback-2026-11-28-user-checks.md`.



- **Web app (10.11.2026)**: block below. History: `docs/webapp/handoff/MIG-P1.md` (migration), `docs/webapp/handoff/P1.md` (design package), `docs/webapp/handoff/P0.md` (spikes).

- Copilot-Logweg open items (publish, watcher, review of 89d82e7/9a19369): **ignored by user**, not tracked here.



# Handoff web app (10.11.2026, on master, nothing pushed)

## Update 26.11.2026 (Gemini-feedback round; committed since — working tree clean, D148-D150 on master)

Built from the Gemini performance review (see `gemini-handoff/`), decisions D148-D150:

- **Job-Chaining (D148)**: `AgentsCore.tick(io, {maxJobs, budgetMs})` runs up to 5 queued jobs per tick within a 240 s tick budget; `ApiJobs_processNext_` wires it. Tests in `tests/agents_core_test.js`.
- **Log retention (D149)**: nightly `logRetentionTick` deletes AppLog > 14 d and OpsDedup > 60 d (60 d > Sets window 800 rows, replay-safe); fail-closed. Pure: `RetentionCore.selectExpiredRows`; adapter `ApiRetention_logRun_` in `Api_retention.gs` + editor entries `logRetentionInstallTrigger`/`logRetentionDryRunLog`.
- **Cache invalidation (D150)**: Admin menu "Bootstrap-Cache leeren" bumps dataVersion for direct Sheet edits the 6 h cache would hide.
- **C (post_review NO_ROUTE) is a user check, not code**: AG-11 is seeded (`make_model_routing.py:37-39`); load the AG-11 rows into the live ModelRouting tab — step 3 of `docs/webapp/handoff/E-7-user-checks.md`.

Verified: `npm run check` exit 0 (26.11., incl. typecheck/lint/all tests/bundle/py). Not verified: Apps Script runtime, live Sheet — user checks. Note: `stash@{0}` ("tmp") still holds a pre-restore snapshot of the combined worktree; safe to drop once committed.

## CURRENT STATE (23.11.2026, Phase E merged + Split vom Legacy-Projekt)

- **Phase E merged into master** (77b7f7b, Merge von `claude/e-wave1-83082f`): E-2.2 NL input, E-6 load check, E-7 post-session review, E-9 shared devices, E-10 outlook editor, equipment catalog incl. Matrix, **D136 fix** (theme vars as single source of truth, 761e7fe + 86f50d3), review F1 fixed (116e8c3).
- **Deploy @51, BUILD_ID 926a24b44747**; live-sheet steps prepared (TC-migrateLive-E-2026-11-23) — siehe Addendum in Commit dba3f47.
- **Split vom Legacy-Projekt "Training Coach" am 17.11.2026** (gefilterte Historie): Legacy-Daten nur noch als schreibgeschützter Snapshot in `fixtures/legacy-snapshot/`; alte Pfade (`tools/`, `data/`, `.claude/hooks/`) existieren in diesem Repo nicht mehr (dokumentiert in CLAUDE.md und WORKSTREAMS.md).
- P3 exit gate: user-confirmed 10.11.2026 (see "Earlier state" below).

<details>
<summary>Earlier state (11.11.2026, plan-load close-out)</summary>

**Committed b1c3e78** (webapp/schema only): plan-tab CSV load (`PLAN_IMPORT_ORDER`, `importPlanDryRun`/`importPlanApply`), kit manifest scopes (spreadsheets, drive.readonly).
**Fixed test-first in that commit**:
- F1: duplicate `<tab>.csv` names in the Drive folder → error in report, nothing written (`pickCsvFile_`).
- F2: existing keys compared with the Sheet row; changed columns listed in the dry run, never written (ts columns and Rev ignored).
- F3 (review follow-up): keys named like Object.prototype members (`constructor`) no longer match existing rows.
- F2b (review follow-up): CRLF vs LF in multi-line cells is not a change.
**Review outcome (honest)**: a fresh-context Sonnet reviewer (subagent with a brief, NOT the `/code-review` skill) ran on the diff before F1-F3 were fixed: verdict NON-BLOCKING, no correctness bug. Its findings are fixed (F1 wiring test incl. mixed valid/duplicate tabs and plan order, F3, F2b). **The follow-up fixes are NOT re-reviewed.** F4 (apply not atomic across tabs) accepted: rerun repairs it.
**Tests**: `node schema/test_import.js` (incl. adminImportCsv_ wiring via vm stubs), `node schema/test_schema.js`, eslint on touched files, `node schema/build_kit.js` (kit/Code.gs regenerated). Mutation check: wiring test red against the old `= true` storage. Red runs seen: F1 (pickCsvFile_ missing), ts/Rev, F3. F2 and F1-wiring red only via mutation/ordering, not as separate red runs.
**Not verified**: Apps Script runtime, real Sheet. The user still has to load the plan CSVs and run importPlanDryRun/importPlanApply in the editor.
**Next**: (1) optional fresh-context re-review of b1c3e78 follow-ups; (2) MIG-35 sign-off items (Elz Legs A pairing, Sheraton Lower A duration) stay with the user; (3) re-review the un-reviewed fix rounds MIG-31..34 and the MIG-35 replan UI last round (see the older notes below).

</details>

### Earlier state (10.11.2026, before the plan-load close-out; still valid except where it says uncommitted or open review items 1-2)


**User-reported, not verified by the agent**: all user checks of MIG-31..35 and the P3 exit gate (home dry run + real gym session) reported done on 10.11.2026. No logs or outcomes pasted. Treat as claimed.

**Uncommitted on master** (review before commit, see below):
- `webapp/schema/importCsv.js`: `PLAN_IMPORT_ORDER` = Preferences, GymEquipment, PlanHorizon, PlanSessions; editor entries `importPlanDryRun` / `importPlanApply`. Keys already in the Sheet are skipped, never updated.
- `webapp/schema/build_kit.js` + generated `webapp/schema/kit/Code.gs`, `kit/appsscript.json`: kit manifest declares `spreadsheets` and `drive.readonly` (fix for "Berechtigungen reichen nicht aus" on DriveApp).
- `webapp/schema/test_import.js`: plan-tab tests.
- Tests green locally: `node schema/test_import.js`, `node schema/test_schema.js`, eslint on touched files. NOT run in Apps Script by the agent.

**Review of the uncommitted diff** (`/code-review high`, 10.11.2026, findings only, nothing fixed):
1. `importCsv.js:99` `getFilesByName` takes the first file if two CSVs share a name (e.g. old GymEquipment.csv left in Drive). Loads the wrong file silently.
2. `importCsv.js:75` rows with an existing key are skipped without comparing content; dry run only counts `skipped_existing`. Changed values never reach the Sheet and nothing says so.
3. `importCsv.js:105` the Sheet-read path that builds the existing-key map is not tested for plan tabs.
4. `importCsv.js:97` apply is not atomic across the four tabs; rerun repairs it (idempotent), but nothing logs a partial load.
5. `test_import.js:44` duplicated tab loop (maintainability only).

**Deploy facts**: use `npx @google/clasp push -f` from `webapp/` (clasp is not installed globally). `dist/` does NOT contain the plan-load functions; they live only in the kit project (`webapp/schema/kit/Code.gs`, pasted by hand).

**Known pitfalls to keep in mind**: duplicate Drive file names (finding 1); key-skip hides changed values (finding 2); `Rule_ID` change creates a second row (not an upsert).

**Next (for the next orchestrator)**:
1. Fix findings 1 and 2 test-first (project rule: failing test first, then fix).
2. Run `/code-review high` on the diff in a fresh context before any commit (user rule).
3. Commit the plan-load change with an honest message ("review: not yet run" or the review outcome). Check `git status` and `git log` first.
4. Re-review the un-reviewed fix rounds: MIG-31..34 (`reports/fix-a.md`, `fix-b.md`), MIG-35 replan UI (`reports/fix-plan.md`, last round after `review-replan-ui-2.md`).
5. Open MIG-35 sign-off items (Elz Legs A pairing, Sheraton Lower A duration) if the user has not confirmed them.
6. Update `WORKSTREAMS.md` (P3 streams still say "in review") and record the user-reported gate result with its date.



**Done**: Web-app branch merged into master (963872e): design package, migration scripts (MIG-05..13), MIG-22 rule functions in JS with goldens (D62-D78), tsc strict + eslint + bundle build (D77, supersedes D39). Fresh-context code review high of the rule functions, fixes test-first (D78). K1 docs + test committed (47c2320). Worktree and branch deleted.

**Decisions**: `docs/webapp/decided_rules.md` D1-D78 (re-read it, not the chat). D47: `/code-review high` declined for the early migration commits (MIG-05 kit, MIG-06, gym seeds): they stay unreviewed.

**Verified**: on master: `python -I -m unittest discover -s tests` and `-s migration/tests` OK; `cd webapp && npm ci && npm run check` green (typecheck, eslint, goldens, real-log parity, schema test, bundle test); bundle loaded in headless Edge.

**Not verified**: real Apps Script load; TAB-32/33 and `Gyms.Brands` on a real Sheet; the new seeds in a real Sheet; 64 high-confidence equipment rows one by one; rules-source numeric scan (MIG-22); Drive upload. No web app exists to run.



**Open (waiting for you)**

1. ~~MIG-11 Drive upload~~ done by user; `verify_manifest.py` on the Downloads copy: 44 files, 0 problems (10.11.2026). Frozen copies of muscle_map/current_cycle/plan_horizon/training_log differ from today's repo by design (upload snapshot 09.11.).
2. ~~Real Apps Script load~~ done 10.11.2026: bundle (RULES_HASH c8656744...) pushed via clasp to the script project, `smoke` ran OK in the editor (user-confirmed). Smoke.gs is a throwaway in that project. Still open: TAB-32/33 / `Gyms.Brands` / new seeds on a real Sheet.
3. ~~Coach review of draft goldens~~ done (4966528; no draft left).
4. Deload prescription +3 reps (lower end of +3..5) is my assumption (D76).



**MIG-13 (10.11.2026)**: `import_history.py` + `reconcile_report.py` rerun: volume (full history, last 8 weeks), sets per session, weight x reps: 0 differences; 436 legacy_exercise / 744 set rows. Flagged-row sign-off (F4, F6, F7) and equipment/draft reviews: user, during workouts (user, 10.11.2026).
**MIG-05 real Sheet (10.11.2026)**: kit run by user: `verifySchema` PASS (33/33 tabs, Sets 39 columns, 2nd run plans 0 ops). Test sheet id <Live-Sheet-Id>.
**MIG-08 real Sheet (10.11.2026)**: `importApply` OK, 0 errors; all 12 tabs now match the CSV row counts (Sets 1180, Sessions 113, Alias 130 = 127 new + 3 seed). Second `importApply` confirmed by user: 0 new rows on every tab (idempotent). Enum-check delta not separately reviewed.
**MIG-08 EquipmentCatalog (10.11.2026)**: generator `migration/make_equipment_catalog.py` (fc26a7c, reviewed); user ran dry run, apply, apply: success (235 rows, idempotent). Equipment_ID = slug of Manufacturer+Line+Model, frozen once imported.
**Gyms.Brands (10.11.2026)**: seed values (Sheraton = Technogym only, gym100 = Gym80, FF = 4 brands, Elz/fremd empty = unknown) came from the checked CSV via the idempotent import; not read back cell by cell. P1 real-Sheet work done.
**MIG-23 (10.11.2026)**: `crosscheckVolume` on the real Sheet (rules b382ce05, = current dist hash): 21/21 weeks PASS vs Python oracle (6672626). Timing: volumeWeek total 334 ms (max 41 ms/call), full Sheet read 4094 ms (feeds NFR; bootstrap must use bounded read + cache). `week_start_mismatch=12` = the 12 Sets rows on 27./28.10. covered by WeekOverride WO_001/WO_002 (expected).
**P3 decisions (user, 10.11.2026)**: D25-D31 confirmed (incl. D31 finish sheet). MIG-34: screenshot extraction server part built in P3 as optional/stub (real vision call = P4 MIG-40). Estimate: MIG-30 ~80-110 calls then 31/32/33/34 in parallel; gate after MIG-30 = airplane-mode test of 20 sets on the Pixel (user).
**MIG-30 (10.11.2026, code built, not yet on a real deployment)**: server (`webapp/server/api_core.js`, `Api.gs`, `Config.gs`), client (`webapp/client/queue.js`, `Index.html`), build with BUILD_ID (`build.mjs`), `appsscript.json`, `docs/webapp/deploy.md`. `npm run check` green. Fresh-context review (Sonnet) found 9 points, all fixed; fix round not re-reviewed.
**MIG-30 user gate (DONE 10.11.2026, see next line)**: was: airplane-mode test of 20 sets on the Pixel via `?page=dev`. The dev panel was removed from the production build in WP8 (22dcf56); the gate result stands (next line).
**MIG-30 gate PASSED (10.11.2026, user, Pixel)**: 20 sets once in Sheet, Replay adds nothing, build-mismatch banner shown. Fixes found on the real Sheet: Api_ss_ read SHEET_ID instead of TEST_SS_ID; AppLog Level must be lowercase; added pingLog() editor entry and console.error in guard. Fixes not code-reviewed (I/O adapter, no Node test possible).
**MIG-31..34 built (10.11.2026, not on a device)**: runner (`client/runner.js`), Heute/Woche/Körper/Settings (`screens.js`, `server/screens_core.js`, `Api_screens.gs`), safety flow (`safety.js`), screenshot import (`shot.js`, `Api_shot.gs`, mock only with Script property `SHOT_MOCK=1`, else NOT_AVAILABLE); `body_week` op wired in `api_core.js`/`Api.gs`; single start gate `canStart` (D7) inside `runner.start()`; modules in `client/*.js` -> `dist/js/*.html`. Fresh-context review (`reports/review-p3.md`, 22 findings) -> fix rounds A/B + own server fixes (`reports/fix-a.md`, `fix-b.md`). `npm run check` green. The fix rounds were NOT re-reviewed in a fresh context.
**Known gaps**: (1) `bootstrap().session` is null, no plan generator: the gym session is ad hoc, free-text exercises are "unmapped" and excluded from Woche, so the MIG-31 criterion "corrected set shows once in Woche" cannot hold until a plan exists. Who fills it is undecided. (2) Safety events/pain mode are local only (no server op). (3) `exercise_skip/add/free_text` ops not implemented server-side (runner writes set_skip/set_add). (4) Not done: review item 16 (weekStart read once at init), items 19-21, FN-08 TDEE text. (5) body_week crash-heal covers only the case that the own row is still current.
**User to do**: `node build.mjs`, `clasp push -f` from `webapp/`, new deployment version; run `screensLog` in the editor; check AppLog for errors; save one Körper package on the phone and check the `BodyMetrics` row; compare `api_weekVolume` with `crosscheckVolume` on the real Sheet (MIG-32 oracle claim is fixture-tested only); manual `!` flow on the phone; home dry run, then the gym session (P3 exit gate).
**MIG-35 plan generator built (10.11.2026, deterministic, no LLM, not on a device)**: contract `docs/webapp/09-plan-generator.md`; core `webapp/server/plan_core.js` (`planDay`: availability filter, derived swap proposals, time-fit PROPOSALS applied only via `accepted` ids, shifted-day rotation, superset/Calf rules, no readiness, load-free), adapter `webapp/server/Api_plan.gs` (`api_planDay`, bootstrap fills `session`, editor entry `planLog`), importer `migration/import_plan.py` (8 templates, fails loudly on unmapped names; Sheraton GymEquipment seed rows). Fresh-context review (`reports/review-p3-plan.md`) found 3 HIGH, fixed test-first (`reports/fix-plan.md`); the fixes are NOT re-reviewed. Real-data seam run: planDay output feeds `TcRunner.logic.buildState` without unmapped exercises; Kabel-Leg-Curl fallback bug found and fixed.
**MIG-35 gaps**: (1) replan UI exists (see UI block) but readiness is not an input there (safety owns it). (2) Preferences seed now exists (2 rules, scoped per exercise id; `family` is NOT in the schema enum, the core tests use it). (3) dropped: cuts only lower sets, cannot exceed the cap. (4) bootstrap cache 6 h is only invalidated by batchWrite; Sheet edits to plan/gym tabs do not show (review 8); ~9 extra tab reads on a cache miss, not timed (review 9). (5) template pick ignores Status/Plan_Kind (review 10). (6) No `Evidence_Note` column (schema change not approved); research stays offline in the monthly review and arrives as data/rule changes.
**MIG-35 for your sign-off (agent-authored plan content)**: importer overrides old tables by newer rules (OHP 3 sets, Calves 3/3/2, Calf+Leg Press superset, Upper pairing B1+C1/B2+C2; each Notes entry cites a date); the Elz Legs A table exists only as prose and is embedded in `import_plan.py`; Elz Legs A shows a pairing Leg Extension + Reverse Fly: check it; Sheraton Lower A estimates ~37 min vs ~45 in your plan.
**User to do (MIG-35)**: `python -I migration/import_history.py` then `python -I migration/import_plan.py` (migration/out is gitignored); load PlanHorizon/PlanSessions and the new GymEquipment rows into the real Sheet with the existing import path (check it appends and does not overwrite your confirmed rows); `node build.mjs`, `clasp push -f` from `webapp/`, new deployment version; run `planLog` in the editor (check output, timing, no AppLog errors) and `api_planDay` for today; open the app and check that the Heute screen starts the planned session.
**MIG-35 replan UI (10.11.2026, not on a device)**: start view of `client/runner.js` has Einheit field, 'Neu planen' (`api_planDay`), proposals as approve buttons (server re-plans with the approved ids; approving a later cut pulls in the earlier chain, withdrawing drops later ids; accepted ids are reconciled to the server's `applied`; a failed toggle keeps the last plan), readiness/pain-mode line (display only, buildState applies it at start), typed fields kept in `ui.form`. Start uses the approved plan only if gym/budget/type/day still match. Preferences seed derived from the catalogue in `import_history.py` (all non-dumbbell lateral raises, fails loudly if none; Rule_ID = PR_lateral_raise_db_<exercise id>, load `Preferences.csv` into the Sheet). Two fresh-context reviews (`reports/review-replan-ui.md`, `-2.md`): all findings fixed test-first, mutation-checked; the last fix round (after review 2) is NOT re-reviewed. Open: browser view never opened (Node mock only); a re-import with changed Rule_ID would duplicate rows if the importer does not upsert.
**User to do (UI)**: load `migration/out/Preferences.csv` into the Preferences tab; deploy as above; on the phone open Heute > start view, set gym and time, 'Neu planen', approve a proposal, start, check the session.
**Next**: user checks (MIG-31..35 lists above); optional fresh-context re-review of the fix rounds; then P3 exit gate (real gym session).
**Known pitfall (26.12.2026)**: new `.js` test files under `checkJs` need JSDoc parameter types, or TS7006 ("implicitly any") fails only at `clasp push`/CI (seen: health_sync_core_test `retryMs`, schema_check_core `ignoredKeys`). Rule: before every commit/push run `npm run check` from `webapp/` (typecheck + lint + tests + check:py = exactly what the CI step `clasp-push.yml` runs); no separate `verify` script needed.
