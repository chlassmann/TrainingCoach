# Phase 1 Handoff — Correctness Fixes (P1-1 … P1-8)

**Date:** 2026-12-23 · **Base:** `fe1e33e` (phase 0 + review corrections) · **Status:** implemented, committed on local `main`, CI status: see run after push.

## Done (one commit each, failing test first)

| ID | Commit | Fix |
|---|---|---|
| P1-1 | `4bb7cb9` | `api_loadCheckWhy` atomic dedup: opId claimed under the script lock (pending claim row) **before** the billed AG-01 call; duplicates wait 8×250 ms then rule-fallback (`duplicate:true, llm:false`); finalize rewrites the claim in place after Op_ID re-verify (retention-drift guard); try/finally finalizes the rule answer on throw; corrupt `Result_Json` treated like pending. Fixes the live double-billing (OpsDedup held `OP_pc-20261219-…` twice). |
| P1-2 | `c869a80` | Blank/0/text/Date `Timeout_s` → `cfg.timeoutDefaultS` (new optional Config key `llm_timeout_default_s`) else 50 s — was a silent 1 s. Defaulting surfaced via a `warnings` array (task/alias/seconds only) logged by the adapter. |
| P1-3 | `9b16802` | LlmUsage lock-busy: retry (8000 + 2×2000 ms), final failure parks the billed rows in DataQuality (`Type other`, `Status open`, `Raw_Value` = usage JSON). Fixes 5 live losses on 2026-12-22. |
| P1-4 | `3181c0a` | Templated `deep` JSON.parse guarded at bootstrap (Index.html) — malformed deep degraded to a dead white screen, now to no deep link. |
| P1-5 | `9c1d77b` | Per-row date hardening (corrected B1, no re-indexing): `ApiPlan_dateSafeRows_` filters Sets/Sessions rows with unparseable Date/Week_Start (WARN, order preserved); PlanSessions templates use the horizon skip pattern; `setObjs[i]` guarded. One bad cell no longer aborts the whole plan read. |
| P1-6 | `4e51640` | clhash string limit: opt-in `truncateStrings` (deterministic, codepoint boundary + marker) at `snapshotId`/`canonicalJson`/`candidateId`/accept-rehash. Default path byte-identical — all 10 clhash spec vectors unchanged. Fixes 4 nightly-review failures on real data. |
| P1-7 | `51cc451` | `applyDailyPlan` fills the req columns: `Plan_Item_ID`/`Plan_Kind: daily`/`Status: planned`/`Horizon_ID: DAILY` (sentinel) — schema checker no longer flags applied day plans. |
| P1-8 | `579a53c` | **Android app removed entirely** (user decision 2026-12-23): `android/` + APK guide deleted, `.gitignore` block dropped, Android-only endpoint `api_healthSyncDays` removed (web client never called it). The health_sync **job pipeline stays** (web button + nightly Drive trigger). |
| Review fixes | `33cc2e9` | 6 verified findings from the fresh-context review: `ApiLlm_run_` wiring dropped `timeoutDefaultS` (silent ignore); truncation bound 2048→4096 (= spec limit ⇒ zero drift for existing hashes); accept-rehash missing opts; `Rev` (5th req column); `ApiProp_rowKey_` PlanSessions case (multi-exercise day plans were collapsed to ONE row — data-loss bug); DQ fallback append under one short lock try. |

## Decisions
- Truncation bound = 4096 = `LIMITS.stringBytes`: only previously-throwing inputs change → no stored hash invalidates (no TTL/migration needed).
- `Plan_Item_ID` = `DAILY_<sanitized proposalId>_<pos>`: retries idempotent, two plans for one date don't collide.
- Known/accepted: a hard kill between claim and finalize leaves the claim pending — that opId answers from the rule forever (no TTL), never re-bills.
- P1-8 scope (user decision 2026-12-23, final): **only the Android app goes — the Google Drive sync stays.** The health_sync pipeline (Drive import, nightly trigger, web "Sync" button via the health_sync job) remains fully functional; only the Android-only HTTP endpoint `api_healthSyncDays` was removed. The pipeline is NOT a retirement candidate — do not remove it in phase 4 or later.

## Open / Next
- Phase 2 (latency): `Api_learning.gs` 19 full-tab reads under the script lock; routing lock across HTTP fetches; client innerHTML/polling/stringify items (P2-7).
- Phase 3: config consolidation (~15 hardcoded defaults, 7 drifting Config parsers); `llm_timeout_default_s` into the Config tab of the live workbook.
- Phase 4: schema/workbook cleanup (tabs decision list already fixed: WeekOverride remove, Prompts seed, Profile/Anchors remove, SafetyEvents gate-read remove, HorizonTargets keep).
- Phase 5: LLM model catalog + online prefill (design grounded in the review).
- Phase 7: OP_TYPES (per-type confirmation with user first).
- Live workbook still to fix by hand: corrupt Config row (empty Key, multi-line JSON), ModelRouting missing AG-06-embed + fallbacks, price contradictions vs LLM-Modelle, 5 half-written Job rows, 500-row DataQuality backlog, expired PlanHorizon row.

## Verified
- `npm run check` green after every commit: 84/84 JS test files, python OK (skipped=76 without private fixtures), tsc clean, eslint clean.
- `minify_guard`: 0 FAIL.
- `write_paths` register updated (Api_llm.gs 4→7).
- Fresh-context reviews per commit (P1-1, P1-2) and for the whole phase (findings folded into `33cc2e9`).
