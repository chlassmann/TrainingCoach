# learn-gap-f (audit gap #8, e1RM plateau, D216)
- Status: done, PR https://github.com/chlassmann/TrainingCoach/pull/153 (not merged).
- Files: webapp/server/learning_core.js (new `plateau`, wired into `review`), webapp/tests/learning_plateau_test.js, docs/webapp/decided_rules.md (D216, CRLF).
- Tests: `npm run check` in webapp green (all test files, tsc, eslint, py); `node build.mjs` ok; `node --check` ok. Not run in a live Sheet.
- Review: /code-review high via fresh Sonnet subagent; fixed dedup id (stable per plateau), finished-sessions only, week fallback, try/catch isolation.
- Open: `plateau.weeks` / `plateau.tol_pct` are code defaults (3 / 1 %), not seeded in RuleParams. Plateau note is only released when no experiment candidate takes the run's single proposal slot.
