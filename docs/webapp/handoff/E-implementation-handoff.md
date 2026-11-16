# Handoff: E implementation (features 2.2, 6, 7, 8, 9, 10) — takeover in a separate environment

Paused 15.11.2026 by the user. Specs approved, implementation barely started.

## Read first
1. `CLAUDE.md` (esp. Known pitfalls), global rules of the user (code review before commit, regression test per escaped bug, user checks in `docs/webapp/handoff/`).
2. `docs/webapp/specs/E-overview.md` — build order, decisions D130-D144, routing/cost, pitfall check. Then the spec of the step you build (`E-2.2`, `E-6`, `E-7`, `E-8`, `E-9`, `E-10`).
3. `WORKSTREAMS.md` (section "Feedback 15.11.2026") and `reports/e-wave1.md` (state of the paused session, written on pause).

## State
- Specs: on master (merge 99a1576). User answers 15.11.: build order accepted; D141 E-7 notify banner + MailApp; D142 same-model device links share after one confirmation; D143 "kein Training" always offers re-plan; D144 routing editor (E-8b) deferred.
- Wave 1 (step 0 `decideProposal` + Kinds, E-8 part 1, E-10 without runner prefill, E-7 without runner badge): local branch `claude/e-wave1-83082f`, paused. Only step 0 exists, as WIP commit `33ab818` (`npm run check` green, review NOT passed). Review found 6 issues incl. 2 confirmed bugs (accept ignores the reviewer's reject verdict via direct `api_decideProposal`; one over-limit horizon week blocks every horizon proposal): `reports/e-wave1-review-step0.md`. First action: fix those, rerun `/code-review high` on step 0, commit. Steps 1-3 not started. D130-D144 still to copy into `decided_rules.md` (only D131, D145 done). Details: `reports/e-wave1.md`.
- Wave 2 (E-2.2, E-6, E-9, runner parts of E-7/E-10): not started. Unblocked: packages A/C/D are merged into master (30f8585, D110-D114); build on the new `runner.js` (per-part superset repRange, Cue column, solo superset parts). Rebase/merge `claude/e-wave1-83082f` onto master first.

## Other branches (A/C/D and B merged; nothing running)
- `claude/runner-acd-cd3253` — merged into master 16.11.2026; packages A (progression bugs, pattern validator), C (runner UI), D (notes split, superset decoupling). Owns `runner.js`, `flow.js`, `webapp/rules/*`, `plan_core.js`, `validatePlan.js`, `migration/import_plan.py`.
- `claude/body-import-a6453a` — merged into master 16.11.2026; package B (body screenshots per day, BodyMetrics extension). Owns `shot.js`, `shot_core.js`, `Api_shot.gs`, BodyMetrics schema, `tools/training_tools.py bodycheck`.
- Unmerged older branches MIG-45 (`claude/sharp-diffie-3bdb0f`) and P5 (`claude/recursing-bose-585f30`) overlap `package.json`, `build.mjs`, `Api.gs`; merge only on the user's go.

## Constraints
- Decision IDs D130-D149 reserved for E (check with grep before adding to `decided_rules.md`).
- LLM routes only on existing aliases (AG-10 = copy of AG-01 rows, AG-11 = copy of AG-07); the user cannot configure the LiteLLM proxy.
- Only one writer per file set; shared files (`api_core.js`, `Api.gs`, `build.mjs`, `package.json`) edited minimally, merged by the orchestrator. Don't edit CLAUDE.md off master.
- Per step: tests, `npm run check` in `webapp/`, `/code-review high` in a fresh context, verify in browser preview, user checks to `docs/webapp/handoff/E-<n>-user-checks.md`. Never report stub-only paths as verified. Upload all `webapp/dist/*.gs` together.

## Getting the code there
The repo has no git remote. Transfer with a bundle created on this PC:
`git bundle create training-coach.bundle --all` → copy → `git clone training-coach.bundle "Training Coach"`.
Data files (`data/`) are part of the repo; the uncommitted `docs/webapp/08-migration-plan.md` edit is not (commit or copy separately).

## Next action
Read `reports/e-wave1.md`, check out `claude/e-wave1-83082f` (or branch from master), continue at the first unfinished step of wave 1. Start wave 2 only after A/C/D are merged into master.
