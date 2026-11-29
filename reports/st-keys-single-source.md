# st-keys-single-source
Status: done, committed on branch claude/agitated-fermi-a04d6e (not merged). /code-review high run in fresh subagent, 5 findings fixed.
Files: server/plan_core.js (exports ALIAS, WEEKDAY_SPLIT), form_core.js (typeAliases, weekdaySplit), Api_forms.gs (BUNDLE_STALE guard, cache v2), review_core.js (exports SPLIT), client/picker.js (uses catalogue maps, frozen FALLBACK, LS key v2), client/screens.js (test hook), tests/client_picker.js, tests/server_plan_test.js, docs/webapp/decided_rules.md (D86 text).
Tests: npm run build + npm run check green (typecheck, lint, all suites). NOT checked in the running app.
Decided: RETRO_TYPES kept (values are logged Session_Type spellings; already via typeKey; drift test added). runner.js startInfo / flow.js dayCap = weekend time-cap rule, not the split: left alone.
Open: review_core.SPLIT is still a separate table (test-guarded equal to WEEKDAY_SPLIT, not derived). runner.js typeHtml keeps an inline stKey regex fallback. Deploy: upload all dist/*.gs together.
