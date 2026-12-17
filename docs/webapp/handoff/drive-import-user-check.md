# User check: Drive-CSV-Import (D177)

The Health Sync app keeps writing CSVs to its Drive folder; the web app imports them from there (FL-05b).
Not yet verified in the live project — run these steps once in the Apps Script editor of the live deployment:

1. **Script property setzen:** Project Settings → Script Properties → add `HEALTHSYNC_DRIVE_FOLDER_ID` = `1JEkgVSyYdOWEzTub0l2sDMIm-3ygfVcm` (the Drive folder of the Health Sync exports). Without it every run fails closed with an instruction in AppLog.
2. **Alle `webapp/dist/*.gs` hochladen** (`node build.mjs`, then `npx @google/clasp push -f`; only `dist/` is uploaded, see `docs/webapp/deploy.md`) — without this the functions do not exist in the live project and are NOT selectable in the editor's run dropdown.
3. **Trigger installieren:** im Editor-Dropdown (nur parameterlose Funktionen OHNE `_`-Suffix erscheinen dort — `ApiDriveImport_run_(40)` ist NICHT wählbar) **`ApiDriveImport_installTrigger`** einmal ausführen (daily 06:00). Verify under Triggers: handler `ApiDriveImport_run_`.
4. **Backfill:** die parameterlose Hülle **`ApiDriveImport_backfill`** einmal ausführen (importiert die letzten **14 Tage** in einem sicheren Lauf; im Dropdown sichtbar, weil ohne `_`-Suffix). Für die volle Historie danach **`ApiDriveImport_backfill40`** (40 Tage, schreibt in Wochen-Chunks à 5 Wochen — bei Timeout einfach erneut ausführen, bereits importierte Wochen deduplizieren über die opId). Check AppLog (`driveImport`): one line per run with files/ops/result statuses; BodyMetrics gets rows with `Source = healthsync` and `Source_File_ID = drive:...`.
5. **Live-Sheet:** the `Source` column of `BodyMetrics` now allows the enum value `healthsync` (tabs.json TAB-16, kit regenerated) — extend the column's data validation in the live sheet if it is restricted to `manual,screenshot`.
6. **Daily check:** after the first automatic run, AppLog shows the `driveImport` INFO line; a re-run over unchanged CSVs produces only `duplicate` results (no new rows).

Expected mapping: Gewicht CSV → `weight`/`bodyFat`; Ernährung CSV → daily sums `kcal`/`protein`/`carbs`/`fat`; Schlaf CSV → `sleep` + stage minutes + `sleepQuality`; Schritte CSV → `steps`. Puls, Sauerstoffsättigung, Verbrannte Energie are skipped (no `Days_Json` field).


# User check: manueller Health-Sync mit Tagesauswahl + Körper-Verlauf (D178)

1. **Alle `webapp/dist/*.gs` hochladen** (wie oben, Schritt 2) — ohne neues Bundle existiert `api_healthSyncDays` nicht im Live-Projekt.
2. **Manueller Sync im Tag (Heute):** Tab „Heute“ → Karte „Health-Sync“: Checkboxen der letzten 14 Tage (Default letzte 3 Tage) → „Synchronisieren“. Erwartung: Meldung „X von Y Tagen mit Daten synchronisiert“, danach sind die Werte im Körper-Tab sichtbar; im AppLog eine `healthSyncDays` INFO-Zeile. Gegenprobe: einen Tag abwählen, der im Drive CSVs hat → landet nicht in BodyMetrics; danach wieder anhaken → landet (D121-Merge, `Source = healthsync`).
3. **Körper-Tab Verlauf:** unter „Verlauf (Wochenmittel)“ erscheint die Karte „Verlauf (einzelne Tage)“ mit Linien für Gewicht, Körperfett, Muskelmasse, kcal/Protein/Kohlenhydrate/Fett, Schlaf, Schlafqualität, Schritte (pro Tag) sowie Taille/Brust/Oberarm/Oberschenkel (pro Woche); Zoom „4 Wochen“/„Alles“ wirkt auf alle Linien. Muskelmasse kommt aus der Spalte `Muskelmasse` der Gewicht-CSVs.
4. **Bekannte Einschränkung:** der tägliche Trigger-Lauf bleibt Lookback 2 Tage; der manuelle Sync ist der Nachhol-Weg für verpasste Tage (bis 62 Tage zurück, keine Zukunft).
