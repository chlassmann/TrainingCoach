# Review-Fixes 20.12.2026 – Deployment und Live-Checks

Die Code- und Teständerungen ersetzen keine Ausführung in Apps Script oder im Live-Sheet. Vor allen manuellen Änderungen eine Kopie des Live-Sheets anlegen. Alle Dateien aus `webapp/dist/` gemeinsam hochladen und danach Web-App und Apps-Script-Version gemeinsam aktualisieren; keinen gemischten Bundle-Stand verwenden.

## 1. AppLog reparieren, bevor Retention wieder läuft

1. Den Tab `AppLog` zusätzlich als eigenständige Sicherungskopie duplizieren.
2. Falls die Kopfzeile nicht in Zeile 1 steht (im Review wurde sie in Zeile 285 gefunden), diese exakte Kopfzeile in `A1:I1` setzen:
   `Log_ID`, `Ts`, `Level`, `Origin`, `Fn`, `Message`, `Context_Json`, `App_Version`, `Schema_V`.
3. Strukturell zerschossene Zeilen anhand ihres Inhalts identifizieren und nur nach Prüfung der Sicherungskopie bereinigen. Nicht starr die im Review genannten Zeilennummern löschen, da sich Zeilen durch vorherige Korrekturen verschoben haben können.
4. Die Spalten `A:I` einmalig als einfachen Text (`@`) formatieren. Der neue Code formatiert nicht mehr bei jedem Log-Einzelaufruf nach.
5. Erst danach `logRetentionDryRunLog` ausführen und das Ergebnis prüfen. Bei fehlender `Ts`-Spalte löscht die Retention absichtlich nichts.

## 2. Fehlende Learning-Spalten nach D189 ergänzen

`migrateLive.js` migriert diese beiden Sets-Spalten **nicht**. Den vorhandenen Schritt in [D189 – Kontinuierliches Lernen](d189-continuous-learning-user-checks.md) verwenden:

- In `Sets` hinter `Equipment_ID` **AO (41): `Feedback_Source`** mit `user_manual | automatic_loadcheck | import_legacy | unknown` ergänzen.
- **AP (42): `Substitution_Reason`** mit `availability | preference | other | unknown` ergänzen.
- Leere Bestandszeilen bleiben leer und bedeuten `unknown`; keine historischen Werte erfinden.

Die übrigen D189-Schritte, insbesondere `LearningExperiments`, Enum-Werte und `learning_mode=off`, separat gegen die Live-DB prüfen.

## 3. Config pflegen

Fehlende Metadaten ergänzen, ohne vorhandene Revisionen zu überschreiben:

- `applog_retention_days`: fehlendes `Updated_At` als aktuellen ISO-Zeitpunkt und `Rev=1` setzen.
- `plan.lower_muscles` und `nl_budget_ms`: fehlende `Description` ergänzen.
- `usd_eur`: Der zentrale Parser akzeptiert weiterhin Dezimalkomma und Punkt; ungültige optionale Werte werden wie bisher ignoriert, Pflichtwerte werden mit `CONFIG_MISSING` abgelehnt.

Den vorhandenen Live-Wert `safety_keywords` durch diesen geprüften Seed ersetzen:

```json
{"stems_substring":["schmerz","stechend"],"stems_boundary":["brenn","kribbel","taub"],"phrases":["schmerzen in der brust","ziehen im gelenk","ziehender schmerz","stechendes ziehen"]}
```

Danach fachlich gegenprüfen: `Gutes Ziehen im Lat` darf nicht allein wegen `zieh` eskalieren; `Ziehen im Gelenk` und `ziehender Schmerz` müssen weiterhin eskalieren. Die Seed-Änderung aktualisiert keine vorhandene Live-Zeile automatisch.

## 4. Drive-Import und Job-Laufzeit am echten System messen

1. Nach dem gemeinsamen Deployment einen manuellen Sync für einen einzelnen bereits importierten Tag ausführen. Dedup muss ihn als Duplikat erkennen; zusätzlich einen Tag mit geänderten Daten prüfen.
2. Bei failed/rejected Ops jetzt `results[].err`, den Warning-Kontext `chunk had failed ops` und das Summary-Feld `errors` auslesen. Erst anhand dieser Meldung Schema oder Payload korrigieren.
3. Die Batch-Größe bleibt vorerst bei 2. Eine Erhöhung auf 20 ist ohne Live-Messung nicht freigeben, weil sie auch die Lock-Dauer und den Verlust des Budget-Checkpoints zwischen Chunks vergrößert.
4. Dauer von `driveImport`/`healthSyncDays`, `bootstrap`, `weekPlan`, `planDay` sowie `jobsTick_` messen und weiterhin auf `finish_lock_busy` und das 360-s-Limit achten. Die VM-Tests beweisen weder reale Sheets-Latenz noch reales Lock-Verhalten.

## 5. LLM-Routing AG-02

- Für `gemini-flash-latest` keine Preiswerte erfinden. Die aktuellen Ein-/Ausgabepreise pro 1 Mio. Token aus der verwendeten Provider-Preisliste eintragen; aktive Routen brauchen beide Werte.
- Zum Diagnostizieren des HTTP 400 vorübergehend `llm_debug=TRUE` setzen, genau eine AG-02-Anfrage reproduzieren und Status sowie Raw Response in `api_llmDebug` prüfen. Danach Debug wieder auf `FALSE` setzen, weil Raw Responses im AppLog landen.
- `saveRouting` mit gültigen Preiswerten testen; ungültige oder fehlende Preise müssen weiterhin abgelehnt werden. Die neue Komma-Normalisierung betrifft den Config-Pfad; die Routing-Validierung bleibt unverändert.

## 6. BodyMetrics und Deployment-Hygiene

- An `Admin_menu.gs` und `screens_core.js` sind keine weiteren Alt-Spalten-Fixes nötig: Die verbleibenden `Weights_Json`/`Days_Json`/`Metric_ID`-Zugriffe gehören zur gekapselten Legacy-Migration bzw. zum Legacy-Reader-Ausschluss nach D190/D191. Nur wenn alte Wochenzeilen vorhanden sind, den bestehenden BodyMetrics-Migrationspfad verwenden.
- Der Build enthält weder `docs/attachments/Code.gs` noch `webapp/spikes/`. `.claspignore` sperrt zusätzlich `Code.gs` und `spikes/**` innerhalb des Upload-Roots `dist/`.
- `screensRetentionDryRunLog` bleibt absichtlich als dokumentierter Editor-Einstieg erhalten. Entfernt wurde nur die nachweislich ungenutzte Funktion `ApiDev_obj_`.
