# Phase 2 — Latency (handoff)

Date: 2026-12-23 · Basis: refactoring plan 2026-12-22, Phase 2 (P2-1 … P2-8) · Status: **implemented, local main, NOT pushed** (push on user "push")

## Done (all on local main, in commit order)

| Commit | Item | What |
|--------|------|------|
| `0a2b122` | P2-1 | Api_learning: read paths out of the script lock, bounded reads, key cache |
| `bb8e968` | P2-2 | api_saveRouting: model fetches before the lock |
| `2a1182a` | P2-3 | Api_applyUpdates_: key lookup one pass (batched writes already existed, `ce40c75`) |
| `50b46c5` | P2-4 | Remaining hot-path full reads bounded + static gate `bounded_reads_test.js` |
| `1fa659b` | P2-5/6/8 | Client: CSS once, debounced keystroke save, parallel screenshot uploads |
| `4fd009e` | — | Test typecheck fix |
| `5c124f6` | review fixes | Window-slide invariant, write-path locking restored, flush off key paths, bump collision |

## Details

### P2-1 — learning context (the dominant cost)
- `ApiLearning_readTables_` now reads every learning tab as a **tail window** (`API_LEARNING_TAB_LIMITS`, mirrors the bootstrap constants: Sets 800, Sessions 200, Readiness 60, …). **ChangeLog is no longer pre-read** (it grows unboundedly; only the flush reads it, bounded 500).
- Split: `ApiLearning_readContext_` (pure read+compute, no lock) / `ApiLearning_flushPending_` (lock, re-reads LearningExperiments + ChangeLog bounded before appending → parallel readers cannot duplicate rows) / `ApiLearning_context_` (read+flush, used by the proposal-decide path, `hasLock`-aware).
- **Key paths are lock-free**: `ApiLearning_cacheKey_` (bootstrap), `ApiLearning_snapshotContext_` (batchWrite), `ApiLearning_runtime_` (plan day) never take the script lock. The context key is **cached in CacheService under the data version** (`Api_bumpVersion_` invalidates on every API write → hits are exact, not TTL guesses); mode is re-read fresh and must match the cached entry.
- **Write paths** (`ApiLearning_withContext_` → rememberPlan_/runJob_) keep read+compute **under the lock** (review: the verified stamp must see the locked state).
- The flush (pending outcome/invalidation rows) runs only on write paths and the nightly job — NOT on key paths (review: pending detection would have re-acquired the lock on every bootstrap).
- `Api_batchWriteImpl_` reads the snapshot context **before** its lock (cold key cache no longer extends the batchWrite lock hold).

### P2-2 — routing
`api_saveRouting` fetches the live model lists (litellm/gemini) **before** acquiring the script lock; the lock covers only the sheet rewrite. Test asserts fetch precedes lock.

### P2-3 — updates
Batched writes already existed (`ce40c75`, `Api_writeRowBlocks_`). Residual fixed: key-column scan per update → one pass over two maps (exact + date-part of ISO datetime cells); "last matching row wins" semantics preserved; dead `Api_updateKeyMatches_` removed. New test: datetime cell matched by plain date.

### P2-4 — sweep
- `Api_proposals`: capped reads (`API_PROP_TAB_CAPS`): Exercises 1000, ExerciseMuscle 1000, LearningExperiments 300, RuleParams 500. **HorizonTargets stays a full read deliberately** (retro horizon deltas must update old rows in place; marked `FULL-OK`, enforced by `api_proposals_test`).
- OutlookDays reads in `Api_plan`/`Api_jobs` bounded by `API_OUTLOOK_READ_ROWS` (200) — both are date-filtered (today / 14-day horizon).
- `bounded_reads_test.js` (static): no unbounded `ApiJobs_readTable_`/`getDataRange` outside an explicit allowlist or inline `FULL-OK:` marker; the learning limits map must cover every learning tab.

### P2-5/6/8 — client
- **CSS once**: `renderHtml` no longer inlines the stylesheet; `init` injects `<style id="tcr-css">` once per document (same pattern as exmap.js). `TcRunner.CSS` exported for tests.
- **Keystroke save**: weight input persists debounced (800 ms, `saveSoon`); every discrete action saves synchronously and flushes a pending debounce; `visibilitychange`/`pagehide` flush. The ops queue stays the durable record (a kill inside the debounce window can lose only the raw text of the currently typed weight).
- **Screenshot upload**: chunks upload with concurrency 2, then all jobs poll in parallel (concurrency 3) — total wall time ≈ slowest chunk instead of the sum; part results stay in part order; NOT_AVAILABLE still aborts everything.

### P2-7 — poll loops (verified, no change needed)
All client poll loops were already bounded by earlier commits; `client_poll_caps_test.js` now pins them: revTick 20×4 s, fuRun 60 polls, assess 10 tries, research 60×5 s, health-sync hidden-tab guard + stoppable, shot `maxPolls`.

## Review findings — resolution

Fresh-context review (`p2-review`, explore) on the full diff. Addressed in `5c124f6`:
- **HIGH (fixed)**: window slide would have flipped `currentBaselineRevision` for healthy experiments (`stale_revision` → permanent invalidation). `currentBaselineRevision` now treats any absent manifest row as **inconclusive** (keeps the stored revision); present-row content changes still invalidate. `revisionOfManifest` no longer includes absent rows.
- **MEDIUM (fixed)**: write-path read under lock restored; flush removed from key paths; snapshot context read before the batchWrite lock.
- **LOW (fixed)**: pre-existing `Rev` typo in the flush retry loop (`Before_Json` was lost); `Api_bumpVersion_` same-ms collision (sequence + random in the version string).
- **Accepted / documented**:
  - Proposal upserts and `ApiJobs_writeRow_` operate on tail windows (pre-existing semantics); LearningExperiments cap 300 is safe because only recent revs are ever updated.
  - `outlook_save` queue path uses a 200/800-row tail while `api_saveOutlook` reads full — OutlookDays grows ~1 row/day; revisit only if the tab ever approaches the window.
  - Debounce window: a hard app kill inside 800 ms can lose the *typed* (not yet confirmed) weight text; confirmed sets are ops and never lost.
  - Shot poll: a transient poll error still fails that chunk (same as before the refactor).

## Verified

- `npm run check` green: 86/86 test files, typecheck, eslint, build, dist in sync.
- Minify guard: 0 FAIL.
- Full-suite list includes the new tests: `bounded_reads_test.js`, `client_poll_caps_test.js`, plus new cases in `learning_adapter_test` (key cache), `learning_core_test` (window invariance), `api_write_batching_test` (date-key map), `api_llm_routing_test` (fetch-before-lock), `client_runner_test` (debounce, CSS once), `client_shot_test` (parallel upload order).

## Open / Next

- Phase 3 (config consolidation) is next per the plan.
- Live-workbook manual fixes still pending on the user's side (corrupt Config row, ModelRouting gaps, `llm_timeout_default_s`, DataQuality backlog).
- Measurement follow-up: compare AppLog latency fields (D155 per-op logging) for bootstrap/planDay before vs after deploy.
