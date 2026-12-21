# Release 2026.12.21

| Feld | Wert |
|---|---|
| Datum | 21.12.2026 |
| Basis | Archiv `TrainingCoach-main` vom 21.12.2026 |
| BUILD_ID | `70882927568c` |
| RULES_HASH | `fbbf90a8b4105905cba7c3ecac75f5d5e8d604582adac7e0822e5094176a3cc1` (unverändert: keine Regeländerung) |
| Entscheidungen | D194 bis D197 (`docs/webapp/decided_rules.md`) |
| Stand | Nachtrag 1 vom 21.12.2026 nach der Grilling-Session (D197) |
| Status | Code getestet, **nicht live** |

## Nachtrag 1 (D197)

| Änderung | Wirkung | Dateien |
|---|---|---|
| Automatische Bestätigung zurückgenommen | Weiche Hinweise („Bitte prüfen“) werden nicht mehr ungefragt gespeichert (Nutzerentscheidung) | `server/drive_import_core.js` |
| Tagesweise Aufteilung | Eine Woche mit weichem Hinweis wird Tag für Tag erneut gesendet: saubere Tage landen, Tage mit Hinweis werden zurückgehalten und im AppLog protokolliert. Bestätigen in Körper folgt mit Release 2026.12.x. | `server/drive_import_core.js`, `server/Api_drive_import.gs`, `server/api_core.js` |
| Zugriff nur für den Eigentümer | `appsscript.json` `access: MYSELF` | `appsscript.json`, `tests/client_build_test.js` |
| Routing-Vorlage | `ModelRouting-2026.12.21.tsv` als Sheet-Aktion (Primär- und Fallback-Modell je Aufgabe, Preise in EUR) | Release-Artefakt |

Mit den echten Exporten vom 21.12.2026 halten vor allem Gewichtssprünge von mehr als 1,5 kg zwischen Nachbartagen einen Tag zurück (21.11., 23.11., 24.11., 04.12., 05.12.). Ob sie live zurückgehalten werden, hängt von den bereits gespeicherten Nachbartagen ab. Ein zurückgehaltener Tag hält alle seine Werte zurück, nicht nur das betroffene Feld.

## Enthaltene Fixes

| ID | Wirkung | Dateien |
|---|---|---|
| H2 (D194) | Die Nachbetrachtung erkennt Schmerz-Keywords wieder. Config `safety_keywords` ist ein Objekt, der Adapter erwartete ein Array und lief mit leerer Liste. | `server/review_facts_core.js`, `server/Api_jobs.gs` |
| H3 (D194) | „KI-Prüfung“ eines Planvorschlags, „Vorschlag mit Anweisung anpassen“ und die Session-Bewertung (AG-12) erzeugen wieder Jobs. Die Argumentreihenfolge war an 3 Stellen vertauscht (23 Ablehnungen im AppLog). `session_assess` ist freigegeben. | `client/runner.js`, `client/screens.js`, `server/review_core.js` |
| H6 (D194, angepasst durch D197) | Health-Sync-Wochen werden nicht mehr komplett abgelehnt. Kumulative Werte des laufenden Tages und Werte außerhalb des App-Bereichs entfallen einzeln (protokolliert). Weiche Hinweise halten nur noch den betroffenen Tag zurück. | `server/drive_import_core.js`, `server/Api_drive_import.gs`, `server/screens_core.js` |
| D195 | Health-Sync-Konsolidierung über überlappende Exporte. Schritte: Maximum pro Minute statt Summe je Datei (14. bis 20.12. war doppelt). Ernährung: letzter Tages-Snapshot statt datumsblinder Dublettenlogik (19 von 30 Tagen lagen unter 1.500 kcal). Schlaf: Aufwachtag, reine Schlafzeit. | `server/drive_import_core.js` |
| M1 (D194) | Kein doppelter OpsDedup-Eintrag mehr bei parallelen Planprüfungen (Prüfen und Schreiben unter dem Script-Lock). | `server/Api_plan.gs` |
| H5 teilweise (D194) | `llmLog` und `llmFallbackLog` beachten das Monatsbudget (vorher Ausgaben 0). | `server/Api_llm.gs` |
| M10 (D196) | CI: Node 22, `concurrency`, clasp auf `~3.4.0` gepinnt, scriptId aus Repository-Variable `CLASP_SCRIPT_ID` (Literal als Fallback), Seeddaten nur noch über `pretest` (alle fünf Generatoren), Python über `actions/setup-python`. | `.github/workflows/clasp-push.yml`, `webapp/package.json` |
| L5 (D196) | AppLog-IDs per `Utilities.getUuid()` statt `Math.random`. | `server/Api.gs` |

Neue Tests: `tests/review_phase0_test.js` (9 Fälle) und `tests/drive_import_consolidate_test.js` (9 Fälle, synthetische Daten, keine echten Gesundheitsdaten im Repo). Beide schlagen auf dem alten Code fehl.

## Bewusst nicht enthalten

| ID | Grund |
|---|---|
| H1 CI ohne Fixtures | `fixtures/legacy-snapshot` fehlt im Archiv. Ohne diese Dateien bleiben 6 Testdateien und der CI-Lauf rot. Lösung: Fixtures oder eingefrorene Seed-CSVs einchecken. |
| H4, M2, M3, M4 Latenz | Architekturänderungen (asynchrone Planprüfung, ConfigStore, Lesekonsolidierung) brauchen einen eigenen Release mit Messung im AppLog. |
| H5 Rest | Owner-Guard für Editor-Einträge geparkt: mit `access: MYSELF` erreicht sie niemand sonst (D197). |
| M5 | Die Bootstrap-Platzhalter sind Vertrag aus `05-api-requirements.md` für geplante Funktionen; Befund zurückgestuft. |
| M6 bis M9 | Datenänderungen im Sheet, siehe Runbook Schritt 6. |
| M11, M12, L1 bis L4, L6, F1 bis F5 | Eigenständige Refactorings, siehe Roadmap im Review. |

## Verifikation (Sandbox, Node 22, 21.12.2026)

- Syntaxprüfung aller `.gs`-, `client`-, `server`- und `rules`-Dateien: 0 Fehler.
- Node-Testdateien: 67 von 73 grün, 1.106 erfolgreiche Testfälle. Die 6 roten Dateien scheitern ausschließlich an fehlenden Fixtures (`ENOENT`), identisch zum Stand vor dem Release.
- Python-Migrationstests: 9 Fehler, alle wegen fehlender Fixtures, unverändert.
- `node build.mjs`: erfolgreich, 70 Dateien in `dist/`.
- Health-Sync-Import mit den echten Drive-Exporten: alle 6 Wochenpakete werden vom Server angenommen (vorher 1 von 6).
- **Nicht gelaufen:** `tsc` und `eslint` (keine `node_modules` in der Sandbox), Apps-Script-Laufzeit, CI.

## Deployment-Runbook

1. **Code übernehmen:** Patch `TrainingCoach-2026.12.21.patch` mit `git apply` im Repo-Root anwenden, oder die Dateien aus dem Source-ZIP übernehmen.
2. **Lokal prüfen:** `cd webapp && npm ci && npm run check`. Pflicht, weil `tsc` und `eslint` hier nicht liefen.
3. **Committen:** Commit-Text siehe unten. Push auf `main` startet die CI, sofern die Fixtures im Repo sind. Sonst manuell: `node build.mjs`, dann `npx @google/clasp push -f` aus `webapp/`.
4. **Bereitstellung:** In Apps Script unter „Bereitstellungen verwalten“ die Web-App auf eine neue Version stellen (URL bleibt). Danach öffnet sie nur noch das Eigentümerkonto.
5. **Backup, dann Health-Sync neu einspielen:** Tab `BodyMetrics` duplizieren (z. B. `BodyMetrics_BACKUP_20261221`), danach einmal `ApiDriveImport_backfill40` im Editor ausführen.
6. **Datenpflege im Sheet:**
   - ModelRouting nach `ModelRouting-2026.12.21.tsv` pflegen: Zeile `AG12` in `AG-12` umbenennen, Primär- und Fallback-Zeile je Aufgabe, `gpt-6-luna` auf `Active = FALSE`. Spalte `Provider` bleibt leer (LiteLLM-Proxy); falls ein Gemini-Modell nur über den direkten Gemini-Zugang läuft, dort `gemini` eintragen. Leere Preise: bisherigen Wert behalten oder nachtragen.
   - Config `llm_debug` auf `FALSE`, `usd_eur` als Zahl `0.92` statt Text „0,92“, veraltete Beschreibung von `time_estimate_calibration` korrigieren.
   - Zweites Google-Konto aus der Sheet-Freigabe entfernen.
7. **Nutzer-Checks:** `docs/webapp/handoff/review-phase0-2026-12-21.md`.

### Erwartete Datenänderungen nach Schritt 5

| Feld | Änderung |
|---|---|
| Schritte 14. bis 20.12.2026 | halbieren sich (waren doppelt gezählt) |
| kcal und Makros | steigen auf den Tages-Snapshot der App, etwa 2.350 bis 3.780 kcal |
| Schlaf | wandert auf den Aufwachtag, ohne Wachzeit |
| Gewicht | unverändert |

## Rollback

- **Code:** Die Web-App-Bereitstellung auf die vorherige Version zurückstellen. Apps Script behält alle Versionen.
- **Daten:** Der Neuimport überschreibt Tageswerte per Tag (D121). Zurück nur über das Backup aus Schritt 5.

## Commit-Text (Vorschlag)

```
fix: review release 2026.12.21 (D194-D197)

- post-review safety keywords read the safetyGate object (H2)
- api_enqueueJob argument order at 3 client sites, session_assess allow-listed (H3)
- Health Sync: per-field drop of partial/out-of-range values; soft hints hold back only their day (H6, D197)
- Health Sync consolidation across overlapping exports: steps, nutrition, sleep (D195)
- OpsDedup remember under the script lock (M1); llm editor entries keep the budget gate (H5)
- webapp access MYSELF (D197)
- CI: Node 22, concurrency, pinned clasp, scriptId variable, single seed step (M10); AppLog uuid ids (L5)

Tests: review_phase0_test.js, drive_import_consolidate_test.js (red on the old code).
Not run in review: tsc, eslint, Apps Script runtime.
```
