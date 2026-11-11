# WORKSTREAMS (P3, started 10.11.2026)

Shared tree `master`, no worktrees; each stream owns only its files. Index.html, build.mjs, api_core.js, Api.gs are orchestrator-only (ask via report).

| Stream | Owner | Files (exclusive) | Status | Next |
|---|---|---|---|---|
| MIG-31 Session runner | agent-31 | webapp/client/runner.js, webapp/tests/client_runner.js, webapp/server/Api_runner.gs, webapp/server/runner_core.js | built, integrated, in review | fresh-context review (reports/review-p3.md) |
| MIG-32 Today/Woche/Körper/Settings | agent-32 | webapp/client/screens.js, webapp/tests/client_screens.js, webapp/server/Api_screens.gs, webapp/server/screens_core.js | built, integrated, in review | fresh-context review (reports/review-p3.md) |
| MIG-33 Safety gate | agent-33 | webapp/client/safety.js, webapp/tests/client_safety.js, webapp/tests/golden/safety_*.json | built, integrated, in review | fresh-context review (reports/review-p3.md) |
| MIG-34 Screenshot import UI | agent-34 | webapp/client/shot.js, webapp/tests/client_shot.js, webapp/server/Api_shot.gs, webapp/server/shot_core.js | built, integrated, in review | fresh-context review (reports/review-p3.md) |

After build: fresh-context review, then user home dry run and gym session (P3 exit gate).


## P4 (started 11.11.2026)
| Stream | Owner | Files (exclusive) | Status | Next |
|---|---|---|---|---|
| MIG-40 LlmGateway, Jobs core, routing seed | orchestrator | webapp/server/llm_core.js, Api_llm.gs, jobs_core.js, tests/llm_core_test.js, tests/jobs_core_test.js, migration/make_model_routing.py | built, `npm run check` green, NOT run in Apps Script | `/code-review high` fresh context, then user checks `docs/webapp/handoff/MIG-40-user-checks.md`; Jobs adapter (trigger, lock) comes with MIG-41 |
