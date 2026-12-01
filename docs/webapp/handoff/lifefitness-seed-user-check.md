# Life-Fitness-Seed im Live-Sheet (D170) — Nutzer-Check

Seed-Änderung aus PR #9 (D170): 6 Life-Fitness-Geräte im EquipmentCatalog + Equipment_ID-Verknüpfung der 6 Sheraton-Zeilen in GymEquipment. Der Importer aktualisiert das Live-Sheet nie (Pitfall "Live-Sheet-Import aktualisiert nie"), daher sind die Sheet-Schritte manuell — die Werte kommen aus den generierten Upload-Dateien, nie händisch getippt:

- `docs/webapp/handoff/upload/equipmentcatalog_lifefitness_rows.tsv` — 6 komplette EquipmentCatalog-Zeilen (Spalten A–N)
- `docs/webapp/handoff/upload/gymequipment_equipment_id_links.tsv` — Gym_Item_ID → Equipment_ID für die 6 Sheraton-Zeilen

Beide werden von `python -I migration/make_upload_files.py` aus dem Seed abgeleitet (`migration/out/EquipmentCatalog.csv` / `GymEquipment.csv`); `test_upload_files_are_fresh` in `migration/tests/test_import.py` stellt sicher, dass die Dateien frisch sind.

## 0. Deploy (vor den Sheet-Schritten)

**Alle** `webapp/dist/*.gs` zusammen hochladen (Bundle neu bauen via `npm run build`, Pitfall BUNDLE_STALE), dann neue Version deployen und Handy neu laden. PR #9 hat den formCatalog-Cache auf `v3` gehoben (`Api_forms.gs`) und liest das EquipmentCatalog-Tab neu ein (`Api_plan.gs`, Key `equipmentCatalog`) — ohne komplettes Bundle + Cache-Bump sieht die App die Geräte nicht.

## 1. EquipmentCatalog-Tab: 6 neue Zeilen anhängen

Datei `equipmentcatalog_lifefitness_rows.tsv` öffnen, die 6 Datenzeilen (ohne die Header-Zeile, die bereits in `A1:N1` steht) kopieren und im EquipmentCatalog-Tab in die erste leere Zeile ab Spalte **A** einfügen (Spalten A–N in exakt der tabs.json-Reihenfolge: Equipment_ID, Manufacturer, Product_Line, Model, Equipment_Type, Loading, Unilateral, Primary_Muscles, Movement, Muscles_Verified, Source_URL, Seed_Source, Active, Rev):

| Equipment_ID (Spalte A) | Model (Spalte D) |
|---|---|
| `EQ_life_fitness_lat_pulldown_latzug` | Lat Pulldown (Latzug) |
| `EQ_life_fitness_seated_row_ruderzugmaschine` | Seated Row (Ruderzugmaschine) |
| `EQ_life_fitness_chest_press_brustpresse` | Chest Press (Brustpresse) |
| `EQ_life_fitness_leg_press_beinpresse` | Leg Press (Beinpresse) |
| `EQ_life_fitness_pec_fly_rear_delt_combo_butterfly` | Pec Fly / Rear Delt Combo (Butterfly) |
| `EQ_life_fitness_dual_cable_functional_trainer` | Dual Cable / Functional Trainer |

Alle 6: `Active=TRUE`, `Muscles_Verified=FALSE`, `Seed_Source=catalog_lifefitness.csv`, `Rev=1`, `Load_Share` gibt es in diesem Tab nicht.

## 2. GymEquipment-Tab: Equipment_ID in Spalte C setzen

In den bestehenden Sheraton-Zeilen Spalte **C** (`Equipment_ID`) gemäß `gymequipment_equipment_id_links.tsv` füllen (Gym_Item_ID in Spalte A identifizieren):

| Gym_Item_ID (Spalte A) | Equipment_ID (Spalte C) |
|---|---|
| `GI_sheraton_latzug` | `EQ_life_fitness_lat_pulldown_latzug` |
| `GI_sheraton_ruderzugmaschine` | `EQ_life_fitness_seated_row_ruderzugmaschine` |
| `GI_sheraton_brustpresse` | `EQ_life_fitness_chest_press_brustpresse` |
| `GI_sheraton_beinpresse` | `EQ_life_fitness_leg_press_beinpresse` |
| `GI_sheraton_butterfly_butterfly_reverse` | `EQ_life_fitness_pec_fly_rear_delt_combo_butterfly` |
| `GI_sheraton_kabelzug_dual_cable` | `EQ_life_fitness_dual_cable_functional_trainer` |

`Load_Share` (Spalte I) bleibt `own` — `shared` nur nach ausdrücklicher Bestätigung (D142), nie vom Seed gesetzt. Die FF-Zeilen (`GYM_ff`) bleiben ohne Equipment_ID (generisch).

## 3. Kontrolle

1. Web-App neu laden, Formular mit Gym = Sheraton öffnen → Übungsauswahl zeigt z. B. "Lat Covers · Life Fitness Lat Pulldown (Latzug)" statt Freitext; eine Auswahl landet gemappt (kein ungemappter Raum mehr).
2. `api_formCatalog` (nur `gym=GYM_sheraton`) liefert `devices` mit 6 Einträgen und `deviceAt` je Übung.
3. Training im Sheraton starten → der geladene Plan gehört zum Sheraton (D168-Gate verweigert fremde Gym-Pläne statt stillschweigend einen x-beliebigen zu laden).

Nicht im Harness prüfbar (Nutzer-Check): echtes Sheets-Verhalten der neuen Zeilen, Cache-Wechsel v2→v3 in der laufenden App, Picker-Anzeige am Handy.
