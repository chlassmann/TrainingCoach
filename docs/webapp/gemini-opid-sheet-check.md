# Gemini-in-Sheets prompt: Op_ID follow-up (paste as one message)

UNVERIFIED: whether Gemini in Sheets can edit cells, delete rows or duplicate tabs itself. The prompt therefore asks it to say, per step, what it did itself and what I must do by hand.

---

Du arbeitest in meinem Trainings-Sheet. Ziel: zwei Bereinigungen und eine Prüfung zu `Op_ID`-Werten. Ändere sonst NICHTS.

## Regeln (Hintergrund)
Ein gültiger Op_ID ist 1–64 Zeichen aus `[A-Za-z0-9_:.-]`, ohne führendes `-`, nicht leer. `OpsDedup.Op_ID` muss eindeutig sein: ein bekannter Op_ID liefert beim Retry das gespeicherte Ergebnis zurück, es wird nichts doppelt geschrieben.

## Harte Verbote
- Keine bestehende `Op_ID`, `Set_ID`, `Rule_ID`, `Change_ID`, `Job_ID` oder `Supersedes_ID` umbenennen oder kürzen, in keiner Tabelle. Andere Zeilen und die App verweisen darauf; ein Umbenennen bricht Retries und Verweise.
- Keine Zeilen löschen außer in Schritt 2, und dort nur unter der genannten Bedingung.
- Keine Spaltenüberschriften, Formeln oder Tabs ändern. Keine neuen Tabs außer dem Backup.

## Schritt 1: Backup
Dupliziere die Tabs `OpsDedup` und `Jobs` als `OpsDedup_backup_<heute>` und `Jobs_backup_<heute>`. Wenn du das nicht selbst kannst, schreib "BACKUP FEHLT: bitte manuell duplizieren" und höre auf, bis ich bestätige.

## Schritt 2: Doppelter Op_ID in OpsDedup
`OP_pc-20261219-1s8k13e1nmr3os` steht in Zeile 975 und 976.
- Zeige mir beide Zeilen vollständig (alle Spalten).
- Sind `Op_Type` und `Result_Json` in beiden Zeilen identisch: lösche die spätere Zeile (die mit dem späteren `Processed_At`), behalte die frühere.
- Sind sie nicht identisch: lösche nichts und zeige nur den Unterschied.
- Prüfe danach per Formel, dass in `OpsDedup` kein `Op_ID` mehr doppelt vorkommt, und nenne die Anzahl der Duplikate.

## Schritt 3: Zwei Jobs-Zeilen ohne Op_ID (nur Prüfung, nichts ändern)
Zeile 180 (`Job_ID = JOB_OP_sas-my2ra6qn-2albm`) und Zeile 184 (`Job_ID = JOB_OP_sas-my2sxcuu-54pia`) haben leere `Op_ID`, `Type`, `Status`, `Created_At`.
- Zeige beide Zeilen vollständig.
- Suche beide `Job_ID`-Werte in allen anderen Tabs (z. B. `LlmUsage`, `ChangeLog`, `Proposals`, `OpsDedup`) und liste jede Fundstelle (Tab, Zeile, Spalte).
- Empfiehl: "Waisenzeile, kann gelöscht werden" nur wenn es keine Fundstelle gibt; sonst "behalten". Lösche nicht selbst.

## Schritt 4: Nur zählen, nichts ändern
Gib mir eine Tabelle mit Anzahl und je zwei Beispielzeilen (Tab, Zeile, Wert) für:
a) `OpsDedup.Op_ID` und `Jobs.Op_ID` länger als 64 Zeichen, getrennt nach `Op_Type`.
b) `OpsDedup.Op_ID` ohne Präfix `OP_`, getrennt nach Präfix (`PS_`, `LEARNING_REVIEW_`, andere).
c) `Op_ID` mit `OP_OP_` am Anfang, in `Jobs`, `LlmUsage`, `OpsDedup`.
d) `Sets.Set_ID`, getrennt nach Form: `S_OP_<uuid>`, `SET_<uuid>`, `S_OP_<uuid>_<Zahl>`, andere.

## Ausgabe
Pro Schritt: "selbst erledigt" oder "bitte manuell", dazu die Ergebnisse. Am Ende eine Liste aller Zeilen, die du gelöscht oder geändert hast (Tab, Zeile, alter Inhalt).
