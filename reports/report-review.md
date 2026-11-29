# Konsolidierte offene Punkte (Stand 14.11.2026, master d7dfede)

**Status:** Read-only Review. Gelesen: 20 `reports/*.md` (ohne `.bundle`/`.patch`, ohne `mig42-research.md`/`mig42-fixes`), 19 Handoffs in `docs/webapp/handoff/`, `WORKSTREAMS.md`, Git-Stand. Shared-Notes-Ordner ist leer.
**Git:** Auf master gemergt: MIG-42, MIG-44, MIG-45 (sharp-diffie), P5 (recursing-bose), st-keys (agitated-fermi), reusable-masks, mig42-fixes. **Nicht gemergt:** `claude/mig46-retention-521236` (3 Commits voraus, `retention_core.js` fehlt auf master).
**Zählung:** 52 CLAUDE-Punkte (davon 7 blockierend), 31 USER-Punkte (davon 2 blockierend), 2 BLOCKED (Proxy).
**Blockierend für Finalisierung:** MIG-46-Merge (C-01…C-04, U-01, U-02), Planer-Fehler Sheraton (C-15), BodyMetrics-Integrität (C-27, C-28).
**Unsicher:** (a) Inhalt des uncommitted MIG-46-Diffs in der Worktree (Bericht sagt "committed"); (b) "nicht geprüft" bei Reviews ohne Fix-Bericht (review-p3, review-replan-ui) — Status nur per Code-Lesen geprüft, nicht ausgeführt; (c) Index.html-Verdrahtung nur per grep bestätigt; (d) Live-/Apps-Script-Verhalten ist durchweg nicht verifiziert (Ausnahme: Node-Tests).
**Erledigt/veraltet (nicht gelistet):** Gemini-only-Pfad ohne LITELLM-Vars (`Api_llm.gs:16-17` prüft jetzt GEMINI_KEY); BAD_PRICE in beiden PERMANENT-Listen; `verify_manifest.py` ist getrackt; MIG-43-Vision-Check PASSED laut Handoff; Cost_Source-Dropdown live (12.11.); Wiring in Index.html vorhanden; Known-Pitfalls in CLAUDE.md vorhanden.

## Tabelle

Spalten: ID · Punkt · Quelle · Seite · blockierend für Finalisierung

### CLAUDE-SIDE

| ID | Punkt | Quelle | Seite | blockierend |
|---|---|---|---|---|
| C-01 | MIG-46: Worktree hat uncommitted Änderungen (`webapp/server/Api_retention.gs`, `retention_core.js`, `tests/retention_core_test.js`); Report sagt "committed", WORKSTREAMS sagt "Fix in progress". Erst committen und Tests (`npm run check`) prüfen. | `reports/mig46-retention.md`, `WORKSTREAMS.md` (MIG-46-Zeile), `git -C .claude/worktrees/mig46-retention-521236 status` | CLAUDE | yes |
| C-02 | MIG-46 Contract-Fix (`drive:<id>[,<id>]`, malformed fail-closed) laut Report "nicht re-reviewed"; WORKSTREAMS nennt 2 MEDIUM "malformed Source_File_ID not fail-closed" als offen. Review vor Merge. | `reports/mig46-retention.md` (UPDATE), `WORKSTREAMS.md` | CLAUDE | yes |
| C-03 | D108 (MIG-46, 14 Tage) fehlt in `docs/webapp/decided_rules.md` auf master (nur D109 gefunden). Eintrag im Branch laut Report, Test `test_decision_ids_are_unique` beim Merge prüfen. | `docs/webapp/decided_rules.md`, `reports/mig46-retention.md` | CLAUDE | yes |
| C-04 | MIG-46-Handoff `docs/webapp/handoff/MIG-46-user-checks.md` existiert nur in der Worktree, nicht auf master. | `reports/mig46-retention.md` (Files), Worktree | CLAUDE | yes |
| C-05 | WORKSTREAMS-Zeilen MIG-45 und P5 sagen "NOT merged"; beide sind Vorfahren von master (Merges 81fdcb1, c7505b4). Board veraltet. WORKSTREAMS ist laut Regel zuletzt zu aktualisieren. | `WORKSTREAMS.md` Zeilen 23–24 | CLAUDE | no |
| C-06 | `reports/mig45-german.md` ("NOT committed") und `reports/p5-legacy-export.md` ("NOT committed") veraltet: f978efe/a0c47dd sind committed und gemergt. | beide Reports | CLAUDE | no |
| C-07 | `reports/st-keys-single-source.md` sagt "committed, not merged"; agitated-fermi ist gemergt. Offen laut Report: `review_core.SPLIT` als eigene Tabelle (testgesichert), `runner.js typeHtml` Inline-Regex-Fallback. | `reports/st-keys-single-source.md` | CLAUDE | no |
| C-08 | `reports/mig44-screenshot.md`: "OPEN CONFLICT mit MIG-46" und "not pushed" sind überholt (MIG-46 parst `drive:`; MIG-44 gemergt). Offen aus dem Bericht: Upload-Race/Orphans, Source_File_ID nicht an Job gebunden (Orphans deckt MIG-46 per Alter ab). | `reports/mig44-screenshot.md` | CLAUDE | no |
| C-09 | Ungetrackte Dateien: `reports/mig44-screenshot.md`, `mig45-german.md`, `mig46-retention.md`, `p5-legacy-export.md`, `st-keys-single-source.md`, `docs/webapp/handoff/forms-d87.md`, `docs/attachments/2026-11-12_Formulare-vereinfachen.zip`. Commit nur mit Zustimmung. | `git status` | CLAUDE (Zustimmung nötig) | no |
| C-10 | Branch `main` liegt 17 Commits hinter `master` (main-only 0). Laut Projektregel CLAUDE.md nur auf main editieren → vorher Fast-forward/Merge. | `git rev-list --count main..master` | CLAUDE (Zustimmung) | no |
| C-11 | Gemini-Route: `gemini-provider-review` Nr. 1: Status 400/401/403/404 wird als `rejected` gewertet, kein Fallback. Im Code nicht geprüft (`llm_core.js:226`). | `reports/gemini-provider-review.md` | CLAUDE (verifizieren) | no |
| C-12 | Gemini-Review Nr. 4: `Max_Tokens 1500` bei Thinking-Modell kann Antwort abschneiden. Widersprüchliche Werte: MIG-43-Handoff 1500 (Seed, "ggf. 4000"), MIG-44-Handoff erwartet 3000 (`make_model_routing.py`). Eine Zahl festlegen. | `reports/gemini-provider-review.md`, `MIG-43-user-checks.md`, `MIG-44-user-checks.md` | CLAUDE | no |
| C-13 | Gemini-Review Nr. 6/7: Seed-Preise leer (bewusst, USER trägt ein); TAB-22 Doku ist mit D84 angepasst. Offene Frage des Reviews: welche Gemini-Status als Fallback gelten (USER-Entscheidung, siehe U-19). | `reports/gemini-provider-review.md`, `docs/webapp/02-data-model.md:220` | CLAUDE | no |
| C-14 | `reports/mig43-inbox.md`: Vorschläge sind view-only, kein Annehmen/Ablehnen-UI (`proposal_decide` fehlt). | `reports/mig43-inbox.md` | CLAUDE | no |
| C-15 | Sheraton: Cable Leg Curl in `migration/out/Exercises.csv` als `machine` typisiert → `availability()` markiert sie als "im Gym nicht vorhanden" (Live-Fehler für Sheraton-Tage). Test nutzt Fixture statt echtem Katalog. | `reports/review-sheraton.md` #1 | CLAUDE | yes |
| C-16 | Sheraton: Nordic Curl, Hamstring Slider, Sissy Squat werden als Swap vorgeschlagen; kein `no`-Row und keine Preferences-Regel (Nutzerwunsch 10.11. nur in Prosa). | `reports/review-sheraton.md` #2, `data/preferences.md` | CLAUDE | no |
| C-17 | `data/plan_horizon.md:298-307`: Mi-Spalte nach neuem Mi-Plan nicht aktualisiert; Σ-Werte widersprechen Prosa und `next_session_plan.md:45`. | `reports/review-sheraton.md` #3 | CLAUDE | no |
| C-18 | Wochen-Zählung Mi 11.11.: Schulterdrücken/Leg Press indirekte Credits fehlen (Side Delts +0,5/Satz, Triceps, Glutes). Mit `python -I tools/training_tools.py volume` gegenprüfen und Text korrigieren. | `reports/review-sheraton.md` #4 | CLAUDE | no |
| C-19 | `data/next_session_plan.md:33-35` kopiert Lastwerte ("Anker 07.10.: 42,5 kg") — widerspricht Regel `coaching_rules.md:60-61` ("nirgends sonst abschreiben"). | `reports/review-sheraton.md` #5 | CLAUDE | no |
| C-20 | `data/current_cycle.md:23` (und `docs/copilot/04_claude_plan.md:148`) nennen "Nächste: Di 10.11./Mi 11.11." obwohl beides gelogt/vorbei. Status-Commit prüfen. | `reports/review-sheraton.md` #10, `reports/status-11-11.md` | CLAUDE | no |
| C-21 | Importer: Sheraton-Full-Body ist nur noch "Teil 2" (~35 Min, kein Brust/Rücken) mit generischem `Session_Type=FullBody` und `Gym_Confirmed=TRUE` → wird als Basisplan gewählt. Design-Entscheidung nötig (siehe U-10). | `reports/review-sheraton.md` #6, `migration/import_plan.py:47-48` | CLAUDE | no |
| C-22 | Tests: `webapp/tests/server_plan_test.js:356-362` parst CSV mit `split(',')` (Quoting); Docstring `migration/tests/test_import_plan.py:178` nennt falsches Datum; `{ip.PLAN_MD, None}` erlaubt fehlende Quelle. | `reports/review-sheraton.md` #8, #9 | CLAUDE | no |
| C-23 | Gleiche Gleichstand-Regel (Slider/Calf) ist nicht getestet (Mutation b4 grün = vakuös). | `reports/review-p3-plan.md` b4 | CLAUDE | no |
| C-24 | Planer: Gym-Fallback nimmt letzten Header mit heutigem Datum; `pickTemplate` ignoriert Status/Plan_Kind (done/skipped-Zeilen). | `reports/review-p3-plan.md` #10 | CLAUDE | no |
| C-25 | Planer: Cut-Vorschläge ohne Wochen-/Session-Cap-Logik. Calves-Cap 8 nur gemeldet. | `reports/review-p3-plan.md` #6, #4 (Adapter-Teil in `Api_plan.gs` nach fix-plan gefixt) | CLAUDE | no |
| C-26 | Planer: Bootstrap-Cache 6 h, nur per dataVersion gebumpt; Planer-Hook liest ~9 Tabellen extra (Log-Spam `Api_log_` INFO bei Cache-Miss). | `reports/review-p3-plan.md` #8, #9 | CLAUDE | no |
| C-27 | `Api.gs:79-82`: Lesefehler von `state.body` wird verschluckt, `body_week` ohne Plausibilität/Supersede akzeptiert (Kommentar sagt "rejected"). fix-b sagt: "Api.gs-Fix noch offen". | `reports/review-p3.md` #11, `reports/fix-b.md` | CLAUDE | yes |
| C-28 | Crash zwischen BodyMetrics-Append und OpsDedup-Append → Retry setzt `Supersedes_ID == Metric_ID`, Woche verschwindet. Pre-Check `B_<opId>` fehlt (fix-b: "Api.gs Metric_ID-Pre-Check"). | `reports/review-p3.md` #12, `reports/fix-b.md` | CLAUDE | yes |
| C-29 | `Api.gs`: jeder Batch hängt hart am Tab BodyMetrics (auch Sets/Sessions). Nur bei `body_week` lesen. | `reports/review-p3.md` #13 | CLAUDE | no |
| C-30 | shot.js: `weekStart` nur beim Init gelesen (über Freitag-Grenze falsche Woche). fix-b übersprungen (#16). | `reports/review-p3.md` #16, `reports/fix-b.md` | CLAUDE | no |
| C-31 | `Index.html` `lsSet` schluckt localStorage-Fehler → try/catch in runner/safety greift nie (fix-a: "nicht mein Teil"). | `reports/review-p3.md` #17, `reports/fix-a.md` | CLAUDE | no |
| C-32 | Ohne Fix-Bericht: `blockWeek` nicht validiert (#19); Auto-Finish + saveFinish doppelte Finish-Ops, `set_edit` verliert `unplanned` (#20); Banner `gate` nie gelöscht (#21); kein CLIENT_STALE bei `api_weekVolume`/`api_bodyState` (#22). | `reports/review-p3.md` #19–#22 | CLAUDE | no |
| C-33 | Replan-UI: accepted-Liste nicht mit Server abgeglichen; Toggles lesen DOM statt `rp.in`; `readinessLine` ignoriert painMode/noProgression; `rp.in` gewinnt über `ui.form` (Eingabe geht verloren); Race-Guards ungetestet. Kein Fix-Bericht dazu. | `reports/review-replan-ui.md` #1–#4, `reports/review-replan-ui-2.md` #1–#3 | CLAUDE | no |
| C-34 | Runner: `readinessLine` zeigt bei `!`+B2 "Plan wie geplant" (painMode ignoriert). Siehe C-33. | `reports/review-replan-ui-2.md` #2 | CLAUDE | no |
| C-35 | Safety: Server-Op für SafetyEvents/Gate_State (D64-Protokoll) fehlt; Events nur lokal (`tc.safety.events.v1`), Text sagt "protokolliert". | `reports/agent-33.md` (1), `reports/fix-a.md` #5 | CLAUDE | no |
| C-36 | Safety-Keywords: `bootstrap().config.safety_keywords` Form nur angenommen, nicht bestätigt. | `reports/agent-33.md` (2) | CLAUDE | no |
| C-37 | Runner `bootstrap().session` war null (BLOCKER in agent-31); agent-35 füllt `session` via `Api_plan.gs`. Ob Index.html-Problem `var lastBoot = null` (überschreibt gecachtes Bootstrap) behoben ist, nicht geprüft. | `reports/agent-31.md`, `reports/agent-35-import.md` (4) | CLAUDE (verifizieren) | no |
| C-38 | Readiness nach "Los" nicht änderbar; FN-08 TDEE/Kalorien-Vorschlag nicht implementiert. | `reports/agent-32.md` | CLAUDE | no |
| C-39 | Runner: Dauer-/RPE-Sheet-Eingabe wird beim Neuzeichnen geleert (ui.finMin) — kein Automatiktest, nur Nutzer-Check Nr. 11a. | `docs/webapp/handoff/horizon-runner-user-checks.md` 11a | CLAUDE (Test ergänzen) | no |
| C-40 | Horizon-Handoff Schritt 15: "weekly-review skill untouched" ist veraltet (ba2e846 hat den HorizonTargets-Schritt ergänzt). | `docs/webapp/handoff/horizon-runner-user-checks.md:15` | CLAUDE | no |
| C-41 | UI-Redesign offen: Gym-Chips aus Historie, Zeit-Chips am Tagesdeckel, Nav ausgeblendet während Training; Punkte (5)/(8)/(10) "nicht gemacht"; Chrome-Re-Verify nötig. | `reports/ui-redesign.md` | CLAUDE | no |
| C-42 | ui-patterns offen: Config-Lesefenster 400 Zeilen, Exercises 1000 Zeilen, Deep-Link nur initial, zweites Finish fordert keinen neuen Plan (D96 bekannt). | `reports/ui-patterns.md`, `docs/webapp/handoff/ui-patterns-user-checks.md` | CLAUDE | no |
| C-43 | forms-d87: Review-Fixes nicht re-reviewed; Handoff-Liste "Open". | `docs/webapp/handoff/forms-d87.md` | CLAUDE | no |
| C-44 | MIG-P1: "ts-check/eslint DECIDED NO (D39)" widerspricht dem heutigen `npm run check` (tsc + eslint). Statusangabe veraltet. Ebenso "MIG-06 PENDING" vs. "MIG-06 review rounds complete" im selben Dokument. Aufräumen. | `docs/webapp/handoff/MIG-P1.md` (Punkte 6, 7) | CLAUDE | no |
| C-45 | MIG-P1 offen: `reconcile` re-run nach MIG-20; Test "keine numerischen Regelwerte" auf MIG-22 verschoben; `UNILATERAL_RE` nur deutsch; `weighins.min_for_mean` 4 vs. 3; F6-Text in RECONCILE.md falsch; Equipment-Datenmodell (D34) nur vorgeschlagen. | `docs/webapp/handoff/MIG-P1.md` | CLAUDE | no |
| C-46 | MIG-P1: `migration/verify_manifest.py` ist getrackt, aber laut Handoff noch nicht per `/code-review` geprüft. | `docs/webapp/handoff/MIG-P1.md` (8) | CLAUDE | no |
| C-47 | P0.md und P1.md (08.11.) sind überholt: Spike-Offen-Listen durch MIG-P1 "DONE 08.11." ersetzt. Als historisch markieren. | `docs/webapp/handoff/P0.md`, `P1.md` | CLAUDE | no |
| C-48 | MIG-44 bekannt, nicht gelöst: Gemini ohne Timeout im Code; Job-Deadline 120 s (D109) vs. D83 270 s. Akzeptiertes Limit, dokumentieren. | `docs/webapp/handoff/MIG-44-user-checks.md` | CLAUDE | no |
| C-49 | `cost-source` Handoff: "Open"-Abschnitt widerspricht "Status" (BAD_PRICE). Code zeigt: in beiden PERMANENT-Listen → erledigt. Handoff bereinigen. | `docs/webapp/handoff/cost-source-enum-user-check.md` | CLAUDE | no |
| C-50 | MIG-41: Lock-Reentrancy `ApiLlm_writeUsage_` nur in Apps Script prüfbar (Schritt 5). | `docs/webapp/handoff/MIG-41-user-checks.md` | USER (siehe U-12) | no |
| C-51 | P5: bekannte Lücken (Training_Phase fix "Block 1", RPE = 10−RIR, Warmups/Skips nicht exportiert, Sets-Fenster 4000 Zeilen). Akzeptiert, dokumentiert. | `docs/webapp/handoff/p5-legacy-export-user-checks.md` (7) | CLAUDE | no |
| C-52 | MIG-42-Handoff "Bekannte Lücken" (Retry-Verlust, Watch_Count, capped >50 Treffer, Principles-Doppel-Current bei Absturz). Akzeptiert, aber in CLAUDE/Doku festhalten. | `docs/webapp/handoff/MIG-42-research-user-checks.md` | CLAUDE | no |

Hinweis: C-42 (Config 400 Zeilen) und ähnliche Lesefenster-Punkte sind Projekt-Designfragen; blockieren nicht.

### USER-SIDE

| ID | Punkt | Quelle | Seite | blockierend |
|---|---|---|---|---|
| U-01 | Merge `claude/mig46-retention-521236` nach master — erst nach C-01…C-04; Zustimmung nötig. | `reports/mig46-retention.md`, `WORKSTREAMS.md` | USER (Merge-Zustimmung) | yes |
| U-02 | Entscheidung `drive`-Scope (P5 Export, auf master in `appsscript.json`): behalten oder Fallback-Tab. Scope zählt auch für MIG-44/46. | `docs/webapp/handoff/p5-legacy-export-user-checks.md` (1) | USER | yes |
| U-03 | Gemini-Checks MIG-43 1–5: Key + Spend-Cap, `ModelRouting` (Provider-Spalte, Zeilen, EUR-Preise), Vision-Check Ausgabe `usage`/raw in `data/test-results/`. Vision PASSED laut Handoff, Usage-Zahlen fehlen. | `docs/webapp/handoff/MIG-43-user-checks.md` | USER | no |
| U-04 | MIG-44 Setup 1–4 und Checks 1–8 (alle `dist/*.gs` zusammen, Drive-Re-Auth, `SCREENS_FOLDER_ID`, `routeOk: true`). | `docs/webapp/handoff/MIG-44-user-checks.md` | USER | no |
| U-05 | MIG-46 Live-Checks nach Merge (Drive-Verhalten, Re-Auth, Redeploy). Keine Live-Ausführung bisher. | `reports/mig46-retention.md` | USER | no |
| U-06 | MIG-42 Checks (Einrichtung ResearchQueries/Cycle/Config/ModelRouting, Läufe 5–14, Annehmen 11–12). | `docs/webapp/handoff/MIG-42-research-user-checks.md` | USER | no |
| U-07 | MIG-42-Handy-Layout (`addMetaTag`): Deploy, iPhone/Pixel prüfen. | `docs/webapp/handoff/MIG-42-user-checks.md` (1–2) | USER | no |
| U-08 | Fehlende Exercises im Live-Sheet: `EX_sissy_squat`, `EX_glute_bridge_einbeinig_fu_erh_ht_kh`, `EX_hamstring_slider_handtuch` (Import per Dry-Run/Apply). | `docs/webapp/handoff/MIG-42-user-checks.md` (3) | USER | no |
| U-09 | MIG-35 Schritte 0–5: Kit-`Code.gs`, Dry-Run, Import PlanSessions/PlanHorizon/GymEquipment/Preferences, manuelle Sheet-Edits (Leg Extension `no`, Sheraton-Löschungen). | `docs/webapp/handoff/MIG-35-user-checks.md` | USER | no |
| U-10 | Entscheidung Sheraton-Full-Body: `Session_Type` auf `Other` setzen (MIG-35 Schritt 4 schlägt das vor) oder als eigener Typ. | `docs/webapp/handoff/MIG-35-user-checks.md`, `reports/review-sheraton.md` #6 | USER | no |
| U-11 | Sheraton-Inventar: Generic_Name Beinpresse/Leg Extension unbekannt; optionale Kosmetik (alte `yes`-Zeilen löschen). | `reports/agent-35-import.md` (3), `MIG-35-user-checks.md` (4) | USER | no |
| U-12 | MIG-41 Checks 1–7 + Stage-2 (AG-02/AG-03 Zeilen, `Gate_State` in Cycle, `Proposals.Kind` Validation-Liste um `report`, `jobsDailyPlanLog`, horizon/deload, `weekly_review`). | `docs/webapp/handoff/MIG-41-user-checks.md` | USER | no |
| U-13 | MIG-40 Checks 1–7 (ModelRouting-Import, `usd_eur` in Config, Script-Properties, `llmLog`/`llmFallbackLog`/`llmBudgetLog`). | `docs/webapp/handoff/MIG-40-user-checks.md` | USER | no |
| U-14 | AG-02-Fallback-Zeile (D80) hinzufügen ja/nein. | `docs/webapp/handoff/MIG-41-user-checks.md` | USER | no |
| U-15 | Dumbbell-Seitheben: Import (`importCatalogDryRun`/`Apply`), dann Plan prüfen. | `docs/webapp/handoff/dumbbell-lateral-raise-user-checks.md` | USER | no |
| U-16 | P5 Checks 1–7 (Drive-Scope Consent, `export_legacy_csv`, Kopie nach `data/export/`, Scratch-Union, Löschtest). | `docs/webapp/handoff/p5-legacy-export-user-checks.md` | USER | no |
| U-17 | Formular D86 Checks 1–11 (Deploy, `api_formCatalog`, Picker). | `docs/webapp/handoff/forms-d86-user-check.md` | USER | no |
| U-18 | Formular D87 Checks 1–11 (Block A noch nicht beantwortet); nur Client-Dateien hochladen. | `docs/webapp/handoff/forms-d87-user-check.md`, `forms-d87.md` | USER | no |
| U-19 | Entscheidung Gemini-Status für Fallback (400/404 etc.) und ob `Max_Tokens` 1500/3000/4000 (siehe C-12). | `reports/gemini-provider-review.md` (Offene Fragen) | USER | no |
| U-20 | Vergangene Einheiten Checks 1–8 (Korrigieren/Nachtragen, Airplane-Modus). | `docs/webapp/handoff/history-edit-user-check.md` | USER | no |
| U-21 | Woche-Übersicht Checks 1–5 (inkl. "Erledigt" bleibt nach Neustart). | `docs/webapp/handoff/woche-overview-user-checks.md` | USER | no |
| U-22 | Horizon/Runner Checks 1–18 + 11a (Deploy, `HorizonTargets` Seed/Import, Runner-Abläufe, Wochen-Upkeep). | `docs/webapp/handoff/horizon-runner-user-checks.md` | USER | no |
| U-23 | UI-Patterns Checks 1–18 (Körper, Runner, Menü-Trigger, Zielwert, Trend-Anker, Dialoge, Start-Tab). | `docs/webapp/handoff/ui-patterns-user-checks.md` | USER | no |
| U-24 | D81 (Runner-Entscheidung) bestätigen oder ändern. | `reports/ui-redesign.md` | USER | no |
| U-25 | D25–D31 (Architekt-Defaults) bestätigen; README-Offene-Fragen Q1–Q13. | `docs/webapp/handoff/P1.md` | USER | no |
| U-26 | MIG-06: 64 nicht einzeln geprüfte Equipment-Zeilen (D36) und Merge-Reihenfolge-Frage (iii) — Drive-Upload am 09.11. ist schon erfolgt; ob Merges davor lagen, unklar. | `docs/webapp/handoff/MIG-P1.md` (7, 8) | USER (prüfen) | no |
| U-27 | MIG-P1 (7d/ii/iii, weighins min 4 vs 3, F4/F6/F7 RECONCILE.md) Freigaben. | `docs/webapp/handoff/MIG-P1.md` | USER | no |
| U-28 | MIG-43 Datenschutz: Screenshots gehen an Google unter eigenem Key; Data-Use-Bedingungen vor erstem Upload prüfen. | `docs/webapp/handoff/MIG-43-user-checks.md` (4) | USER | no |
| U-29 | MIG-43 Preise: Google-Preise in USD → EUR umrechnen und in `ModelRouting` eintragen. | `docs/webapp/handoff/MIG-43-user-checks.md` (2.4) | USER | no |
| U-30 | Commit/Push-Zustimmung für ungetrackte Reports und Handoffs (siehe C-09) und Branch-Pushes (nichts ist gepusht). | `git status`, `git branch -r` (leer) | USER | no |
| U-31 | Alle `webapp/dist/*.gs` zusammen hochladen (BUNDLE_STALE-Regel) — gilt für jede Live-Änderung. | mehrere Handoffs | USER (Prozess) | no |

### BLOCKED / Fallback (Proxy — kein LiteLLM-Zugang)

| ID | Punkt | Quelle | Seite | blockierend |
|---|---|---|---|---|
| B-01 | AG-08 und AG-05-synth: Fallback-Route `azure_ai/gpt-5.4-mini` ist ein LiteLLM-Alias → nicht umsetzbar. Fallback: Gemini-Route oder kein Fallback (D80, Entscheidung). Kein Proxy-Setup als Nutzerschritt. | `docs/webapp/handoff/MIG-42-research-user-checks.md` (4), `reports/mig42-research.md` (nicht gewertet) | BLOCKED (Fallback) | no |
| B-02 | MIG-40 Punkt 8 (a)–(d): Proxy-Timeout, Budget-Body, Azure-Kosten 0. Nur mit Proxy prüfbar → BLOCKED, keine Nutzeraufgabe. | `docs/webapp/handoff/MIG-40-user-checks.md` (8) | BLOCKED | no |

## Nicht übernommen / Hinweise
- `reports/mig42-research.md` und `reports/mig42-fixes` gemäß Auftrag ausgelassen (Datei wurde versehentlich zu Beginn gelesen, nicht in die Liste übernommen).
- `reports/mig43-gemini-native.bundle/.patch`: nicht gelesen.
- Keine Punkte aus dem Shared-Notes-Ordner (leer).
- Dedupliziert: Gemini-Review-Punkte, die in MIG-43/44 erneut stehen, nur einmal; Schritte aus `reports/fix-*.md` auf die Reviews bezogen (C-27 bis C-32).
- Nicht ausgeführt: Tests, Apps Script, Browser. Alle "Verifiziert"-Angaben stammen aus den Berichten und sind nicht von mir nachgeprüft (außer den Git-/grep-Stichproben).
