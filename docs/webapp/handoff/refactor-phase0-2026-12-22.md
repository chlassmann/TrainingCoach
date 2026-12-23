# Handoff: Phase 0 done → Phase 1 (correctness fixes)

## Done (Phase 0, commits on local main, NOT pushed)
- ab187f7 ci: script-id literal removed (CLASP_SCRIPT_ID repo var required, fails loudly) + importer-skip visibility step (76/98 python tests currently skip without private fixtures).
- 6afcc44 root .gitignore (dist, migration/out, fixtures/, .clasp.json, android build outputs, bundle, .sunfire).
- 4cd3670 docs: review + refactoring plan in docs/webapp/reviews/, status blocks in handoff.md + sheet-overview.md, untracked content versioned.
- Checks: npm run check green (73 js files + 98 py, 76 skipped), minify_guard 0 FAIL on webapp/.github. Fresh-context review child: PASS (1 defect fixed: tab-count arithmetic in sheet-overview; reviewer's "24 tabs" claim was wrong, verified 36 = TAB-01..36 lückenlos).
- Note: work was originally committed on stale branch vibe/release-2026.12.x (45 behind); moved to current main, stale branch reset to origin. Local main is 3 commits ahead of origin/main — NOT pushed (user approval required; CI note: push will fail clasp-push unless repo variable CLASP_SCRIPT_ID is set in GitHub settings!).

## Decisions (binding, 2026-12-22)
WeekOverride remove · Prompts seed · Profile+Anchors remove · SafetyEvents remove gate read · HorizonTargets keep (Phase 2 must bound/cache its read) · OP_TYPES: implement all 8 (Phase 7, per-type confirmation first).

## Next: Phase 1 (failing test first, one commit each, npm check + minify_guard each)
1. P1-1 api_loadCheckWhy atomic dedup (Api_llm.gs:262-284; reuse ApiPlan_dedupRemember_ pattern, Api_plan.gs:200-216). Race test: two parallel same-opId calls → 1 LLM call, 1 OpsDedup row.
2. P1-2 blank Timeout_s → default ~50 s via Config key (llm_core.js:243), log when defaulting.
3. P1-3 LlmUsage lock-busy retry (Api.gs ~193-206); final failure → AppLog+DataQuality, not silent loss.
4. P1-4 Index.html:301 guarded JSON.parse for deep; client test with malformed deep.
5. P1-5 Api_plan.gs:74-88 key volume rows by ID not position; per-row try/catch + DataQuality instead of abort.
6. P1-6 clhash string-limit fix (learning_hash_core.js); 4 live failures on 2026-12-22.
7. P1-7 applyDailyPlan: fill required Plan_Kind/Status/Horizon_ID (proposal_core.js ~359).
Rules: no `//` comments in minified/inline contexts (SR-2), minify_guard before commit, fresh-context review child before commit, push/deploy only with user approval.

## Open
- CLASP_SCRIPT_ID repo variable must be created in GitHub settings before next push (CI now requires it).
- Whether to push Phase 0 commits to main: user decision.
