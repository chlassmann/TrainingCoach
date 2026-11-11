# MIG-35 user checks (live Sheet), stand 11.11.2026

Import (`admin_importCsv`) liest `<Tab>.csv` aus dem Drive-Ordner `IMPORT_FOLDER_ID` (in `Code.gs` setzen), überspringt vorhandene Keys und aktualisiert nie. Gym_Item_ID = `GI_<gym>_<slug>`. `Code.gs`/Schema sind unverändert: kein `build_kit.js` nötig.

1. Lokal neu bauen: `python -I migration/import_history.py` und `python -I migration/import_plan.py`.
2. Aus `migration/out/` nach Drive (IMPORT_FOLDER_ID) hochladen, vorhandene Dateien ersetzen: `Preferences.csv`, `GymEquipment.csv`, `PlanHorizon.csv`, `PlanSessions.csv`.
3. `importPlanDryRun`, Log lesen. Neu zu erwarten, falls der Stand von d345fbb schon importiert wurde: nur die 5 neuen Sheraton-IDs unten. `importPlanApply` zweimal: beim zweiten Lauf 0 neue Zeilen.
4. Manuell im Sheet (Import ändert Bestehendes nie):
   - Tab GymEquipment: `GI_sheraton_leg_extension` Present -> `no`; `GI_sheraton_ruderzugmaschine` Notes optional anpassen.
   - Tab PlanSessions: alle Zeilen `PI_fullbody2_sheraton_*` (inkl. Kopfzeile `_00`): Session_Type `FullBody` -> `Other`, falls schon importiert (sonst bleibt Teil 2 Basisplan für Sheraton-Full-Body).
   - Optional, rein kosmetisch (alte `yes`-Zeilen sind folgenlos): löschen `GI_sheraton_chest_press`, `_pulldown`, `_leg_press`, `_pec_fly_rear_delt`, `_dual_cable`, `_seated_row_maschine`, `_reverse_pec_deck`, `_kabelzug`.
   - Neu per Import: `GI_sheraton_brustpresse`, `_latzug`, `_beinpresse`, `_butterfly_butterfly_reverse`, `_kabelzug_dual_cable`.
5. In der App einen Sheraton-Tag planen: keine Zeile "im Gym nicht vorhanden", kein Nordic-/Slider-Vorschlag. Ein Sheraton-Full-Body-Tag zeigt die Warnung "anderes Gym".
