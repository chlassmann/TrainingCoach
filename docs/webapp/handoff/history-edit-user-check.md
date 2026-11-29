# User check: Vergangene Einheiten (Korrigieren / Nachtragen)

Why: new feature (D85). Only tested with Node and a fake DOM, never against the real Apps Script app and Sheet.

## Steps (after deploying the new web-app version)
1. Woche > Karte "Vergangene Einheiten": the current week opens, ‹ › switches weeks (up to 26 back).
2. Open a past session, tap "Ändern" on one set, change weight/reps/RIR, Speichern. Expect "korrigiert" next to the set.
3. Sheet tab `Sets`: a NEW row with `Supersedes_ID` = the old `Set_ID`; old row unchanged. Edit the same set again: its `Supersedes_ID` points to the first edit.
4. "Einheit nachtragen": date (TT.MM.JJJJ, yesterday or older), type, gym, 1 exercise with 2 sets, Nachtrag speichern.
5. Sheet: tabs `Sessions` (finished, `Block_Week` empty) and `Sets` have the new rows. Tab `Jobs`: NO new daily-plan job for this retro session.
6. Woche volume of that week includes the sets (an exercise name not in the alias map stays unmapped and does not count until assigned).
7. Import rows (Altdaten) show "schreibgeschützt", no "Ändern" button.
8. Airplane mode: save an edit, reconnect, row arrives once.

## Note
- Web-app edits do NOT land in `data/training_log.csv` (parallel run). For the CSV use skill `log-correction`.

## Verified in repo
- `npm run check` in `webapp/` (typecheck, eslint, history_test incl. planBatch round trip, FL-08 suppression).

## Not verified
- Live app / Sheet / real phone (steps above).
