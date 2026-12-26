# Gemini-Prompt: letzte zwei `hip_thrust`-Zellen im Tab `Exercises` korrigieren (2026-12-26)

Basis: Inhalt des Tabs `Exercises`, vom Owner am 2026-12-26 eingefügt (Live-IDs, englisch benannt; sie weichen von `catalog_data.gs` ab).
Befund: Genau 2 Zeilen tragen noch `hip_thrust`, das nicht mehr in der Enum steht (zusammengelegt mit `hip_extension`). Der Prompt `gemini-movement-pattern-update-2026-12-26.md` hat sie verfehlt, weil er Snapshot-IDs nutzte.
Alle übrigen Werte der Spalte `Movement_Pattern` liegen in der Enum, sobald `wrist_flexion` und `ankle_dorsiflexion` aufgenommen sind (Branch `feat/movement-pattern-forearm-shin`).

---

## Prompt (ab hier in Google Sheets Gemini einfügen)

Du arbeitest im Tab `Exercises`. Prüfe zuerst die Kopfzeile (Zeile 1): Spalte A ist `Exercise_ID`, die Zielspalte heißt exakt `Movement_Pattern`. Fehlt eine der beiden, brich ab und sag es mir.

Aufgabe: Ändere `Movement_Pattern` von `hip_thrust` auf `hip_extension`, in genau diesen zwei Zeilen:

| Exercise_ID (exakt) | Aktueller Wert | Neuer Wert |
|---|---|---|
| EX_glute_bridge_single_leg | hip_thrust | hip_extension |
| EX_hip_thrust_barbell_machine | hip_thrust | hip_extension |

Ändere nichts anderes: keine anderen Zeilen, keine anderen Spalten, kein Sortieren, kein Löschen, keine Formatierung. Der neue Wert ist kleingeschrieben, mit Unterstrich, ohne Leerzeichen. Wird eine ID nicht gefunden oder steht dort nicht `hip_thrust`, ändere nichts und nenne sie im Bericht.

Bericht danach:
- A) Welche Zellen wurden geändert (ID, alter Wert, neuer Wert).
- B) Alle Zeilen, deren `Movement_Pattern` noch `hip_thrust` ist (erwartet: keine).
- C) Alle Zeilen, deren `Movement_Pattern` nicht in dieser Liste steht (erwartet: keine): hip_abduction, hip_adduction, horizontal_push, biceps_curl, vertical_push, brachialis, horizontal_pull, biceps_lengthened, lunge, horizontal_adduction, lateral_raise, triceps_pushdown, calf, hinge, squat, biceps_shortened, hip_extension, vertical_pull, knee_flexion, knee_extension, triceps_overhead, core_flexion, shoulder_flexion, scapular_elevation, core_anti_extension, core_anti_lateral_flexion, core_rotation, core_anti_rotation, carry, dip, rear_delt, upright_row, lat_isolation, back_extension, wrist_flexion, ankle_dorsiflexion.
- D) Anzahl der Zeilen mit leerem `Movement_Pattern` (erwartet: 0).
