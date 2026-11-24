# WORKSTREAMS (P3, started 10.11.2026)

Shared tree `master`, no worktrees; each stream owns only its files. Index.html, build.mjs, api_core.js, Api.gs are orchestrator-only (ask via report).

| Stream | Owner | Files (exclusive) | Status | Next |
|---|---|---|---|---|
| MIG-31 Session runner | agent-31 | webapp/client/runner.js, webapp/tests/client_runner.js, webapp/server/Api_runner.gs, webapp/server/runner_core.js | done, merged to master; P3 exit gate user-confirmed 10.11.2026 (handoff.md) | — |
| MIG-32 Today/Woche/Körper/Settings | agent-32 | webapp/client/screens.js, webapp/tests/client_screens.js, webapp/server/Api_screens.gs, webapp/server/screens_core.js | done, merged to master; P3 exit gate user-confirmed 10.11.2026 (handoff.md) | — |
| MIG-33 Safety gate | agent-33 | webapp/client/safety.js, webapp/tests/client_safety.js, webapp/tests/golden/safety_*.json | done, merged to master; P3 exit gate user-confirmed 10.11.2026 (handoff.md) | — |
| MIG-34 Screenshot import UI | agent-34 | webapp/client/shot.js, webapp/tests/client_shot.js, webapp/server/Api_shot.gs, webapp/server/shot_core.js | done, merged to master; P3 exit gate user-confirmed 10.11.2026 (handoff.md) | — |

After build: fresh-context review, then user home dry run and gym session (P3 exit gate).


## P4 (started 11.11.2026)
| Stream | Owner | Files (exclusive) | Status | Next |
|---|---|---|---|---|
| MIG-40 LlmGateway, Jobs core, routing seed | orchestrator | webapp/server/llm_core.js, Api_llm.gs, jobs_core.js, tests/llm_core_test.js, tests/jobs_core_test.js, migration/make_model_routing.py | built, `npm run check` green, NOT run in Apps Script | `/code-review high` fresh context, then user checks `docs/webapp/handoff/MIG-40-user-checks.md`; Jobs adapter (trigger, lock) comes with MIG-41 |
| MIG-41 Plan and review agents, stages 1+2 (jobs adapter, AG-02 repair loop + horizon, AG-03 review chain, deload, client job API, replay) | agent-41 | webapp/server/agents_core.js, review_core.js (new), Api_jobs.gs, llm_core.js (req.skipPrimary), tests/agents_core_test.js, tests/agents_stage2_test.js, tests/replay_plan_test.js, docs/webapp/handoff/MIG-41-user-checks.md (+ webapp/package.json test chain) | committed on master (FL-08 wired server + client, weekly_review = Kind report) | user checks `docs/webapp/handoff/MIG-41-user-checks.md` |
| MIG-42 Research job + AG-08 log parser | session mig42-research | branch claude/mig42-research-e1edf9 | merged into master 4793acc (14.11.2026); German-check exceptions d7dfede; NOT run in Apps Script | user checks `docs/webapp/handoff/MIG-42-research-user-checks.md` (AG-08 / AG-05-synth routes open) |
| MIG-43 AG-09 direct Gemini key | orchestrator | llm_core.js (Provider), handoff MIG-43 | done, vision check PASSED (both Gemini rows) | — |
| MIG-44 FN-18 + screenshot_extract + eval cases | session mig44-screenshot | branch claude/mig44-screenshot-78c9f2 | merged into master 3cf7294 (14.11.2026); NOT run against real Drive/Gemini | user checks `docs/webapp/handoff/MIG-44-user-checks.md` |
| MIG-45 German output check | worktree session | own worktree, branch claude/sharp-diffie-3bdb0f | committed f978efe on branch, reviewed, NOT merged, not run in Apps Script | merge on user's go; upload all dist/*.gs together |
| P5 export_legacy_csv | worktree session | own worktree, branch claude/recursing-bose-585f30 | committed a0c47dd on branch, reviewed, NOT merged; new `drive` scope needs user decision | user decision on scope, then merge (package.json test chain conflicts with MIG-45) |
| MIG-46 Drive `screens/` retention | session mig46-retention | branch claude/mig46-retention-521236 | merged into master 56b358d (14.11.2026); D108 = 14 days, fail-closed on unreadable Source_File_ID; NOT run against real Drive | user checks `docs/webapp/handoff/MIG-46-user-checks.md` |

**P4 exit gate** (weekly review + horizon proposal + accept, one full cycle): marked done by the user 14.11.2026.
Merge rule: worktree branches are merged into master only on the user's go (overlap risk: `webapp/package.json`, `build.mjs`, `Api.gs`).

## UI patterns (started 12.11.2026)
| Stream | Owner | Files (exclusive) | Status | Next |
|---|---|---|---|---|
| UI patterns P1-P22 (`docs/webapp/reference-ui-patterns.md`) | ui-patterns | step 1-2: webapp/server/api_core.js, Api.gs, tests; later: new chart module, runner.js/screens.js/flow.js/shot.js (blocked while foreign dirty changes), 07-frontend.md, decided_rules.md (blocked while dirty), CLAUDE.md pitfalls, docs/webapp/handoff/ui-patterns-user-checks.md | done 12.11.2026: steps 1-7 + gaps on master (D88-D97); not verified in browser/Apps Script | user runs docs/webapp/handoff/ui-patterns-user-checks.md | |
| Forms D86/D87 dropdowns + exercise order | forms session (Formulare vereinfachen) | master, d626bd6 committed, not pushed | awaiting user live checks (`docs/webapp/handoff/forms-d87-user-check.md`), walkthrough at block A | webapp/client/{picker,screens,runner,flow}.js, tests/client_*.js, decided_rules.md (D87) |

## Feedback 15.11.2026 (packages A-E, started 15.11.2026)
Decisions (user, 15.11.): body data per day = extend BodyMetrics (no new tab); 2.2 text first; post-session agent review ok, cheapest route via existing LiteLLM routing (no new proxy alias, user has no proxy access); device entity supplements GymEquipment (does not replace).
Decision IDs reserved per stream (avoid collisions): A/C/D = D110-D119, B = D120-D129, E = D130-D149.
CLAUDE.md "Known pitfalls" are edited only by the orchestrator on master; streams list proposed pitfalls in their report.
| Stream | Owner | Files (exclusive) | Status | Next |
|---|---|---|---|---|
| A progression + pattern validator, then C runner quick wins, then D notes split + superset decoupling | session runner-acd | branch claude/runner-acd-cd3253 | merged into master 30f8585 (16.11.2026, user go), checks green; D not run in browser | user checks docs/webapp/handoff/runner-acd-user-checks.md; open review items: superset cue per part, finishSummary counts |
| B body import (multi-file, per-day, new fields, plausibility) | session body-import | own worktree; shot.js, shot_core.js, Api_shot.gs, screens_core.js (body), BodyMetrics schema, `tools/training_tools.py` bodycheck, `data/body_metrics.csv` header (beide Legacy, siehe fixtures/legacy-snapshot/), weekly-review skill | merged into master 16.11.2026 (user go), checks green; NOT run live | user checks docs/webapp/handoff/body-import-user-checks.md |
Overlap: api_core.js / Api.gs / build.mjs / package.json may be touched by A and B. Note 16.11.: `tools/handoff_state.py` (Legacy, siehe fixtures/legacy-snapshot/) shows MIG-45 and P5 branches are already contained in master. Live branch state: `python -I tools/handoff_state.py` (Legacy, siehe fixtures/legacy-snapshot/).
| E specs | session e-specs | branch claude/e-specs-45fe49 | merged into master 15.11.2026 (docs only) | — |
| E wave 1: step 0 decideProposal + E-8 part 1 built; E-10 plain editor + E-7 post-review pipeline (post_review job, ReviewFactsCore, AG-11, notify mail) built 23.11. (D133/D134/D139-D141/D143) | session e-wave1 | branch claude/e-wave1-83082f (master merged in 16.11.) | E-10 + E-7 + wave-2 runner parts (E-10 prefill, E-7 report line/badge) done; E-6 + E-2.2 pure cores merged from child branches (D130-D132), runner wiring open | session e-wave1 + children e6-loadcheck-core/e22-nl-core (merged) | branch claude/e-wave1-83082f | `npm run check` exit 0 after merges, NOT reviewed in a fresh context, not live | reports/e-wave1.md, e10-outlook.md, e7-post-review.md; user checks E-10/E-7 |
| E wave 2: E-2.2, E-6, E-9, runner parts of E-7/E-10 | DONE 23.11.2026 (e-wave1 @ 29599ab): E-6 core+runner, E-2.2 core+server+client, E-9 core (Wave-2 UI offen: runner-hint + screens/picker), E-7, E-10 + runner parts; equipment catalog incl. Matrix + muscle-mapping validation | runner.js etc. | npm run check exit 0, migration 115 OK | separate environment |
| Pitfall guards (19 gaps from reports/pitfall-audit.md + generated-file freshness) | session pitfall-guards | own worktree, branch claude/pitfall-guards-*; tests/, migration/tests/, webapp/tests/, webapp/eslint.config.js, webapp/package.json, `tools/training_tools.py` (validate/append, Legacy, siehe fixtures/legacy-snapshot/), `.claude/hooks/post_write_training_log.sh` (Legacy, siehe fixtures/legacy-snapshot/) | MERGED 16.11.2026 into master; CLAUDE.md guards applied | report reports/pitfall-guards.md; orchestrator applies CLAUDE.md update on master |
| Pitfall guards: browser check of UI changes (safety.js, Index.html) | session pg-browser-check (Haiku) | own worktree from claude/pitfall-guards-*; read-only | done 16.11.2026 (3 PASS, 4 not verifiable) | report reports/pg-browser-check.md |
| Pitfall guards: merge probe vs master and e-wave1 | session pg-merge-probe (Haiku) | own worktree, throwaway branches; nothing kept | done 16.11.2026, result in E handoff | report reports/pg-merge-probe.md; result goes into the E handoff |
| D115 Movement_Pattern (one Exercises column replaces Pull_Pattern/Overhead_Triceps) | orchestrator (master) | tabs.json, kit/Code.gs, import_history.py, plan_core.js, agents_core.js, Api.gs, validatePlan.js, docs (D115) | built, `npm run check` green, in code review, NOT committed, live sheet/Apps Script not run | after commit: e-wave1 must merge master and regenerate kit + migration/out (no hand merge); user step A-1 in `runner-acd-user-checks.md` |


## Split von Legacy (17.11.2026)
Dieses Repo ist aus `Training Coach` (Legacy) abgetrennt (gefilterte Historie, Branches `master` und `claude/e-wave1-83082f`).
Legacy-Daten nur als Snapshot `fixtures/legacy-snapshot/`. Die Einträge oben nennen alte Pfade/Branches; andere Branches (MIG-45, P5 usw.) blieben im Legacy-Repo und sind hier nicht vorhanden.
