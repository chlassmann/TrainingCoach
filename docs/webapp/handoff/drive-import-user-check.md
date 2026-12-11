# User check: Drive-CSV-Import (D177)

The Health Sync app keeps writing CSVs to its Drive folder; the web app imports them from there (FL-05b).
Not yet verified in the live project — run these steps once in the Apps Script editor of the live deployment:

1. **Script property setzen:** Project Settings → Script Properties → add `HEALTHSYNC_DRIVE_FOLDER_ID` = `1JEkgVSyYdOWEzTub0l2sDMIm-3ygfVcm` (the Drive folder of the Health Sync exports). Without it every run fails closed with an instruction in AppLog.
2. **Alle `webapp/dist/*.gs` hochladen** (`node build.mjs`, then `npx @google/clasp push -f`; only `dist/` is uploaded, see `docs/webapp/deploy.md`) — without this the functions do not exist in the live project and are NOT selectable in the editor's run dropdown.
3. **Trigger installieren:** in the editor's function dropdown (only parameterless functions are listed — `ApiDriveImport_run_(40)` is NOT runnable there) run `ApiDriveImport_installTrigger_` once (daily 06:00). Verify under Triggers: handler `ApiDriveImport_run_`.
4. **Backfill:** run the parameterless wrapper `ApiDriveImport_backfill_` once (imports the last 40 days). Check AppLog (`driveImport`): one line per run with files/ops/result statuses; BodyMetrics gets rows with `Source = healthsync` and `Source_File_ID = drive:...`.
5. **Live-Sheet:** the `Source` column of `BodyMetrics` now allows the enum value `healthsync` (tabs.json TAB-16, kit regenerated) — extend the column's data validation in the live sheet if it is restricted to `manual,screenshot`.
6. **Daily check:** after the first automatic run, AppLog shows the `driveImport` INFO line; a re-run over unchanged CSVs produces only `duplicate` results (no new rows).

Expected mapping: Gewicht CSV → `weight`/`bodyFat`; Ernährung CSV → daily sums `kcal`/`protein`/`carbs`/`fat`; Schlaf CSV → `sleep` + stage minutes + `sleepQuality`; Schritte CSV → `steps`. Puls, Sauerstoffsättigung, Verbrannte Energie are skipped (no `Days_Json` field).
