# learn-gaps-c (audit #3, learning off by default)
Status: done, committed 2e972b3 on branch learn-gap-c-counter (pushed; no PR opened, not merged). Decision D212.
Files: webapp/server/learning_core.js, Api_settings.gs, webapp/client/settings.js, screens.js, migration/import_history.py, tests (api_settings, client_settings, learning_core), docs/webapp/decided_rules.md
Tests: `npm run check` in webapp: 105 JS files ok, py 96 ok (76 skipped).
Review: fresh subagent review (high); findings on window size, line endings, 24 constant fixed. Literal /code-review skill not run.
Open: not checked in a running app (UI counter in Einstellungen unverified visually); live sheet keeps its existing learning_mode until user sets it; D212 numbering assumed (D211 is in PR #147).
