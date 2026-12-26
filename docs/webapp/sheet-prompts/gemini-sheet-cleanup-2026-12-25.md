# Gemini-Prompt C: leere Zeilen entfernen und ExerciseAlias reparieren (2026-12-25)

Basis: Bericht aus Prompt A/B (docs/webapp/sheet-prompts/gemini-sheet-prerequisites-2026-12-25.md) auf dem Sheet "Trainingscoach DB (MIG-05 Test)". Nur diese zwei Aufgaben, sonst nichts.

Warum diese Änderungen und nicht mehr:
- Leere Zeilen in `LlmUsage` (298, 301, 303, 305, 306, 308) und `OpsDedup` (1242, 1243): komplett leer, enthalten keine Daten. Löschen ist verlustfrei.
- `ExerciseAlias`: Zeilen 90, 91 und 94 verweisen auf `Exercise_ID`-Werte, die es in `Exercises` nicht gibt. Aus dem Repo (`webapp/catalog_data.gs`) belegt: `EX_standing_calf_raise` und `EX_farmer_s_walk` existieren im Katalog in dieser Schreibweise (Großbuchstaben `EX_`); im Live-Sheet steht dort `ex_...` kleingeschrieben. `EX_tricep_machine` gibt es nirgends, nur `EX_triceps_machine` (UNVERIFIED, ob das gemeint ist, dein Entscheid).
- Nicht geändert werden: `AppLog` (Altbestand, der Code schreibt nach Spaltennamen, die Zusatzspalten stören nicht), `ModelRouting` (Zusatzspalten `Short`/`Long`), der doppelte `Op_ID` in `OpsDedup` (Zeilen 975/976), 61 alte `ChangeLog`-Zeilen ohne `Entity`/`Action`.

---

## Prompt (ab hier in Google Sheets Gemini einfügen)

Aufgabe 1: leere Zeilen löschen. Suche in den Tabs `LlmUsage` und `OpsDedup` nach Datenzeilen (ab Zeile 2), in denen JEDE Zelle leer ist. Verlasse dich nicht auf die Zeilennummern 298, 301, 303, 305, 306, 308 (`LlmUsage`) und 1242, 1243 (`OpsDedup`); prüfe den Zelleninhalt. Lösche nur Zeilen, die komplett leer sind. Eine Zeile mit auch nur einer gefüllten Zelle bleibt unverändert und wird gemeldet. Lösche von unten nach oben, damit sich die Zeilennummern nicht verschieben. Zeile 1 (Kopfzeile) niemals anfassen.

Aufgabe 2: `ExerciseAlias` prüfen, noch nicht ändern. Lies Spalte `Exercise_ID` jeder Datenzeile und prüfe jeden Wert gegen Spalte `Exercise_ID` im Tab `Exercises` (exakt, Groß-/Kleinschreibung zählt). Gib die Tabelle `Zeile | Alias_Norm | Exercise_ID (ist) | existiert exakt in Exercises (ja/nein) | existiert nur in anderer Schreibweise (welche)` für alle Zeilen aus, die nicht exakt vorhanden sind. Halte dann an und frage mich, welche Zeilen ich korrigiert haben will. Ändere in Aufgabe 2 nichts.

Ausgabe nach Aufgabe 1: Liste `Tab | gelöschte Zeilennummer (vor dem Löschen)`, dazu die neue Zeilenzahl je Tab. Erwartet: 6 Zeilen in `LlmUsage`, 2 in `OpsDedup`; weicht deine Zahl ab, nenne den Grund.

---

## Danach (deine Antwort an Gemini, Aufgabe 2)

Wenn Gemini die Tabelle liefert und `EX_standing_calf_raise`, `EX_farmer_s_walk` und `EX_triceps_machine` in `Exercises` exakt vorhanden sind, schreibe zurück:

"Ändere in `ExerciseAlias` nur die Zelle `Exercise_ID`: Zeile 90 auf `EX_standing_calf_raise`, Zeile 91 auf `EX_farmer_s_walk`, Zeile 94 auf `EX_triceps_machine`. Sonst nichts. Danach gib für diese drei Zeilen `Alias_Norm` und neuen `Exercise_ID` aus."

Fehlt eine ID in `Exercises`, nicht ändern: dann ist die Frage, ob die Übung angelegt oder der Alias entfernt wird. Zeilennummern 90, 91, 94 aus dem Bericht prüfen, sie können sich nach Aufgabe 1 nicht verschoben haben (andere Tabs), aber verifiziere `Alias_Norm` in der Ausgabe.

## Danach (nicht im Sheet)

- Seed-Alias-Zeilen im Repo (`catalog_data.gs`, `aliases`) tragen `Exercise_ID` = null. Wenn die Live-Werte so aus dem Seed kamen, ist das die Ursache und andere Alias-Zeilen können dasselbe Problem haben. Prompt A noch einmal laufen lassen.
