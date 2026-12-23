# Handoff: Phase 0 done → Phase 1 (correctness fixes)

**Status update 2026-12-23:** all four Phase-0 commits are **pushed** (origin/main at 0da0c52). A follow-up fresh review (2026-12-23) corrected several items — P1-5 is rewritten below, and the CI skip-step/guard were hardened (see "Follow-up fixes").

## Done (Phase 0)
- ab187f7 ci: script-id literal removed (CLASP_SCRIPT_ID repo var required, fails loudly) + importer-skip visibility step (76 of 98 python tests currently skip without the private fixtures). Note: the guard prevents *accidental* pushes from forks only — the old literal script id remains visible in git history, so it is not a secrecy measure.
- 6afcc44 root .gitignore (dist, migration/out, /fixtures, webapp/.clasp.json, android build outputs, training-coach.bundle, .sunfire). Note: android build output was never tracked; the commit message's "109 MB" phrasing overstated this — it describes local working-tree clutter now being ignored.
- 4cd3670 docs: review + refactoring plan in docs/webapp/reviews/, status blocks in handoff.md + sheet-overview.md, untracked content versioned.
- Checks: npm run check green (83 JS test files via node tests/run_all.js + 98 python tests, 76 skipped), minify guard 0 FAIL on webapp/ and on .github/. Fresh-context review: 1 defect fixed (tab-count arithmetic in sheet-overview; the reviewer's "24 tabs" claim was wrong — verified 36 = TAB-01..TAB-36, lückenlos).
- Branch note: work was first committed on a stale local vibe/release-12.x branch (45 behind); moved to main, that branch reset to origin.

## Follow-up fixes (2026-12-23, follow-up review)
- CI: SCRIPT_ID guard moved into the first step (next to CLASP_DEPLOYMENT_ID, D202 style) — no CI minutes burned on npm ci/check before a missing variable fails the run.
- CI: importer-visibility step now FAILS when the suite did not run (missing "Ran <n> tests" or OK/FAILED verdict) instead of reporting "0 skipped" on a discovery failure; if:always() removed; parsing verified locally for both paths (98/OK/76 happy path; empty → exit 1 on failure path).
- CI: workflow now also triggers on .github/workflows/** changes (previously its own guard had never been executed by CI).
- .gitignore: /fixtures anchored, *.bundle added.
- Plan/review docs: P1-5 corrected (positional misalignment claim was wrong — both sides use tableObjects and drop blank rows identically; the real defect is the unguarded isoDateCell throw in buildVolumeInput at Api_plan.gs:80 plus the templates map at :51); plan IDs de-duplicated; line anchors replaced by symbols; P0-2 scope reduction recorded.
- Historical banner added to docs/webapp/plans/wp1-wp4-handoff-next-session.md.

## Decisions (binding, 2026-12-22)
WeekOverride remove · Prompts seed · Profile+Anchors remove · SafetyEvents remove gate read · HorizonTargets keep (Phase 2 must bound/cache its read) · OP_TYPES: implement all 8 (Phase 7, per-type confirmation first).

## Next: Phase 1 (failing test first, one commit each, npm check + minify guard each)
1. P1-1 api_loadCheckWhy atomic dedup — check-then-append in Api_llm.gs (api_loadWhy/check + append block around lines 291-313; race: no lock between the OpsDedup scan and the append). Reuse the ApiPlan dedup-remember pattern. Test: two same-opId calls → 1 LLM call, 1 OpsDedup row.
2. P1-2 blank Timeout_s → default ~50 s via a new Config key (llm_core.js, timeout clamp in the call path), log when defaulting.
3. P1-3 LlmUsage lock-busy retry (Api.gs, LlmUsage append helper); final failure → AppLog + DataQuality, not silent loss.
4. P1-4 guarded JSON.parse of the templated deep payload at bootstrap (Index.html, deep-parse block, ~line 305). Client test with malformed deep.
5. P1-5 (corrected): harden date parsing — wrap the Rules.buildVolumeInput call and the templates isoDateCell map in ApiPlan_buildInput_ so one unparseable Sets/PlanSessions date skips that row (DataQuality entry) instead of aborting the whole plan read. No re-indexing needed (both sides drop blank rows identically via tableObjects).
6. P1-6 clhash string-limit fix (learning_hash_core.js) — 4 live failures on 2026-12-22.
7. P1-7 applyDailyPlan (proposal_core.js): fill the required Plan_Kind, Status and Horizon_ID fields.

Rules: no // comments in minified/inline contexts (SR-2); minify guard + npm check + fresh-context review before each commit; push/deploy only with user approval.

## Open
- CLASP_SCRIPT_ID and CLASP_DEPLOYMENT_ID repo variables must exist in GitHub settings. Because the workflow now also triggers on workflow-file changes, the next push containing this workflow will run it — with missing variables it fails loudly (intended).
