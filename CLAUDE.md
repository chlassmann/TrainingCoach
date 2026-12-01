# Trainingscoach WebApp – Projektinstruktionen

## Geltungsbereich
Dieses Projekt ist die **Web-App** (Google Apps Script + HTML-Client, Google Sheet als Datenbank). Sie ist
**vollständig vom Legacy-Projekt "Training Coach" getrennt** (Trennung 17.11.2026, gefilterte Git-Historie).
- **Legacy ignorieren.** Nie in `C:\Claude\Private\Training Coach` lesen, schreiben oder darauf verweisen; keine
  Legacy-Skills (`daily-plan`, `log-workout` …), kein `training_log.csv`-Workflow, keine Coach-Chats.
- **Einzige Berührung:** `fixtures/legacy-snapshot/` = eingefrorene, **schreibgeschützte** Kopie der Legacy-Daten
  (Log, Mapping, Plan, Präferenzen, `tools/training_tools.py`, altes CLAUDE.md), die Migration und Tests als Fixtures
  brauchen. Nie ändern, nie aktualisieren; neue Fakten gehören in Seeds/Docs dieses Projekts.
- Die Fachregeln (Split, Korridor 12–16 Sätze, Zeitgrenzen Mo–Fr 60 / Sa–So 75 Min, Readiness, Safety-Gate) stehen in
  `docs/webapp/` und als Code in `webapp/rules/`; maßgeblich ist `docs/webapp/decided_rules.md`.

## Struktur
- `webapp/` – Regelmodul (`rules/`), Server (`server/`, Apps Script), Client (`client/`), Schema/Kit (`schema/`), Tests (`tests/`), Build (`build.mjs`, Ausgabe `dist/`).
- `migration/` – Python-Importer, die aus dem Snapshot die Sheet-Seeds (`migration/out`, nicht eingecheckt, per `python -I migration/import_history.py` erzeugen) bauen; Tests in `migration/tests`.
- `docs/webapp/` – Architektur, Datenmodell, Entscheidungen (`decided_rules.md`), Handoffs und Nutzer-Checks (`handoff/`).
- `reports/` – Kind-Session-Berichte; `WORKSTREAMS.md` – Board paralleler Streams; `handoff.md` – Index.

## Befehle (in `webapp/`)
- `npm run check` – Typecheck, Lint, alle Tests inkl. `check:py` (migration/tests). Vor jedem "fertig" ausführen.
- Nach Schemaänderungen: `python -I migration/import_history.py` (sonst scheitert `test_out_fresh`).
- Ohne `webapp/node_modules`: `npm ci` in `webapp/`.
- **Alle** `webapp/dist/*.gs` zusammen in Apps Script hochladen.

## Arbeitsregeln
- Nutzer-Checks (Apps Script, Live-Sheet, Drive, Gemini) stehen in `docs/webapp/handoff/`; nie als "verifiziert" melden, was nur im Harness lief.
- Entscheidungs-IDs: nächste freie D-ID per `grep` in `decided_rules.md` bestimmen.
- CLAUDE.md "Known pitfalls" nur auf dem Hauptbranch editieren.

## Known pitfalls
- **Kalibrierung/Abweichung nicht markiert**: Top-Set deutlich über Ziel-RIR oder `New_Device = ja` → Hinweis in `Notes`
  (Progressionsbasis ja/nein); Back-off 85–90 % der Top-Last prüfen. Guard: `validate` warnt bei `New_Device = ja` ohne Hinweis.
- **Keyword-Mapping-Kollisionen**: Teilstring-Treffer können falsch greifen ("Maschine" enthält
  "chin") — neue Keywords mit `unmapped` und den Mapping-Tests prüfen.
- **Zählcode driftet von der Regeldefinition**: `volume()` zählte die Spalte `Sets` und ignorierte den Hard-Set-Filter (≤ 4 RIR) aus `muscle_map.md` (K1). Jede Zählregel im Doku-Text braucht einen Test, der sie am Zählcode prüft (`TestK1HardSets`); fehlender RIR zählt als hart.
- **Doku-Fix ohne Quelle**: Eine Tatsache (z. B. "gym100 hat ein Rack", D44/D45) wurde in der Doku korrigiert, aber nicht im Seed/Importer, der sie erzeugt (`migration/import_history.py`). Bei jeder Korrektur von Fakten Doku **und** erzeugende Skripte/Seeds per `grep` angleichen, Regressionstest zuerst. Guard: Liste `FACTS` in `migration/tests/test_seed_facts.py`.
- **JS-Module im selben globalen Scope** (Apps Script / Browser): Top-Level-`const` verschiedener Dateien kollidieren (`Identifier 'MS_PER_DAY' has already been declared`). Regelcode nur über den Bundle-Build (`webapp/build.mjs`, je Modul eigener Scope) ausliefern; `npm run check` in `webapp/` testet das Bundle.
- **Importer liest flüchtige Dateien**: `migration/import_plan.py` zog Vorlagen aus `data/next_session_plan.md`, die `daily-plan` (Schritt 9) nach jedem Log überschreibt → der Importer brach beim nächsten Plan (`heading not found`). Generatoren/Importer lesen nur stabile Quellen (`plan_horizon.md`, Seeds); Test `test_templates_do_not_depend_on_next_session_plan`.
- **Entscheidungs-ID doppelt vergeben**: Eine neue Zeile in `docs/webapp/decided_rules.md` nahm eine vergebene ID (D50 = e1rm-null-RIR, im Code referenziert). Vor dem Eintragen die nächste freie ID per `grep` bestimmen; Test `test_decision_ids_are_unique`.
- **Tabellenzeile ≠ Wirkung im Code**: Eine Datenzeile (z. B. `GymEquipment Present=yes`) kann im Code folgenlos sein, und eine nur aus einer Positivliste gefolgerte Abwesenheit (Leg Extension fehlte auf der Liste) ist kein `no`. Bei Seed-Änderungen Abwesenheit erst nach Nutzerbestätigung als `no` speichern (sonst `unknown`) und das Ergebnis der Auswertung (`availability`) gegen den echten Seed testen (`webapp/tests/server_plan_test.js`). Guard: `migration/tests/test_seed_facts.py`: `no` braucht eine datierte Nutzerbestätigung.
- **Live-Sheet-Import aktualisiert nie**: `adminImportCsv_` überspringt vorhandene Schlüssel. Änderungen an Seed/Vorlagen (Present, Session_Type, Umbenennung = neue ID) kommen im Live-Sheet nur per manueller Korrektur an; jeder solche Schritt gehört als Nutzer-Check mit exakten IDs in `docs/webapp/handoff/` (IDs per Skript aus altem/neuem Seed ableiten, nicht von Hand tippen).
- **Zahlenfeld wird Datum**: Deutsche Sheet-Locale macht aus der Eingabe `1.2` ein Datum (`2026-01-31T23:00Z`); der Code liest den Zeitstempel als Preis, und die Kosten explodieren (`Number()` ≈ 1,7·10¹²). Numerische Konfigurationszellen per Guard prüfen, der Datum, Text oder Nicht-Zahl ablehnt (Route überspringen, nie bepreisen). Regressionstest: `llm_core_test.js`, Test „price guard“.
- **Apps-Script-Bundle nur teilweise hochgeladen**: Neue `Api_llm.gs` mit alter `LlmCore.gs` schickte Gemini-Zeilen an den LiteLLM-Proxy (12.11.2026, "Invalid model name"). Immer alle `webapp/dist/*.gs` zusammen hochladen; `ApiLlm_run_` meldet `BUNDLE_STALE`, wenn `LlmCore.PROVIDERS` fehlt (Test `llm_core_test.js`).
- **Formelzeichen in ID-Feldern**: Freitext war per `safeText` geschützt, aber ID-Felder (`idOk`) ließen ein führendes `-` zu und landen unneutralisiert im Sheet/CSV-Export. Jedes Feld, das ins Sheet geht, läuft durch `safeText` oder eine Whitelist ohne `= + - @`; Test `P21` in `webapp/tests/server_core_test.js`. Zwei Kopien von `safeText` (je Bundle-Scope) werden per Test gleichgehalten.
- **Öffentliche Apps-Script-Funktionen sind Web-Endpunkte**: jede globale Funktion ohne `_`-Suffix ist per `google.script.run` aufrufbar (auch `admin_*` mit freien Argumenten). Funktionen mit Argumenten heißen `...Name_`; öffentlich bleiben nur Editor-Einstiege mit festen Argumenten. Test `P22` in `webapp/schema/test_import.js`.
- **Schreibpfad ohne Formel-Guard / kopierter Guard**: Jede Stelle, die Freitext in eine Zelle schreibt (auch Logs wie `Api_log_`), muss durch `ApiCore.safeText`; Guards nie kopieren (zwei Kopien driften, nur ein Test hielt sie gleich). Neue Schreibpfade per `grep` auf `setValues`/`Api_append_` prüfen. Guard: Test `webapp/tests/write_paths_test.js` (neue schreibende Datei dort registrieren).
- **Test-Stubs verdecken API-Verhalten**: Ein Stub, der liefert, was der Code erwartet (z. B. `SpreadsheetApp.getActive()` im Standalone-Projekt, Trigger-Scope), beweist nur die Verdrahtung, nicht das Verhalten. Nicht bewiesene API-Annahmen als Nutzer-Check in `docs/webapp/handoff/` aufführen und den dokumentierten Fallback bevorzugen.
- **Eine kaputte Zelle bricht den ganzen Lesevorgang ab**: Parse-Fehler pro Zeile (z. B. ungültiges Datum) überspringen und zählen, nie aus dem Batch werfen.
- **`window.confirm/alert/prompt` im Sandbox-iframe blockiert**: In der Web-App (HtmlService-iframe) nur In-App-Bestätigungen verwenden. Guard: eslint `no-alert` und `webapp/tests/no_dialog_scan_test.js` (HTML).
- **Eingabe geht beim Neuzeichnen verloren**: Ein Button im selben Sheet (z. B. Dauer-/RPE-Sheet) zeichnet es neu und leert getippte Felder. Entwurfswerte im UI-State halten (`ui.finMin`) und beim Rendern zurückschreiben; **kein Automatiktest** (DOM-Eingabe im Harness nicht abgedeckt) → Nutzer-Check Nr. 11 in `docs/webapp/handoff/horizon-runner-user-checks.md`.
- **Sheet öffnet zu früh / nicht nach Neustart**: Ein einmaliges UI-Flag, das aus einer zu schwachen Bedingung ("irgendein Satz geloggt") gesetzt wird, öffnet Sheets mitten in der Einheit; wird es nicht im gespeicherten State wiederhergestellt, fehlt es nach App-Kill. Öffnen nur über die echte Endbedingung (`allDone`) und Zustand persistieren (Resume-Test).
- **Löschen gibt Schlüssel frei / bleibt als Skip sichtbar**: Ein gelöschter Satz ist eine ersetzende `set_skip`-Zeile (Status skipped + Supersedes_ID; Notes werden gekürzt, nie darauf prüfen), der natürliche Schlüssel `sessionId|slotId|setNo` wird nie neu vergeben. Jeder Leser (Verlauf, Report, Volumen) muss sie ausblenden, nicht als übersprungenen Satz zeigen; Test `history_test.js`.
- **Wartungsschritt ohne Besitzer**: Ein Datenbestand (z. B. Tab `HorizonTargets`), den kein Skill pflegt, veraltet still (App fiel auf `no_horizon` zurück). Jede neue Datenquelle bekommt im selben Schritt einen Pflichtschritt im zuständigen Skill (`weekly-review`) samt Generator (`training_tools.py horizon`) und Nutzer-Handoff. Guard: Test in `tests/test_doc_guards.py`: jedes generierte Artefakt hat einen Besitzer-Skill.
- **Uploads/Batches still gekürzt, Werte außerhalb des Fensters verworfen**: Der Körperdaten-Import nahm nur 3 Bilder (`slice(0, 3)`) und warf alle Werte außerhalb der laufenden Woche weg (15.11.2026). Nie still kürzen (stückeln und Fortschritt zeigen); Werte ihrem eigenen Datum/ihrer Woche zuordnen statt verwerfen. Test `webapp/tests/body_import_test.js`.
- **Speichern ersetzt statt zusammenzuführen**: Ein Wochen-Save als Komplett-Ersatz löscht Tageswerte, die nicht im aktuellen Import stehen. Speichern = Merge je Tag mit Vorschau, was überschrieben wird.
- **Server-Tag (UTC) ≠ Handy-Tag (lokal)**: Datumsgrenzen (heute, Wochenfenster) mit Toleranz bzw. lokalem Tag rechnen. Guard: Test `webapp/tests/today_guard_test.js`.
- **Neue Sheet-Spalten erreichen das Live-Sheet nicht**: `toRow` verwirft unbekannte Spalten; Header-Erweiterung im Live-Sheet ist ein Nutzer-Check mit exakten Spaltenbuchstaben in `docs/webapp/handoff/`. Nach Schemaänderungen `python -I migration/import_history.py` laufen lassen, sonst scheitert `npm run check` an veralteten `migration/out`-CSVs. Guard: Test P43 in `webapp/tests/server_core_test.js` (verworfene Schlüssel).
- **Progression still blockiert**: Supersätze ohne `repRange` übersprangen `nextLoad`, fehlender RIR zählte als 0, Back-offs flossen in die Top-Set-Steigerung (15.11.2026, D110/D111). Jede Plan-Form (Einzel, Supersatz, Top-Set/Back-off) braucht einen Test, der bis zum Prefill im Runner zeigt, dass bei erfülltem Kriterium tatsächlich gesteigert wird.
- **Regel liest Felder, die es nicht gibt**: `validatePlan` prüfte `Pull_Pattern`/`Overhead_Triceps`, die in keinem Schema standen (D112). Neue Spalte = Doku-Tabelle + `tabs.json` + Seed/Importer + Kit (`node webapp/schema/build_kit.js`) + Live-Sheet-Schritt; Test gegen den echten Seed. Guard: Test `webapp/tests/field_reads_test.js`.
- **Commit-Gate unvollständig**: `npm run check` führte die Python-Suites nicht aus (A wurde ohne `migration/tests` committet). Seit 16.11.2026 läuft `check:py` (beide Suites) in `npm run check`; Frische-Tests `webapp/tests/kit_fresh_test.js` und `migration/tests/test_out_fresh.py` schlagen bei veralteten generierten Dateien an. Generierte Dateien (`schema/kit/Code.gs`, `migration/out`) bei Merge-Konflikten neu erzeugen, nie von Hand mergen.
- **UI-Control ersetzt, Test hängt am alten Handler**: Beim Austausch eines Bedienelements (Dropdown → Stepper) die Tests auf das neue Element umstellen; ein Test auf einen toten Handler ist grün und beweist nichts. Guard: `assertRendered` in `webapp/tests/client_runner.js` lässt Klicks auf nicht gerenderte Controls scheitern (Ausnahme nur explizit `unchecked`).
- **Aufteilen ohne Verlusttest**: Klassifizier-/Split-Schritte (Notes → Cue/intern, `migration/classify_notes.py`) brauchen einen Test, dass alle Texte des Originals erhalten bleiben.
- **Stub-Kontext erreicht UI-Pfad nicht**: Im Browser-Harness fehlen Server-Aufrufe (Übersicht, Alternativenliste, Gym-Wahl); nur Funktionsebene ist dann getestet. Solche Pfade als Nutzer-Check in `docs/webapp/handoff/` aufführen, nie als "verifiziert" melden.
- **Upsert ohne Schlüssel überschreibt die vorige Zeile**: `ApiProp_rowKey_` fiel für Tabs ohne eigenen Zweig auf `Rule_ID|Change_ID` zurück; `ExerciseMuscle` (Schlüssel Exercise_ID+Muscle) hatte keinen, deshalb überschrieb die zweite Muskelzeile beim Anlegen per Upsert die erste (01.12.2026, D171). Jeder Upsert auf einem Tab mit eigenem Schlüssel braucht einen Zweig **und** den Full-Tab-Read; Test: zwei Zeilen in einem Aufruf schreiben und beide im Sheet erwarten (`webapp/tests/api_proposals_test.js`).
