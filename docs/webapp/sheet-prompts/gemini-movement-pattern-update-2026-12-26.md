# Gemini-Prompt: Movement_Pattern im Tab `Exercises` nachtragen (2026-12-26)

Basis: Sheet "Trainingscoach DB (MIG-05 Test)" (Name aus früheren Prompts, mit dem Live-Sheet abgleichen), Tab `Exercises`, Spalte `Movement_Pattern`.
Quelle der Zuordnung: Katalog-Snapshot `webapp/catalog_data.gs` (114 Übungen) und die Enum in `webapp/schema/tabs.json` (34 Werte, Stand 2026-12-26).

Was dieser Prompt tut: setzt 52 Zellen. Davon sind 14 Zeilen mit dem ungültigen Wert `isolated`, 4 Zeilen mit dem aus der Enum entfernten Wert `hip_thrust` (wird `hip_extension`) und 34 Zeilen ohne Wert. Bereits getaggte Übungen bleiben unberührt.

UNVERIFIED / bewusste Entscheidungen (vor dem Einfügen prüfen):
- Die Tabelle stammt aus dem Snapshot, das Live-Sheet kann abweichen (andere IDs, andere Ist-Werte). Der Prompt verlangt deshalb Bericht statt Raten.
- `skull_crusher` → `triceps_overhead` (Langkopf-Betonung). Das zählt für die Wochenwarnung "Trizeps über Kopf", wähle `triceps_pushdown`, wenn du das nicht willst.
- `barbell_curls` → `biceps_curl` (der Import ließ ihn bewusst leer).
- `one_handed_kettlebell_swings` → `hinge`, `kneeling_glute_isolator` → `hip_extension`. `hinge` und `hip_extension` zählen im Plan als Hinge (Wochen-Top-Set-Minimum).
- `calf`, `knee_*`, `hip_abduction/adduction`, `core_*` sind reine Tags, ohne Wirkung auf Wochenwarnungen. Sie begrenzen aber die Ersatzübungs-Suche auf gleichen Wert.
- `upright_row`: `EX_upright_row` steht nicht im Snapshot und ist deshalb separat unten aufgeführt.
- `hip_thrust` ist aus der Enum entfernt (Dopplung mit `hip_extension`, beide zählten im Plan als Hinge). Die 4 Hip-Thrust-Übungen wechseln auf `hip_extension`.
- Nicht angefasst: `dip`, `rear_delt`, `lat_isolation`, `back_extension` und alle bereits getaggten Übungen.

---

## Prompt (ab hier in Google Sheets Gemini einfügen)

Du arbeitest im Tab `Exercises`. Prüfe zuerst die Kopfzeile (Zeile 1): Spalte A ist `Exercise_ID`, die Zielspalte heißt exakt `Movement_Pattern`. Wenn eine der beiden Spalten fehlt, brich ab und sag es mir.

Aufgabe: Setze `Movement_Pattern` für genau die unten aufgeführten `Exercise_ID`-Werte auf den angegebenen neuen Wert. Ändere nichts anderes: keine anderen Zeilen, keine anderen Spalten, kein Sortieren, kein Löschen, keine Formatierungsänderung. Die Werte sind kleingeschriebene Texte mit Unterstrich, ohne Leerzeichen, genau so wie in der Tabelle.

Erlaubte Werte für `Movement_Pattern` (alles andere ist ungültig): hip_abduction, hip_adduction, horizontal_push, biceps_curl, vertical_push, brachialis, horizontal_pull, biceps_lengthened, lunge, horizontal_adduction, lateral_raise, triceps_pushdown, calf, hinge, squat, biceps_shortened, hip_extension, vertical_pull, knee_flexion, knee_extension, triceps_overhead, core_flexion, shoulder_flexion, scapular_elevation, core_anti_extension, core_anti_lateral_flexion, core_rotation, core_anti_rotation, carry, dip, rear_delt, upright_row, lat_isolation, back_extension.

| Exercise_ID (exakt) | Name (nur zur Kontrolle) | Aktueller Wert (erwartet) | Neuer Wert |
|---|---|---|---|
| EX_barbell_curls | Barbell Curls | (leer) | biceps_curl |
| EX_dumbbell_curl | Dumbbell Curl | isolated | biceps_curl |
| EX_preacher_curl | Preacher Curl | isolated | biceps_curl |
| EX_calf_raise_an_der_beinpresse | Calf Raise an der Beinpresse | (leer) | calf |
| EX_calf_raise_einseitig_2_s_pause_unten_zusatzgewicht | Calf Raise einseitig (2 s Pause unten, Zusatzgewicht) | (leer) | calf |
| EX_calf_raise_maschine | Calf Raise (Maschine) | (leer) | calf |
| EX_plank | Plank | isolated | core_anti_extension |
| EX_side_plank | Side Plank | isolated | core_anti_lateral_flexion |
| EX_pallof_press | Pallof Press | isolated | core_anti_rotation |
| EX_crunch | Crunch | isolated | core_flexion |
| EX_crunch_machine | Crunch Machine | (leer) | core_flexion |
| EX_hanging_leg_raise | Hanging Leg Raise | isolated | core_flexion |
| EX_unilateral_seated_leg_raises | Unilateral Seated Leg raises | (leer) | core_flexion |
| EX_russian_twist | Russian Twist | isolated | core_rotation |
| EX_db_kb_romanian_deadlift_tempo_ab_satz_2 | DB/KB Romanian Deadlift (Tempo ab Satz 2) | (leer) | hinge |
| EX_one_handed_kettlebell_swings | One handed kettlebell swings | (leer) | hinge |
| EX_romanian_deadlift | Romanian Deadlift | (leer) | hinge |
| EX_romanian_deadlift_einbeinig_leichte_kh | Romanian Deadlift einbeinig (leichte KH) | (leer) | hinge |
| EX_abductors_machine | Hip Abduction Machine | (leer) | hip_abduction |
| EX_adductors_machine | Hip Adduction Machine | (leer) | hip_adduction |
| EX_barbell_hip_thrust | Barbell Hip Thrust | hip_thrust | hip_extension |
| EX_glute_bridge_einbeinig | Glute Bridge einbeinig | hip_thrust | hip_extension |
| EX_glute_builder | Glute builder | hip_thrust | hip_extension |
| EX_hip_thrust_lh_maschine | Hip Thrust (LH/Maschine) | hip_thrust | hip_extension |
| EX_kneeling_glute_isolator | Kneeling Glute Isolator | (leer) | hip_extension |
| EX_cable_chest_flies | Cable Chest flies | (leer) | horizontal_adduction |
| EX_cable_crossover | Cable Crossover | isolated | horizontal_adduction |
| EX_cable_fly_low_to_high | Cable Fly low-to-high | (leer) | horizontal_adduction |
| EX_dumbbell_fly | Dumbbell Fly | isolated | horizontal_adduction |
| EX_pec_deck | Pec Deck | isolated | horizontal_adduction |
| EX_pectoral_fly_maschine_life_fitness | Pec Deck Fly | (leer) | horizontal_adduction |
| EX_beinstrecker | Leg Extension | (leer) | knee_extension |
| EX_leg_extension | Leg extension | (leer) | knee_extension |
| EX_leg_curl | Leg Curl | (leer) | knee_flexion |
| EX_leg_curl_liegend_ersatz_f_r_sitzend | Leg Curl liegend (Ersatz fÃ¼r sitzend) | (leer) | knee_flexion |
| EX_leg_curls | Leg curls | (leer) | knee_flexion |
| EX_nordic_curl_assistiert | Nordic Curl (assistiert) | (leer) | knee_flexion |
| EX_unilateral_seated_leg_curls | Unilateral Seated Leg Curls | (leer) | knee_flexion |
| EX_cable_lateral_raise | Cable Lateral Raise | (leer) | lateral_raise |
| EX_cable_lateral_raises | Cable Lateral Raises | (leer) | lateral_raise |
| EX_dumbbell_lateral_raise | Dumbbell Lateral Raise | (leer) | lateral_raise |
| EX_dumbbell_lateral_raise_behind_back | Kurzhantel-Seitheben hinter dem KÃ¶rper | (leer) | lateral_raise |
| EX_machine_lateral_raise | Machine Lateral Raise | (leer) | lateral_raise |
| EX_bulgarian_split_squat | Bulgarian Split Squat | (leer) | lunge |
| EX_bulgarian_split_squat_kh | Bulgarian Split Squat (KH) | (leer) | lunge |
| EX_split_squat_maschine_tief | Split Squat Maschine (tief) | (leer) | lunge |
| EX_walking_lunges | Walking lunges | (leer) | lunge |
| EX_shrugs | Shrugs | isolated | scapular_elevation |
| EX_front_raise | Front Raise | isolated | shoulder_flexion |
| EX_hack_squat_maschine_tief | Hack Squat (Maschine, tief) | (leer) | squat |
| EX_leg_press | Leg Press | (leer) | squat |
| EX_skull_crusher | Skull Crusher | isolated | triceps_overhead |
| EX_upright_row | Upright Row | egal | upright_row |

Vorgehen:
1. Suche jede `Exercise_ID` in Spalte A (exakte Übereinstimmung, Groß-/Kleinschreibung beachten). Wird sie nicht gefunden, ändere nichts für diese ID und nenne sie im Bericht. Rate keine ähnliche ID.
2. Schreibe den neuen Wert nur in die Zelle `Movement_Pattern` derselben Zeile. Weicht der aktuelle Wert von der Spalte "Aktueller Wert" ab und ist weder leer noch `isolated` noch `hip_thrust`, ändere die Zelle NICHT und nenne sie im Bericht (ID, aktueller Wert, geplanter Wert).
3. Alle übrigen Zeilen bleiben unverändert.

Bericht nach der Änderung (als Tabellen ausgeben):
- A) Anzahl geänderter Zellen je neuem Wert. Erwartet laut Snapshot (kann abweichen, wenn das Sheet anders ist):

| Neuer Wert | Anzahl |
|---|---|
| biceps_curl | 3 |
| calf | 3 |
| core_anti_extension | 1 |
| core_anti_lateral_flexion | 1 |
| core_anti_rotation | 1 |
| core_flexion | 4 |
| core_rotation | 1 |
| hinge | 4 |
| hip_abduction | 1 |
| hip_adduction | 1 |
| hip_extension | 5 |
| horizontal_adduction | 6 |
| knee_extension | 2 |
| knee_flexion | 5 |
| lateral_raise | 5 |
| lunge | 4 |
| scapular_elevation | 1 |
| shoulder_flexion | 1 |
| squat | 2 |
| triceps_overhead | 1 |
| upright_row | 1 |

- B) Jede `Exercise_ID` aus der Tabelle, die nicht gefunden wurde, und jede, die wegen abweichendem Ist-Wert übersprungen wurde.
- C) Alle Zeilen im Tab, deren `Movement_Pattern` nach der Änderung einen Wert hat, der NICHT in der Liste der erlaubten Werte steht (Exercise_ID und Wert).
- D) Anzahl der Zeilen im Tab ohne `Movement_Pattern` (leer), mit Liste der `Exercise_ID`.
