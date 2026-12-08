# MIG-35 user checks (live Sheet), stand 11.11.2026

Import (`adminImportCsv_`) liest `<Tab>.csv` aus dem Drive-Ordner der Script Property `IMPORT_FOLDER_ID`, überspringt vorhandene Keys und aktualisiert nie. Gym_Item_ID = `GI_<gym>_<slug>`. `importPlanDryRun`/`importPlanApply` stehen erst in `webapp/schema/kit/Code.gs` ab Commit b1c3e78; ein früher eingefügter Apps-Script-Code kennt sie nicht (siehe Schritt 0).

0. Die Funktionen `importPlanDryRun`/`importPlanApply` stehen nur in der Datei `webapp/schema/kit/Code.gs` des Repos (Test-Kit, nicht in `webapp/server/*.gs`). Im Apps-Script-Projekt, das das Live-Sheet kennt (Script Property `TEST_SS_ID` oder `SHEET_ID` gesetzt), per `+` > Skript eine neue Datei `Code` anlegen und den kompletten Inhalt von `webapp/schema/kit/Code.gs` einfügen (50 KB; Datei in VS Code öffnen, alles kopieren). Script Property `IMPORT_FOLDER_ID` (Drive-Ordner-Id) in den Projekteinstellungen setzen, Drive-Scope neu autorisieren. Kollidiert ein Name mit `webapp/server/*.gs` (Fehler 'already been declared'), stattdessen ein eigenes Projekt nur für den Import nehmen und `TEST_SS_ID` dort setzen.
1. Lokal neu bauen: `python -I migration/import_history.py` und `python -I migration/import_plan.py`.
2. Aus `migration/out/` nach Drive (IMPORT_FOLDER_ID) hochladen, vorhandene Dateien ersetzen: `Preferences.csv`, `GymEquipment.csv`, `PlanHorizon.csv`, `PlanSessions.csv`.
3. `importPlanDryRun`, Log lesen. Neu zu erwarten, falls der Stand von d345fbb schon importiert wurde: nur die 5 neuen Sheraton-IDs unten. `importPlanApply` zweimal: beim zweiten Lauf 0 neue Zeilen.
4. Manuell im Sheet (Import ändert Bestehendes nie):
   - Tab GymEquipment: `GI_sheraton_leg_extension` Present -> `no`; `GI_sheraton_ruderzugmaschine` Notes optional anpassen.
   - Tab PlanSessions: alle Zeilen `PI_fullbody2_sheraton_*` (inkl. Kopfzeile `_00`): Session_Type `FullBody` -> `Other`, falls schon importiert (sonst bleibt Teil 2 Basisplan für Sheraton-Full-Body).
   - Optional, rein kosmetisch (alte `yes`-Zeilen sind folgenlos): löschen `GI_sheraton_chest_press`, `_pulldown`, `_leg_press`, `_pec_fly_rear_delt`, `_dual_cable`, `_seated_row_maschine`, `_reverse_pec_deck`, `_kabelzug`.
   - Neu per Import: `GI_sheraton_brustpresse`, `_latzug`, `_beinpresse`, `_butterfly_butterfly_reverse`, `_kabelzug_dual_cable`.
5. In der App einen Sheraton-Tag planen: keine Zeile "im Gym nicht vorhanden", kein Nordic-/Slider-Vorschlag. Ein Sheraton-Full-Body-Tag zeigt die Warnung "anderes Gym".
