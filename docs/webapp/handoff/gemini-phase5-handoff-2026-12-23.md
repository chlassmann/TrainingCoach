# Handoff: Training Coach WebApp → Gemini (Phase 5+)

**Datum:** 2026-12-23 · **Von:** Mistral-Vibe-Refactoring-Sessions (Phasen 0–4) · **An:** Gemini-CLI-Agent, der Phase 5 (und danach 6/7) ausführt.
**Zustand zum Zeitpunkt der Übergabe:** Phasen 0–4 abgeschlossen, gepusht und via CI deployiert. `main` = `23b079f`, CI grün (Lauf 51412902507: check + build + clasp push + deploy OK, nur die zwei bekannten Annotationen). `npm run check` lokal grün: 88/88 Testdateien, Typecheck 0 Fehler, ESLint sauber, check:py 22 ran / 76 fixture-skips (bekannt, s. P0-2-Reduktion).

Dieses Dokument ist selbstständig lesbar: Alle Fakten, die Phase 5 braucht, stehen hier oder in den genannten Dateien. Die zwei Quellen der Wahrheit für den Gesamtplan sind `docs/webapp/reviews/refactoring-plan-2026-12-22.md` (Plan + Statusblöcke je Phase) und das Supplement `full-review-2026-12-22.md` (Design §5b).

---

## 1. Was dieses Repository ist (Architektur in 60 Sekunden)

Google Apps Script WebApp ("Training Coach"), die eine Google-Tabelle als Datenbank nutzt:

- `webapp/server/*.gs` + `webapp/server/*_core.js` — Servercode. `build.mjs` kompiliert alles nach `dist/` (`foo_core.js` → `FooCore.gs`); `dist/` ist **nicht** im Repo, CI baut es.
- **CI (`.github/workflows/clasp-push.yml`) deployed bei jedem Push auf `main`, der `webapp/**` berührt — via clasp direkt in die Produktion. Es gibt keinen Staging-Layer.**
- `webapp/schema/tabs.json` — kanonische Schemawahrheit (Tabs, Spalten, Enums, Required-Felder). Daraus: `schema/createSchema.js` (Kit-Runner erzeugt/liefert Sheets), `schema/build_kit.js` (baut `schema/kit/`), `schema/test_schema.js` (Konsistenz-Tests).
- `webapp/client/*.js` + `Index.html` — Vanilla-JS-Client, wird als Inline-JS gebündelt (deshalb SR-2: **niemals `//`-Kommentare in Inline-JS**, nur `/* */` — der Minify/Join frisst sonst Code).
- Tests: Node-Tests unter `webapp/tests/` (vm-Sandbox-Harnesses, laden die `.gs`/`_core.js`-Module per `require`/vm). Runner: `node tests/run_all.js`. `npm run check` = typecheck + eslint + Tests + Gates + check:py.
- Google Sheet = Produktions-DB. Der aktuelle Stand (MIG-05-Snapshot) liegt als xlsx-Referenz vor; Live-Zugriff hat nur der Besitzer.

## 2. Bindende Nutzer-Entscheide (nicht erneut verhandeln)

| # | Thema | Entscheid |
|---|---|---|
| 1 | WeekOverride | **Entfernt** (P4-2, erledigt) |
| 2 | Prompts-Tab | **Aus Code seeden** (P4-3, erledigt — `PromptCore` + Menü „Prompts: aus Code befüllen") |
| 3 | Profile / Anchors | **Beide entfernt** (P4-5, erledigt) |
| 4 | SafetyEvents | **Gate liest nur `Cycle.Gate_State`** (P4-6, erledigt); Tab bleibt als manuelles Log |
| 5 | HorizonTargets | **Als Prior behalten** — Read-Path bleibt, korridor-fallback existiert weiter |
| 6 | OP_TYPES | **Alle 8 implementieren** (Phase 7, nach Phase 5/6) |
| 7 | Android | **Vollständig entfernt** (P1-8, erledigt); **Google-Drive-Sync muss bleiben** (nightly `backup_export` + Drive-Import) |
| 8 | Phase 5 | **ModelCatalog ersetzt den manuellen Tab „LLM-Modelle"** — Live-Prefill + Drift-Detektor, wie in §4 dieses Dokuments |

## 3. Was bereits erledigt ist (Phasen 0–4, gepusht & deployiert)

- **P0:** Hygiene — CI-Skript-ID-Falle entfernt (fail-loud), Root-`.gitignore`, Review-Plan-Statusblöcke. P0-2 wurde reduziert ausgeliefert: CI zeigt nur die Skip-Zahl an (76/98), die Importer-Pipeline ist **nicht** voll in CI abgedeckt — Privatraten-Fixtures sind nicht im Repo.
- **P1:** Korrektheit/Geld — dedup/append atomar unter Lock (Api_llm.gs, `Api_loadCheckWhy`), Blank-Timeout-Route → `llm_timeout_default_s` aus Config statt `Number('')=0`, Plan-Read hart gegen Bad-Dates/Zellen, Bootstrap-`deep`-Parse abgesichert, **Android entfernt** (`Api_health_sync.gs` + `health_sync`-Job bleiben!). Ops/Job-Verlust-Behebung (D192-Familie).
- **P2:** Latenz — 19 Full-Tab-Reads in `Api_learning.gs` durch gebundene, gecachte Reads ersetzt; LLM-Routing-Lock hält keine zwei HTTP-Fetches mehr; Write-Batching (`Api_applyUpdates_` mit `all:true`); Client-Timings zentral.
- **P3:** Config — typisierte Accessoren `ApiConfig_requiredNum_`/`ApiConfig_num_`/`ApiConfig_bool_` (Api_config.gs), ~15 Hardcodings in Config-Keys überführt, 7 driftende Parser vereinheitlicht.
- **P4:** Schema/Workbook — `tabs.json`: Profile/WeekOverride/PlanHorizon entfernt (TAB-02/09/10 **für immer retired**, nie wiederverwenden; UI-Tabs als kind U/V: TAB-37 Start, TAB-38 Wochenstatus, TAB-39 LLM-Modelle). Gate-Read nur `Cycle.Gate_State`. `PromptCore` (11 Prompts, Registry + `planSeed`-Upsert, Menü `menuSeedPrompts_`). Enums an Live-Daten angeglichen (`catalog_review`, Unilateral). Schema-Check auto-resolviert nicht mehr reproduzierbare Befunde (`SchemaCheckCore.planResolutions`). Wartungsmenü `menuMaintenance_` (Jobs-Hülsen, Config-Backfill, historische ChangeLog-Rows). ChatLog-Zeilenretention **strikt Opt-in** über `chatlog_retention_days` (0/nicht-numerisch = AUS).

### Noch offene Nutzer-Aktionen am LIVE-Sheet (nach jedem Deploy, Menü „Training Coach", in dieser Reihenfolge)

1. „Config-Defaults ergänzen" 2. „Config: Zeilen ohne Key aufräumen" 3. „Entfernte Tabs löschen (zuerst Backup-Export!)" 4. „Prompts: aus Code befüllen" 5. „Wartung" 6. „Schema-Check". Danach ist das Live-Sheet bis auf ~14 echte Datenlücken sauber (Sets/ExerciseAlias/RuleParams/PlanSessions-Einzelzeilen; Liste im Wartungs-Report). **Vor Phase-5-Arbeiten am Live-Sheet klären, ob der Nutzer ①–⑥ bereits ausgeführt hat.**

---

## 4. DEIN AUFTRAG: Phase 5 — LLM-Modelkatalog + Routing-Prefill

**Ziel (Gate):** Wählt der Admin im Routing-Editor ein Modell, werden Price_In/Out_per_1M, Max_Tokens und Timeout_s mit Live-Daten vorbefüllt (editierbar, annotiert „live @ Datum"), und ein Drift-Detektor flaggt >20 % Abweichung zwischen ModelRouting und Katalog als DataQuality-Eintrag. Die bekannte 10×-Falschpreis-Zeile (gemini-flash-lite) muss vom Detektor gefunden werden (Test).

**Kontext — warum:** Der manuelle Tab „LLM-Modelle" (TAB-39, kind V) enthält deutsche Notizen mit Preisen, die ModelRouting (TAB-22) teils um Größenordnungen widersprechen (gpt-6.2-sol dort 2.0/10 vs. 0.7/6 im Routing; gemini-flash-lite 0.3/2.5 vs. 0.03/0.3). Manuell getippte Preise im deutschen Locale können zudem als Datum landen (`.gs`-Kommentare in Api_llm_routing.gs erwähnen die Falle; `pricesOk()` validiert). Künftig: Katalog = Wahrheit, Routing = Ableitung mit Live-Prefill.

### Existierende Anker (alles verifiziert am HEAD `23b079f`)

- `webapp/server/Api_llm_routing.gs` — `api_listModels(provider, refresh)` (Z. 59): holt Live-Modelliste je Provider, 10-Min-Cache im ScriptCache (Key `'models:'+pp.name`), wirft bei Key/Base-Wechsel den Cache weg (Z. 102). Provider-Config kommt aus `ApiLlm_providers_` (Key/Base/Model-Felder).
- `webapp/server/llm_core.js:403` — `parseModelList(provider, body)`: parst LiteLLM/OpenRouter/Gemini-Antworten, **behält aber nur id/owner** — Metadaten werden weggeworfen. Das ist P5-1.
- `webapp/server/Api_llm.gs` — Budget/Preise: `ApiLlm_budget_` (Z. ~157–179) liest `llm_budget_eur`, `llm_warn_pct`, `usd_eur` (optional, USD→EUR; ohne ihn wird der Proxy-Cost-Header ignoriert und die Preistabelle genutzt), `llm_timeout_default_s`, `llm_debug` über die typisierten Config-Accessoren aus P3.
- `jobs_core.js:9` — `TYPES`-Array der Jobs. Ein neuer Job-Typ muss dort + in tabs.json (Jobs.Type-Enum) + im Job-Runner (`Api_jobs.gs`) registriert werden. **Für `catalog_sync`:** monthly → Trigger-Verwaltung in `Admin_menu.gs`/`Api_settings.gs` beachten (existierende Nightly-Jobs zeigen das Muster, z. B. `learning_review`, `backup_export`).
- Schema: `webapp/schema/tabs.json` — neue Tabs bekommen **fortlaufende neue IDs ab TAB-40** (TAB-01..36 sind vergeben inkl. der drei U/V-Entries; TAB-02/09/10 sind retired und dürfen NIE wiederverwendet werden — `schema/test_schema.js` assertet das).
- Routing-Editor (Client): `webapp/client/settings.js` + `screens.js` enthalten den Admin-Editor; `Api_llm_routing.gs` hat Save/Validate (`pricesOk()`).
- Drift-Ziel: DataQuality-Tab (Schema-Check schreibt dorthin; Muster: `Api_schema_check.gs` / `Api_applyUpdates_` in Api.gs mit `all:true`).

### Items (Reihenfolge = Abhängigkeiten; ein Commit pro Item)

**P5-1 (S) — `parseModelList` um Metadaten erweitern.** `llm_core.js:403` so erweitern, dass je Modell optional `pricing.prompt/completion` (USD/Token), `context_length`, `max_completion_tokens` (OpenRouter) bzw. `input_cost_per_token/output_cost_per_token`, `max_tokens`, `max_input_tokens` (LiteLLM `/model/info`) bzw. `inputTokenLimit/outputTokenLimit` (Gemini) mitgegeben werden — normalize zu `{priceIn1M, priceOut1M, context, maxCompletion}`. **Fixtures als Testdaten** (kein Live-Call in Tests): je ein realistisches LiteLLM- und OpenRouter-Payload unter `webapp/tests/fixtures/` — Achtung: `fixtures/` steht in der Root-`.gitignore` (unanchored!). Test-Fixtures entweder außerhalb eines `fixtures/`-Pfades ablegen oder `.gitignore` um eine Negation ergänzen (und prüfen: `git check-ignore -v`).

**P5-2 (M) — `api_modelMeta(provider, model)`.** Neu in `Api_llm_routing.gs` (oder eigenem `Api_model_catalog.gs`). Kaskade: LiteLLM `/model/info` → OpenRouter `GET /api/v1/models` (öffentlich, ohne Key) → Gemini `/models` (nur Limits, **keine Preise via API — Preise leer lassen, nicht raten**). Cache 24 h (ScriptCache, Muster von `api_listModels`). Rückgabe normalisiert: `{priceIn1M, priceOut1M, context, maxCompletion, source, fetchedAt}`; USD→EUR über `usd_eur` aus Config — **falls `usd_eur` fehlt/nicht-numerisch: USD-Preise zurückgeben und `currency:'USD'` markieren, NICHT in EUR umrechnen mit geratem Kurs.** Fehlerfall: `{ok:false, code, msg}` — niemals `throw` in Richtung Client (Editor muss ohne Meta funktionieren).

**P5-tab — `ModelCatalog`-Tab.** Neu in `tabs.json`: Spalten `Model, Provider, Context_Length, Max_Completion_Tokens, Price_In_per_1M_EUR, Price_Out_per_1M_EUR, Currency, Source, Fetched_At, Rev, Updated_At`. Kind: 'E' (server-managed). Monatlicher Job-Typ `catalog_sync` (in `jobs_core.js` TYPES + tabs.json Jobs.Type-Enum + Runner): upsertet den Katalog aus `api_modelMeta` über alle konfigurierten Provider (Idempotenz via Model+Provider als Key; `Rev`-Muster wie überall). Optional danach: den manuellen Tab „LLM-Modelle" (TAB-39, kind V) löschen oder als reinen View dokumentiert lassen — **Entscheid beim Nutzer einholen, nicht selbst treffen.**

**P5-3 (S) — Routing-Editor-Prefill.** Beim Model-Pick im Editor `api_modelMeta` aufrufen und Prefill: `Price_In/Out_per_1M`, `Max_Tokens = min(Taskklassen-Default, maxCompletion)`, `Timeout_s = clamp(maxTokens/250, 15, 120)`. Alles bleibt editierbar; Annotation „live @ {fetchedAt} (Quelle: {source})". Bei `ok:false`: Felder unangetastet lassen + dezenter Hinweis. Vor Save läuft `pricesOk()` weiter (bestehende Validierung nicht schwächen).

**P5-4 (S) — Drift-Detektor.** Beim Routing-Save UND im `catalog_sync`-Job: vergleiche ModelRouting-Preise mit ModelCatalog; Abweichung >20 % (in beiden Richtungen) → DataQuality-Eintrag (Finding `price_drift`, Entity 'ModelRouting', Details mit beiden Preisen + Quelle). Ein Test muss die reale 10×-Abweichung (gemini-flash-lite 0.3/2.5 vs. Katalog) flaggen.

**P5-5 (S) — Bestehende Drift-Zeilen korrigieren + P4-4 nachliefern.** Sobald der Katalog steht: die bekannten falschen ModelRouting-Preise korrigieren (gpt-6.2-sol → lt. Katalog, gemini-flash-lite → lt. Katalog) — **mit Katalogwerten, nicht mit Handeingabe**. Danach P4-4 aus Phase 4: fehlende Rows `AG-06-embed` + Fallback-Rows für AG-01/02/04/05 in ModelRouting anlegen (Preise wieder aus dem Katalog). Grund der ursprünglichen Deferral: Rows ohne Live-Preise wären genau die „silent wrong price"-Falle gewesen.

### Abnahme Phase 5

1. Fixture-Tests: LiteLLM- und OpenRouter-Payloads parsen korrekt (Preise, Limits); Gemini-Path liefert Limits, leere Preise, kein Raten.
2. Editor-Pick prefüllt alle 4 Felder; `ok:false` lässt Felder unberührt.
3. Drift-Test: 10×-Abweichung wird als DataQuality geflaggt; <20 % wird nicht geflaggt.
4. `catalog_sync`-Job läuft idempotent (2× hintereinander → keine Duplikate).
5. `npm run check` grün (inkl. aller Count-Gates: `write_paths_test` REGISTERED und `editor_entries_test` ALLOW müssen bei jedem neuen Write-Site bzw. parameterlosen `foo_()`-Menüaufruf hochgezählt werden!). `node schema/build_kit.js` + `node schema/test_schema.js` nach jeder tabs.json-Änderung. `node ~/.vibe/tools/minify_guard.js <repo>` → 0 FAIL.

---

## 5. Danach (nur falls der Nutzer „go" sagt — NICHT eigenmächtig anfangen)

- **Phase 6 (strategisch, optional): volle Plan-Autonomie.** P6-1 Template-freier Exercise-Pool in `planDay` (Anker/`Is_Anchor` + GymEquipment-Pool, entfernt den einzigen Hard-Fail `pickTemplate → null → PLAN_FAILED`); P6-2 HorizonTargets-Read bleibt **(Nutzer-Entscheid 5: als Prior behalten — NICHT droppen!)**; P6-3 PlanSessions als „Übungsvorlagen" dokumentieren. PlanSessions bleibt in jedem Fall tab-lesend (load-bearing für `ApiPlan_readPlanInputs_`, `api_formCatalog`).
- **Phase 7: die 8 unimplementierten OP_TYPES implementieren** (Nutzer-Entscheid 6: alle 8, nicht prunen). Erst P7-0: Inventur der 8 Typen aus `OP_TYPES` (Api.gs/queue-Umfeld), je Typ ein User-Story-One-Liner, **vor dem Bau mit dem Nutzer abnehmen**. Pro Typ: Handler + Write-Path + Idempotenz über das OpsDedup-Muster (atomar unter Lock — P1-1-Muster in Api_llm.gs als Referenz), Tests für Happy-Path/Lock-Busy/Invalid-Payload. Gate: Test iteriert OP_TYPES und assertet 1:1 Handler-Mapping.

## 6. Arbeitsregeln (von den Phasen 0–4 bewährt — einhalten)

1. **Ein Commit pro Item** (mehrere verwandte Items in einem Commit OK, im Commit-Body auflösen). Commits direkt auf `main` — der Nutzer hat diesen Flow explizit so entschieden (keine PRs). Commit-Message-Format unten.
2. **Vor jedem Commit grün:** `npm run check` im `webapp/`-Verzeichnis; nach `tabs.json`-Änderungen zusätzlich `node schema/build_kit.js` und `node schema/test_schema.js`; Minify-Guard bei Inline-JS/Client-Änderungen.
3. **Frisch-Kontext-Review vor dem Push:** ein read-only Review (Sub-Agent oder neuer Kontext) über die Phase-Diffs; Findings in einem Follow-up-Commit fixen, bevor gepusht wird.
4. **Push = Deploy in Produktion.** Vor dem ersten Phase-5-Push klären, dass der Nutzer die Live-Sheet-Aktionen ①–⑥ (Abs. 3) ausgeführt hat — der neue `catalog_sync`-Job und der Prefill laufen sonst gegen ein halb aufgeräumtes Blatt.
5. **Nicht anfassen:** Google-Drive-Sync (`Api_drive_import.gs`, `drive_import_core.js`, `backup_export`-Job, nightly Drive-Trigger) — Nutzer-Entscheid 7. Ebenso: TAB-IDs nie renumberieren (02/09/10 retired forever), `PromptCore`-Prompttexte nicht ändern (LlmUsage-Audit-Trail zeigt auf Prompt_Version), ChatLog-Retention bleibt striktes Opt-in, `usd_eur` nie raten.

Commit-Format:

```
feat(catalog): P5-2 api_modelMeta with LiteLLM→OpenRouter→Gemini cascade

<Kurzkontext, 1–3 Zeilen>

Generated by Mistral Vibe.
Co-Authored-By: Mistral Vibe <vibe@mistral.ai>
```

(Für Gemini: denselben Trailer-Block übernehmen und `Mistral Vibe` durch das eigene Tool ersetzen — der Nutzer verlangt die Maschinen-Autorenschaft-Kennzeichnung.)

## 7. Stolperfallen (aus Phasen 0–4, alle teuer bezahlt)

- **Keine Nicht-ASCII-Zeichen (Umlaute!) via bash-Heredoc/`python - <<EOF` schreiben** — cp1252 verhunzt sie, Pattern-Asserts schlagen fehl. UTF-8-Skriptdatei schreiben, ausführen, löschen — oder den Edit-Tool nutzen. Repo-Dateien haben gemischtes CRLF/LF: Python-Edits müssen `nl = '\r\n' if '\r\n' in s else '\n'` erkennen und mit `newline=''` schreiben.
- `tabs.json`-Roundtrip: `json.dumps(indent=1)` + LF.
- `.gs`-Test-Harnesses, die Module laden, die neue Abhängigkeiten referenzieren, brauchen diese im vm-Sandbox (Muster: `PromptCore: require('../server/prompt_core.js')` in `agents_nl_test`).
- `MenuCore.uiRun` liefert `{ok, result}` — Menu-Wrapper-Tests asserten auf `.result` (String).
- Count-Gates: `write_paths_test` (REGISTERED) und `editor_entries_test` (ALLOW) brechen bei neuen Write-Sites/parameterlosen Globals — Zähler mitbumpen, sonst rot.
- Temp-Dateien (z. B. `COMMIT_MSG.tmp`) NIE committen: `git add -A ':!COMMIT_MSG.tmp'` oder Datei außerhalb des Repos halten.
- Python-Importer-Tests sind in CI teilweise geskippt (76/98) — nicht durch CI-Grün täuschen lassen; Importer-Pipeline lokal mit Fixtures testen, wenn man sie berührt.
- Line-Numbers in Dokumenten altern schnell — in eigenen Handoffs lieber Symbolnamen + Commit-Hash zitieren.

## 8. Done-Kriterien für die Übergabe an Gemini

Gemini gilt als fertig mit Phase 5, wenn: alle Items P5-1..P5-5 + P5-tab committed & gepusht sind (CI grün, deployiert), der Phase-5-Statusblock im Refactoring-Plan (`docs/webapp/reviews/refactoring-plan-2026-12-22.md`) aktualisiert ist, ein Phase-5-Handoff unter `docs/webapp/handoff/` liegt (Done/Decisions/Open/Next/Verified), der Nutzer die Live-Sheet-Nacharbeiten (catalog_sync einmal manuell anstoßen, Drift-Befunde im DataQuality prüfen) bestätigt hat — und Phase 6/7 **nicht** eigenmächtig begonnen wurden.

**Offene Fragen an den Nutzer, die während Phase 5 auftauchen können:** (a) Tab „LLM-Modelle" löschen oder als View behalten? (b) Soll `catalog_sync` beim ersten Lauf die bestehenden ModelRouting-Preise automatisch korrigieren oder nur flaggen? (Empfehlung: nur flaggen, Fix via P5-5 sichtbar machen.) (c) `usd_eur`-Pflege: wer aktualisiert den Kurs? (Empfehlung: catalog_sync liest ihn nur; Kurserhalt ist manuell.)
