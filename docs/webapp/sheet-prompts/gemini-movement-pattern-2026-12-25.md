> SUPERSEDED 2026-12-26 by gemini-movement-pattern-update-2026-12-26.md: `hip_thrust` is no longer in the Movement_Pattern enum (now `hip_extension`). Do not paste this prompt again.

# Gemini-Prompt: Movement_Pattern im Tab `Exercises` korrigieren (2026-12-25)

Basis: Sheet "Trainingscoach DB (MIG-05 Test)", Tab `Exercises`, Spalte `Movement_Pattern`.
Nur diese Spalte ändern. Keine neuen Spalten oder Tabs. Keine Zeilen löschen.

Warum diese Änderungen und nicht mehr:
- Der Code nutzt `Movement_Pattern` an zwei Stellen: die Wochenprüfung warnt, wenn `vertical_pull`, `horizontal_pull` oder `triceps_overhead` in der Woche fehlt, und die Ersatzübungs-Suche lässt nur Übungen mit gleichem Wert zu. Deshalb werden die bestehenden Werte nicht umbenannt. Es werden nur eindeutige Fehlzuordnungen in neue Werte verschoben.
- Folge: Gruppen mit gleichem Wert bleiben gegenseitig austauschbar, die verschobenen Übungen sind nur noch untereinander austauschbar (UNVERIFIED, ob das gewünscht ist).

---

## Prompt (ab hier in Google Sheets Gemini einfügen)

Du arbeitest im Tab `Exercises`. Spalte A ist `Exercise_ID`, die Spalte `Movement_Pattern` ist die Zielspalte (Kopfzeile in Zeile 1 prüfen, nicht raten).

Aufgabe: Setze `Movement_Pattern` für genau die unten aufgeführten `Exercise_ID`-Werte auf den angegebenen neuen Wert. Ändere nichts anderes: keine anderen Zeilen, keine anderen Spalten, kein Sortieren, kein Löschen, keine Formatierungsänderung. Die Werte sind kleingeschriebene Texte mit Unterstrich, ohne Leerzeichen.

| Neuer Wert für `Movement_Pattern` | Exercise_ID (exakt) |
|---|---|
| triceps_pushdown | EX_triceps_machine |
| dip | EX_dips, EX_tricep_dips, EX_seated_dip_machine |
| upright_row | EX_upright_row |
| lat_isolation | EX_lat_pullovers, EX_straight_arm_pulldown, EX_dumbbell_pullover |
| rear_delt | EX_face_pulls, EX_cable_reverse_fly, EX_reverse_dumbbell_fly, EX_reverse_pec_deck |
| hip_thrust | EX_barbell_hip_thrust, EX_hip_thrust_barbell_machine, EX_glute_bridge_single_leg, EX_glute_builder |
| back_extension | EX_hyperextension, EX_back_extension_machine |

Vorgehen:
1. Suche jede `Exercise_ID` in Spalte A (exakte Übereinstimmung). Wenn eine ID nicht gefunden wird, ändere nichts für diese ID und nenne sie im Bericht.
2. Schreibe den neuen Wert nur in die Zelle `Movement_Pattern` derselben Zeile.
3. Lass alle anderen Zeilen unverändert. Insbesondere bleiben `vertical_push`, `vertical_pull`, `horizontal_pull`, `horizontal_push`, `hinge`, `lateral_raise` für alle nicht genannten Übungen wie bisher.

Prüfung nach der Änderung (als Tabelle ausgeben):
- Anzahl der Zeilen je `Movement_Pattern`-Wert (nur die Werte `triceps_pushdown`, `dip`, `upright_row`, `lat_isolation`, `rear_delt`, `hip_thrust`, `back_extension`, `vertical_push`, `vertical_pull`, `horizontal_pull`, `hinge`, `lateral_raise`).
- Erwartete Anzahl: dip 3, upright_row 1, lat_isolation 3, rear_delt 4, hip_thrust 4, back_extension 2, triceps_pushdown 4.
- Erwartet nach der Änderung: vertical_push 5, vertical_pull 6, horizontal_pull 8, hinge 8, lateral_raise 4.
- Liste jede `Exercise_ID`, die nicht gefunden wurde, und jede Zeile, deren `Movement_Pattern` leer ist.

---

## Danach (nicht im Sheet)

- Die Seed-Map im Repo (`LIVE_MIGRATION_JSON` in `schema/kit/Code.gs`, `catalog_data.gs`) muss auf dieselben Werte gezogen werden, sonst widerspricht sie dem Sheet. Das mache ich nach deiner Rückmeldung.
- Offene Entscheidung: soll `EX_upright_row` besser zu `vertical_pull` oder zu den Schulter-Übungen? (UNVERIFIED, hier bewusst eigener Wert.)
