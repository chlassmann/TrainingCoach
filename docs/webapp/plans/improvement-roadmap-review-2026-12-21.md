> **HISTORISCH (2026-12-23):** Basis dieses Dokuments ist der Stand vor 2026-12-22. Hinweis: genannte `Api_health.gs` existiert nicht (nur `Api_health_sync.gs`); aktueller Stand: `docs/webapp/reviews/refactoring-plan-2026-12-22.md`.

# Improvement Roadmap — aus dem Review 2026.12.21 (D194–D197) abgeleitet

Datum: 21.12.2026 · Basis: Review-Paket `TrainingCoach-2026.12.21` (Handover-ZIP) + eigens verifizierter Repo-Stand `origin/main` (1f0d386)

---

## 0. Verifikationsergebnis dieser Prüfung (Grundlage der Roadmap)

### Review-Feedback: technisch valide
Alle Kernbefunde wurden im Code gegengeprüft und **bestätigt** (Evidenz im Review-Patch bzw. Archiv-Baum):

| ID | Befund | Status |
|---|---|---|
| H2 | `safety_keywords`-Objekt wurde still zu `[]` geflattet | bestätigt (`review_facts_core.js:131` `keywordList`) |
| H3 | `api_enqueueJob`-Argumentreihenfolge an 3 Client-Stellen vertauscht, `session_assess` nicht allow-listed | bestätigt (`review_core.js:20`, `runner.js:1913`, `screens.js:643/658`) |
| M1 | OpsDedup-Eintrag ohne Script-Lock, Doppelung möglich | bestätigt (`Api_plan.gs:202-217`) |
| H5 | `llmLog`/`llmFallbackLog` mit Spend 0 → Budget-Gate wirkungslos | bestätigt (`Api_llm.gs:173`) |
| D195 | Health-Sync-Konsolidierung über überlappende Exporte (Schritte max/Minute, Ernährung Snapshot, Schlaf Aufwachtag) | bestätigt (`drive_import_core.js`) |
| D197 | Tag-Split statt Auto-Confirm, `access: MYSELF` | bestätigt (`splitWeekOp`, `appsscript.json:15`) |
| M10 | CI-Härtung (Node 22, concurrency, clasp ~3.4.0, `CLASP_SCRIPT_ID`) | bestätigt (`.github/workflows/clasp-push.yml`) |
| L5 | AppLog-IDs per `Utilities.getUuid()` | bestätigt (`Api.gs:169`) |

- Die neuen Tests (`review_phase0_test.js`, `drive_import_consolidate_test.js`) sind **echte Regressionstests** (schlagen auf altem Code fehl); kleine Caveat: 3 Assertions sind Source-Regex-Prüfungen statt Laufzeitverhalten.
- **Alle Befunde betreffen auch den aktuellen `origin/main`** — lokal ist keiner der Fixes enthalten (Spot-Checks a–g: durchweg „not fixed").
- Der Patch `TrainingCoach-2026.12.21.patch` **appliert sauber** auf `origin/main` (1f0d386): `git apply --check -p1` rc=0, 24 Dateien, +780/−131. SHA256-Prüfsummen des Handover-Pakets: alle OK.

### Zusammenfassung (Handoff/Release Notes): substanziell korrekt, mit 3 Zahlenfehlern
- **Testfälle:** Verifikationslog-Fußzeile 1.109 ist korrekt (986 volle PASS-Dateien + 123 Teil-Pässe aus 4 FAIL-Dateien). Die Release Notes sagen „1.106" — **falsch**. Handoff „1,109" stimmt.
- **`review_phase0_test.js`:** Log und Datei sagen **12 Fälle**, Release Notes und Phase0-Doc sagen „9 Fälle" — **veraltet** (vor Nachtrag 1).
- **Phase0-Doc:** „66 of 72" statt final „67 of 73" — älterer Snapshot, substanziell ok.
- Ehrlich deklarierte Lücken (bestätigt): H1 Fixtures fehlen, Sheet-Aktionen offen, Release nicht deployed, `tsc`/`eslint`/CI/Apps-Script-Laufzeit **nie gelaufen**.
- Die 6 roten Testdateien + 9 Python-Fehler scheitern ausschließlich an fehlenden Fixtures (H1), unverändert zum Vor-Release-Stand.

### Repo-Kontext (wichtig für die Reihenfolge)
- Das Repo wurde am **21.12.2026 11:42 Uhr lokal auf `origin/main` (1f0d386) zurückgesetzt** (reflog). Die vorherige lokale Linie liegt sicher auf Branch `vibe/sync-op-results-logging` (u. a. 937d6cf „per-op results", Android-Health-Connect `Api_health.gs`).
- `origin/main` ≈ Archiv-Basis des Reviews; CI-Commits d59369a/3cc4d83/655edd3 (Fixture-Generatoren, CI-safe skips, Check-Gates) **sind** auf `origin/main` enthalten.
- `fixtures/legacy-snapshot` existiert **nur** auf `vibe/sync-op-results-logging`, nicht auf `origin/main` — H1 ist dort lösbar.

---

## Phase 1 — Review-Release 2026.12.21 integrieren und deployen (P0)

1. **H1 zuerst lösen** (Blocker für CI und 6 Testdateien): `fixtures/legacy-snapshot` vom Branch `vibe/sync-op-results-logging` übernehmen **oder** eingefrorene/synthetische Seed-CSVs erzeugen.
   - *Entscheidung nötig (DSGVO Art. 9):* Der Review hat echte Gesundheitsdaten bewusst aus dem Repo herausgehalten (D195). Legacy-Snapshot enthält echte Trainingsdaten. **Empfehlung:** synthetische/frozen Seeds statt echter personenbezogener Daten ins Git.
2. **Patch anwenden** (als sauber verifiziert), dann lokal `cd webapp && npm ci && npm run check` — Pflicht, weil `tsc`/`eslint` im Review nie liefen.
3. **Doku-Zahlen korrigieren** (1.109 Testfälle; 12 Fälle in `review_phase0_test.js`).
4. **Committen** (Commit-Text aus den Release Notes), pushen → **CI muss grün werden** (M10).
5. **Deployen nach Runbook** (`docs/webapp/releases/release-2026.12.21.md`): neue Web-App-Version, `BodyMetrics`-Backup vor `ApiDriveImport_backfill40`, Sheet-Aktionen (ModelRouting-TSV, `llm_debug=FALSE`, `usd_eur=0.92` als Zahl, zweites Google-Konto entfernen), danach die Nutzer-Checks aus `review-phase0-2026-12-21.md`.
6. **Verifikations-Gate institutionalisieren:** kein Deploy ohne `npm run check` + CI grün + Apps-Script-Laufzeit-Stichprobe. Der Review lief in einer Sandbox ohne Git/node_modules — „not run: tsc, eslint, CI" ist ein systemischer Gap, kein Einzelfall.

## Phase 2 — Release 2026.12.x (WP1–WP10, Reihenfolge gemäß Plan)

Reihenfolge wie in `PLAN-release-2026.12.x.md` vorgesehen (Voraussetzung: Phase 1 deployed):

1. **WP9 L1** (`tests/run_all.js`) zuerst — liefert die Summary für alle späteren Schritte; dann L2, L3, M11.
2. **WP6** Legacy-Entfernung (kleinere Oberfläche vor Feature-Arbeit).
3. **WP1 + WP2** (Health-Sync-Validierung in Körper via DataQuality; manueller Sync als Hintergrundjob) — teilen den Adapter.
4. **WP3–WP5, WP7, WP8** (Plan-Review Undo/Override, AG-12-Reparatur, Research-Backoff, Schema-Check M8, Dev-Panel/a11y).
5. **WP9 M12** (Katalogdaten nach Drive-JSON).
6. **WP10 zuletzt** (Client-Module F3 + Minify/Lazy-Loading F2) — größtes Regressionsrisiko, hinter voller Suite und Render-Check.
   - *SR-2-Hinweis:* `build.mjs` joint aktuell nur `rules/*.js` unminifiziert; mit esbuild-Minify (F2) werden `//`-Kommentare in Client-Dateien wieder kritisch → `minify_guard` vor jedem Commit, der Inline-JS/minifizierten Code berührt.
- Abnahmekriterien gemäß Plan; **unabhängiges Review + QA sind Pflicht** (großer Diff, hoher Einfluss auf den Gym-Flow).

## Phase 3 — Strategische Entscheidungen (aus dieser Prüfung abgeleitet, nicht im Plan)

1. **Zugriffsmodell klären (D197 vs. Android-Linie):** `access: MYSELF` (D197) und der Android-Health-Connect-Endpunkt (`Api_health.gs` auf `vibe/sync-op-results-logging`, braucht `ANYONE` + Secret für den Phone-Zugriff auf `/exec`) sind **unvereinbar**. Auf `origin/main` besteht aktuell kein Konflikt (dort gibt es keinen Phone-Endpunkt). Vor einem Merge des Branches entscheiden: getrennte Deployments/Endpunkte, oder eine der beiden Linien aufgeben.
2. **Verwaiste lokale Arbeit nachziehen:** 937d6cf („per-op results visible instead of silent loss") adressiert denselben Befund wie der Review („silent loss" bei Health-Sync-Ops) — prüfen, ob als Cherry-Pick auf `origin/main` nachgezogen wird, statt den Branch verwaist zu lassen.
3. **Testdaten-Strategie dauerhaft festlegen:** Fixtures einchecken vs. Generatoren (Teil-Lösung schon auf `origin/main`: d59369a, 3cc4d83). H1-Endlösung in Phase 1.1 davon ableiten.
4. **Doku-Hygiene:** Zahlen in Release Notes/Handoffs künftig aus dem Verifikationslog generieren statt manuell übertragen (die Fehler 1.106/„9 Fälle" wären so vermeidbar). Handoff-Struktur (Done/Decisions/Open/Next/Verified) beibehalten — sie hat sich bewährt.
5. **Review-Prozess:** Patch-basierte Übergabe aus einer Sandbox hat funktioniert (Round-trip verifiziert, applies clean auf `origin/main`). Aber: Review-Releases künftig nur mit lokaler Check-Gate-Freigabe (Phase 1.6) deployen.

---

## Prioritäten-Übersicht

| Prio | Maßnahme | Phase | Blocker |
|---|---|---|---|
| P0 | H1 Fixtures lösen (Entscheidung: synthetisch vs. Legacy-Snapshot) | 1.1 | CI + 6 Testdateien rot |
| P0 | Patch anwenden, `npm run check`, Doku-Zahlen korrigieren, committen, CI grün | 1.2–1.4 | — |
| P0 | Deploy 2026.12.21 nach Runbook inkl. Backup + Sheet-Aktionen + Nutzer-Checks | 1.5 | Phase 1.4 |
| P1 | WP9 L1 → WP6 → WP1/WP2 → WP3–WP5/WP7/WP8 → M12 → WP10 | 2 | Phase 1 deployed |
| P1 | Verifikations-Gate (Check + CI + Laufzeit) verbindlich machen | 1.6 | — |
| P2 | Zugriffsmodell MYSELF vs. Android-Endpunkt entscheiden | 3.1 | vor Merge von `vibe/sync-op-results-logging` |
| P2 | 937d6cf (per-op results) als Cherry-Pick prüfen | 3.2 | — |
| P2 | Testdaten-Strategie + Doku-Generierung + Review-Gate prozessual verankern | 3.3–3.5 | — |

## Verifiziert in dieser Prüfung

- SHA256 aller Handover-Artefakte: OK.
- `git apply --check -p1` des Review-Patches auf `origin/main` (1f0d386): rc=0, 24 Dateien, +780/−131.
- Alle 8 Review-Kernbefunde im Archiv-Code mit file:line-Evidenz bestätigt; lokale Spot-Checks: kein Fix auf `origin/main` enthalten.
- Testfall-Arithmetik des Verifikationslogs nachgerechnet (986 + 123 = 1.109).
- Repo-Reset (21.12. 11:42 lokal) per reflog nachvollzogen; verworfene Commits auf `vibe/sync-op-results-logging` erreichbar.

## Nicht verifiziert

- `tsc`, `eslint`, Apps-Script-Laufzeit, CI-Lauf, Live-Sheet (auch im Review nicht gelaufen — deshalb Phase 1.2/1.6).
- Inhaltliche Prüfung der Sheet-Aktionen (ModelRouting-TSV Preise) gegen die Live-Tabellen.
