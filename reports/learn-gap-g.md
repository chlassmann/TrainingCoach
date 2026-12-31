# learn-gap-g
Status: PR opened (not merged), branch learn-gap-g, D215.
Files: webapp/server/learning_core.js (skipPatterns, CL-08), webapp/server/plan_core.js (template filter), tests/learning_core_test.js, tests/server_plan_test.js, docs/webapp/decided_rules.md.
Tests: npm run check green, node build.mjs ok, node --check on edited js; Sonnet code review done, findings 1/3/7 fixed.
Open: renamed from CL-07 (plateau took it on main); review() can now return 2 proposals (1 learning + 1 skip); a unit whose whole template is hidden falls back to pool mode; not verified in live Apps Script/Sheet; shadow mode emits proposals like CL-02.
