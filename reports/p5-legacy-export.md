# p5-legacy-export
Status: done, NOT committed. Branch `claude/recursing-bose-585f30` (worktree .claude/worktrees/recursing-bose-585f30).
Files: webapp/server/legacy_export_core.js (new), webapp/server/Api_export.gs (new, editor entry export_legacy_csv), webapp/tests/legacy_export_test.js (new), webapp/package.json (test chain), webapp/appsscript.json (+drive scope), docs/webapp/handoff/p5-legacy-export-user-checks.md.
Tests: legacy_export_test.js failed first (module missing), now green; `npm run check` exit 0; `python -I -m unittest discover -s tests` 67 OK. Round trip on 09-11.11.2026 rows: validate/unmapped/volume/last equal on a temp scratch union; training_log.csv untouched.
Review: Sonnet diff review, findings 1,2,3,4,6 fixed (only done/unplanned sets, warning for missing Sessions row, partial-window warning, _N file names, own RPE kept); #5 (correction without Set_No sorts first) not fixed, app copies Set_No.
Not verifiable without real Sheet/Drive: adapter (Drive folder lookup, createFile, Rules.isoDateCell on real cells), new `drive` scope consent (user decision, in handoff).
Open: Training_Phase fixed "Block 1"; run `npm ci` was needed in the worktree (node_modules not committed).
