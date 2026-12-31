# learn-gap-e (audit gap 4, D214)
Status: done, PR opened to main (not merged); commit on branch claude/learn-gap-e-cl03.
Files: webapp/server/learning_core.js, webapp/server/Api_learning.gs, webapp/tests/learning_core_test.js, docs/webapp/decided_rules.md.
Tests: npm run check (105/105 ok, py ok), node build.mjs, node --check. Review (high, fresh Sonnet): 3 important fixed.
Open: oscillation/washout guard compares Scope_Key exactly (exact vs coarse bypass); no applyRuntimeOverrides/planDay test for coarse key; not run in live app.
