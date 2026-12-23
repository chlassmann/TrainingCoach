# Full Code Review — Training Coach WebApp (2026-12-22)

**Scope:** `webapp/` (Google Apps Script server, client JS, rules bundle, build pipeline), `migration/` (Python importers), `webapp/schema/`, CI (`.github/workflows/clasp-push.yml`), `android/` wrapper, docs/handoffs — plus the workbook export **„Trainingscoach DB (MIG-05 Test)"** (38 tabs, data through 2026-12-22).

**Method:** four parallel read-only review agents (server, client/build, platform, workbook) + direct source verification of every HIGH finding + independent live-data analysis of the workbook export. All HIGH findings below were re-confirmed in source. Agent findings that could not be reproduced in the current tree are marked accordingly.

---

## 1. Executive summary

The codebase is in notably good shape for an Apps Script project: pure cores tested in Node, dist/ generated and in sync, minify guards, lock discipline documented, offline queue with idempotency. The genuine risks concentrate in five places:

1. **Learning context reads 19 tabs full-size under the script lock on every bootstrap/plan call** — the single biggest latency and contention cost.
2. **Two lock-order bugs**: `api_loadCheckWhy` dedup is not atomic (double LLM billing possible) and `api_saveRouting` holds the script lock across two live HTTP fetches (blocks all writes). The OpsDedup duplicate found in the live workbook confirms such races happen in practice.
3. **Live workbook shows production money/feature loss**: 5× `LlmUsage lock busy` on 2026-12-22 (usage rows never written), 4× `clhash.v1: string limit` from Learning_hashCore (learning review failing), a corrupt multi-row entry on the Config tab, 5 half-written Job rows, 1 duplicate OpsDedup key.
4. **Config doctrine ("defaults live only in the Config tab") is violated in ~15 places** — retention days, LLM base URL, time caps fallback, client timing constants — plus config parsing duplicated 7× with drifting semantics (one variant uppercases JSON values).
5. **Client bootstrap fragility**: an unguarded `JSON.parse` of server-templated text can white-screen the whole app.

Nothing found suggests a rewrite. The recommendations are a bounded, prioritized hardening/refactoring pass (§7).

---

## 2. Bugs & correctness

| # | Sev | Location | Finding | Status |
|---|-----|----------|---------|--------|
| B1 | HIGH (corrected 2026-12-23, follow-up review) | Api_plan.gs, ApiPlan_buildInput_ / volumeAdapter `buildVolumeInput` | CORRECTION: the claimed positional misalignment (vi.rows vs setObjs[i]) cannot occur — both sides derive from `tableObjects`, which drops blank rows identically (verified by execution with blank tail rows). The real HIGH defect stands: `isoDateCell` throws on unparseable dates inside `buildVolumeInput` (called unguarded in ApiPlan_buildInput_) and in the templates map, so one bad date aborts the whole plan read. Fix: per-row skip + DataQuality, no re-indexing. | verified + corrected by execution |
| B2 | HIGH | `webapp/server/Api_llm.gs:262-284` | `api_loadCheckWhy`: dedup check (OpsDedup scan) and append are not one locked step → two parallel identical calls both miss dedup and both bill an LLM call. Contrast `ApiPlan_dedupRemember_` (Api_plan.gs:200-216) which does it correctly. | verified in source |
| B3 | HIGH | `webapp/client/Index.html:301` | `var deep = JSON.parse('<?!= … ?>')` unguarded at bootstrap top level. A quote-bearing/malformed `deep` kills the entire bootstrap IIFE → white screen (no tabs, no queue, no banners). | verified in source |
| B4 | HIGH | `webapp/server/llm_core.js:243` | `Math.max(1, Math.min(Number(route.Timeout_s), …))`: blank `Timeout_s` cell → `Number('') = 0` → every call silently times out after **1 s**. | verified in source |
| B5 | MED | `webapp/server/Api_jobs.gs:455-462` | `ApiJobs_configValue_` uppercases values before `JSON.parse` → `safety_keywords` JSON gate fields corrupted (mixed-case stems). | agent + consistent with B7 |
| B6 | MED | `webapp/server/Api.gs:315` | `Api_knownOps_` reads OpsDedup positionally (`r[0]`/`r[2]`) while all other readers use header lookup — silently wrong after column reorder. | verified pattern |
| B7 | MED | `webapp/server/Api.gs:193-206` | `Api_writeLogs_` drops log rows on lock-busy (console.warn only). **Live evidence:** 5× "usage rows not written: LlmUsage lock busy" on 2026-12-22 — LLM usage/billing data lost despite the D192 batching fix. | verified in workbook |
| B8 | MED | `webapp/server/learning_hash_core.js` (via `Api_learning`) | `clhash.v1: string limit` errors 4× on 12-21/12-22 in live AppLog → the nightly learning review fails on real data. Input exceeds the hash's string limit; needs truncation/chunking upstream. | verified in workbook |
| B9 | MED | Config tab (workbook) | One Config value is a multi-line JSON that spilled into extra rows with an **empty Key** (`"rule": { "type": "object", …`), plus 7 `schema_empty_required` DQ rows for Config. The Key/Value one-row-per-key contract is broken on the live sheet. | verified in workbook |
| B10 | MED | Jobs tab (workbook) | 5 rows contain only `Job_ID` with no Type/Status → partial writes (likely a crash between append and fill-in). | verified in workbook |
| B11 | LOW | `webapp/client/runner.js:1985-1992` | `resume()` swallows a corrupt `tc.runner.v1` without clearing/quarantining it (queue.js does keep a `.corrupt` copy) → re-parse failure on every boot. | agent |
| B12 | LOW | `migration/import_history.py` | Seed/override CSVs read as `utf-8` instead of `utf-8-sig` — a BOM makes the first header `\ufeffDatum` and silently diverts rows to the "invalid" path. | agent |
| B13 | LOW | `webapp/server/llm_core.js:99` | `azure_ai/gpt-5.4-mini` price 0.0 special-cased in code — cost accounting silently wrong for that model. | agent |

**Deduplication in the live workbook:** OpsDedup contains `OP_pc-20261219-1s8k13e1nmr3os` **twice** (identical plan-review cache content) — empirical proof that the check-then-append race (B2 pattern) has already fired once.

---

## 3. Latency & scalability

| # | Sev | Location | Finding |
|---|-----|----------|---------|
| L1 | HIGH | `webapp/server/Api_learning.gs:1-20, 139-141` | `API_LEARNING_TABS` = 19 tabs, each read via `ApiJobs_readTable_(sh, sh.getLastRow())` — **full-tab reads including the unbounded Sets tab (1921 rows and growing)** — executed inside `ApiLearning_withContext_` (script lock) on every `api_bootstrap` (even cache hits, via `ApiLearning_cacheKey_`), every `api_planDay`, and planning jobs. Dominant per-request cost; serializes all writers. Fix: cache the derived context in CacheService keyed by a cheap version counter; read Sets through a bounded window. |
| L2 | MED | `webapp/server/Api.gs:345-362` | `Api_applyUpdate_` reads the entire key column of the target tab on every update op, then does one `setValue` per changed field under the batch lock. Fix: tail-window read + single range write. |
| L3 | MED | `webapp/server/Api_llm_routing.gs:140-156` | `api_saveRouting` holds the script lock across two live `UrlFetch` calls (model lists) — blocks every write/LlmUsage append for the fetch duration (UrlFetch has no default timeout). Fetch before locking. |
| L4 | MED | `webapp/server/Api_jobs.gs:176,224; Api_plan.gs:91; Api_proposals.gs:60-64,130; Api_learning.gs:17` | Full-tab read pattern `readTable_(sh, Math.max(sh.getLastRow(),1))` repeated in 7+ places against the file's own doctrine ("never a full-sheet read", Api.gs:5-7); OutlookDays read twice in one horizon job. |
| L5 | MED | `webapp/client/runner.js:1945-1948, 1564` | `render()` rebuilds `root.innerHTML` for the whole screen and re-inlines the full CSS string on every tap/state change. Fix: hoist `<style>`, patch per-card nodes. |
| L6 | MED | `webapp/client/runner.js:2010` | `input` handler persists the **whole session state** (`JSON.stringify(st)` to localStorage) on every keystroke. Debounce ~500 ms. |
| L7 | MED | `webapp/client/runner.js:1687-1706, 1893-1930, 2141` | Three sequential polling loops (`revTick` 20×4 s, `runAssess` 10×3 s per edit, `fuRun` 60×3 s re-entered by a 15 s interval → effectively unbounded background polling); closures don't re-check session-active state. Cap wall time, stop on `!isActive()`, prefer the existing job push trigger. |
| L8 | MED | `webapp/client/shot.js:340-356` | Upload chunks strictly sequential: each chunk = upload + up to 100 × 2 s polls → 9 screenshots ≈ 3 serial jobs, minutes of wall time. Parallelize/overlap. |
| L9 | MED | `webapp/client/screens.js:593-608` | `loadInbox()` serializes two independent reads; per tab switch 3+ separate `google.script.run` round trips. `Promise.all` + consider a batched endpoint. |
| L10 | LOW | `webapp/server/Api_jobs.gs:405-419` et al. | Config tab re-read up to 3× per LLM call (`ApiLlm_config_` → `Api_configRequired_` per key). One cached reader would remove most of it. |

---

## 4. Hardcoded configuration (doctrine: "defaults live only in the Config tab")

| # | Sev | Location | Finding |
|---|-----|----------|---------|
| C1 | MED | `.github/workflows/clasp-push.yml:124` + `webapp/.clasp.json:2` | Literal Apps Script **script id as fallback** in CI — a stale var/fork silently pushes to this project. Require `vars.CLASP_SCRIPT_ID`. |
| C2 | MED | `webapp/server/retention_core.js:19` | `LOG_RETENTION_DAYS = 14` in code; Config tab already has `applog_retention_days` — the constant should follow it. |
| C3 | MED | `migration/import_plan.py:22-64` | `HORIZON_ID = "HZ_tpl_20261110"`, horizon dates 2026-11-10…19 and per-template dates baked in; every re-run emits an accepted, long-expired horizon (confirmed: PlanHorizon To_Date = 2026-11-19, ~5 weeks past). Parameterize `--from <Friday>`. |
| C4 | MED | `webapp/client/Index.html:188,259; debug.js:158; flow.js:502; runner.js:575,2141-2143; shot.js:30,40,~265; screens.js:30,219` | Client timings/sizes scattered (`TIMEOUT_MS=25000`, poll intervals, `MAX_EDGE=1568`, `CHUNK=3`, base64 budget, `NL_BUDGET_MS_DEFAULT=8000`, `BODY_DUE_DAYS=8`, `HIST_MAX_WEEKS_BACK=26`). One `TIMINGS`/config module fed from bootstrap. |
| C5 | MED | `webapp/server/Api_jobs.gs:188-189` | Missing `time.cap.weekday/weekend` RuleParams silently fall back to `|| 60` (magic number) while `Api_plan.gs:131-137` throws `CONFIG_MISSING` for the same keys — inconsistent strictness for identical config. |
| C6 | LOW | `webapp/server/Api_llm.gs:90` | Default Gemini base URL hardcoded in code. |
| C7 | LOW | `migration/make_model_routing.py:16-41` | Models, timeouts, temperatures, EUR prices for all routing rows hardcoded in the generator and duplicated in the sheet; `Provider` empty on all live rows (code defaults `litellm`); `llm_core.js:99` special-cases one model's price in code. |
| C8 | LOW | `migration/make_manifest.py:7` | Hand-copied `KNOWN` tab list omits 8 newer tabs → `MANIFEST.csv` silently excludes them from upload verification. Derive from `import_history.OUT_TABS`. |
| C9 | LOW | `migration/last_load.py:31-67`, `make_upload_files.py:config_phase_e()` | Python re-implements `rules/lastLoad.js` (parity-tested — OK) and re-types Config values that exist in `import_history.CONFIG_SEED` — third copy of the same values. |

---

## 5. Redundancy & duplication

| # | Sev | Location | Finding |
|---|-----|----------|---------|
| R1 | MED | `Api.gs:291; Api_jobs.gs:405-419; Api_llm.gs:19,127; Api_research.gs:45; Api_settings.gs:39` | Config-tab parsing duplicated **7×** with drifting semantics (see B5/C5). Extract one shared reader with per-key options. |
| R2 | LOW | `Api.gs:417; llm_core.js:95; plan_review_core.js:30; proposal_core.js:34` | Four independent copies of `isTrue`. |
| R3 | LOW | `client/runner.js:39` vs `screens.js`; `shot.js:31` vs `screens.js:27,71` | Duplicated helpers/labels (`gymLabel`/`gymName`, `WEEKDAYS`/`DAY_LABELS`). Hundreds of German UI strings inline across modules (only safety.js centralizes texts). |
| R4 | LOW | `client/outlook.js:89-115` | Duplicated JSDoc block; `newOpId()` dead in the app path (test-only). |
| R5 | LOW | `migration/import_plan.py:~292` | Second `reorder_groups(rows)` call is a no-op. |
| R6 | LOW | `LLM-Modelle` tab | Non-schema manual reference sheet (18 rows, German) duplicating ModelRouting prices → third price source, drift risk. |

---

## 6. Legacy / deferred / dead code

| # | Sev | Location | Finding |
|---|-----|----------|---------|
| D1 | MED | `webapp/server/api_core.js:49-51` | 8 declared `OP_TYPES` return `NOT_IMPLEMENTED` (`exercise_skip/add/reorder`, …). Client writes `set_skip/set_add` instead. Prune or implement. |
| D2 | MED | `webapp/client/screens.js:786-831` | Dead readiness fallback path (chips + `saveReadiness()` + `readinessEffect()`, `LS_READY` cache, `tc:start-session` CustomEvent with no listener) — unreachable since Index.html passes `safetyOwnsReadiness:true`. |
| D3 | MED | `webapp/server/settings_core.js:128` | Routing-edit validator "deferred per D144, no endpoint yet" — deferred marker shipped in production. |
| D4 | MED | `migration/one-off tooling` | `make_manifest.py` / `verify_manifest.py` served the closed MIG-11 Drive upload (10.11.2026); `verify_manifest.py` hardcodes an outdated manifest path. Move to `oneoff/` or delete. |
| D5 | LOW | `webapp/server/screens_core.js:97-151, 377-407` | Legacy `weights[]` full-replace queue-op path kept alongside the typed-op path. |
| D6 | LOW | `webapp/server/Api.gs:214-223` | Legacy properties `TEST_SS_ID`/`SHEET_ID` still honored (M11 migration path) — fine, but log a removal decision/date. |
| D7 | LOW | `migration/import_history.py:~590` | No-op placeholder `if any(("min" in c.lower()) for c in ()):`. |
| D8 | LOW | Workbook | Legacy artifacts permanent in Sets: `Phase_Legacy="Mixed (…)"`, `Intensity_Raw="60.0"` semantics undefined vs `RPE`, `legacy_*` DQ flags (440+464), WeekOverride WO_001/2 rebooking artifacts. Harmless but should be documented as frozen. |

**Docs drift:** `migration/README.md:3` references `tools/training_tools.py` (actual: `fixtures/legacy-snapshot/tools/`); `handoff.md` describes `webapp/schema/importCsv.js` + `schema/test_import.js`, which no longer exist (now `kit_runner.js`/`migrateLive.js`); `gemini-handoff/` snapshot is 26.11, two releases behind, and its status claims don't all hold ("dead endpoints removed" vs D1, "hardcoded values removed" vs §4).

---

## 7. Workbook „Trainingscoach DB (MIG-05 Test)" — live-data findings

38 tabs; data through **2026-12-22** (this is a live snapshot, not the old MIG-05 seed). Row counts: Sets 1921 · Sessions 149 · Readiness 142 · BodyMetrics 68 · LlmUsage 284 · Jobs 162 · OpsDedup 1127 · EquipmentCatalog 285 · Exercises 110 · ExerciseMuscle 245 · ExerciseAlias 94 · ModelRouting 14 · Config 19+1 corrupt · Principles 8 · RuleParams 48. Empty: Prompts, HorizonTargets, Anchors, Profile, SafetyEvents, LearningExperiments.

| Sev | Finding |
|-----|---------|
| HIGH | **Prompts tab is empty** while `LlmUsage.Prompt_Version` is populated on 284 rows — verify prompts are actually seeded/loaded in this script project; if the runtime reads Prompts from the tab, LLM calls run without their configured system/user templates. |
| MED | ModelRouting gaps: no `AG-06-embed` route, no fallbacks for AG-01, AG-02, AG-04, AG-05-screen/synth (single-model, no fallback); `Provider` empty on all 14 rows (defaults to `litellm`). AG-09 now has 2 routes (previous seed gap fixed). |
| MED | `PlanHorizon` expired 2026-11-19; `HorizonTargets` completely empty → plan day generation is running off an expired horizon for >5 weeks. |
| MED | Config tab corrupt multi-line JSON row with empty Key (B9). |
| MED | DataQuality tab holds 500 rows (looks capped): 240× `ChangeLog schema_empty_required`, 125× `EquipmentCatalog schema_enum_violation`, 59× `Exercises schema_enum_violation` — large standing data debt nobody triages. |
| MED | OpsDedup duplicate Op_ID (B2's race, realized); 5 partial Job rows (B10); AppLog shows 240 warn / 25 error incl. LlmUsage lock-busy (B7) and clhash string-limit (B8); one data-validation rejection on Config cell C74. |
| LOW | `LLM-Modelle` sheet outside the 33-tab schema (R6). Sets header has all 42 schema columns (incl. `Feedback_Source`, `Substitution_Reason`) — the earlier import-CSV drift (40 vs 42) is fixed in this export. PlanSessions header matches TAB-11 (no Gym columns) — the older importer drift is resolved here. |
| LOW | No duplicate keys on Sets/Sessions/ChangeLog; IDs consistently prefixed; dates ISO. |

**Positive checks:** Sets/Sessions/ChangeLog duplicate-free; PlanSessions/Sets headers match `webapp/schema/tabs.json` in this export; BodyMetrics carries the migrated `ID..Note` layout (17 cols).

---

## 8. Platform, CI & hygiene

| # | Sev | Finding |
|---|-----|---------|
| P1 | MED | CI skips the riskiest pipeline: with `fixtures/legacy-snapshot` absent (always in CI), `pretest_seeds.js:16-23` exits 0 and the Python importers + their tests never run — CI green without ever exercising weight/RIR parsing, ID/merge semantics. Commit a small synthetic fixture or emit a loud `::warning` per skip. |
| P2 | MED | `kit_fresh_test.js:11` → `build_kit.js:liveMigrationData()` hard-reads `docs/webapp/handoff/upload/*.tsv`; missing dir = raw `ENOENT` fails the suite for environmental reasons. Guard + skip. |
| P3 | MED | `clasp push` deploys whatever `dist/` was last built locally (rootDir=dist, dist gitignored). Today in sync (verified), but nothing enforces it — add a CI/pre-push check that `node build.mjs` leaves a clean tree. Also note `build.mjs:88-91` special-cases `catalog_data.gs`/`report_data.gs` — easy to forget for future editor-only data files. |
| P4 | MED | `workflow_dispatch` on any branch runs the push step against the prod script project. Add a branch guard. |
| P5 | LOW | **Working-tree clutter (not repo bloat — verified: android/ has 0 tracked files, largest tracked blob is 224 KB):** `android/` contains only build outputs (`.gradle/`, `app/build/`, `local.properties` with a machine-specific SDK path), plus `training-coach.bundle` (7.2 MB, untracked+ignored) and `migration/__pycache__/` — none ignored at root (root has **no `.gitignore`**). Add a root `.gitignore` and delete/relocate the clutter. |
| P6 | LOW | `ApiJobs_llmForJob_` (Api_jobs.gs:487) swallows all errors into `[]` with bare `catch { }`. |
| P7 | LOW | `eslint.config.js:9-14` lints client modules with Node globals only; nothing enforces the "no raw document/window" contract. Add a `client/**` override with `no-restricted-globals`. |

---

## 9. What is healthy (verified, do not "fix")

- `dist/` exactly in sync with `client/`/`server/` sources today; no minifier, so the SR-2 line-join hazard class is structurally absent; `</script>`/`<!--` guarded at build time.
- Offline queue: persist-before-return, single-flight flush, opId idempotency, cross-tab tombstones — well built.
- No hardcoded URLs; all traffic via `google.script.run`.
- No event-listener leaks; escaping via `esc()`/`textContent` consistently applied.
- Repo *history* is lean (21 MiB pack, no large tracked binaries).

---

## 10. Prioritized refactoring plan

**Phase 1 — correctness & money (small diffs, each with a failing test first, per project rule):**
1. B2: lock `api_loadCheckWhy` dedup check+append atomically (reuse `ApiPlan_dedupRemember_` pattern).
2. B4: default blank `Timeout_s` (e.g. 50 s) + validate on routing save.
3. B3: try/catch (or server-side `JSON.stringify`) around the bootstrap `deep` parse.
4. B1: key volume rows by `Set_ID` instead of positional index; per-row try/catch around `buildVolumeInput`.
5. B7: make LlmUsage writes retry/queue instead of dropping on lock-busy (the live workbook proves loss).

**Phase 2 — latency:**
6. L1: cache the learning context in CacheService keyed by a version counter; bound the Sets read.
7. L3: fetch model lists before taking the lock in `api_saveRouting`.
8. L2/L4: replace the remaining full-tab reads with bounded tail windows; dedupe the double OutlookDays read.
9. L10: one shared, cached Config reader (also fixes R1/B5/C5 in one stroke).

**Phase 3 — client resilience & smoothness:**
10. L5/L6/L7: hoist CSS, debounce state persistence, cap poll loops.
11. L8/L9: parallelize shot chunks, `Promise.all` inbox reads.
12. C4: one client `TIMINGS`/config module.

**Phase 4 — hygiene & de-legacy:**
13. Root `.gitignore`; delete `android/` build clutter and `training-coach.bundle`; move one-off migration tools to `oneoff/`.
14. D1-D4: prune unimplemented op types, dead readiness path, deferred validator.
15. C1/C3: remove the CI script-id fallback, parameterize the plan horizon importer.
16. P1/P2: make CI actually run the importers on a synthetic fixture.
17. Sheet-side cleanup pass: repair Config tab (B9), clear partial Job rows, seed/verify Prompts, load missing ModelRouting fallbacks + AG-06-embed, regenerate the expired PlanHorizon, triage the DataQuality backlog.

**Not recommended:** any architectural change (bundle/module system, pure-core split, dist build) — these are the project's strengths.

---

## Supplement (2026-12-22, follow-up review): Tabs, modules, schema, LLM model catalog, plan necessity

### S1. Tab necessity (38 live tabs vs code)
- **Orphans (no code reference at all):** `Prompts` (prompts are inline constants), `Profile` (read path deferred), `Anchors` (code uses `Exercises.Is_Anchor`), `LLM-Modelle` (manual German reference sheet), `PlanHorizon` (never read at runtime; only migration seed + Start-tab hyperlink).
- **Legacy/doc-only:** `WeekOverride` (seeded by import_history, ignored by volumeWeek).
- **Write-only:** `ChatLog` (stored, never read back).
- **Read-only, no writer implemented:** `MuscleGroups`, `Gyms`, `Principles`, `ResearchQueries`, `SafetyEvents` (TcSafety keeps events client-side; server gate reads but nothing appends).
- **Phantom tabs (created by Admin_menu, unschema'd):** `Start`, `Wochenstatus`.
- Removal candidates: PlanHorizon, WeekOverride, LLM-Modelle (if replaced by ModelCatalog, see S4), Prompts/Profile/Anchors only if the deferred features stay dead.

### S2. Modules
All server `.gs`/`*_core.js` are compiled (build.mjs globs everything) and reachable; no dead module. `menuStart_` (Admin.gs) has no production caller (tests only) — editor-only or dead. `api_healthSyncDays` reachable only via the Android app path. `android/` is untracked build-output clutter (no root .gitignore); `training-coach.bundle` only locally excluded.

### S3. Schema validity (canonical: webapp/schema/tabs.json)
- Missing from schema entirely: `LLM-Modelle`, `Anchors` (flagged `schema_orphan_tab` by the menu check).
- Drift: BodyMetrics (`Source`/`Source_File_Id` in docs+retention+client validation, dropped from tabs.json/server truth); Sets.Import_Flag repurposed (parse flags vs legacy import reason); ExerciseAlias.Source enum drift (`catalog_review` vs enum); PlanSessions rows written by applyDailyPlan with empty required Plan_Kind/Status/Horizon_ID; SafetyEvents/Cycle.Gate_State defined+read but no writer exists. sheet-overview.md stale (35 tabs, removed fallbacks).

### S4. LLM model selection design (pre-fill Cost/Timeout/MaxTokens)
`api_listModels` already fetches live model IDs (10-min cache) but `LlmCore.parseModelList` discards everything except id/owner. Design: extend it to keep `pricing`/`context_length`/`max_completion_tokens` (OpenRouter `/api/v1/models` is public and exposes exactly these; LiteLLM `/model/info` for proxy-priced models), add `api_modelMeta(provider, model)` used by the routing editor to pre-fill Price_In/Out_per_1M (×1e6 from per-token USD, EUR via usd_eur), Max_Tokens (≤ max_completion_tokens), Timeout heuristic (clamp tokens/250, 15-120 s). Refresh monthly via job into a `ModelCatalog` tab (replaces manual `LLM-Modelle`), flag >20% price drift vs ModelRouting as DataQuality entry. Current prices already contradict the manual reference tab (e.g. gpt-6.2-sol 0.7/6 vs 2/10; gemini-flash-lite 0.03/0.3 vs 0.3/2.5 — 10x off).

### S5. Training plans vs autonomous planning
PlanHorizon is dead weight at runtime. PlanSessions is load-bearing as the exercise-template source (planDay fails without it). HorizonTargets is an optional prior with a working corridor fallback. The app plans autonomously: Cycle+OutlookDays → PlanCore.planDay → template pick → Readiness/RuleParams adjustments. Obsoleting plans fully = template-free anchor/pool builder + dropping HorizonTargets path + removing PlanHorizon from tabs.json.
