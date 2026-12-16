# What to do now (16.11.2026): bring A/B/C/D and the pitfall guards live, hand E over

Master contains packages A/C/D, B and the pitfall guards. None of it is live yet. The detail for every step is in the check files linked below; this list only gives the order.

Update 23.11.2026: commit `3b892b7` (D126, cherry-picks from the quarantined Copilot side track: plausibility auto-save in the body form, weekHistory fallback week + hint, scoped `.tc-version-value` in Einstellungen, Trend empty-state) is also in the bundle. Upload unchanged: all `webapp/dist/*.gs` + `dist/js/*.html` + `dist/Index.html` + `appsscript.json` in one go, never partial. Current build: BUILD_ID `8191a3ff8836`, RULES_HASH `01fe81ab…`.

## 1. Live sheet: new columns (before uploading code)
The import never changes existing headers, so this is manual.
1. **Exercises:** `runner-acd-user-checks.md` A-1, steps 1-3. Insert the single column `Movement_Pattern` before `Rev` and fill it from `upload/exercises_movement_pattern.tsv` (D115, replaces the two D112 columns).
2. **PlanSessions:** `runner-acd-user-checks.md` D-1, steps 1-2. Insert `Cue` before `Rev`, then fill `Cue` and `Notes` from `upload/plansessions_cue.tsv` with the formulas in the check file.
3. **BodyMetrics:** `body-import-user-checks.md` section 1. Rebuild the tab header to the flat per-day schema in `webapp/schema/tabs.json` (28 columns, no JSON/avg columns; `upload/bodymetrics_headers_Q1.tsv` is empty by design) and format `Measure_Date` (V) as plain text.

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
- ~~`docs/webapp/08-migration-plan.md` had uncommitted changes~~ resolved — working tree clean (27.11.2026).
- **Leftover folders:** `.claude/worktrees/pitfall-guards-f8035d` (locked by a running process) and `.claude/worktrees/mig42-review3-fbbbc2` are empty remains, already unregistered from git, of merged worktrees. Delete both by hand (after a reboot if still locked). Only `e-wave1-83082f` must stay.
- **Optional:** add a git post-commit hook that runs `python -I tools/handoff_state.py --bundle`, so the bundle stays current without the orchestrator.
