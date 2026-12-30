# Review handoff — verbleibende Follow-ups

Stand: 2026-12-30
Basis: `full-review-2026-12-22.md`, `refactoring-plan-2026-12-22.md`, die Phase-1/2/3/4/5-Handoffs und der aktuelle Quellstand.
PR #163 (`Harden deploy flow and reduce background I/O`) ist am 2026-12-29 in `main` gemergt.

## Einordnung

Die Review-Dokumente vom 22.12. sind ein historischer Befund, keine aktuelle Mängelliste. Die Kernfixes aus Phase 1 (atomare LoadCheck-Deduplizierung, Timeout-Fallback, Usage-Rettung, Deep-Link-Parse, Datumsbehandlung, Hash-Limits und PlanSessions-Pflichtfelder), Phase 2 (begrenzte Learning-Reads, Fetch vor Lock, gebündelte Writes, CSS-/Speicher-/Screenshot-Optimierungen und begrenzte Polls), Phase 3 (ein Config-Reader), Phase 4/5 (Schema- und ModelCatalog-Code) sowie Phase 7 (beschlossene OP_TYPES) sind bereits implementiert. Ältere Statusabschnitte in den Review-Plänen nicht erneut als offene Implementierung behandeln.

Die Änderungen dieses PR ergänzen PR #163: Action-SHAs, parallele Inbox-Anfragen mit Schutz gegen verspätete Antworten, weniger doppelte Tabellenlesevorgänge und explizites Logging bei fehlgeschlagenem Job-Feedback. Bereits laufendes Runner-Polling pausiert bei verborgenem Tab und wird beim Zurückkehren fortgesetzt.

## Noch zu entwickelnde bzw. zu entscheidende Punkte

| Priorität | Arbeit | Konkreter Umfang / Abnahme |
|---|---|---|
| Hoch | **Deploy gegen Workflow-Manipulation absichern** | Der `workflow_dispatch`-Branch-Guard schützt gegen versehentlichen Start von einem anderen Branch, ist aber keine Vertrauensgrenze, wenn ein Branch die Workflow-Datei selbst ändert. In GitHub ein geschütztes `production`-Environment mit erlaubtem Branch `main` und erforderlicher Freigabe konfigurieren; Produktions-Credentials nur dort verfügbar machen. Mit einem Dispatch von einem Nicht-`main`-Branch verifizieren, dass kein Deploy-Secret verfügbar ist und kein `clasp push` läuft. |
| Hoch | **Apps-Script-/Workbook-Live-Abnahme** | PR #163 und dieser PR sind Codeänderungen; sie beweisen nicht, dass die GAS-Version und die aktuelle Arbeitsmappe korrekt laufen. Nach Merge den CI-Deploy prüfen, die Web-App öffnen und Kernpfade smoke-testen. Danach aktuellen Schema-Check und die passenden Wartungs-/Config-Menüpunkte auf der echten Arbeitsmappe ausführen. Die Datenanalyse im Review basiert auf einem Export vom 22.12. und ist ausdrücklich kein verlässlicher Ist-Stand für spätere Bereinigungen. |
| Hoch | **P7-Operationen im GAS-Laufzeitpfad verifizieren** | `exercise_skip`, `exercise_add`, `proposal_decide`, `pref_save` und `note` sind implementiert und getestet, aber laut P7-Handoff noch nicht gegen die laufende Apps-Script-/Sheets-Laufzeit abgenommen. Auf einer geeigneten Testkopie Retry/Idempotenz, Lock-Verhalten und persistierte Zeilen prüfen; zusätzlich `pref_save`-opId-Längenlimit, den Freitext-Exercise-Scope und die bestehenden direkten `api_decideProposal`-Aufrufer (Queue-Umgehung) bewerten. |
| Mittel | **`Api_knownOps_` headerbasiert machen** | `webapp/server/Api.gs` liest `OpsDedup`-Felder noch über feste Indizes `r[0]`/`r[2]`. Auf Header-Index-Lookups umstellen und einen Test mit umsortierten Spalten ergänzen; damit bleibt die Funktion bei zulässiger Spaltenreihenfolge korrekt. |
| Mittel | **Beschädigten Runner-Zustand quarantänisieren** | `resume()` in `webapp/client/runner.js` verwirft ungültiges `tc.runner.v1` derzeit still. Wie bei der Queue eine `.corrupt`-Kopie sichern und den defekten Schlüssel kontrolliert löschen; Regressionstest für ungültiges JSON und ungültige Zustandsform. Keine gültige Session überschreiben. |
| Mittel | **Legacy-Readiness-Pfad entfernen** | `webapp/client/screens.js` enthält noch `LS_READY`, Readiness-Chips/-Effekte und ein `tc:start-session`-Event, obwohl `Index.html` die Readiness an `TcSafety` delegiert und kein Listener für das Event existiert. Vor dem Löschen per Tests/Call-Sites bestätigen, dass kein unterstützter Flow davon abhängt; dann Pfad und tote Tests entfernen. |
| Mittel | **Veraltete D144-Markierung korrigieren** | Der Kommentar in `webapp/server/settings_core.js` sagt, der Routing-Edit-Validator sei zurückgestellt und habe keinen Endpoint. `api_saveRouting` verwendet die Validierung inzwischen. Kommentar/Dokumentation aktualisieren und die Tests als aktive Regel kennzeichnen, nicht als fehlende Funktion. |
| Mittel | **Legacy-Importer und ihre CI-Erwartungen ausphasen** | Der Nutzer hat bestätigt, dass private Legacy-Daten irrelevant und der zugehörige Code veraltet sind. Keine privaten Fixtures wiederherstellen und keine synthetischen Daten für den alten Datenbestand erzeugen. In einem separaten, eng begrenzten Change feststellen, welche Importer/Seeds noch unterstützt werden; die nicht mehr benötigten Import-/Crosscheck-Generatoren, 76 davon abhängige Python-Tests, `pretest_seeds.js`-Skip-Logik und veraltete Doku entfernen. `npm run check` soll danach ohne irreführende Legacy-Skips auskommen. Aktive Health-Sync-/Drive-Import-Funktionen nicht mit dem historischen CSV-Importer verwechseln oder entfernen. |
| Niedrig / nur bei Bedarf | **Weitere Performance-Runde messwertgesteuert** | Die großen bekannten Hotspots aus P2 sind bereits adressiert. Nur noch verbleibende Ausnahmen untersuchen (z. B. Editor-/Crosscheck-Code und Outlook-Lesewege) und erst bei messbarer Laufzeitwirkung ändern. Vorher/nachher-Latenz anhand aktueller AppLog-/Cloud-Logging-Daten vergleichen; keine pauschale Umstellung von absichtlich vollständigen oder editor-only Reads. |
| Strategisch, optional | **Template-freie Planerzeugung** | P6-1 im alten Plan ist ein strategischer Fallback für den Fall, dass kein Plan-Template passt. Separat entscheiden, ob dieser zusätzliche autonome Exercise-Pool weiterhin Produktziel ist; nur dann `planDay`-Fallback samt Regeln und Tests implementieren. `HorizonTargets` bleibt gemäß Nutzerentscheidung ein optionaler Prior. |

## Ausdrücklich nicht als offene Arbeit behandeln

- **Keine Python-Abhängigkeiten fehlen.** Python 3.12 ist vorhanden. Die ehemals übersprungenen Tests benötigen private Legacy-Dateien, nicht pip-Pakete; diese Daten werden nicht beschafft.
- Nicht aufgrund des alten Workbook-Exports annehmen, dass Config-Korruption, alte Jobs, Routing-Preise oder DataQuality-Zähler im aktuellen Workbook noch bestehen. Erst aktuellen Zustand prüfen, dann gezielt handeln.
- Keine geschätzten Modellpreise, Live-Sheet-Bereinigungen, OAuth-Scope-Änderungen oder produktiven Deploy-Aktionen ohne passende Verifikation/Freigabe.
- Keine Architektur-Neuschreibung: Core/Adapter-Trennung, Offline-Queue, Bundle-/Build-Pipeline und vorhandene Accessibility-Guards sind bewusst beizubehalten.

## Reihenfolge für die nächste Runde

1. Produktions-Environment-Schutz in GitHub konfigurieren und Deploy-Branch-Schranke testen.
2. Deploy und aktuelle Arbeitsmappe smoke-testen; Ergebnisse mit Datum dokumentieren, bevor Live-Datenänderungen erfolgen.
3. Die drei kleinen Quellthemen `Api_knownOps_`, beschädigten Runner-Zustand und tote Readiness-/D144-Hinweise jeweils mit gezielten Tests korrigieren.
4. Separaten Cleanup für die als veraltet bestätigte private Legacy-Importer-Testpipeline planen; aktive Drive-/Health-Sync-Pfade erhalten.
5. Erst danach entscheiden, ob Messwerte eine weitere Performance-Runde oder die optionale template-freie Planung rechtfertigen.

## Validierung der Review-Fixes

Für den aktuellen Stand liefen `npm run check` (107 JavaScript-Testdateien erfolgreich; 96 Python-Tests, davon 76 Legacy-bedingt übersprungen) und die Whitespace-Prüfung. Die Python-Skips sind nach der Nutzerentscheidung kein Grund, alte Daten wieder einzuspielen; sie sind als technischer Aufräumpunkt dokumentiert. Secret-Scanning/CodeQL und Live-GAS-Verifikation standen in dieser Session nicht zur Verfügung.
