# learn-gap-b (audit #9, missing RIR)
Status: done, PR https://github.com/chlassmann/TrainingCoach/pull/147 (not merged). Decision D211.
Files: webapp/server/review_facts_core.js, webapp/tests/review_facts_test.js, docs/webapp/decided_rules.md
Tests: new regression test failed first, then passed; npm run check (103 JS files ok, py ok), node build.mjs, node --check ok.
Review: fresh Sonnet subagent, no logic findings; CRLF issue it found was fixed. Not run: the literal /code-review skill (subagent review instead).
Other RIR consumers: review_core.js and plan_review_core.js already use numOrNull/numberOrNull; no change needed.
Open: D211 assumed next free (main max was D208, D209 B2, D210 #145); renumber if clashing. Not checked in a running app (pure server function).
