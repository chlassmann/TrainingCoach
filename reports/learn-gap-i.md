# learn-gap-i (audit gap 6, D218)
Status: done, PR https://github.com/chlassmann/TrainingCoach/pull/156 (not merged).
Claim verified: no weekday-pattern learning existed. Hint only, planner untouched (no D209 overlap).
Files: webapp/server/outlook_core.js, Api_outlook.gs, client/outlook.js, tests (outlook_core, api_outlook, client_outlook), docs/webapp/decided_rules.md.
Tests: npm run check (105/105 + py), node build.mjs, node --check; /code-review high (Sonnet) run, findings fixed.
Open: button not clicked in running app; Api_outlook catch swallows errors silently (nit); expect trivial merge conflict in decided_rules.
