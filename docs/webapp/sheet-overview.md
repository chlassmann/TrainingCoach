# WebApp Sheets – Übersicht

> **Update 2026-12-22** (nachvollziehbar in `reviews/full-review-2026-12-22.md` + Refactoring-Plan):
> Der Stand unten (2026-12-03) ist teils überholt. Das Live-Sheet hat 38 Tabs:
> alle 36 aus `webapp/schema/tabs.json` (TAB-01 bis TAB-36, lückenlos) plus zwei Schema-Waisen
> (`LLM-Modelle`, `Anchors`). `Start`/`Wochenstatus` fehlen im Export — sie werden erst vom
> Admin-Menü erzeugt. Bekannte Abweichungen:
> - `PlanHorizon` (TAB-10) wird zur Laufzeit nicht mehr gelesen — Entfernung geplant (P4-1).
> - `WeekOverride`, `Profile`, `Anchors`: Entfernung beschlossen (Nutzer-Entscheid 2026-12-22).
> - `Prompts` (leer) wird aus den Inline-Prompt-Konstanten geseedet (P4-3).
> - `LLM-Modelle` wird durch eine `ModelCatalog`-Synchronisation ersetzt (Phase 5); seine Preise
>   weichen bereits um bis zu 10x von ModelRouting ab.
> - `FALLBACK_GROUPS`-Fallback existiert nicht mehr (strict CONFIG_MISSING) — die Abschnitte dazu
>   unten sind damit erledigt/überholt.
> - `SafetyEvents` wird gelesen, aber von keinem Code geschrieben; der Gate-Read wird entfernt
>   (Nutzer-Entscheid 2026-12-22).
>
> Die Tabellen unten bleiben als historischer Überblick nützlich; TAB-Nummern gelten weiterhin.

Stand: 2026-12-03. Quelle: `webapp/schema/tabs.json`, `docs/webapp/02-data-model.md`.

## Konfiguration & Stammdaten (S-Tabs)

| Tab | Sinn | Abhängigkeiten | Warum nötig |
|---|---|---|---|
| Config (TAB-01) | Zentrale Key-Value-Konfiguration (Schema-Version, Feature-Flags, Konstanten) | Keine | Single Source of Truth für Laufzeitparameter; Änderungen ohne Code-Deploy |
| Profile (TAB-02) | Nutzerprofil: Körperbasis, Ziele, Ernährungsziele | Keine | Personalisierte Planung und Progression |
| Preferences (TAB-03) | Dauerhafte Nutzerregeln (hart/weich, Scope global/Übung/Muskel) | Referenziert Exercise_ID, Muscle, Session_Type | Maschinell auswertbare Präferenzen für Plan-Generator |
| Cycle (TAB-08) | Aktueller Split, Block-Woche, Deload-Status, Gate-State, Trainingstage + Budgets | Referenziert SafetyEvents (Gate_State.event_id) | Zyklussteuerung und Sicherheitsschaltung |
| RuleParams (TAB-28) | Einzige Quelle für numerische Regelparameter (Korridor 12–16, Caps, Zeitgrenzen, Back-off %, Inkremente) | Referenziert Principles (Principle_ID) | Trennung von Logik (Code) und Werten (Sheet) – anpassbar ohne Deploy |

## Gym & Equipment (S-Tabs)

| Tab | Sinn | Abhängigkeiten | Warum nötig |
|---|---|---|---|
| Gyms (TAB-04) | Gym-Stammdaten: Equipment-Klasse, Rack, Marken, Quirks | – | Geräteverfügbarkeit pro Gym |
| EquipmentCatalog (TAB-32) | Hersteller-Katalog aller Gerätemodelle | – | Referenz für GymEquipment |
| GymEquipment (TAB-33) | Geräteverfügbarkeit pro Gym (present yes/no/unknown) | FK: Gyms.Gym_ID, EquipmentCatalog.Equipment_ID | Entscheidet, welche Übungen im jeweiligen Gym machbar sind |

## Übungskatalog (S-Tabs)

| Tab | Sinn | Abhängigkeiten | Warum nötig |
|---|---|---|---|
| Exercises (TAB-05) | Kanonischer Übungskatalog mit Equipment-Typ, Gym-Binding, Mapping-Status | – | Zentrale Übungs-Stammdaten |
| ExerciseMuscle (TAB-06) | Muskel-Zuordnung pro Übung (direkt/indirekt) | FK: Exercises.Exercise_ID, MuscleGroups.Muscle | Volumenberechnung pro Muskelgruppe |
| MuscleGroups (TAB-07) | Muskelgruppen mit Core-Flag und Anzeigereihenfolge | – | Gruppierung für Korridor-Prüfung |
| ExerciseAlias (TAB-30) | Alias-Namen → Exercise_ID (exaktes Matching) | FK: Exercises.Exercise_ID | Erkennung von Freitext-Eingaben |

## Planung (S-Tabs)

| Tab | Sinn | Abhängigkeiten | Warum nötig |
|---|---|---|---|
| PlanHorizon (TAB-10) | 2-Wochen-Plan-Header mit Status, Validierung, Group-Sums | Referenziert Jobs, Proposals | Versionierter Planungshorizont |
| PlanSessions (TAB-11) | Einzelne Plan-Positionen (Datum, Session-Type, Gym, Übungen, Sätze) | FK: PlanHorizon.Horizon_ID, Gyms.Gym_ID, Exercises.Exercise_ID | Konkrete Trainingsplanung |
| HorizonTargets (TAB-34) | Wochenziele: Ziel-Sets pro Woche + Session-Type + Muskel | FK: MuscleGroups.Muscle | Zielvorgabe für Volumen-Steuerung |
| OutlookDays (TAB-35) | Tagesplanung: Training ja/nein/auto, Gym, Budget, Session-Type-Override | FK: Gyms.Gym_ID | Vorschau auf kommende Tage |

## Durchführung & Historie (E-Tabs)

| Tab | Sinn | Abhängigkeiten | Warum nötig |
|---|---|---|---|
| WeekOverride (TAB-09) | Manuelle Umbuchung eines Datums in eine andere Block-Woche | Referenziert Sessions.Session_ID | Korrektur der Wochenzuordnung |
| Sessions (TAB-12) | Eine tatsächliche Trainingseinheit (Datum, Typ, Gym, Status, RPE, Readiness) | FK: Gyms.Gym_ID, PlanSessions.Plan_Item_ID, Readiness.Readiness_ID, WeekOverride.Override_ID | Session-Header für alle Sätze |
| Sets (TAB-13) | Ein Row pro Satz (Gewicht, Reps, RIR, RPE, Status, Hard_Set) | FK: Sessions.Session_ID, Exercises.Exercise_ID, EquipmentCatalog.Equipment_ID, WeekOverride.Override_ID | Primäre Leistungsdaten für Progression und Volumen |
| Readiness (TAB-14) | Pre-Session-Check (Schlaf, Energie, Flag, Code) | Referenziert Sessions.Session_ID | Safety-Gate und Anpassung vor dem Training |
| SafetyEvents (TAB-15) | Sicherheits-Gate-Entscheidungen (red_flag, msk_warning, Outcome) | Referenziert Sessions.Session_ID, Readiness.Readiness_ID, LlmUsage.Usage_ID | Dokumentation von Sicherheitsentscheidungen |
| BodyMetrics (TAB-16) | Wöchentliche Körperdaten (Gewicht, Maße, Kcal, Protein, Fotos) | – | Fortschritts-Tracking außerhalb des Gyms |

## LLM & KI-Infrastruktur

| Tab | Sinn | Abhängigkeiten | Warum nötig |
|---|---|---|---|
| Jobs (TAB-17) | Hintergrundjobs (daily_plan, horizon_update, weekly_review, research etc.) | – | Steuerung asynchroner Aufgaben |
| Proposals (TAB-19) | LLM-Vorschläge, die auf Nutzer-Tap warten | Referenziert Jobs.Job_ID, LlmUsage.Usage_ID, ChangeLog.Change_ID | Trennung von Vorschlagen und Anwenden |
| Principles (TAB-20) | Genehmigte Prinzipientexte mit Versionierung | – | Wissensbasis für LLM und Regeln |
| EvidenceLog (TAB-21) | Monatliche Forschungsquellen und deren Bewertung | FK: Principles.Principle_ID, ResearchQueries.Query_ID, Proposals.Proposal_ID | Evidenz-basierte Weiterentwicklung |
| ResearchQueries (TAB-29) | Suchanfragen des monatlichen Research-Jobs pro Prinzip | FK: Principles.Principle_ID | Gesteuerte Literatursuche |
| ModelRouting (TAB-22) | Modell-Routing pro Task (Reihenfolge, Alias, Timeout, Preise) | – | Kosten- und Qualitätssteuerung der LLM-Nutzung |
| Prompts (TAB-23) | Prompt-Templates mit Versionierung und Output-Schema | – | Reproduzierbare LLM-Aufrufe |
| LlmUsage (TAB-24) | Tokens, Kosten, Latenz pro LLM-Aufruf | Referenziert Jobs.Job_ID | Kostentracking und Debugging |

## Betrieb & Qualität (E-Tabs)

| Tab | Sinn | Abhängigkeiten | Warum nötig |
|---|---|---|---|
| ChangeLog (TAB-18) | Audit-Protokoll aller State-Änderungen (create/update/deactivate) | Referenziert Proposals.Proposal_ID | Nachvollziehbarkeit und Revert-Möglichkeit |
| OpsDedup (TAB-25) | Verarbeitete Client-Operationen (Idempotenz per Op_ID) | – | Doppelverarbeitung bei Retry verhindern |
| AppLog (TAB-26) | Server/Client-Logs (info/warn/error) | – | Fehleranalyse und Monitoring |
| DataQuality (TAB-27) | Sichtbare Datenqualitäts-Flags (unparsed weights, unmapped exercises etc.) | Referenziert betroffene Tabs/Rows | Transparente Datenqualitäts-Signale |
| ChatLog (TAB-31) | Chat-Nachrichten zwischen Nutzer und Coach | Referenziert Sessions.Session_ID | Kontext für Konversationen |

## Abhängigkeitsgraph (vereinfacht)

```
Config, Profile ─────────────────────────────┐
RuleParams ← Principles ← ResearchQueries ← EvidenceLog
                                              ↓
Gyms ← GymEquipment → EquipmentCatalog       ↓
Exercises ← ExerciseAlias, ExerciseMuscle → MuscleGroups
    ↓                    ↓
PlanHorizon → PlanSessions ← HorizonTargets, OutlookDays → Gyms
    ↓
Sessions ← WeekOverride, Readiness ← SafetyEvents ← LlmUsage
    ↓         ↓
Sets ← EquipmentCatalog, WeekOverride
    ↓
ChangeLog ← Proposals ← Jobs ← ModelRouting, Prompts
    ↓
OpsDedup, AppLog, DataQuality, ChatLog
```

Alle 35 Tabs sind notwendig, weil sie entweder Stammdaten (Config, Exercises, Gyms), Planungsdaten (PlanHorizon, PlanSessions), Durchführungsdaten (Sessions, Sets), KI-Infrastruktur (Jobs, Prompts, LlmUsage) oder Betriebsdaten (AppLog, ChangeLog, DataQuality) bereitstellen.

---

## Warum sind einige Tabs leer?

17 Tabs haben keinen CSV-Seed in `migration/out/`. Drei Gründe:

### 1. Tabs mit Code-Fallback (laufen auch leer)

| Tab | Code-Fallback |
|---|---|
| MuscleGroups | `Api_screens.gs:66`: "empty array → ScreensCore falls back to its built-in German names" (`FALLBACK_GROUPS` in `screens_core.js:11`) |
| Config | `Api_outlook.gs:20`: "outlook_enabled (default TRUE when the key is missing)" |
| Cycle | `Api_research.gs:10`: "Cycle value by key ('' when missing)" |
| OutlookDays | `Api_plan.gs:40`: fehlender Tab → PlanCore fällt auf Template zurück |

### 2. Reine Event-/Log-Tabs (wachsen erst mit der Nutzung)

Append-only (E-Tabs) – sie dokumentieren erst, was passiert ist:

| Tab | Wird befüllt durch |
|---|---|
| AppLog | Jeden Server-/Client-Fehler und jedes Event |
| ChangeLog | Jede State-Änderung an S-Tabs |
| ChatLog | Jede Chat-Nachricht mit dem Coach |
| DataQuality | Jeden Datenqualitäts-Flag |
| EvidenceLog | Monatlichen Research-Lauf |
| Jobs | Jeden LLM-/Hintergrundjob |
| LlmUsage | Jeden LLM-Aufruf |
| OpsDedup | Jede verarbeitete Client-Operation |
| Proposals | Jeden LLM-Vorschlag |
| SafetyEvents | Jedes Safety-Gate-Ereignis |

### 3. Tabs für manuelle/benutzergesteuerte Daten

| Tab | Warum kein Seed |
|---|---|
| Profile | Persönliche Daten – werden vom Nutzer in der App eingetragen |
| ResearchQueries | Suchfragen pro Prinzip – manuell oder per Research-Job |

**Fazit:** Leer heißt nicht „kaputt". Event-Tabs sind bewusst leer, Fallback-Tabs können leer starten (Code hat Defaults), Profile/ResearchQueries sind Nutzerdaten.

---

## Umsetzungsplan: Defaults ins Sheet, Code-Fallbacks eliminieren

Status: an Session "Training Coach WebApp fixes" übergeben (2026-12-03), dort umgesetzt.

### Teil 1 — MuscleGroups
- `FALLBACK_GROUPS` aus `screens_core.js` als `migration/out/MuscleGroups.csv` exportieren
- Importer (`migration/import_history.py`) generiert die CSV; `test_out_fresh` deckt sie ab
- `FALLBACK_GROUPS` aus dem Code entfernen; leeres Sheet → `CONFIG_MISSING`
- Tests: Drift-Test gegen CSV, leer/ gefüllt in `api_proposals_test.js`

### Teil 2 — Config
- Alle Code-Defaults (`outlook_enabled=TRUE`, `llm_budget_eur=30`, `llm_warn_pct=80`, `SCHEMA_V=1`, `safety_keywords`, `time_estimate_calibration`) als `migration/out/Config.csv`
- Neuer Helper `Api_configRequired_`; fehlender Key = `CONFIG_MISSING` + AppLog (statt Default)
- Tests in `api_outlook_test.js` / `api_llm_why_test.js`

### Teil 3 — Cycle
- `migration/out/Cycle.csv` mit allen 8 Keys (`split_json`, `block_no=1`, `block_week=1`, `deload_active=FALSE`, `Gate_State={"mode":"none"}`, `Training_Days`, `Day_Budget_Min`, `Last_Evidence_Review`)
- `ApiResearch_readCycle_` liest strikt → leeres Cycle verweigert Research-Job mit klarem Fehler
- Adapter-Test in `research_core_test.js`

### Teil 4 — OutlookDays
- Klarstellung in `docs/webapp/handoff/E-10-user-checks.md`: „Abgeschlossen" = Code+Deploy fertig; Tab bleibt by design leer bis Nutzereingabe
- Optionaler 7-Tage-Seed bewusst nicht erzeugt

### Reihenfolge
1. MuscleGroups + 2. Config (parallel, unabhängig) → 3. Cycle → 4. OutlookDays
Danach: `python -I migration/import_history.py` && `npm run check` in `webapp/`
