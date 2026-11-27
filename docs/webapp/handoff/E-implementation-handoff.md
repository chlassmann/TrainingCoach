# Handoff: E implementation (features 2.2, 6, 7, 8, 9, 10) — takeover in a separate environment

Paused 15.11.2026 by the user. **HISTORICAL since 23.11.2026: everything below is merged into master (merge 77b7f7b, Deploy @51; follow-ups D148-D153 since) — kept for context only.**

## Live state (never copy hashes into this file)
Run `python -I tools/handoff_state.py` — it prints master, every tracked branch (merged yes/no, ahead/behind, last commit) and uncommitted files. Branch heads, merge status and the bundle come from git, not from this text. Test `TestHandoffStaysCurrent` fails if this file carries commit hashes.

## Read first
1. `CLAUDE.md` (esp. Known pitfalls), the user's global rules (code review before commit, regression test per escaped bug, user checks in `docs/webapp/handoff/`).
2. `docs/webapp/specs/E-overview.md` — build order, decisions D130-D144, routing/cost, pitfall check. Then the spec of the step you build (`E-2.2`, `E-6`, `E-7`, `E-8`, `E-9`, `E-10`).
3. `WORKSTREAMS.md` (section "Feedback 15.11.2026"), `reports/e-wave1.md`, `reports/e-wave1-review-step0.md`.

## State
- Specs on master. User answers 15.11.: build order accepted; D141 E-7 notify banner + MailApp; D142 same-model device links share after one confirmation; D143 "kein Training" always offers re-plan; D144 routing editor (E-8b) deferred.
- Wave 1 (step 0 `decideProposal` + Kinds, E-8 part 1, E-10 without runner prefill, E-7 without runner badge) is on branch `claude/e-wave1-*`. Master (packages A/C/D and B) is already merged into it; checks green after that merge. Step 0 is a WIP commit; its review found 6 issues incl. 2 confirmed bugs (accept ignores the reviewer's reject verdict via direct `api_decideProposal`; one over-limit horizon week blocks every horizon proposal). Steps 1-3 not started. D130-D144 still to copy into `decided_rules.md` (only D131, D145 done).
- Step 1 (E-8 part 1, D146) is built on this branch: Darstellung (per-device localStorage, CSS vars on <html data-theme/data-size/data-buttons>, dark palette contrast-tested) + Trigger card (api_getSettings/api_saveConfig on the six Config keys, settings_core.js + Api_settings.gs); E-8b routing editor stays deferred (D144), Anchors later. User checks: `E-8-user-checks.md`.
- Wave 2 (E-2.2, E-6, E-9, runner parts of E-7/E-10): not started, unblocked. Build on the new `runner.js` (per-part superset repRange/targetRir, `PlanSessions.Cue`, solo superset parts, D110-D114).
- Packages A/C/D and B, including the fix of the two D review items (superset cue per part, finishSummary counts), are merged into master. The E branch is behind master (D fixes, pitfall guards; the script shows how far): merge master into it first.
- Pitfall guards (branch `claude/pitfall-guards-*`) are merged into master: guard tests, freshness tests for generated files, `check:py` inside `npm run check`. Probe merge into e-wave1 (`reports/pg-merge-probe.md`): only `webapp/package.json` test chain conflicts (take the union: E tests + new guard tests + `check:py`); regenerate kit/`migration/out`. On that union `webapp/tests/write_paths_test.js` fails on E's `Api_proposals.gs` (3 sheet writes in an unregistered file): register the file and route free text through `ApiCore.safeText`/`ApiJobs_cell_`.

## Constraints
- Decision IDs D130-D149 reserved for E; D115-D119 for runner-acd follow-ups (grep before adding).
- LLM routes only on existing aliases (AG-10 = copy of AG-01 rows, AG-11 = copy of AG-07); the user cannot configure the LiteLLM proxy.
- One writer per file set; shared files (`api_core.js`, `Api.gs`, `build.mjs`, `package.json`) edited minimally. Don't edit CLAUDE.md off master.
- Guards on master that new E code must pass (CLAUDE.md "Known pitfalls" names each): every server file that writes cells is registered in `webapp/tests/write_paths_test.js` and writes free text through `ApiCore.safeText`; rule/mapper field reads must be `tabs.json` columns (`field_reads_test.js`); "today"/"this month" never from UTC `toISOString()`: server `Utilities.formatDate(..., timeZone, ...)`, client `isoToday()` (`today_guard_test.js`); no `window.confirm/alert/prompt` (eslint `no-alert`, `no_dialog_scan_test.js`); runner tests may only click rendered controls (`assertRendered`). New decision IDs: grep first (D125 is taken by pitfall guards; E stays in D130-D149).
- Commit gate: `npm run check` in `webapp/` (now runs both Python suites via `check:py` and the freshness tests for generated files); before a merge also run `python -I -m unittest discover -s tests` AND `-s migration/tests` explicitly if `check:py` is missing on the branch; `/code-review high` in a fresh context; browser preview; user checks to `docs/webapp/handoff/E-<n>-user-checks.md`. Generated files (`webapp/schema/kit/Code.gs`, `migration/out/*`) are regenerated on merge conflicts (`node webapp/schema/build_kit.js`, `python -I migration/import_history.py`, `python -I migration/import_plan.py`), never hand-merged. Upload all `webapp/dist/*.gs` together.

## Getting the code there
The repo has no git remote. `training-coach.bundle` in the repo root (git-ignored locally) holds all refs; rebuild it after every commit or merge with `python -I tools/handoff_state.py --bundle` (the orchestrator does this as its last step; a git post-commit hook can automate it). Copy it, then `git clone training-coach.bundle "Training Coach"` and `git checkout master`. Uncommitted files (listed by the script) are not in the bundle.

## Next action
Run `python -I tools/handoff_state.py`, check out `claude/e-wave1-*`, merge master (resolve as in the pitfall-guards bullet above, register `Api_proposals.gs` in `write_paths_test.js`) **16.11. D115 (master): `Exercises.Pull_Pattern`/`Overhead_Triceps` became one column `Movement_Pattern` (touches `tabs.json`, `kit/Code.gs`, `import_history.py`, `plan_core.js`, `agents_core.js`, `Api.gs`, `validatePlan.js`). E code must not read the old fields; after merging master regenerate the kit with `node webapp/schema/build_kit.js` and `python -I migration/import_history.py`, never hand-merge them.**, fix the 2 confirmed step-0 bugs (`reports/e-wave1-review-step0.md`), rerun `/code-review high` on step 0, commit, then continue with step 1 (E-8 part 1).
