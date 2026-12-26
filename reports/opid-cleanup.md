Status: committed 91a0e88 on claude/opid-cleanup-f222f5 (from origin/main), not pushed. `npm run check` green (typecheck, lint, all node tests, py).
Files: server/{jobs_core,learning_core,api_core,review_core,research_core}.js, Api_{proposals,learning,shot,jobs}.gs, tests/{opid_conventions_test(new),api_proposals_test,client_shot_test}, docs/webapp/05-api-requirements.md (new section).
Tests failing-first: items 1, 2, 8. Review: sonnet subagent; fixed legacy OP_OP_ lookup (opIdIs). Left: one-time deploy windows (old learning-proposal-* ids, session_assess OP_OP_ keys not matched).
Item 3: no concrete cause found (all job writers write full-row copies); nothing changed. Item 4: in-batch and locked-read paths already dedupe; Api_knownOps_ ignores rows with empty Result_Json (possible re-append), unproven, nothing changed.
Open: Api_proposals.gs has 3 other `{8,64}` opId regexes not aligned (out of scope). Live Sheet/Apps Script not verifiable here. Items 5-7 documented only.
