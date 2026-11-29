# Neue Übung EX_dumbbell_lateral_raise: Nutzer-Schritte (14.11.2026)

Grund: Im Katalog fehlte ein normales Kurzhantel-Seitheben. Der Planer erfand IDs (`EX_lateral_raise_dumbbell`) und plante das Maschinen-Seitheben solo.

1. `python -I migration/import_history.py` (erzeugt `migration/out/*.csv`, gitignored).
2. `Exercises.csv`, `ExerciseMuscle.csv`, `ExerciseAlias.csv` aus `migration/out/` in den Drive-Importordner legen (alte Dateien gleichen Namens ersetzen, nicht doppelt lassen).
3. Kit-Projekt: `webapp/schema/kit/Code.gs` komplett neu einfügen (nach `node webapp/schema/build_kit.js`). Dann `importCatalogDryRun` ausführen: erwartet 1 neue Zeile je Tab (Exercises, ExerciseMuscle, ExerciseAlias), 0 Fehler. Weicht die Zahl ab (mehr Zeilen = weiteres Seed-Drift im Sheet, 0 = Übung ist schon drin oder Datei alt): nicht anwenden, Dry-Run-Ausgabe an Claude geben; Fehler > 0 ebenso. Danach `importCatalogApply`, ein zweiter Lauf muss 0 neue Zeilen melden.
4. Neuen Tagesplan für einen Push-Tag erzeugen: kein "nicht im Katalog" mehr, Seitheben mit Kurzhantel, wenn im Supersatz.
5. Nicht Teil dieser Änderung: Der Planer kann weiter Maschinen-Seitheben solo wählen (erlaubt laut Regel).

## Woche: Entscheidung abhaken (14.11.2026)
6. Woche: Karte "Handlungsbedarf" zeigt "Entscheidung nötig" mit Button "Erledigt"; nach Tippen verschwindet die Zeile und bleibt nach "Aktualisieren" und App-Neustart weg (Gerätespeicher; auf einem zweiten Gerät erscheint sie erneut). Ein neueres Wochenreview fragt wieder.
7. Aufgeklappte Details: keine Prüfer-IDs, keine englischen Warnungen mehr; gleiche Warnungen als "(2×)".
