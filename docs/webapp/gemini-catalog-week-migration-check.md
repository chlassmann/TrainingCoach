# Gemini-in-Sheets prompt: Live-Check vor/nach Migration Katalog-Wochenplaner (als eine Nachricht einfügen)

UNVERIFIED: ob Gemini in Sheets Formeln/Zählungen in andere Tabs schreiben kann; der Prompt verlangt deshalb Ausgabe als Text und ändert nichts. Die Migration selbst (`liveMigrate_` im Apps-Script-Editor) kann Gemini NICHT ausführen, die machst du von Hand (siehe Schritt "Danach").
UNVERIFIED: genauer Spaltenname der planRevision in `LearningExperiments` (Prompt lässt Gemini ihn nennen).
Spec-Quelle: `docs/webapp/sheet_schema_for_gemini.md` (WeekPlan = TAB-41).

---

Du arbeitest in meinem Trainings-Sheet. Ziel: reine PRÜFUNG vor und nach einer Schema-Migration. Ändere NICHTS: keine Zellen, Zeilen, Tabs, Formeln, Überschriften. Wenn du etwas nicht selbst lesen kannst, schreib "NICHT PRÜFBAR: <Grund>" statt zu raten.

## Hintergrund
Die App plant die Woche (Freitag bis Donnerstag) automatisch aus dem Übungskatalog. Dafür braucht sie: (1) in `Sessions` die Spalte `Plan_Snapshot_Json`, (2) den Tab `WeekPlan` mit der Header-Reihenfolge `Week_Start, Outlook_Hash, Plan_Json, Reason, Created_At, Updated_At, Rev` (weitere Spalten dahinter sind erlaubt, andere Reihenfolge oder Namen innerhalb dieser sieben nicht). Fehlt (1), scheitert `session_start`.

## Schritt 1: Sessions
- Steht in Zeile 1 von `Sessions` die Überschrift `Plan_Snapshot_Json`? In welcher Spalte (Buchstabe)? Exakt so geschrieben, ohne Leerzeichen am Rand?
- Wie viele Zeilen hat `Sessions`, und wie viele davon haben einen nicht leeren Wert in dieser Spalte?

## Schritt 2: WeekPlan
- Existiert der Tab `WeekPlan`? Wenn ja: zeige Zeile 1 komplett und sag pro Spalte 1 bis 7, ob Name und Position stimmen.
- Anzahl Datenzeilen. Zeige die letzten 5 Zeilen mit `Week_Start`, `Reason`, `Rev`, `Created_At`, `Updated_At` und der Länge von `Plan_Json`.
- Doppelte `Week_Start`-Werte (der Schlüssel muss eindeutig sein): Anzahl und Werte.
- `Week_Start` die kein Freitag sind: Anzahl und Werte.
- `Plan_Json` leer oder kein gültiges JSON: Anzahl und Zeilennummern.
- Zeilen mit leerem `Outlook_Hash` oder leerer `Reason`: Anzahl und Zeilennummern.
- `Rev` leer oder keine ganze Zahl: Anzahl und Zeilennummern.
- Zähle `Reason` nach Wert (z. B. `accepted_day`, `unhashed`, `config_changed`, andere).

## Schritt 3: LearningExperiments
- Nenne den Namen der Spalte, in der die plan-Revision/der Fingerprint steht (Name enthält vermutlich `Plan_Revision`; wenn unklar, nenne Kandidaten).
- Zähle Zeilen nach Form des Werts: beginnt mit `pr2:`, nur Hex-Zeichen (alt), leer, andere. Nenne dazu die Anzahl der noch laufenden Experimente (Status nicht abgeschlossen/abgelaufen, Spaltenname nennen).

## Schritt 4: Trigger-Hinweis (nur lesen)
- Nenne die Zeitzone des Sheets (Datei > Einstellungen). Die Script-Zeitzone kannst du vermutlich nicht lesen: schreib dann "Script-Zeitzone: bitte im Apps-Script-Projekt unter Projekteinstellungen prüfen" und nenne den Wert der Sheet-Zeitzone. Beide müssen gleich sein.

## Ausgabe
Eine Tabelle pro Schritt, dann ganz unten drei Zeilen:
- Migration nötig? (ja, wenn Schritt 1 oder 2 fehlt/abweicht)
- Auffälligkeiten (Liste, jeweils Tab, Zeile, Spalte)
- NICHT PRÜFBAR (Liste)

## Danach (nur für mich, nicht für Gemini)
1. Vor dem Deploy im Apps-Script-Editor `liveMigrate_({dryRun:true})` ausführen, Report lesen, dann ohne dryRun. Script-Property `TEST_SS_ID` muss die Live-Sheet-ID sein.
2. Diesen Prompt erneut einfügen: Schritt 1 und 2 müssen jetzt "stimmt" liefern.
