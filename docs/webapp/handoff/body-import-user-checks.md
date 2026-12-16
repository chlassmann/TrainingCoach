# Body import user checks (package B, D120-D124)

Not proven offline: the live Apps Script, Drive and Gemini path, the phone UI. The offline tests cover merge, ranges, review logic and the sample result transcribed in `webapp/tests/body_import_fixture.js` (not a live extraction).

## 1. Sheet header migration (do BEFORE uploading the new bundle)
BodyMetrics switches to the flat per-day schema: one row per `Date`, one column per value (full list in `webapp/schema/tabs.json`, tab `BodyMetrics`, 28 columns `Metric_ID`..`Op_ID`). The legacy columns `Days_Json`, `Weights_Json`, `Weight_Mean_Kg`, `Kcal_Avg`, `Protein_g_Avg`, `Carbs_g_Avg`, `Fat_g_Avg`, `Body_Fat_Pct_Avg` are gone. Rebuild the header row of the live tab to exactly the `tabs.json` order (the import never changes existing headers, so this is manual); `upload/bodymetrics_headers_Q1.tsv` is intentionally empty now (no columns after `Op_ID`). Existing legacy rows stay readable during the migration window (last row per `Date` wins, `Supersedes_ID` chain). Format the `Measure_Date` column (V) as plain text. Then upload **all** `webapp/dist/*.gs` plus `appsscript.json` together (`npm run build`).

## 2. Live run on the sample screenshots
| # | Do | Expected |
|---|---|---|
| 1 | Körper, "Screenshots hinzufügen", pick all 10 sample images at once | Progress "Teil 1 von 4 (Bilder 1-3)" ..., no image silently skipped; a failed part is named by image numbers |
| 2 | Review | Values listed per date and week (Fr 06.11. and Fr 13.11. weeks); 08.11. kcal shows two candidates 3303 / 9050, 3303 preselected; 9050 / 1187 g marked as implausible |
| 3 | Confirm, "Import speichern" | One flat BodyMetrics row per imported day (`Metric_ID` = `B_<opId>_<yyyymmdd>`), `Source_File_ID` has <= 5 ids; other days unchanged |
| 4 | Import the same screenshots again | "Unverändert, schon gespeichert", nothing written |
| 5 | Import a different value for a stored day | Review shows "Überschreibt den gespeicherten Wert: a -> b" |
| 6 | Körper screen afterwards | weekly form shows the merged week; line "Aus Screenshot-Import" shows body fat, carbs, fat, chest |

Not covered by the harness (DOM): the radio buttons, the confirm buttons and the layout of the review on the phone.

## 3. PC side
`python -I tools/training_tools.py bodycheck` after pasting the exported days into `data/body_metrics.csv` (new header: `KFA_pct, Brust_cm, Kohlenhydrate_g, Fett_g`). Check the "Woche ab ..." coverage lines.
