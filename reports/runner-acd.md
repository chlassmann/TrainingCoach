# runner-acd follow-up (D review items 5, 6)
Status: done, merged master first (4080fbb), fix = f9cf55c on claude/runner-acd-cd3253; not merged into master. Earlier: A 7d82177, C a03499c, A-fix 820da3f, D d229ab1 (merged as 30f8585).
Fix: superset cue is now "<part name>: <cue> | ..." (plan_core.js planDay + runner.js makeSuperset); finishSummary and abortConfirmText count sets per part (full superset round 2, solo round 1). No new decision, tabs.json/screens.js/decided_rules.md untouched.
Tests: regression tests failed first, then passed; npm run check exit 0 (after regenerating stale migration/out seeds for master's BodyMetrics), python -I -m unittest discover -s tests OK (67), -s migration/tests OK (97).
Review: /code-review high (Sonnet subagent) run; one finding (abort text counted rows) fixed. User checks: D-3 in docs/webapp/handoff/runner-acd-user-checks.md extended (cue names part, summary counts per part).
Open: not run in a browser/on the phone; no server-side safeText/length cap on cue (Cue only enters via seed import).
