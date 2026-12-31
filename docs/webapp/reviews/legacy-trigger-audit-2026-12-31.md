# Audit 31.12.2026: Legacy-Code (Sheet/Apps Script/Android) und Trigger-Erreichbarkeit

Stand: Branch `feat/db-persistence-resume` (ea4ced2). Nur gelesen, nichts geändert. Laufzeit heute: `server.mjs` (Express) führt den `.gs`-Code im Node-Emulator (`gas_runtime.mjs`) gegen Firestore aus. `ScriptApp`-Trigger sind dort No-ops (`gas_runtime.mjs:600-607`), RPC lässt nur `api_*` zu (`server.mjs:952`).

## 0. Kritisch: externe HTTP-Aufrufe in Jobs laufen unter Node ins Leere

**Behoben (31.12., nicht committet):** `UrlFetchApp` nutzt jetzt `http_bridge.mjs` (dauerhafter Worker-Thread, `Atomics.wait` + `receiveMessageOnPort`); Prefetch hat weiter Vorrang. Regressionstest `tests/http_bridge_test.mjs` (9 Fälle, vorher 8 rot). Probe gegen echtes Gemini mit Dummy-Key: HTTP 400 "API key not valid" → `REJECTED` statt 503. Offen: Event-Loop blockiert während eines Aufrufs (alle Nutzer); Health-Sync-Knopf ohne Drive-Mount (unten) unverändert.

`gas_runtime.mjs:643-659`: der emulierte `UrlFetchApp.fetch` liefert nur vorab geladene Antworten; alles andere gibt **503 "Externer Abruf nicht vorbereitet"**. Vorab geladen wird nur für `api_listModels`, `api_modelMeta`, `api_saveRouting` und die Route `/api/db/catalog-sync` (`server.mjs:973-1005, 873`). Damit scheitern unter Node alle Pfade über `ApiLlm_fetch_` (`Api_llm.gs:156`: daily_plan-LLM, session_assess, post_review, learning_review, plan_review, horizon_update, Ladecheck-Begründung), `Api_research.gs:64/75` (research_run) und ein `catalog_sync`-Job im Drain. **Im Lauf verifiziert (31.12., Probe gegen den echten Emulator mit Seed-Tabs, Gemini-Key gesetzt, synthetische ModelRouting-Zeile):** `ApiLlm_fetch_` → 503 "Externer Abruf nicht vorbereitet"; `ApiLlm_run_` (voller LlmCore-Pfad) → `ok:false, code:ERROR`, 3 Versuche in 1 ms, 3 LlmUsage-Fehlerzeilen, **0 ausgehende Netzaufrufe**. Der Emulator wertet außerdem nur die URL aus; Methode, Header und Payload werden ignoriert. Eine HTTP-Brücke gab es in der Historie von `gas_runtime.mjs` nie (seit c3e8979). Nebenbefund: ein Drain verbraucht alle 3 Job-Versuche sofort hintereinander (Probe-Jobs: `attempts=3` nach einem `ApiJobs_drain_(5)`). Das ist kein Trigger-Problem: auch ein manuell gestarteter Job hätte kein Netz.

**Behoben (31.12., nicht committet):** Der Knopf importiert unter Node jetzt über `/api/db/drive-import` (neu: `days`-Liste) mit dem Drive-Token des Browsers (`window.TcHealthSyncViaDrive`); ein Lauf ohne Drive-Mount endet als `DRIVE_NOT_MOUNTED` (permanent, kein Retry). Test `tests/health_sync_drive_test.mjs`, Client-Tests in `webapp/tests/health_sync_client_test.js`. Nicht im echten Browser mit Google-Login durchgeklickt.

Vorher: der Health-Sync-Knopf im Körper-Tab (`client/health_sync.js:250,320`) reiht einen `health_sync`-Job über `/api/rpc` ein; dort ist kein Drive gemountet (nur die Route `/api/db/drive-import` mountet den Ordnerbaum), das emulierte `DriveApp.getFolderById` liefert dann den leeren Root-Ordner → Import vermutlich ohne Wirkung. Nicht verifiziert.

## 1. Trigger: alt (Apps Script) vs. heute (Node)

| Handler | Früher | Heute | Bewertung |
|---|---|---|---|
| `jobsTick_` | alle 5 min | Drain (max. 5) nach `api_enqueueJob`/`api_uploadScreenshot`, beim App-Start falls Jobs offen, Menü "Offene Jobs jetzt ausführen" | **Lücke:** Jobs, die andere Aufrufe einreihen (`api_decideProposal` → `learning_review`, `Api_proposals.gs:239`), oder ein Rest über 25 (Drain 5 × Tick 5) laufen erst beim nächsten Start/Klick |
| `weekPlanTick_` | Fr. wöchentlich | `/api/db/startup-hooks` mit `'catchup'` | **Behoben 31.12. (nicht committet):** fehlt der Job dieser Woche, wird er beim nächsten Start einmal nachgeholt; vorhanden (auch failed) → nichts. Vorher: **Lücke:** wird die App am Wochenstart-Tag nicht geöffnet, entsteht kein Wochenplan-Job. Op-ID `weekplan_<weekStart>` ist idempotent; Nachholen (z. B. "Job dieser Woche fehlt → anlegen") wäre möglich, aber `ApiWeekPlan_ensure_` über 14 Tage + `processNext` liefe dann bei jedem Start mit, falls nicht vorher geprüft |
| `logRetentionTick` | täglich | bei jedem App-Start | ok |
| `screensRetentionTick` | täglich | nur Menü "Screenshots aufräumen (Drive)" | ok (braucht Drive-Token) |
| `ApiDriveImport_run_` (Health Sync) | täglich 05:45 | nur Menü "Health-Sync-CSVs aus Drive importieren" | **Lücke:** BodyMetrics (Schlaf/Schritte, Gate-Prefill) nicht mehr automatisch |
| `catalogSyncTick` | monatlich | nur Menü "Modellkatalog aktualisieren" | Preisdrift-Check nicht mehr automatisch |
| Monats-Recherche (`research_enabled`/`research_day`) | laut D155-Kommentar "the tick also runs it monthly" | nirgends geplant, nur manueller Button (`screens.js:1413`) | **Toter Setting**: in Einstellungen editierbar, wirkt nicht |
| `onOpen` (Sheet-Menü) | Sheet öffnen | keine Entsprechung | siehe 2.2 |

## 2. Legacy Sheet / Apps Script

1. **CI deployt weiter nach Apps Script**: `.github/workflows/clasp-push.yml` (push auf `main`, `webapp/**`). Entscheidung nötig: Apps-Script-Ziel noch gewollt?
2. **Admin-Menü** `Admin_menu.gs` + `menu_core.js` (onOpen, installMenuTrigger, 12 `menu*`): im Web nicht erreichbar.
   - Ohne Web-Ersatz, aber weiter nützlich: Schema-Check, Config-Defaults ergänzen, Config-Zeilen aufräumen, Prompts aus Code befüllen, Wartung (Jobs/Config/DataQuality), Bootstrap-Cache leeren.
   - Reine Sheet-Legacy: Wochenstatus-Tab (`menuDashboard`), Zielwert setzen, Markierte Zeile prüfen, BodyMetrics-Migration (einmalig), Entfernte Tabs löschen.
3. **Editor-Einträge** (nicht erreichbar): `*InstallTrigger`/`*RemoveTrigger` (5×, No-op), `installMenuTrigger`, `planLog`, `screensLog`, `llmLog`, `llmBudgetLog`, `llmFallbackLog`, `llmGeminiProbe`, `jobsStatusLog`, `jobsDailyPlanLog`, `weekPlanRunNow`, `logRetentionDryRunLog`, `screensRetention*Log`, `shotSetupLog`, `crosscheckVolume` (liest `TEST_SS_ID`), `catalogReviewLoad`, `repairReadinessDryRun/Apply`.
4. `Api.gs:21` `doGet` (HtmlService) – ersetzt durch `server.mjs renderIndex`; `Api.gs:307-316` Fallback auf Legacy-Properties `TEST_SS_ID`/`SHEET_ID`.
5. `sheets_sync.mjs`: 5 tote Exporte (~570 Zeilen, Z. 166-810): `copySpreadsheet`, `flushMutations` (Rückschreiben ins Sheet), `diffSpreadsheets`, `applySourceDiff`, `applySchemaUpdates`.
6. `webapp/schema/` Sheet-Kit (`kit/Code.gs`, `build_kit.js`, `kit_runner.js`, `createSchema.js`, `migrateLive.js`): legt Tabs im Sheet an; Tests hängen daran.
7. **`public/assets/aistudio/Trainingscoach_DB__MIG-05_Test__8a0c875c`**: nicht referenzierter Config-CSV-Export, wird von `express.static` **ohne Anmeldung** ausgeliefert. 36 Zeilen geprüft: keine Schlüssel/Token/Mailadressen, nur Config-Werte → entfernen, geringes Risiko.
8. Kleinkram: `api_linkDevice` ohne Client-Aufrufer (Batch-Variante ersetzt), UI-Text "Sheet-Protokoll" (`client/debug.js:26`), JobsCore-Typen ohne Handler/Enqueue (`exercise_mapping`, `log_parse`, `nightly_explain`, `backup_export`, `eval_run`; `weekly_review` hat Handler, wird nie eingereiht) – eher "geplant" als Legacy.

### Umsetzung (Stand 31.12.2026)

- Punkte 1, 7, 8: entfernt in `fcf885c` (CI-Deploy, CSV, `api_linkDevice`, "Sheet-Protokoll", 5 Job-Typen).
- Punkte 2, 3, 4: entfernt in `80a9d07` (Menü, Editor-Einträge, `doGet`, Legacy-Properties). Dabei gefunden: `build.mjs` ließ Dateien gelöschter Quellen in `dist/` liegen, die Node-Laufzeit lud sie weiter; der Build räumt `dist/` jetzt auf.
- Punkt 6: Sheet-Kit entfernt (Schritt c). `schema/tabs.json`, `export_for_gemini.js` und die Doku-Abgleiche in `test_schema.js` bleiben.
- Punkt 5: tote Exporte und ihre Hilfsfunktionen aus `sheets_sync.mjs` entfernt (1090 → 427 Zeilen); der einmalige Sheet-Import (`hydrateSpreadsheet`) bleibt.
- clasp/Apps Script: `webapp/appsscript.json`, lokale `webapp/.clasp.json` und ihre `.gitignore`-Einträge entfernt; `deploy.md` beschreibt jetzt Node/Firestore/AI Studio, `00-outline.md` und `01-architecture.md` tragen einen Stand-Hinweis. Historische Doku (Entscheidungen, Handoffs, Releases) bleibt unverändert.

## 3. Android

Sauber: `android/` entfernt, `api_healthSyncDays` entfernt, Guard-Test `drive_import_test.js:176-189`. "Health Connect" kommt nur noch als CSV-Datenquelle vor (kein Legacy).

## Nicht geprüft

App nicht gestartet; Aussagen aus Code-Lesen. Untracked `.claude/worktrees/festive-turing-4aaba7` (Param-Editoren) nicht berücksichtigt.
