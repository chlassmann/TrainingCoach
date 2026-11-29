# Body import user checks (package B, D120-D124)

Not proven offline: the live Apps Script, Drive and Gemini path, the phone UI. The offline tests cover merge, ranges, review logic and the sample result transcribed in `webapp/tests/body_import_fixture.js` (not a live extraction).

## 1. Sheet header migration (do BEFORE uploading the new bundle)
BodyMetrics gets six new columns after `Op_ID` (P). Type these headers into row 1 of the live tab, cells Q1..V1 (computed from `webapp/schema/tabs.json`):

| Column | Header |
|---|---|
| Q | Days_Json |
| R | Chest_cm |
| S | Measure_Date |
| T | Carbs_g_Avg |
| U | Fat_g_Avg |
| V | Body_Fat_Pct_Avg |

To paste instead of typing: `docs/webapp/handoff/upload/bodymetrics_headers_Q1.tsv` (one row, tab-separated) into `Q1`. Existing rows stay as they are (columns A-P unchanged). Without Q1 `Days_Json` the app refuses per-day saves (retryable, German text) instead of losing data. Format column S as plain text. Then upload **all** `webapp/dist/*.gs` plus `appsscript.json` together (`npm run build`). The live `import` never changes existing headers.

## 2. Live run on the sample screenshots
| # | Do | Expected |
|---|---|---|
| 1 | Körper, "Screenshots hinzufügen", pick all 10 sample images at once | Progress "Teil 1 von 4 (Bilder 1-3)" ..., no image silently skipped; a failed part is named by image numbers |
| 2 | Review | Values listed per date and week (Fr 06.11. and Fr 13.11. weeks); 08.11. kcal shows two candidates 3303 / 9050, 3303 preselected; 9050 / 1187 g marked as implausible |
| 3 | Confirm, "Import speichern" | One BodyMetrics row per week, `Days_Json` contains all days, `Source_File_ID` has <= 5 ids; other days of the week unchanged |
| 4 | Import the same screenshots again | "Unverändert, schon gespeichert", nothing written |
| 5 | Import a different value for a stored day | Review shows "Überschreibt den gespeicherten Wert: a -> b" |
| 6 | Körper screen afterwards | weekly form shows the merged week; line "Aus Screenshot-Import" shows body fat, carbs, fat, chest |

Not covered by the harness (DOM): the radio buttons, the confirm buttons and the layout of the review on the phone.

## 3. PC side
`python -I tools/training_tools.py bodycheck` after pasting the exported days into `data/body_metrics.csv` (new header: `KFA_pct, Brust_cm, Kohlenhydrate_g, Fett_g`). Check the "Woche ab ..." coverage lines.
