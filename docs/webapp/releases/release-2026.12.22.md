
| Feld | Wert |
|---|---|
| Datum | 22.12.2026 |
| Basis | `main` bei `e2b2b59` plus PR #105, Branch `vibe/performance-write-batching-f6119d` |
| BUILD_ID | `b8a956f4245b` |
| RULES_HASH | `fbbf90a8b4105905cba7c3ecac75f5d5e8d604582adac7e0822e5094176a3cc1` (unverändert: keine Regeländerung) |
| Entscheidungen | D203 (`docs/webapp/decided_rules.md`) |
| Stand | Performance-Release mit Nachzug aus dem Review von PR #105 |
| Status | Code getestet, **nicht live** |

## Enthaltene Änderungen

| Bereich | Wirkung | Dateien |
|---|---|---|
| Technisches Logging | Neue Einträge gehen als JSON-Text an Cloud Logging statt in `AppLog`; der bisherige Tab bleibt nur Altbestand mit Retention. LLM-Rohantworten liegen owner-seitig maximal 20 Einträge und eine Stunde im Script-Cache, nicht in Cloud Logging. | `server/Api.gs`, `server/Api_llm.gs` |
| Server-Schreibzugriffe | Appends, Upserts und Retention bündeln Zeilen/Blöcke; No-op-Updates und bereits formatierte Bereiche werden übersprungen. ChangeLog-, Natural-Key- und opId-Verträge bleiben erhalten. | `server/Api*.gs` |
| Lock-Budgets | Gewöhnliche interaktive Aufrufe warten 250 ms, Hintergrundaufrufe 8000 ms. Kritische Batch-Typen und sämtliche `LlmUsage`-Appends verwenden 8000 ms. | `server/Api.gs`, `server/Api_llm.gs`, `server/Api_jobs.gs` |
| Client-Queue | Normale Kicks sammeln 500 ms und spätestens 2 s; kritische Operationen und explizites Speichern flushen sofort. localStorage-Persistenz, Backoff und Idempotenz bleiben bestehen. | `client/queue.js`, `client/Index.html`, `client/runner.js`, `client/screens.js`, `client/shot.js`, `client/health_sync.js`, `client/safety.js` |
| Doku und Tests | Aktive Architektur-/API-Dokumente, Fokus-Tests und diese Release-/User-Check-Unterlagen wurden nachgezogen. | `docs/webapp/`, `tests/` |

## Review-Nachzug

1. `LlmUsage` hängt nicht mehr von `req.sync` ab: sync, async und undefiniert verwenden denselben 8000-ms-Lock. Ein verbleibender `LOCK_BUSY` wird als Error protokolliert und ist im User-Check ausdrücklich manuell abzugleichen.
2. Batches mit `session_start`, `session_finish`, `session_reopen`, `readiness` oder `health_flag_discard` erhalten 8000 ms; gewöhnliche Batches bleiben bei 250 ms und explizite Aufrufer-Override werden respektiert.
3. `Api_log_` übergibt `JSON.stringify(entry)` statt eines Objekts. Das reale Editor-/Cloud-Logging-Verhalten bleibt ein Pflicht-User-Check.
4. D203, Handoff/User-Checks und diese Release-Notiz ergänzen die Repo-Konvention.
5. Textformate gelten nur für `ApiCore.textColumns`; typisierte Spalten werden nicht mehr zeilenweit zu Text. Format-Caching gilt pro Execution und ist dokumentiert; die Live-Prüfung auf einer Sheet-Kopie bleibt Pflicht.
6. Schlägt ein Retention-Block fehl, wird absteigend auf Einzelzeilen zurückgefallen, statt bis zu 500 Zeilen für den Lauf zu verlieren.
7. `stop()` verwirft einen angeforderten Single-Flight-Follow-up. Die Promise-Semantik normaler Kicks, die bewusste Nicht-Sofortigkeit von `set_log`/`body_week` und die AG-12-Reihenfolge Property `seen=false` → Jobs-Append → Property `seen=true` sind in D203 dokumentiert.

## Verifikation

- Fokus-Tests für Lock-Wahl, `LlmUsage` bei sync/async/`LOCK_BUSY`, JSON-Logging, typisierte Spalten, Queue-`stop()` und Retention-Fallback: erfolgreich.
- `npm run check`: Typecheck und ESLint erfolgreich; 83 JavaScript-Testdateien grün; 98 Python-Tests erfolgreich (76 wie im Checkout vorgesehen übersprungen).
- `node build.mjs`: erfolgreich mit BUILD_ID `b8a956f4245b` und unverändertem RULES_HASH.
- **Nicht in der Sandbox verifiziert:** Apps-Script-Laufzeit, reales Cloud-Logging-Payload, echte Sheets-Lock-Performance, Zwei-Geräte-Verhalten und Live-Zelltypen.

## Deployment-Runbook

1. **Backup:** Eine aktuelle Kopie des Live-Spreadsheets anlegen.
2. **Lokal prüfen:** `cd webapp && npm ci && npm run check && node build.mjs`.
3. **Bereitstellen:** Nach Review PR #105 mergen; die vorhandene CI aktualisiert das bestehende Deployment gemäß D201/D202. Bei manueller Bereitstellung alle `webapp/dist/`-Dateien gemeinsam hochladen und Web-App plus Apps-Script-Version gemeinsam umstellen.
4. **User-Checks:** [D203 – Performance/Schreibzugriffe](../handoff/d203-performance-write-batching-user-checks.md) vollständig dokumentieren. Besonders Cloud-Logging-Payload, `LlmUsage`-Vollständigkeit, zwei Geräte und Zelltypen auf einer Kopie sind abzunehmen.

## Bewusst nicht enthalten

- Keine Aufteilung in drei Spreadsheets und keine täglichen Drive-Textdateien: Der Script-Lock gilt projektweit, und Drive-Append wäre Read-modify-Write mit eigenen Konflikt- und Performance-Risiken.
- Keine Änderung an LLM-Budgetlogik, Learning-Hashes/Revisionen oder fachlichen Trainingsregeln.
- Kein Performance-Erfolgsnachweis ohne reale Messung nach dem Deployment.

## Rollback

- **Code:** Die Web-App-Bereitstellung auf die vorherige Version zurückstellen. Alle Bundle-Dateien müssen wieder gemeinsam zum gleichen Stand gehören.
- **Logging:** Der historische `AppLog` bleibt erhalten. Neue Cloud-Logging-Einträge und höchstens eine Stunde LLM-Debug-Cache bleiben bis zum jeweiligen Ablauf bestehen.
- **Queue:** Persistierte Operationen behalten ihre opIds und sind idempotent; vor einem Rollback die Queue leeren beziehungsweise kontrolliert abarbeiten.
