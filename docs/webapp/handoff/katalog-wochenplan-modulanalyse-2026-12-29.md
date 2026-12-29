# Handoff: Modulanalyse Katalog-Wochenplan

**Stand:** 29.12.2026, Worktree `TrainingCoach-catalog-planner`, Branch
`copilot/catalog-week-planner`, analysierter Commit `d2fdf2e`, Vergleichsbasis
`3fcaedc`. Pfade ohne anderes Präfix sind relativ zu `webapp/`.

**Ziel:** Der Nutzer plant Trainingstage, Gym und Zeitbudget; die App plant
Übungen und Sätze selbständig nach Katalog und Wochenvolumen. Jede Übung wird
höchstens einmal pro Trainingswoche Freitag–Donnerstag eingeplant; die
Übungsauswahl soll zwischen Wochen variieren. Keine starren Trainingslisten.

**Einordnung:** Unabhängige Analyse, keine Implementierung der nachfolgenden
Änderungen. B1 und B2 wurden in einem In-Memory-Harness reproduziert; die
übrigen Befunde beruhen auf Codeverfolgung und sind noch nicht in einer
Live-Umgebung reproduziert. Prioritäten: P0 gefährdet das Ziel wesentlich, P1
vor Rollout klären, P2 Anpassung oder Produktentscheidung, P3 Bereinigung.
Mit `~` bezeichnete Zeilenangaben sind Näherungen und beim Umsetzen zu prüfen.

## Prüfstand und Reproduktion

| Prüfung | Ergebnis |
|---|---|
| `node tests/run_all.js` | 107/107 Testdateien erfolgreich |
| `node acceptance/run_catalog_week.js` | Verträge und Regressionen erfolgreich |
| `tsc --noEmit -p .`, `eslint .` | erfolgreich |
| Worktree nach Analyse | sauber; keine versionierten Dateien geändert |

Die grünen Tests decken B1 und B2 nicht ab. Der Agent verwendete für die
Reproduktion die echten Adapter `Api_plan.gs` und `Api.gs` im Harness aus
`acceptance/catalog_week_integration.js` und ersetzte die Speicherung durch
einen In-Memory-Stub. Aufbau: sechs Brustübungen, Outlook am Freitag 25.12.,
Montag 28.12. und Mittwoch 30.12., je 18 Minuten.

```text
Erster Aufruf am Mittwoch, nichts geloggt:  12-25:a4 | 12-28:b4 | 12-30: leer
Plan am Freitag:                            12-25:a4 | 12-28:b4 | 12-30: leer
Nach einem Satz am Freitag, Aufruf Montag:  Grund config_changed
                                           12-25:a4 | 12-28:b4 | 12-30:c3
```

## Bestätigte Befunde

### B1 — P0: Geloggte Sätze invalidieren den Freeze

- **Stellen:** `server/Api_plan.gs:297–303` nimmt `weekRows` und
  `recentRows: vi.rows` in `plannerConfig` auf; Hash und Entscheidung in
  `server/plan_core.js:253–285`; Anwendung in `server/Api_plan.gs:189–225`.
- **Szenario/Auswirkung:** Jeder neu geloggte Satz ändert den Config-Hash.
  `api_planDay`, `api_weekPlan` oder Bootstrap berechnen den Plan mit
  `config_changed` neu, gegebenenfalls während der Einheit. D219 prüft
  Abweichungen nur im Reuse-Zweig; übernommene Pläne können überschrieben
  werden. Ein Aufruf mit historischem Datum kann auch eine alte Woche
  neu schreiben. Reproduziert im In-Memory-Harness.
- **Vorschlag:** `weekRows` und `recentRows` aus dem Config-Fingerprint
  entfernen; logbedingte Neuplanung über `weekDeviation` behandeln. Stabile,
  planrelevante Katalog-, Muskel-, Gym-, Parameter-, Präferenz- und
  Alias-Eingaben weiter erfassen. Historische Wochen nicht neu schreiben.
- **Tests:** Plan → Satz loggen → abrufen behält Übungen, Revision und
  Speicherstand; Gym-/Budget-/Präferenzänderung plant neu; relevante
  Lastabweichung ergibt `deviation_load`; alte Woche bleibt unverändert.

### B2 — P0: Erstplanung mitten in der Woche belegt vergangene Tage

- **Stellen:** `server/Api_plan.gs:212–216` startet ohne vorherigen Plan bei
  `weekStart`; `server/plan_core.js:394–400,474–600` verteilt das Volumen.
- **Szenario/Auswirkung:** Beim ersten Aufruf am Mittwoch, nach Deploy oder
  bei fehlender `WeekPlan`-Zeile reservieren vergangene, nicht absolvierte
  Tage Übungen und Volumen. Im reproduzierten Beispiel bleibt der aktuelle
  Tag leer und `planDay` meldet keine verfügbaren Übungen.
- **Weiterer Pfad:** Mit `previous` bleiben vergangene, verpasste Tage
  erhalten, ohne als Reservierung in die Neuplanung einzugehen. Eine Übung
  kann dadurch im gespeicherten Plan doppelt stehen; `weekWrite` und der
  Client-Konfliktcheck erkennen danach Konflikte.
- **Vorschlag:** Ab `max(heute, weekStart)` planen; „heute“ aus der
  Spreadsheet-/Skriptzeitzone bestimmen, nicht aus einem beliebigen
  Anfrage-Datum. Für vergangene Tage tatsächliche Historie berücksichtigen;
  verpasste Einheiten leer bzw. als verpasst darstellen und keine Übungen
  reservieren.
- **Tests:** Mittwoch ohne Zeile plant nur heute und später; verpasster Tag
  plus Neuplanung erzeugt keine doppelten IDs und blockiert keine spätere
  Übernahme; absolvierte Tage bleiben erhalten.

### B3 — P0: Übernommene Tagespläne und Revisionen können verloren gehen

- **Stellen:** `server/proposal_core.js:291–335` behält beim Schreiben den
  alten `Outlook_Hash` oder schreibt `''`; LLM-Revision in
  `server/Api_plan.gs:~470–500`.
- **Szenario/Auswirkung:** Nach Übernahme kann eine Neuberechnung, etwa über
  B1 oder bei fehlender gültiger Zeile, den übernommenen heutigen oder
  künftigen Tag ersetzen. Die LLM-Revision liefert zudem ein Ergebnis, ohne
  es in `WeekPlan` zu schreiben; Wochenansicht, Jobs und
  Einmal-pro-Woche-Prüfung können davon abweichen.
- **Vorschlag:** Ein belastbares Persistenzmodell für ausdrücklich
  übernommene Tage und Revisionen festlegen, z. B. Markierung übernommener
  Tage samt Reservierung ihrer IDs bei Neuplanung. Änderungen an Training,
  Gym oder Budget müssen Konflikte nachvollziehbar behandeln und melden.
  Bei Übernahme ohne Zeile einen gültigen Plan-/Hashzustand sicherstellen.
  Festlegen, wann eine Revision verbindlich gespeichert wird.
- **Tests:** Übernahme → Satz loggen → abrufen; Übernahme ohne bestehende
  Zeile und für künftigen Tag; Revision und Wochenansicht konsistent;
  Änderungen an einem fixierten Tag melden den Konflikt.

### B4 — P0: Wochenplanung über Jobs benötigt bereits gespeicherte Pläne

- **Stellen:** `server/Api_jobs.gs:198–230,304–311,709–718`,
  `server/jobs_core.js:149–155`, `client/outlook.js:440–456`.
- **Szenario/Auswirkung:** Der Freitags-Trigger startet `horizon_update`;
  sein Loader verlangt konkrete gespeicherte Pläne für Outlook-Tage der
  nächsten 14 Tage. `Api_plan.gs` speichert jedoch nur die abgefragte Woche
  nach einem App-Aufruf. Fehlt eine Woche, scheitert der Job laut Analyse
  mit „Konkreter Wochenplan … fehlt oder ist veraltet“. Auch Tagesplan-Jobs
  über die Wochengrenze und Deload über mehrere Wochen sind betroffen.
- **Zusätzlich:** `horizon`-Vorschläge sind laut
  `server/proposal_core.js:450–464` nicht übernehmbar. Die Meldung
  „Wochenplan neu berechnet“ in `client/outlook.js:455` ist irreführend,
  wenn nur ein Job eingereiht wurde; `offerReplan` sollte `env.err` prüfen.
- **Vorschlag:** Gemeinsame serverseitige Funktion zum Erzeugen bzw.
  Aktualisieren jeder benötigten Woche vor Triggern, manueller Neuplanung
  und Job-Loadern verwenden. Entscheiden, ob `horizon_update` als
  LLM-Bericht bleibt oder entfällt; Meldungen an den tatsächlichen
  Operationsstatus anpassen.
- **Tests:** Freitagstrigger bei leerem `WeekPlan`, Horizont über die
  Wochengrenze, Tagesplan Donnerstag → Freitag, Deload über zwei Wochen,
  idempotenter erneuter Trigger und Fehlermeldung im Client.

### B5 — P1: LLM-Tagesrevision hängt weiterhin am Einheitentyp

- **Stellen:** `server/Api_plan.gs:469`, `server/Api_jobs.gs:260–270`,
  `server/agents_core.js:44,74`, `server/plan_revision_core.js:169`,
  `server/plan_core.js:743–744`.
- **Szenario/Auswirkung:** Der Job-Loader setzt `sessionType: ''`, während
  das LLM-Schema einen Typ aus einem Enum verlangt und die Revision den Typ
  mit dem abgeleiteten aktuellen Plan vergleicht. Das kann `TYPE_MISMATCH`
  erzeugen; Häufigkeit ohne Live-LLM unbekannt. Gym/Budget kommen im Loader
  aus dem Outlook; ein abweichendes aktuelles Gym kann `GYM_MISMATCH`
  auslösen.
- **Vorschlag:** Typ nicht als starre Planungsvorgabe vergleichen; für die
  synchrone Revision aktuelle Werte für Datum, Gym und Budget weitergeben.
- **Tests:** Draft `Other` gegen abgeleiteten aktuellen Typ `Upper`;
  Revision mit explizitem Gym-Override und abweichendem Zeitbudget.

### B6 — P1: Lern-Experimente veralten durch Planspeicherung

- **Stellen:** `server/learning_core.js:140–145`,
  `server/learning_eval_core.js:278,303,348`, `server/Api_learning.gs:277`.
- **Szenario/Auswirkung:** Die `planRevision` berücksichtigt vollständige
  `WeekPlan`- und `OutlookDays`-Zeilen. Neue Wochen, Revisionen,
  `Updated_At` oder Outlook-Änderungen können `stale_revision` auslösen;
  freigegebene Substitutionen wirken dann nicht mehr. B1 verstärkt dies.
- **Vorschlag:** Lebenszyklus und Fingerprint von Experimenten von
  veränderlichen Wochenplänen trennen; nur tatsächlich relevante stabile
  Planregeln berücksichtigen. Für laufende Experimente Migration bzw.
  Neubaselining festlegen.
- **Tests:** Neue Wochenzeile, neue Revision und Outlook-Änderung machen
  Experimente nicht automatisch ungültig; relevante Katalog- oder
  Präferenzänderung wird nach definiertem Vertrag erkannt.

### B7 — P1: Server kann tatsächlich absolvierte Sätze zurückweisen

- **Stellen:** `server/api_ops_core.js:~87–115,192–195`,
  Nachtrag ab `client/screens.js:435`.
- **Szenario/Auswirkung:** Wird eine Übung in derselben Woche tatsächlich
  erneut trainiert, offline erfasst, nachgetragen oder eine Altdublette
  korrigiert, kann die Operation mit `rejected`/`retryable:false` enden.
  Der Satz verlässt die Sendewarteschlange und bleibt nur in der
  Ablehnungsliste; Historie und Volumen können dadurch unvollständig sein.
- **Produktentscheidung:** Einmal-pro-Woche-Regel für die **Planung** von
  der Erfassung tatsächlicher Ereignisse trennen. Vorschlag: Fakten
  speichern, warnen und bei explizitem Hinzufügen eine Bestätigung anbieten;
  Korrekturen historischer Sätze nicht blockieren. Bestehende Tests erwarten
  teilweise die Ablehnung und müssen nach der Entscheidung angepasst werden.
- **Tests:** Tatsächlichen zweiten Trainingstag speichern und warnen;
  Altdublette korrigieren; automatische Planung bietet die Übung in der
  gleichen Woche weiterhin nicht erneut an.

### B8 — P2: Client-Konfliktprüfung hat häufig keine Historie

- **Stellen:** `client/runner.js:1047–1066,1075,1167,1866–1878`,
  `server/Api.gs:~627`.
- **Beleg/Auswirkung:** `boot.weekExerciseDates` wird laut Suche nicht im
  Bootstrap geliefert. `boot.weekPlan` kommt erst asynchron nach Öffnen von
  Hinzufügen/Tauschen; vergangene Tage enthalten keine Übungen. Offline oder
  bei schnellem Tippen fehlen daher Konfliktinformationen; der Server kann
  anschließend ablehnen.
- **Vorschlag:** Relevante Wochendaten im Bootstrap bereitstellen und lokal
  nach jedem Satz fortschreiben; Verhalten mit B7 abstimmen.
- **Tests:** Bootstrap mit Historie, `addExercise` ohne Wochenabruf sowie
  Offline-Nachtrag und Wochengrenze.

## Weitere Anpassungen und Entscheidungen

| ID | Prio | Stelle und Auswirkung | Vorschlag / Prüfung |
|---|---|---|---|
| E1 | P1 | `server/plan_core.js:526`: Übungen erhalten fest 8–12 Wdh., RIR 1–2, 120 s und `straight`; Anker/Isolation unterscheiden sich dabei nicht. Top-Sets entstehen ggf. erst in `planDay`. | Vorgaben aus vorhandenen Regeln oder Katalogmerkmalen ableiten; Test für Anker und Isolation. |
| E2 | P1, Entscheidung | `server/Api_plan.gs:589–640`, `server/plan_core.js:611+`: Wochenansicht berechnet `planDay` je Tag und akzeptiert Vorschläge anders als `api_planDay` mit `accepted=[]`. Substitutionen, Swaps und Top-Sets sind nicht zwingend in `WeekPlan`; Jobs/Client können andere Übungen sehen. | Eine verbindliche Quelle und den Persistenzzeitpunkt festlegen. B08-Test mit Zeitdruck, Substitution und Top-Set. |
| E3 | P2 | `server/outlook_core.js:227–250`, `server/plan_core.js:399`, `server/Api_plan.gs:314–324`: Ja-Tag ohne Gym oder Budget kann mit Ersatz-Gym/Cap und Warnung geplant werden; Jobs verhalten sich strenger. | Nicht raten und Diagnose anzeigen oder Fallback ausdrücklich beschließen und dokumentieren. |
| E4 | P2 | `server/Api_plan.gs:306–310`, `server/plan_core.js:716–720`: Für `auto` oder fehlende Outlook-Zeile kann `planDay` eine volle Einheit liefern; nur `no` liefert `noTraining`. | Ad-hoc-Training ausdrücklich entscheiden; andernfalls nur `yes` automatisch planen und manuellen Start anbieten. |
| E5 | P2 | `server/plan_core.js:~476–560`: Variation verwendet geloggte Sets im vorhandenen Fenster. Ohne Logs kann jede Woche derselbe Plan entstehen. | Geplante Übungen der Vorwoche ggf. nachrangig berücksichtigen; zwei Wochen ohne Logs testen. |
| E6 | P2 | `server/outlook_core.js:147–161`, `server/Api_outlook.gs:160–177`: Kapazitätsdifferenz zählt `auto` als Einheit (`!== 'no'`). | Nur explizite `yes`-Tage zählen; Übergänge `auto` ↔ `yes` testen. |
| E7 | P1, Rollout | `client/runner.js:~279`, `server/api_ops_core.js:~233`, `schema/migrateLive.js:121`: Fehlt `Sessions.Plan_Snapshot_Json` live, kann `session_start` mit Snapshot scheitern. | Vor Deploy Live-Migration ausführen und Spalte sowie `WeekPlan` prüfen; Rollout-Gate dokumentieren. |
| E8 | P3 | `client/screens.js:~375–382` (`RETRO_TYPES`): Der Nachtrag verlangt weiter einen Einheitentyp. | Historisches Label, kein nachgewiesen toter Code; optional machen oder behalten. |
| E9 | P3 | `docs/webapp/02-data-model.md:249`, `docs/webapp/03-data-flows.md:32,46,285`, `docs/webapp/09-plan-generator.md:57`: Split-Default und `PlanSessions` stehen teils noch als Planquelle in Dokumenten. | Historisch markieren bzw. korrigieren; Freeze-Dokumentation nach B1–B3 aktualisieren. |

## Kandidaten für gezielte Entfernung

Vor dem Löschen Aufrufer und externe Verträge am dann aktuellen Stand erneut
prüfen; Suchbefunde sind keine Garantie für unbekannte externe Nutzer.

| Kandidat | Beleg / Abgrenzung |
|---|---|
| `weekdayType` in `client/picker.js` | Liefert immer `''`; laut Suche kein Client-Aufrufer, nur Tests. Assertions in `client_picker_test.js` und Acceptance-Test anpassen. |
| `trainingDays` in Bootstrap, `server/Api.gs:716–726` | Laut Suche kein Client-Leser. Config-Key und Importzeile in `migration/import_history.py:61` sind Bestandsdaten; `tests/field_reads_test.js:20` prüfen. |
| `equipmentCatalog` im Leseauftrag von `server/Api_plan.gs:235` | Im Planner weder in `plannerConfig` noch in `input` verwendet. Der Schlüssel bleibt für den Formkatalog erforderlich. |
| Erster Parameter `days` von `OutlookCore.applyToDays` | Alle bei der Analyse gesehenen Aufrufer übergeben `[]`; sämtliche Aufrufer und Tests vor Entfernen prüfen. |
| `PlanSessions` in `proposal_core.js:109` (`learningTables`-Fallback) | `LearningCore.revisions` liest diesen Schlüssel laut Analyse nicht mehr; zusammen mit B6 bereinigen. |

**Beibehalten:** `PlanSessions`-Lesen für Post-Review historischer Sessions
ohne Snapshot (`server/Api_jobs.gs:~553`); Legacy-Replay alter ChangeLog-Zeilen
nach `WeekPlan`; Typ-Aliasse `lowera`/`lowerb`/`legs`; Schema-Spalte
`Session_Type_Override` und notwendige Retrofit-Durchreichung;
`schema/migrateLive`-Spezifikationen. Die Weitergabe von
`Session_Type_Override` an den Wochenreview (`server/Api_jobs.gs:370`) kann
gesondert geprüft werden. `splitWarnings` und einzelne Kommentare zu Rotation
oder Templates sind veraltete Benennungen, kein eigenständiger Löschgrund.

**Deload:** `server/review_core.js:~260` liest `day.rows` und
`day.lastLoads` laut Analyse korrekt. Planzeilen enthalten jedoch
`repMin`/`repMax` statt `reps` (`server/Api_jobs.gs:345`): Ohne Lasthistorie
können Wiederholungen leer bleiben; `type` fehlt. Optional explizit mappen
und testen.

## Empfohlene Reihenfolge

1. B1–B3 gemeinsam als konsistentes Freeze-/Persistenzmodell lösen:
   stabiler Fingerprint, Planung ab heute und Behandlung verbindlicher Tage.
2. B4 auf einer gemeinsamen, idempotenten Wochenplan-Erzeugung aufbauen.
3. B6 beheben, damit normale Speicherung Lern-Experimente nicht entwertet.
4. B5 und die Produktentscheidung B7 umsetzen; Clientprüfung B8 abstimmen.
5. Entscheidungen E1–E4 treffen; E7 als verbindliches Rollout-Gate behandeln.
6. Nachgewiesene Altpfade bereinigen und Dokumentation aktualisieren.

Zusätzlicher Ende-zu-Ende-Adaptertest über Freitag–Donnerstag: planen →
loggen → Vorschlag übernehmen → Outlook ändern → Job ausführen →
Folgewoche planen. Nach jedem Schritt prüfen: vergangene Fakten unverändert,
keine doppelt **geplante** Übung, konsistente Tages-/Wochenansicht und
Gym-/Zeit-/Volumenregeln.

## Abdeckung, Methode und Grenzen

Dateiinventar und Diff gegen `3fcaedc` geprüft; Aufrufstellen unter anderem
nach `PlanSessions`, `split_json`, `Training_Days`, `sessionType`,
`Session_Type_Override`, `typeAliases`, `weekExerciseDates`, `WeekPlan` und
`rowsByType` verfolgt. Der Diff wurde wegen bestehender CRLF-Unterschiede
auch mit `--ignore-space-at-eol` betrachtet. Im Worktree fand der Agent keine
`AGENTS.md`/`CLAUDE.md`; das Big-Bang-Dokument wurde berücksichtigt.

| Prüftiefe | Bereiche |
|---|---|
| Weitgehend gelesen | Kernpfade `plan_core.js`, `Api_plan.gs`, relevante Teile von `outlook_core.js`, `rules/volumeWeek.js`, `rules/volumeAdapter.js`, `rules/validatePlan.js`. |
| Diff und relevante Abschnitte | `Api.gs`, `Api_jobs.gs`, `Api_proposals.gs`, `Api_forms.gs`, `Api_learning.gs`, Proposal-/API-/Form-/Agent-/Revision-/Review-/Learning-/Jobs-Cores sowie Client `runner`, `picker`, `outlook`, `screens`, `queue`. |
| Nur Suche oder Diffstat | Übrige Client-Module und `Index.html`, `schema/`, `migration/`, `build.mjs`, nicht geänderte Server-Cores und übrige Dokumente. |
| Ausgeführt, nicht vollständig gelesen | Tests und Acceptance-Verträge. |

Dies ist **keine vollständige Zeile-für-Zeile-Prüfung aller Module**. Der
Agent führte `check:py` und Build nicht aus. Eine echte Apps-Script-Umgebung,
Live-Sheet-Daten und -Spalten, installierte Trigger, reales Lock-Verhalten,
Laufzeitlimits und Live-LLM-Antworten waren nicht Gegenstand der Prüfung.
