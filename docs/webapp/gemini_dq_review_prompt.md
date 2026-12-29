# Gemini-Prompt: DQ-Prüfung Sets ohne Exercise_ID + kcal-Ausreißer 26.12. + AppLog-Header-Migration (Stand 29.12.2026)

Gemini liest die Daten selbst aus dem Sheet (Fähigkeit laut Nutzer; UNVERIFIED: ob deine Gemini-Oberfläche das Sheet per Link/Workspace-Zugriff öffnet. Wenn nicht, die Blöcke [A]–[E] unten als CSV/Text anhängen).

Sheet: https://docs.google.com/spreadsheets/d/1Z_UiehE7iZf9qBQhsbbU4ANA5IrL1jlnTBPOUzavEfg/edit

Hänge zusätzlich `docs/webapp/sheet_schema_for_gemini.md` an (Spalten, Typen, Enums aller Tabs; generiert aus `tabs.json`). Sonst ist nichts zu kopieren. Der Prompt unten nennt die Quellen, Gemini holt sie.

---

## Prompt (ab hier kopieren)

Du bist Datenqualitäts-Prüfer für ein persönliches Trainings-Tracking (Krafttraining, Ernährung). Antworte auf Deutsch, knapp, ohne Einleitung. Erfinde nichts: Wenn eine Zuordnung nicht eindeutig aus den Daten folgt, schreibe „unklar" und nenne, was du zur Klärung brauchst.

### Datenquellen (selbst aus dem Sheet lesen, nur lesen, nichts ändern)
Öffne das Sheet https://docs.google.com/spreadsheets/d/1Z_UiehE7iZf9qBQhsbbU4ANA5IrL1jlnTBPOUzavEfg/edit und lies:
- **[A]** Tab `Sets`: die 8 Zeilen mit leerer `Exercise_ID` und ihre Set_IDs (`S_OP_78ccfad8-0a2a-448c-bddd-7d64aabe38a8`, `S_OP_0ab7d196-bd38-48f8-b6a8-b03630a1f2b6`, `S_OP_9d4d3207-939d-4bab-91e4-4c4f601ebbe1`, `S_OP_4b7f7365-c482-42a3-b0aa-27bd1498ecf9`, `S_OP_2a3f197a-570f-400b-8bb9-d08637ea8b46`, `S_OP_bcc8fa48-d9fd-4501-ad45-12e93ad7af91`, `S_OP_116d294c-7506-463c-bfda-69cb335289d3_1`, `S_OP_116d294c-7506-463c-bfda-69cb335289d3_2`), dazu alle anderen Sets der jeweils gleichen `Session_ID`.
- **[B]** Tab `Exercises`: Exercise_ID, Name, Movement_Pattern, Primary_Muscle.
- **[C]** Tab `Sessions` für die betroffenen Session_IDs (Datum, Split/Typ).
- **[D]** Tab `BodyMetrics`, 19.12.–29.12.2026 (Datum, weight, kcal, protein, carbs, fat, steps, sleep).
- **[E]** Tab `AppLog`: Zeile 1 (Header) und 15 Datenzeilen, davon mindestens 5 mit gefülltem `Action` und mindestens 5 mit gefülltem `Fn` (nur für Aufgabe 3).
Spaltennamen kommen aus Zeile 1 des jeweiligen Tabs, nicht aus dieser Liste. Falls die Schema-Datei `sheet_schema_for_gemini.md` angehängt ist, gilt sie als Soll-Zustand. Fehlt ein Tab oder eine Spalte, melde das zuerst, statt zu raten. Zeige zu jedem Block kurz, wie viele Zeilen du gelesen hast (Plausibilitätscheck: [A] muss 8 Set-Zeilen liefern).

### Aufgabe 1: Sets ohne Exercise_ID
Die Sets in [A] (aus dem Sheet gelesen) haben eine leere Exercise_ID. Schlage für jedes Set die wahrscheinlichste Übung aus [B] vor.
Nutze dafür: die übrigen Sets derselben Session (Reihenfolge, Set_No), das Session-Datum und den Split aus [C], Gewicht/Wiederholungen im Vergleich zu früheren Sets derselben Übung.
Ausgabe als Tabelle: Set_ID | Session/Datum | Gewicht × Wdh | Vorschlag Exercise_ID | Konfidenz (hoch/mittel/niedrig) | Begründung in einem Satz.
Setze Konfidenz „hoch" nur, wenn Gewicht, Wiederholungen und Position in der Session zusammenpassen. Bei „niedrig" oder „unklar" kein Vorschlag erzwingen.
Danach: Welche Sets sollten besser gelöscht als zugeordnet werden (Fehleingabe, Testdaten, Dubletten)? Begründe.

### Aufgabe 2: kcal-Ausreißer 26.12.2026
Am 26.12. stehen kcal 6616, Protein 448 g, Carbs 696 g, Fett 209 g, Schritte ~21.100, Gewicht 70,65 kg in [D]. Erwartet sind 1500–6000 kcal und Protein ≤ 300 g.
1. Prüfe die Makro-Rechnung: 4×Protein + 4×Carbs + 9×Fett gegen die kcal. Passt sie intern? (Rechnung zeigen.)
2. Vergleiche mit den Tagen davor und danach in [D]. Ist der Tag ein Ausreißer oder liegt ein Trend vor (Aufbauphase, hohe Tage)?
3. Wirkt der Wert wie ein Tracker-Fehler (z. B. Mahlzeiten doppelt gebucht, Einheit falsch)? Prüfe: Verhältnis zu den Nachbartagen, Gewichtsänderung, Schlaf.
4. Empfehlung: „bestätigen" (Wert ist plausibel), „korrigieren" (nenne einen plausiblen Zielwert und wie du ihn herleitest) oder „verwerfen". Gib eine Konfidenz an.

### Aufgabe 3: AppLog-Header auf die Spec migrieren (Apps-Script-Vorschlag, kein Ausführen)
Das Schema-Kit meldet `header_mismatch` für den Tab `AppLog`, weil das Live-Sheet noch die alte Spaltenreihenfolge hat. Das Kit überschreibt fremde Header absichtlich nie, deshalb muss die Migration einmalig von Hand laufen.
- Soll (Spec, Spalten 1–9): `Log_ID, Ts, Level, Origin, Fn, Message, Context_Json, App_Version, Schema_V`
- Ist (Live, Spalten 1–11): `Log_ID, Ts, Level, Origin, Action, Message, Context_Json, App_Version, Fn, Schema_V, Rev`
- `Rev` (Spalte 11) ist zulässige Extra-Spalte hinter der Spec und bleibt unverändert, danach rückt sie auf Spalte 10.
- Die App schreibt AppLog nach Spaltenname, `Action` wird nicht mehr befüllt. Alte Zeilen können in `Action` (E) einen Funktionsnamen haben, neuere in `Fn` (I).
Liefere ein Apps-Script `migrateAppLog()` für das gebundene Skript des Sheets:
1. `dryRun`-Parameter (Standard `true`): loggt nur, was passieren würde (Zeilenzahl, wie viele Zeilen aus E übernommen werden, wie viele aus I, wie viele leer bleiben). Ändert nichts.
2. Prüft zuerst, dass Zeile 1 exakt dem Ist-Header oben entspricht. Sonst abbrechen mit klarer Meldung (Skript nie auf einen unbekannten Header anwenden).
3. Neuer Wert für `Fn` je Zeile = Wert aus I, falls nicht leer, sonst Wert aus E. Schreibe die neue Spalte E in EINEM `setValues`-Aufruf (kein Zeile-für-Zeile-Schreiben).
4. Benenne E1 in `Fn` um, lösche danach Spalte I (`deleteColumn(9)`), fixiere Zeile 1 (`setFrozenRows(1)`).
5. Legt vorher eine Sicherungskopie des Tabs an (`copyTo`, Name `AppLog_bak_<yyyyMMdd>`), außer bei `dryRun`.
6. Verwende `LockService.getScriptLock()`, `SpreadsheetApp.flush()` am Ende und einen Rückgabewert mit den Zählern.
Zeige danach, wie ich prüfe, dass es geklappt hat: Header gleich Spec in den Spalten 1–9, Zeile 1 fixiert, Zeilenzahl unverändert, keine Zeile mit leerem `Fn`, die vorher in E oder I einen Wert hatte. Markiere jede Apps-Script-Funktion, die du nicht sicher kennst, als UNVERIFIED.
Hinweis: Das Skript steuert nur diesen einen Tab. Es ändert weder `Start` noch `Wochenstatus` (App-verwaltete Tabs, werden vom Menü der App angelegt) und nicht `ModelRouting` (die Extra-Spalten `Short`, `Long` sind gewollt).

### Format
- Abschnitt 1: Tabelle zu Aufgabe 1, danach Lösch-Kandidaten.
- Abschnitt 2: Rechnung, Vergleich, Empfehlung.
- Abschnitt 3: Apps-Script `migrateAppLog()` in einem Codeblock, danach Prüfliste.
- Am Ende eine Liste „Rückfragen an mich", falls Daten fehlen. Keine Rückfragen, wenn nichts fehlt.
