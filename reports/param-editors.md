# param-editors
Status: done, commit e59e111 on claude/festive-turing-4aaba7 (ff-merged 683dbd2 first), not pushed. Code review (fresh subagent) run, findings handled.
Files: server.mjs; client/{Index.html,flow.js,screens.js,params.js}; server/{api_core.js,Api_params.gs,param_core.js}; 11 test files (3 new).
Tests: run_all 118 files green (after review fixes: all touched files re-run), root node --test 12 pass, build ok; tsc only pre-existing errors (flow, runner, screens:416, api_ops_core, outlook_core, plan_core); webapp eslint not runnable (no node_modules in worktree). Clicked through all 9 pages in a stub-server browser harness; no console errors (real Apps Script not tested).
Open: (1) opId regenerated per click, so replay idempotency unused (same as api_saveConfig); (2) Config rows with blank/odd Type not editable; (3) Valid_From uses UTC day; (4) typed drafts lost on STALE_REV; (5) negative values rejected on purpose (safeText would quote them).
