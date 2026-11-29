# pitfall-guards — status: done (branch claude/pitfall-guards-f8035d, commits up to 530c9b9; not merged/pushed)
Guards added (each fails on a planted violation): pitfalls 4, 8, 10, 11, 12, 13, 17, 18, 19, 22, 26, 32, 35, 39, 42, 43, 45, 46, 47 + kit/migration-out freshness.
Tests: `npm run check` in webapp (incl. both Python suites) green. Code review: Sonnet subagent on every step, findings fixed.
Done after the audit (user-approved, 850feb1): `warmup_line` rule/`Is_Warmup` removed (D125); horizon template reps from Rep_Min/Rep_Max; safeText on all Jobs/Proposals cells; budget month = sheet timezone; addendum gap dropped (Copilot/mobile upkeep off).
Done (530c9b9): Back-path test for the safety hint (fails on planted revert); P43 asserts a registered header was seen (fails when tracker unhooked).
Remaining weaknesses: New_Device=ja rows 07.-11.11. without hint (accepted); jobs ApiJobs_updateRow_ writes unsanitised values; P18 compares with previous row, not current_cycle.md; P32 is a count allowlist; migration/out freshness skips if folder absent; kit_fresh normalises line endings; some runner tests click unrendered controls (`unchecked`).
User checks (UI only harness-verified): docs/webapp/handoff/pitfall-guards-user-checks.md.
Proposed CLAUDE.md wording: reports/pitfall-guards-claude-md.md (CLAUDE.md untouched).
