# Phase 4 — Schema & Workbook Cleanup (Handoff)

Datum: 2026-12-23 · Vorgänger: `refactor-phase3-2026-12-23.md` · Plan: `docs/webapp/reviews/refactoring-plan-2026-12-22.md` (Status-Block „Status 2026-12-23")

## Done (5 Commits auf lokal main, HEAD = 3d49fe4)

| Commit | Item | Inhalt |
|---|---|---|
| `53aa3f0` | P4-1/2/5 | Profile (TAB-02), WeekOverride (TAB-09), PlanHorizon (TAB-10) aus tabs.json entfernt — IDs bleiben reserviert, Nummerierung bewusst lückenhaft (33 S/E-Tabs). Start/Wochenstatus/LLM-Modelle als kind U/V (TAB-37/38/39): checkSchema/planSchema überspringen U/V, der Schema-Kit legt sie nie an. Menü „Entfernte Tabs löschen (P4 — zuerst Backup!)" (`menuDropRemovedTabs_`, feste Liste Profile/Anchors/WeekOverride/PlanHorizon, ChangeLog-Zeile pro Tab). Importer: import_history schreibt kein WeekOverride-CSV mehr (Override-IDs landen weiter auf Sessions.Week_Override_ID), import_plan kein PlanHorizon-CSV (Horizon_ID bleibt Batch-Label der PlanSessions). Docs: 02/03/05/08/09 + sheet-overview auf P4-Stand. |
| `84c995f` | P4-6 | `ApiLearning_safetyActive_` liest nur noch Cycle.Gate_State; der SafetyEvents-Scan ist weg (kein Writer existierte). Manuelle SafetyEvents-Zeilen fließen weiter in den Proposal-Kontext und den RPE-Ausschluss. 02-data-model (TAB-08 Gate_State = manuell gesetzt, TAB-15 = manuelles Log) + 03-data-flows FL-04 Status-Notiz. |
| `431d4d5` | P4-3 | `PromptCore` (`server/prompt_core.js` → PromptCore.gs): Register aller 11 Prompt-Varianten (ag02_daily v1, ag03_review v1+v3, ag04_weekly v1, ag05_screen/synth v1, ag09_screenshot v2, ag10_nl v1, ag11_post_review v1, ag12_session_assess v1, loadcheck_why v1) mit planSeed (append/repair/unchanged); AG-11/AG-12 senden jetzt ebenfalls promptId/promptVersion (Review-Follow-up). Die System-Texte sind gehoistete Export-Konstanten der Owner-Module — Seeding ist byte-identisch zum Gesendeten; AG-10-Text + Schema (geschlossenes rule-Objekt) und loadcheck-Text wohnen in PromptCore, die .gs-Builder konsumieren sie. Menü „Prompts: aus Code befüllen" (`Api_prompts.gs`, Lock, safeText, ChangeLog-Summary, idempotent). |
| `d36c5d9` | P4-7/8/9 | ExerciseAlias.Source +`catalog_review`; EquipmentCatalog.Unilateral +`true`/`false` (Seed-Daten-Wahrheit, kein Code liest sie); Sets.Import_Flag-Doppelsemantik dokumentiert (live = Weight-Parse-Flag-Klasse, legacy = Import-Grund). BodyMetrics-Drift: 02-data-model screens/-Abschnitt nennt keine Source/Source_File_ID mehr (Wahrheit: DQ-HS-Flags). **Schema-Check heilt seinen Backlog**: `SchemaCheckCore.planResolutions` → nicht mehr reproduzierende offene schema_*-Befunde werden im selben Lock-Schritt auf resolved gesetzt (nur bei UNCAPPED Läufen). |
| Follow-up | Review | Frischer-Kontext-Review (8 Befunde, alle behoben): ChangeLog-Enums um `sheet`/`delete` erweitert (Drop-Menü-Audit) + Prompts-Seed schreibt Entity `prompt`; kit_runner verifySchema überspringt U/V-Tabs; `chatlog_retention_days=0`/nicht-numerisch = AUS statt Clamp auf 7; Schema-Check löst nur bei UNCAPPED **und** nicht gekürztem Lese-Fenster auf; Prompts-Menü: Tab-fehlt-Meldung erreichbar; AG-11/AG-12-Prompts ins Register + promptId an den Call-Sites; `Api_applyUpdates_` mit `all:true` (Doppel-DQ_IDs werden vollständig erledigt). |
| `3d49fe4` | P4-10/12 | Menü „Wartung: Jobs/Config/DataQuality aufräumen": Jobs-Leichen (Status UND Type leer → die 5 JOB_OP_*) löschen, Config-Zeilen mit Key aber leerem Updated_At/Rev nachziehen, offene ChangeLog/schema_empty_required als historisch erledigen (60 FL-08-Zeilen; aktueller Code füllt alle Pflichtfelder), Rest als Gruppen-Report. ChatLog in der Zeilen-Retention: Config `chatlog_retention_days` (Seed 90, Clamp 7..365), striktes Opt-in — ohne Schlüssel wird nichts gelöscht. |

## Decisions (aus Phase 4, über die Nutzer-Entscheidungen 2026-12-22 hinaus)

1. **IDs stabil statt lückenlos**: TAB-02/09/10 bleiben dauerhaft reserviert; neue Tabs bekommen die nächsten freien IDs (37–39). Renumbering wäre reine Churn durch 6 Dokumente gewesen.
2. **kind U/V**: `U` = App-verwalteter UI-Tab (Start, Wochenstatus), `V` = manuelle View (LLM-Modelle). checkSchema registriert nur den Namen (kein orphan) und prüft nichts; planSchema/Kit erstellen sie nie.
3. **P4-4 (ModelRouting AG-06-embed + Fallbacks AG-01/02/04/05) → Phase 5**: Zeilen ohne Live-Preise wären die bekannte „Preis stumm falsch"-Falle; sie entstehen mit P5-2 (api_modelMeta) und werden dann mit P5-5 (Drift-Detektor) validiert.
4. **ChatLog-Retention ist Opt-in**: Chat ist nutzerlesbar; ohne explizit geseedeten Schlüssel löscht der Job nichts (anders als AppLog/OpsDedup, die WARN-defaulted sind).
5. **Schema-Check auto-resolved nur schema_*-Befunde und nur bei UNCAPPED Läufen** — fachliche Befunde (weight_unparsed etc.) und der Cap-Fall bleiben unangetastet.

## Verified

- `npm run check` grün: Typecheck 0 Fehler, ESLint, **88/88 Test-Dateien** (neu: prompt_catalog_test; erweitert: menu, schema_check_core, learning_adapter, api_settings, write_paths/editor_entries-Register), Build, check:py 22 gelaufen / 76 Fixture-Skips (bekannt).
- `node schema/test_schema.js` grün (36 = 33 S/E + 3 U/V, aufsteigende IDs, retired IDs bleiben retired, Kit erstellt 33).
- minify_guard 0 FAIL. Schema-Kit (`kit/Code.gs`) neu gebaut.
- Prompt-Byte-Identität: Test vergleicht Registry gegen die Modul-Konstanten; AG-10/loadcheck-Texte per Modul-Test gegen die .gs-Aufrufe.

## Open / Next

- **Nutzer-Aktionen am Live-Sheet nach Deploy** (alle einmalig, Menü „Training Coach"): ① Config-Defaults ergänzen (P3-2; jetzt inkl. chatlog_retention_days) → ② Config: Zeilen ohne Key aufräumen (P3-3) → ③ Entfernte Tabs löschen (zuerst Backup-Export!) → ④ Prompts: aus Code befüllen → ⑤ Wartung → ⑥ Schema-Check (erledigt die veralteten Befunde automatisch). Erwartet danach: offene DQ nur noch echte Datenlücken (Sets.Exercise_ID ×6, ExerciseAlias.Exercise_ID ×3, RuleParams ×3, PlanSessions.Horizon_ID ×1, Exercises.Equipment_Type ×1 — siehe Wartungs-Report). Einchecken aus dem MIG-05-Export: dem Live-AppLog fehlt nur die Spalte `Ts` (an beliebiger Position einfügen; die 5 alten schema_missing_column-Befunde stammen von einem älteren Schema-Stand und erledigen sich per Re-Check).
- **Phase 5** (nach „go"): ModelCatalog + Online-Prefill (P5-1..P5-5 inkl. des verschobenen P4-4 + Preiskorrekturen in ModelRouting).
- **Phase 7** (Roadmap): die 8 OP_TYPES (je Typ Nutzer-Bestätigung).
- D155: Latenz-Vergleich vor/nach Phase 2 steht noch aus (AppLog-Timings).
