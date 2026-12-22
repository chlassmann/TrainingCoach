# D203 – Performance/Schreibzugriffe: User-Checks

| Feld | Wert |
|---|---|
| Datum | 22.12.2026 |
| PR | [chlassmann/TrainingCoach#105](https://github.com/chlassmann/TrainingCoach/pull/105) |
| Release | [release-2026.12.22.md](../releases/release-2026.12.22.md) |
| Status | Code und VM-Tests geprüft; Apps Script, Cloud Logging und Live-Sheet **noch nicht verifiziert** |

Vor allen Live-Änderungen eine Kopie des Spreadsheets anlegen. Beim Deployment alle Dateien aus `webapp/dist/` gemeinsam übernehmen und Web-App sowie Apps-Script-Version gemeinsam aktualisieren; keinen gemischten Bundle-Stand verwenden. Die VM-Tests ersetzen keinen der folgenden Checks.

## 1. Cloud Logging und historischer AppLog

- [ ] Vorher im Tab `AppLog` (im Menü als „AppLog (Altbestand)“ beschriftet) die letzte Zeile und den neuesten `Ts` notieren.
- [ ] Eine protokollierte Owner-Aktion ausführen, zum Beispiel bei konfiguriertem Health Sync `ApiDriveImport_backfill`; der Import ist opId-idempotent. Danach das Apps-Script-Ausführungsprotokoll und Cloud Logging öffnen.
- [ ] Der neue Eintrag muss als JSON-Text mit `logId`, `ts`, `level`, `origin`, `fn`, `message`, `context`, `appVersion` und `schemaV` sichtbar sein. Das tatsächlich von Google erzeugte Payload-Feld (`jsonPayload`, `textPayload` oder nur Execution Log) mit Screenshot/Notiz dokumentieren; aus dem VM-Stub allein folgt kein `jsonPayload`.
- [ ] In Cloud Logging dürfen keine LLM-Rohantworten, Prompts, `body`, `errorMessage` oder Schlüssel stehen.
- [ ] Nach weiteren App-/Job-Aktionen darf `AppLog` keine neuen aktuellen Zeilen enthalten. Die nächtliche Retention darf den Altbestand verkleinern; das ist kein Gegenbefund.

## 2. LLM-Debug und Budget-Zeilen

- [ ] `llm_debug=TRUE` setzen und eine Model-List-Aktualisierung auslösen. `api_llmDebug` darf als Owner genau die zwischengespeicherte Rohantwort anzeigen; Cloud Logging enthält nur Metadaten.
- [ ] `llm_debug=FALSE` setzen: Das Debug-Popup zeigt keine Einträge mehr. Vorhandene Cache-Einträge laufen spätestens nach einer Stunde ab; maximal 20 Einträge werden gehalten.
- [ ] Nach echten synchronen Aufrufen (`api_loadCheckWhy` und/oder `api_nlInput`, sofern konfiguriert) sowie einem Hintergrundaufruf in `LlmUsage` eine Zeile je HTTP-Versuch prüfen. `llmBudgetLog` muss denselben plausiblen Monatswert wie die Zeilen und der Proxy ausweisen.
- [ ] Alle Cloud-Logging-Ereignisse `llm_usage_write` kontrollieren. Auch mit 8000 ms Wartezeit kann ein anhaltender Lock ein Usage-Append verhindern; in diesem Fall fehlt eine Budget-Zeile und muss vor weiterer Budget-Nutzung manuell mit den Proxy-Kosten abgeglichen werden. Der Fehler darf nicht still akzeptiert werden.

## 3. Zwei Geräte, Locks und Client-Queue

- [ ] Mit zwei eingeloggten Geräten kurz nacheinander Readiness/Planung sowie Session-Start und -Finish auslösen. Kurze Kontention darf nicht mehr nach 250 ms zu „Die Bereitschaft wurde noch nicht gespeichert“ führen; die kritischen Batches warten bis zu 8000 ms.
- [ ] Einen echten `LOCK_BUSY` nach Ablauf des Budgets provozieren, falls betrieblich möglich: Die Operation bleibt in der Queue, der Retry erzeugt keine Dublette und ChangeLog-/OpsDedup-Reihenfolge bleibt intakt.
- [ ] Normale `set_log`- und `body_week`-Ops sammeln bis zu 500 ms und spätestens 2 s; kritische Typen und „Jetzt senden“/explizites Speichern flushen sofort.
- [ ] Offline eine Operation erfassen, die App neu laden und wieder online gehen: Die Operation ist vor `enqueue()` synchron in localStorage persistiert und wird genau einmal fachlich angewendet.

## 4. Zelltypen auf einer Sheet-Kopie

Mit einem Test-Deployment gegen die Kopie schreiben und vorher/nachher Zellformat und Wert vergleichen:

- [ ] `Sessions`: `Date`, `Week_Start`, `Started_At`, `Ended_At`, `Session_Min`, `Block_Week` und `Rev` bleiben als Datum bzw. Zahl typisiert; IDs und Status bleiben unverfälscht.
- [ ] `Sets`: `Weight_Kg`, `RIR`, `Round`, `Block_Week` und `Written_At` bleiben typisiert; `Weight_Raw`, `Session_ID`, `Slot_ID` und Notizen bleiben Text.
- [ ] `BodyMetrics`: `Date`, `Weight` und weitere numerische Felder bleiben typisiert; `latestBodyWeeks`, Body-Charts und die vorhandenen Goldens liefern unveränderte Werte.
- [ ] Mehrere Updates derselben Zeile in einer Execution formatieren nur einmal; eine neue Execution prüft erneut. Die Annahme gilt nur pro Execution und ist nicht als dauerhafter Sheet-Zustand zu interpretieren.

## 5. Retention und echte Performance

- [ ] `logRetentionDryRunLog` ausführen: Auswahl und Limits bleiben nachvollziehbar, der Probelauf löscht nichts. Der Einzelzeilen-Fallback nach einem Blockfehler ist durch `retention_core_test.js` abgedeckt; keinen Fehler ins Live-Sheet injizieren.
- [ ] Reale Dauer und Lock-Fehler für Set-Batch, Readiness, Session-Finish, Job-Tick und Health Sync messen und mit dem Stand vor PR #105 vergleichen. Erst diese Messung belegt die Performance-Verbesserung; die VM-Laufzeit ist kein Performance-Nachweis.

## Abnahme

Erst wenn alle zutreffenden Punkte mit Datum und Ergebnis dokumentiert sind, gilt D203 als live verifiziert. Bis dahin bleibt der Release-Status „Code getestet, nicht live“.
