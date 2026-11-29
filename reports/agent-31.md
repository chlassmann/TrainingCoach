# agent-31 MIG-31 Session runner: DONE (code + node tests), NOT run on a device
- BLOCKER for gym run: bootstrap().session is null (no plan generator). Runner starts ad hoc ("+ Uebung") until Api.gs fills `session` in the shape of the Plan typedef at the top of client/runner.js (exercises with slotId/exerciseId/gymBound/sets or parts+rounds, repRange, targetRir, topSet).
- Files: webapp/client/runner.js, webapp/tests/client_runner.js (17 tests; every op validated through ApiCore.validateOp). No Api_runner.gs/runner_core.js (bootstrap.last covers history).
- package.json "test": append ` && node tests/client_runner.js`.
- Entry: TcRunner.init(ctx) auto-resumes persisted state (tc.runner.v1); TcRunner.start({gymId, timeBudgetMin, plan}) for Heute. Runner root shows its own "Training starten" card when idle.
- Index.html issue: `var lastBoot = null;` runs after the cached showBootstrap, resetting it; runner reads ctx.bootstrap() lazily and falls back to tc.bootstrap.v1.
- Server limits: exercise_skip/add/free_text unimplemented -> skip exercise = set_skip per set, add exercise = set_add per set with exerciseId '' + notes "unmapped"; set_edit forces status done (editing a set_add drops "unplanned").
- Decisions: finish sheet skipped -> one empty session_finish once all sets done; Save always sends session_finish; "Gerät bekannt" toggle for gym-bound single exercises only (default new if no last entry at gym, or plan.newDevice).
- Tests: node tests/client_runner.js green; typecheck/eslint clean for my files; npm run check ran (other-stream failures not mine).
- Untested on device: touch targets, offline reload, rest timer, sheet layout, Rules global load order (runner needs Rules before first tap).
