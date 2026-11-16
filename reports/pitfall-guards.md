# pitfall-guards — status: done (branch claude/pitfall-guards-f8035d, 5 commits, not merged/pushed)
Guards added (each fails on a planted violation): pitfalls 4, 8, 10, 11, 12, 13, 17, 18, 19, 22, 26, 32, 35, 39, 42, 43, 45, 46, 47 + kit/migration-out freshness.
Tests: `npm run check` (webapp; incl. both Python suites) green. Code review: Sonnet subagent, confirmed findings fixed except two test additions (below).
Not fixed, real findings: addendum lacks rule "Calf Raise immer im Supersatz mit Leg Press" (KNOWN_GAPS; needs Copilot pack rebuild); New_Device=ja rows 07.–11.11. without hint (WARN_FROM 12.11.); ghost field `Is_Warmup` in validatePlan.js; `Rep_Range`/`Reps` read in agents_core.js but PlanSessions has Rep_Min/Rep_Max; jobs_core has no safeText; budget-month key UTC (Api_llm.gs, Api_research.gs:156) vs sheet TZ (<=2 h skew).
Weaknesses: P18 compares with previous row, not current_cycle.md; P32 is a count allowlist; migration/out freshness skips if folder absent; kit_fresh normalises line endings; some runner tests click unrendered controls (marked `unchecked`).
Open review items: Back-path test for safety hint reset (code fixed, no test); P43 should assert a registered `cols` array was tracked.
User checks (UI only harness-verified): docs/webapp/handoff/pitfall-guards-user-checks.md.
Proposed CLAUDE.md wording: reports/pitfall-guards-claude-md.md (CLAUDE.md untouched).
