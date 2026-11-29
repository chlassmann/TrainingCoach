# pg-merge-probe

Status: done. Nothing kept: probe branches deleted, no commits, no resets or pushes of existing branches.

Probe 1 (pitfall-guards 444f832 into main 87209be): clean, no conflicts. Probe merge aborted.
Probe 2 (pitfall-guards 444f832 into e-wave1 a1d05f6): one conflict, `webapp/package.json` `test` chain only. `build_kit.js`, `api_core.js`, `decided_rules.md` auto-merged without conflict.
Resolution used for the probe (union): e-wave1 chain + `kit_fresh`, `write_paths`, `field_reads`, `today_guard`, `no_dialog_scan` tests + `check:py` in `check`. Regenerated `kit/Code.gs`, `migration/out/*` (no hand-merge).
Checks on the union: all webapp test files pass except `tests/write_paths_test.js`; typecheck, lint, Python `tests` (99) and `migration/tests` pass.
New-guard failure on E code: `write_paths_test.js`: `Api_proposals.gs` has 3 sheet writes in an unregistered file (`setValues` line 33, `ApiJobs_appendRow_` x2). Fix on E side: register it and confirm safeText/ApiJobs_cell_ on the free-text path.
Open: pitfall-guards branch moved to 43e1ca5 after the probe; rerun the probe on the current tip before handoff. Probe merge regenerated `kit/Code.gs` and `appsscript.json` (CRLF warnings) — check line endings before committing regenerated kit files.
Note: the brief said `master`; the repo's default branch is `main`.
Location: written to the worktree (write hook blocked the base-checkout path); copy to `C:\Claude\Private\Training Coach\reports\` if the orchestrator reads the base checkout.
