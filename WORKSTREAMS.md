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
| MIG-41 Plan and review agents, stages 1+2 (jobs adapter, AG-02 repair loop + horizon, AG-03 review chain, deload, client job API, replay) | agent-41 | webapp/server/agents_core.js, review_core.js (new), Api_jobs.gs, llm_core.js (req.skipPrimary), tests/agents_core_test.js, tests/agents_stage2_test.js, tests/replay_plan_test.js, docs/webapp/handoff/MIG-41-user-checks.md (+ webapp/package.json test chain) | stages 1+2 built, `npm run check` green, NOT run in Apps Script, not committed | orchestrator: `/code-review high` in a fresh context; decide the open items in the handoff (weekly_review Kind, Api.gs FL-08 hook or client call, client wiring); then user checks |

## UI patterns (started 12.11.2026)
| Stream | Owner | Files (exclusive) | Status | Next |
|---|---|---|---|---|
| UI patterns P1-P22 (`docs/webapp/reference-ui-patterns.md`) | ui-patterns | step 1-2: webapp/server/api_core.js, Api.gs, tests; later: new chart module, runner.js/screens.js/flow.js/shot.js (blocked while foreign dirty changes), 07-frontend.md, decided_rules.md (blocked while dirty), CLAUDE.md pitfalls, docs/webapp/handoff/ui-patterns-user-checks.md | done 12.11.2026: steps 1-7 + gaps on master (D88-D97); not verified in browser/Apps Script | user runs docs/webapp/handoff/ui-patterns-user-checks.md | |
| Forms D86/D87 dropdowns + exercise order | forms session (Formulare vereinfachen) | master, d626bd6 committed, not pushed | awaiting user live checks (`docs/webapp/handoff/forms-d87-user-check.md`), walkthrough at block A | webapp/client/{picker,screens,runner,flow}.js, tests/client_*.js, decided_rules.md (D87) |
