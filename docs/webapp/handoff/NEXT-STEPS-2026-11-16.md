# What to do now (16.11.2026): bring A/B/C/D and the pitfall guards live, hand E over

Master contains packages A/C/D, B and the pitfall guards. None of it is live yet. The detail for every step is in the check files linked below; this list only gives the order.

## 1. Live sheet: new columns (before uploading code)
The import never changes existing headers, so this is manual.
1. **Exercises:** `runner-acd-user-checks.md` A-1, steps 1-3. Insert `Pull_Pattern` and `Overhead_Triceps` before `Rev`, then fill in the listed IDs.
2. **PlanSessions:** `runner-acd-user-checks.md` D-1, steps 1-2. Insert `Cue` before `Rev`, then split the notes per row as listed in `runner-acd-cue-review.md`.
3. **BodyMetrics:** `body-import-user-checks.md` section 1. Add headers Q1..V1 (`Days_Json` ... `Body_Fat_Pct_Avg`) and format column S as plain text.

## 2. Build and upload the whole bundle
```
cd webapp
npm run build
```
Upload **all** `webapp/dist/*.gs` plus `appsscript.json` in one go (never a partial upload), then deploy a new web-app version.

## 3. Check the schema once
Run `createSchema` in the Apps Script editor. Expected: no `header_mismatch` for Exercises, PlanSessions or BodyMetrics. If one appears, a header from step 1 is misspelled or in the wrong position.

## 4. Phone checks (at the next session)
- **Runner:** `runner-acd-user-checks.md` A-3, C-1..C-5, D-3 (progression prefill, RIR -/+, button row, "Nächste Übung", "Neu", superset solo sets, cue line).
- **Body import:** `body-import-user-checks.md` section 2 with the 10 sample screenshots.
- **Pitfall guards:** `pitfall-guards-user-checks.md` items 1-2 (hint line in the safety sheet, reload banner with queued writes).

Report each item as OK, or as "not OK: what you saw". Every failure becomes a regression test first, then a fix.

## 5. PC side
`python -I tools/training_tools.py bodycheck` after pasting the exported days into `data/body_metrics.csv` (`body-import-user-checks.md` section 3).

## 6. Hand E to the other environment (only when E continues there)
1. Copy `training-coach.bundle` from the repo root. It is rebuilt after every commit, so take the newest one.
2. Over there: `git clone training-coach.bundle "Training Coach"`, then `git checkout master`.
3. Open `docs/webapp/handoff/E-implementation-handoff.md` and follow "Next action": merge master into `claude/e-wave1-*`, fix the 2 step-0 bugs, then continue.

## 7. Decisions only you can make
- **`docs/webapp/08-migration-plan.md`** has uncommitted changes that are not from these sessions. Commit or discard them yourself.
- **Older sessions:** 9 merged worktrees still belong to unarchived sessions (MIG-42/44/45/46, P5, single-source, reusable-masks). Archive those sessions in the sidebar and their worktrees are removed too.
- **Locked folder:** `.claude/worktrees/pitfall-guards-f8035d` is a leftover folder that is already unregistered from git, and a running process still holds it. Delete it after closing that process (or after a reboot).
- **Optional:** add a git post-commit hook that runs `python -I tools/handoff_state.py --bundle`, so the bundle stays current without the orchestrator.
