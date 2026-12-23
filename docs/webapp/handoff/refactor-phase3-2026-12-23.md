# Refactoring Phase 3 — Config-Konsolidierung (P3-1, P3-2, P3-3)

Stand: 2026-12-23 · Commits auf local main (nicht gepusht): `58083bc` (P3-1), `3c3aceb` (P3-2/P3-3).
Plan: docs/webapp/reviews/refactoring-plan-2026-12-22.md, Phase 3.

## Done

**P3-1 — genau ein Config-Parser (Gate erfüllt, grep-verifiziert durch `tests/config_accessor_test.js`)**
- Neu: `Api_config.gs` — `ApiConfig_read_` (Tail 400, getrimmt, letzte Zeile gewinnt, KEIN Case-Folding) + typisierte Getter `str_/requiredStr_/requiredNum_/num_/bool_/json_` (CONFIG_MISSING / CONFIG_INVALID).
- Migriert: `Api_configRequired_` (Api.gs), `ApiJobs_configValue_/Values_` (Api_jobs.gs), `ApiLlm_debugEnabled_/config_` (Api_llm.gs), `ApiLearning_mode_`, `ApiResearch_config_`, `Menu_config_` (Admin_menu.gs). `api_getSettings` bleibt dokumentierte Spalten-Projektion (Key/Value/Type/Rev/Description), kein Parser.
- Drift entfernt: `toUpperCase()` auf jedem Config-Wert (safety_keywords ist jetzt byte-stabil durch Read/Write-Roundtrip — Acceptance-Gate des Plans erfüllt), 200-vs-400-Tail-Fenster, drei Number-Parser-Varianten (`Api_configNum_` ist kanonisch).
- Consumer-Fixes, die am Uppercase hingenen: `reviewEnabled` über `Api_isTrue_`, `post_review_notify` über `toLowerCase()`.
- Statisches Gate: kein server/*.gs außerhalb der Allowlist (Api_config, Api_settings, Admin_menu) darf `'Config'` referenzieren.

**P3-2 — Defaults leben nur im Config-Tab; Lieferweg = Seed, nicht Laufzeit-Fallback**
- Neue Keys (alle von `ApiSet_seedDefaults_` / Menü „Config-Defaults ergänzen“ seedbar): `ops_retention_days` (60), `screens_retention_days` (14), `time_cap_default_min` (60), `loadcheck_budget_ms` (6000), `llm_sync_budget_ms` (8000), `llm_job_budget_ms` (200000), `llm_max_tries` (3), `gemini_base_url`, `followup_poll_ms/max_polls` (3000/60), `screenshot_poll_ms/max_polls` (2000/100), `llm_timeout_default_s` (50).
- **Live-Sheet-Realität (xlsx-Snapshot geprüft):** `nl_budget_ms` und `applog_retention_days` existieren → die sind jetzt STRICT (CONFIG_MISSING, Doktrin). Alle NEUEN Keys fehlen im Live-Sheet → sie sind **WARN-defaulted** (`ApiConfig_defaultedNum_`, das in Phase 1 akzeptierte P1-2-Muster): fehlender Key = WARN-Log + träge Konstante, niemals ein Ausfall beim Auto-Deploy. Nach einmaligem Menü-Lauf ist die Config-Zeile autoritativ und das WARN verschwindet.
- `LlmCore.call` nimmt `cfg.syncTotalMs/jobTotalMs/maxTries`; `LlmCore.DEFAULTS` exportiert die trüren Konstanten als Adapter-Fallback. `|| 60` Time-Cap in Api_jobs → `time_cap_default_min`. Gemini-Base-URL: Property > Config > Literal-mit-WARN (nie still).
- Client: `bootstrap.timings` trägt die 4 Poll-Keys; `fuRun`-Aufrufstelle (runner.js) und Shot-Controller (shot.js) nutzen sie; Modul-Konstanten bleiben Offline-Fallback. Queue-Backoff/Batch-Fenster bleiben bewusst Code-Konstanten: Die Queue entsteht vor dem ersten Bootstrap und muss offline funktionieren — Config kann sie nicht erreichen (Entscheidung, dokumentiert).
- `ApiSet_seedDefaults_`: idempotent, überschreibt niemals existierende Werte, Rev 0, deutsche Description, `Api_bumpVersion_` danach.

**P3-3 — korrupte Config-Zeile (Live-Sheet: leerer Key + Multi-Line-JSON)**
- Menü „Config: Zeilen ohne Key aufräumen“ (`menuCleanConfigRows`): löscht NUR Zeilen mit leerem Key (bottom-up, Version-Bump), meldet die Zeilennummern. Der Schema-Check flaggt die Zeile ohnehin als `schema_empty_required` (Key ist req:true) — „loudly“ war schon gegeben, der Löschweg fehlte.

## Decisions
1. **Strict nur für Keys, die im Live-Sheet existieren; neue Keys WARN-defaulted.** Der Plan sagte „missing key = CONFIG_MISSING“ — wörtlich umgesetzt hätte der nächste CI-Push (Auto-Deploy) LLM-Calls, Bootstrap (`nl_budget_ms`-Weg via ApiNl) und Retention gebrochen, bis jemand das Menü läuft. Der Kompromiss folgt dem in Phase 1 etablierten P1-2-Präcedent und ist im Code dokumentiert. **Nutzeraktion nach Deploy: einmal „Config-Defaults ergänzen“ laufen lassen** — danach sind alle Defaults autoritativ im Config-Tab.
2. `api_getSettings` bleibt zweite Config-Referenz (Projektion mit Type/Rev/Description-Spalten) — im statischen Gate als Allowlist dokumentiert, kein Parser-Drift.
3. `Api_configNum_` (Komma→Punkt) bleibt der einzige Number-Normalisierer; `parseInt`-Drift in `ApiNl_budgetMs_`/`ApiRetention_appLogDays_` entfernt.

## Open (Nutzer / nächste Schritte)
- **Nach dem Push + Deploy: im Sheet einmal „Training Coach → Config-Defaults ergänzen“ und danach „Config: Zeilen ohne Key aufräumen“ laufen lassen** (letzteres löscht die bekannte korrupte Zeile; sicherheitshalber davor die Config-Zeilen überfliegen). Erwartete WARN-Logs in AppLog (Typ `config_defaults`) verstummen danach.
- Phase 4 (Schema/Workbook-Cleanup) ist der nächste „go“-Kandidat: Tabs PlanHorizon/WeekOverride/Profile/Anchors/SafetyEvents entfernen, Prompts seeden, ModelRouting AG-06-embed + Fallbacks AG-01/02/04/05 ergänzen (Live-Sheet-Arbeiten des Nutzers + tabs.json-Abgleich).
- DataQuality-Backlog (~500 Zeilen) weiter triagieren (Schema-Check läuft jetzt mit, alte Zeilen bleiben).

## Verified
- `npm run check` grün: typecheck, eslint, **87/87 Test-Dateien** (inkl. neuer `config_accessor_test.js`), Build, dist synchron, `check:py` OK (skipped=76, bekannt).
- Neue Tests: Parser-Gate + Roundtrip/Strict/Bool/JSON/Korrupt-Zeile; Seed-Idempotenz + Überschreib-Schutz; Strict-`nl_budget_ms` = CONFIG_MISSING (kein stiller 6-s-Default); `maxTries`-Cap mit Fallback-Route-Beweis; Cleanup bottom-up mit Überlebenden; `defaultedNum`-WARN-Semantik; Register (write_paths 3→4, editor_entries +2) gepflegt.
- Minify-Guard: 0 FAIL (1669 WARN, bekannt).
- Live-Sheet-Check der Config-Keys gegen den xlsx-Snapshot (openpyxl) — Basis für Entscheidung 1.

## Review
Fresh-Context-Review-Child (p3-review): 7 Befunde, alle behoben im Follow-up-Commit:
1. **MED** Poll-Intervalle ungeklämmert (0/negativ = Poll-Burst) → serverseitige Clamps in `bootstrap.timings` (≥500 ms / ≥1 Poll, WARN beim Klammern) + Client-Guards in `fuRun`/Shot-Controller (nicht-positiv = Modul-Default).
2. **MED** Seed/Cleanup ohne Script-Lock → `ApiSet_seedDefaults_` und `menuCleanConfigRows_` laufen jetzt in `ApiJobs_withLock_`, Busy wird gemeldet.
3. **LOW** Seed-Existenzcheck im 400er-Parser-Fenster → Voll-Read des Config-Tabs vor dem Append (out-of-window Key würde sonst als fehlend gelten und als „later row wins“ den Nutzerwert überdecken).
4. **LOW** `llm_sync/job_budget_ms`, `llm_max_tries`, `loadcheck_budget_ms` ohne Bereichsprüfung → `ApiLlm_clampedNum_` (clamp + WARN, wie `nl_budget_ms`).
5. **LOW** Toter `API_NL_MAX_TOTAL_MS_DEFAULT`-Fallback in `ApiNl_gateway_` → entfernt (`ApiNl_budgetMs_` liefert immer eine geklemmte Zahl).
6. **LOW** Retention-Docblocks behaupteten STRICT für `ops/screens_retention_days` → an die WARN-default-Realität angepasst.
7. **LOW** Statisches Gate via `getSheets()` umgehbar → Gate flaggt jetzt auch `getSheets()` außerhalb (Api_schema_check, Admin_menu).
Vom Review geprüft und für intakt befunden: alle STRICT-Pfade (`nl_budget_ms`, `applog_retention_days`) sind durch guardCall bzw. Trigger-try/catch abgefangen; `Api_bumpVersion_` verkraftet beide Aufrufformen; `ApiLlm_geminiBase_` löst an allen drei Aufrufstellen; alle Ex- Uppercase-Consumer re-casen selbst; `MenuCore.parseNum` verträgt getrimmte Strings.
