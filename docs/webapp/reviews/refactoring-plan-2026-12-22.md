# Refactoring Plan — Training Coach WebApp

Date: 2026-12-22 · Basis: full review (`full-review-2026-12-22.md` incl. Supplement S1–S5) · All findings verified in source or live workbook.

**Rules for every phase**
- Failing test first (project rule from `handoff.md`); `npm run check` green before commit.
- `node ~/.vibe/tools/minify_guard.js .` before any commit touching JS/HTML.
- Commits in Vibe co-author format; push/deploy (clasp) only after explicit user approval.
- Do **not** touch: dist/build sync mechanism, offline queue, module system, `_core` purity pattern (§9 of review: healthy).

Sizing: **S** = one focused change + test · **M** = several files/tests · **L** = structural, needs its own branch/session.

---

## Phase 0 — Traps & hygiene (before anything else, no behavior change)

| ID | Item | Fix | Files | Size |
|----|------|-----|-------|------|
| P0-1 | Literal script-id fallback in the clasp-push workflow (push step) pushes forks to your deployment | Remove fallback; require `CLASP_SCRIPT_ID` from secrets/vars only; fail loudly if absent | `.github/workflows/clasp-push.yml` | S |
| P0-2 | CI never ran the importers (fixture-skip). SHIPPED 2026-12-22 in reduced scope: skip-visibility step in CI that FAILS when the suite does not run (76 of 98 still skip without the private fixtures). FULL coverage open: needs an anonymized/synthetic legacy snapshot — user decision | Shipped: skip-visibility step in clasp-push.yml. Open: synthetic legacy fixture + unconditional importer run | partial |
| P0-3 | No root `.gitignore`; `android/` build artifacts + `training-coach.bundle` only locally excluded | Root `.gitignore` (`android/build/`, `.gradle/`, `.idea/`, `*.bundle`, `.sunfire/`, `dist/`); keep sources in git, drop artifacts from working tree | `.gitignore` | S |
| P0-4 | Stale docs: `handoff.md` documents nonexistent files; `sheet-overview.md` says 35 tabs, removed fallbacks | Rewrite handoff hand-over style (Done/Decisions/Open/Next); regenerate sheet-overview from `tabs.json` | `handoff.md`, `docs/webapp/sheet-overview.md` | S |

Acceptance: CI fails loudly without script id; `npm run check` + `pytest`-equivalent green in CI; `git status` clean of artifacts.

---

## Phase 1 — Correctness & money (failing test first, each item independently shippable)

| ID | Bug | Fix | Files | Size |
|----|-----|-----|-------|------|
| P1-1 | `api_loadCheckWhy` dedup check+append not atomic → double LLM billing (proven: `OP_pc-20261219-…` twice in OpsDedup) | Wrap check+append in one `LockService` critical section; reuse `ApiPlan_dedupRemember_` pattern (Api_plan.gs:200-216); idempotency per Op_ID | Api_llm.gs `api_loadCheckWhy` (check-then-append block, ~291-313), tests | S |
| P1-2 | Blank `Timeout_s` → `Number('')=0` → 1 s silent timeout | `timeoutS = clamp(Number(route.Timeout_s) || DEFAULT_TIMEOUT_S, 1, left)` with `DEFAULT_TIMEOUT_S` from Config (see P3), ~50 s; log when defaulting | llm_core.js:243, tests | S |
| P1-3 | LlmUsage writes lost on lock-busy (5× on 2026-12-22; D192 fix doesn't cover it) | Retry-with-backoff on lock-busy for LlmUsage append; on final failure write to AppLog + DataQuality instead of dropping | Api.gs:193-206 area, tests | S |
| P1-4 | Un guarded `JSON.parse` of templated `deep` at bootstrap → white screen | try/catch → `deep = {}` + AppLog + safe fallback screen; add client test with malformed `deep` | Index.html deep-parse block (~305), client tests | S |
| P1-5 | CORRECTED (follow-up review 2026-12-23): no positional shift possible — both sides use `tableObjects`, blank rows dropped identically. Real defect: `isoDateCell` throws on unparseable dates inside `buildVolumeInput` (called unguarded in ApiPlan_buildInput_) and in the templates map, aborting the whole plan read on one bad date | Wrap those calls per row: skip the row with a DataQuality entry instead of aborting; NO re-indexing needed | Api_plan (ApiPlan_buildInput_), volumeAdapter callers, tests | S |
| P1-6 | `clhash.v1: string limit` → nightly learning review fails (4× live) | Chunk/normalize long strings before hash, or version hash `v2` with length guard; migrate gracefully (old hashes stay valid for dedup) | learning_hash_core.js, tests | S |
| P1-7 | PlanSessions rows written with empty required `Plan_Kind`/`Status`/`Horizon_ID` (schema_empty_required noise) | Fill required fields in `applyDailyPlan` (`Plan_Kind='daily'`, `Status='accepted'`, sensible Horizon value) or relax schema with decision note | proposal_core.js, schema, tests | S |

**Phase gate:** `npm run check` green; dedup race covered by a parallel-invocation test; no double-billing reproducible in test harness.

---

## Phase 2 — Latency (server first, then client)

| ID | Item | Fix | Size |
|----|------|----|------|
| P2-1 | `Api_learning.gs`: 19 full-tab reads (incl. 1921-row Sets) inside script lock on every bootstrap/plan call — dominant cost | Bound every read (date-window via Week_Start index, row cap); read outside lock; CacheService for stable context (Config/Principles/RuleParams, TTL 5-10 min, invalidate on write); target: ≤ 5 bounded reads inside lock | L |
| P2-2 | `Api_llm_routing.gs:140-156` lock held across two live HTTP fetches | Fetch models before acquiring lock; lock only for the sheet rewrite | S |
| P2-3 | `Api.gs:345-362` full key-column read + per-field setValue per update | Batch: single read of used range, compute diff, one `setValues` on changed rows | S |
| P2-4 | 7+ remaining full-tab reads vs own "never full-sheet" doctrine | Sweep with the bounded-read helper from P2-1; add a lint-ish test asserting read helpers use bounds | M |
| P2-5 | Client: full-screen innerHTML rebuild + full CSS re-inline per tap | Hoist CSS out of re-render; render only the active screen container; keep CSS static in the page | M |
| P2-6 | Client: whole-session `JSON.stringify` per keystroke | Debounce persistence (e.g. 800 ms) + dirty flag; persist on visibilitychange/unload | S |
| P2-7 | Three unbounded polling loops (jobs/proposals/log) | Cap loops + exponential backoff + stop on hidden tab | S |
| P2-8 | Screenshot chunks uploaded strictly sequentially | Upload chunks with small concurrency (2-3), preserve order server-side via op id | S |

**Acceptance:** bootstrap/plan measured before/after (AppLog latency fields); client render path re-renders one container; no polling loop without cap/backoff. Use the D155/per-op logging added in 937d6cf as the measurement source.

---

## Phase 3 — Config consolidation (sprawl + 7 drifting parsers)

| ID | Item | Fix |
|----|------|-----|
| P3-1 | 7 drifting Config-parsing implementations (one uppercases safety_keywords JSON) | One `Config.gs` accessor module: typed getters (`cfgNum`, `cfgBool`, `cfgJson`), single parse path, no silent case-folding; all other call sites migrated |
| P3-2 | ~15 hardcoded defaults violating "defaults live only in Config" (retention days, LLM base URL, `\|\|60` caps, client timings) | Move to Config defaults table; code falls back to Config-only (missing key = `CONFIG_MISSING`, matching existing doctrine); document each key in the Config Description column |
| P3-3 | Corrupt Config row (multi-line JSON, empty Key) in live sheet | Data-cleanup script (editor-only) to delete/repair the row; schema check should flag empty-Key rows loudly |
| P4-4 | `llm_budget_eur`, `usd_eur` etc. already Config keys — keep; wire P1-2 default timeout as `llm_default_timeout_s` |

Size: M. **Gate:** exactly one Config parse implementation remains (grep-verifiable), `safety_keywords` byte-stable through read/write round-trip test.

---

## Phase 4 — Schema & workbook cleanup (live sheet)

| ID | Item | Action |
|----|------|--------|
| P4-1 | `PlanHorizon` dead at runtime | Remove from `tabs.json`, migration order, Start-tab link; drop tab after backup export |
| P4-2 | `WeekOverride` ignored by volumeWeek | Remove from schema + sheet, **or** implement — decision needed from user (default: remove) |
| P4-3 | `Prompts` tab empty while LlmUsage cites prompt versions | Decision: seed prompts from inline constants into the tab (makes usage rows auditable) **or** drop the tab and mark Prompt_Version as inline-const reference. Default: seed (cheap, restores audit trail) |
| P4-4 | ModelRouting gaps: missing `AG-06-embed`, no fallback rows for AG-01/02/04/05 | Add rows (via routing editor), with prices from ModelCatalog (Phase 5) |
| P4-5 | `Profile`, `Anchors` tabs deferred/unused | Keep if features still planned; else remove from sheet + docs. Decision needed |
| P4-6 | SafetyEvents/Gate_State: read by learning gate, no writer exists | Decision: implement client→server op for safety events, or remove the gate read. Half-built feature, don't leave as is |
| P4-7 | BodyMetrics drift (Source/Source_File_ID in docs/retention/client, gone from schema) | Update docs + retention confirmation path + client validation to schema truth |
| P4-8 | ExerciseAlias.Source enum drift (`catalog_review`) | Add `catalog_review` to enum in tabs.json (it's a legitimate new source) |
| P4-9 | Sets.Import_Flag repurposed | Document new semantics in tabs.json description (or rename column in a future migration) |
| P4-10 | 5 half-written Job rows + 500-row DataQuality backlog | One-time cleanup script (Jobs → failed/failed_final), triage DataQuality by type; add DQ triage to Admin menu |
| P4-11 | Expired PlanHorizon row removed with P4-1; `HorizonTargets` empty is fine (corridor fallback works) — keep if Phase 6 planned, else drop with P6 |
| P4-12 | ChatLog is write-only: decide retention (currently unbounded; add to the retention job) | decision + retention rule |

**Gate:** schema check (`Api_schema_check`) runs clean on a copy of the live sheet; tabs.json == live tabs (± intentional UI tabs Start/Wochenstatus, which should then be documented in tabs.json as `kind: ui`).

**Status 2026-12-23 (P4 umgesetzt, Commits 53aa3f0..3d49fe4):**
- **P4-1/P4-2/P4-5 ✓** — Profile/WeekOverride/PlanHorizon aus `tabs.json` entfernt (IDs TAB-02/09/10 bleiben dauerhaft reserviert, die Nummerierung ist bewusst nicht mehr lückenlos); Start/Wochenstatus/LLM-Modelle als kind U/V dokumentiert (TAB-37/38/39, kein orphan-Befund mehr); Menü „Entfernte Tabs löschen (P4 — zuerst Backup!)" tilgt die drei Tabs + die Waise Anchors aus dem Live-Sheet (ausstehende Nutzer-Aktion).
- **P4-3 ✓** — PromptCore (`server/prompt_core.js`) ist das eine Register aller 9 Prompt-Varianten mit byte-identischen Texten (die Module exportieren ihre gehoisteten Konstanten); Menü „Prompts: aus Code befüllen" seedet/updatet den Prompts-Tab.
- **P4-4 → Phase 5 verschoben** — die fehlenden ModelRouting-Zeilen (AG-06-embed, Fallbacks AG-01/02/04/05) brauchen Live-Preise aus dem ModelCatalog; Zeilen mit geratenen Preisen wären genau die „manually typed price silently wrong"-Falle. Mit P5-2 (api_modelMeta) und P5-5 zusammen bauen.
- **P4-6 ✓** — der Learning-Gate liest nur noch Cycle.Gate_State; SafetyEvents ist manuelles Log (Kontext-Konsumer bleibt).
- **P4-7/8/9 ✓** — BodyMetrics-Drift in 02-data-model korrigiert (Doku folgt der reduzierten Schema-Wahrheit); ExerciseAlias.Source +catalog_review, EquipmentCatalog.Unilateral +true/false (Schema folgt den echten Seed-Daten, kein Code liest die Spalte); Sets.Import_Flag-Doppelsemantik dokumentiert.
- **P4-10 ✓** — Menü „Wartung (P4)": Jobs-Leichen (Status+Type leer) löschen, Config Updated_At/Rev nachziehen, historische ChangeLog-Backlog erledigen + Rest-Gruppen reporten; ZUSÄTZLICH heilt der Schema-Check seinen eigenen Backlog: nicht mehr reproduzierende schema_*-Befunde werden bei einem UNCAPPED Lauf automatisch auf resolved gesetzt (löst die 59 veralteten Movement_Pattern- und 10 catalog_review-Zeilen beim nächsten Check).
- **P4-11 ✓** — die abgelaufene PlanHorizon-Zeile fällt mit dem Tab; HorizonTargets bleibt als leerer Prior (Nutzer-Entscheid 5).
- **P4-12 ✓** — ChatLog in der Zeilen-Retention, Config-Schlüssel `chatlog_retention_days` (Seed-Default 90), striktes Opt-in: ohne geseedeten Schlüssel wird keine ChatLog-Zeile gelöscht.
- **Offene Nutzer-Aktionen am Live-Sheet** (nach Deploy): ① Menü „Config-Defaults ergänzen", ② „Config: Zeilen ohne Key aufräumen", ③ „Entfernte Tabs löschen (zuerst Backup!)", ④ „Prompts: aus Code befüllen", ⑤ „Wartung", ⑥ „Schema-Check" (löst die veralteten Befunde). Danach sollte der Check auf dem Live-Sheet bis auf die echten Datenlücken (Sets/ExerciseAlias/RuleParams/PlanSessions-Einzelzeilen, siehe Wartungs-Report) sauber sein.

---

## Phase 5 — LLM model catalog + routing prefill (new capability, design §5b of supplement)

1. **P5-1 (S)** Extend `LlmCore.parseModelList` to retain metadata (pricing, context, max completion) — currently discarded. Unit test with LiteLLM `/model/info` + OpenRouter `/v1/models` fixture payloads.
2. **P5-2 (M)** New `api_modelMeta(provider, model)`: LiteLLM `/model/info` → OpenRouter fallback → Gemini limits-only. Cache 24 h. Returns normalized `{priceIn1M, priceOut1M, context, maxCompletion, source, fetchedAt}` (USD→EUR via `usd_eur`).
3. **P5-tab** New `ModelCatalog` tab (in tabs.json): model, provider, context, max_completion, price_in/out, fetched_at. Monthly `catalog_sync` job upserts; replaces manual `LLM-Modelle` (keep German tab as formatted view or delete).
4. **P5-3 (S)** Routing editor prefill: on model pick, call `api_modelMeta`, prefill Price_In/Out, Max_Tokens (= min(task default, maxCompletion)), Timeout = clamp(maxTokens/50, 30, 120) (changed 24.12.2026, D204; never lowers an existing value) — all editable, annotated "live @ date".
5. **P5-4 (S)** Drift detector: on routing save + in `catalog_sync`, flag >20 % price deviation vs ModelRouting as DataQuality entry. Closes the silently-wrong-price trap (current live data is already 10× off on gemini-flash-lite).
6. **P5-5 (S)** Fix existing price drift rows in ModelRouting (gpt-6.2-sol 0.7/6 → 2/10 etc.) once catalog exists.

**Gate:** picking a model in the editor pre-fills all four fields with live data; drift test proves 10× deviation would be flagged.

**Status 2026-12-23 (P5 umgesetzt, lokal auf main, noch nicht gepusht; Details: `docs/webapp/handoff/refactor-phase5-2026-12-23.md`):**
- **P5-1 ✓** `parseModelList` behält Preis-/Limit-Metadaten. **P5-2 ✓** `api_modelMeta` (Kaskade LiteLLM → OpenRouter → Gemini-Limits, Cache pro Modell, `{ok:false}` statt Fehler). **P5-tab ✓** `ModelCatalog` (TAB-40) + `catalog_sync` (Monatstrigger, Menü, idempotent).
- **P5-3 ✓** Routing-Editor füllt beim Modell-Wechsel Preis In/Out, Max Tokens, Timeout und zeigt „live @ Datum (Quelle: …)"; `ok:false`/offline ändert kein Feld. **P5-4 ✓** Drift-Detektor (>20 %, nur gleiche Währung) im Sync und nach `api_saveRouting`, schreibt DataQuality `price_drift` (dedupliziert, blockiert nie ein Speichern).
- **P5-5 → Nutzeraktion** Preiskorrekturen + P4-4-Zeilen brauchen Live-Katalogwerte: erst „Modellkatalog synchronisieren (P5)", dann die Drift-Befunde im Routing-Editor korrigieren und die Zeilen AG-06-embed + Fallbacks AG-01/02/04/05 per Editor anlegen (Prefill liefert die Werte). Kein Code schreibt Preise automatisch.
- **Abweichungen vom Plan:** TAB-40 ist kind S (mit Rev), Preisspalten währungsneutral (`Currency`), Cache 6 h (CacheService-Maximum), Drift ohne `usd_eur` übersprungen. Zusätzlich behoben: Dezimalkomma-Preise („0,4") scheiterten in `api_saveRouting`.

---

## Phase 6 (strategic, optional): full plan autonomy

1. **P6-1 (M)** Template-free exercise pool in `planDay` (anchor/Is_Anchor + GymEquipment pool builder) — removes the only hard failure (`pickTemplate → null` → `PLAN_FAILED`).
2. **P6-2 (S)** Drop HorizonTargets read path (corridor fallback already exists) — or keep as optional prior.
3. **P6-3 (S)** Re-document PlanSessions as "exercise templates" (rename in docs; tab name can stay).
4. Then `PlanHorizon` (P4-1) + optionally HorizonTargets leave the schema; app is 100 % autonomous.

**Decision needed from user:** keep HorizonTargets as optional prior or drop?

---

## Legacy / dead code (distributed into phases)

| Item | Phase |
|---|---|
| OP_TYPES: 8 unimplemented op types | decide: implement or remove from map (P3, M) |
| Dead readiness fallback in screens.js | P2-5 (client rework) |
| "Deferred per D144" validator shipped | decide in P4 schema pass |
| menuStart_ (no production caller) | delete + tests, P0/P4 |
| api_healthSyncDays Android-only | REMOVED (P1-8, 2026-12-23): Android app deprecated and deleted (`android/`, APK guide, endpoint); the web client syncs via the health_sync job, the nightly Drive trigger stays |
| android/ clutter, root .gitignore | P0-3 |

---

## Execution order & dependencies

```
P0 (hygiene)          ── no deps, do first, one commit each
P1 correctness ────────► deploy early (stops money/data loss) — importer coverage remains partial (P0-2 shipped reduced); Phase 1 does not block on it
P3 config ─────────────► before P2-1 (cache needs typed accessors) and P1-2 (timeout default key)
P2 latency ──────────── after P3 (cache invalidation uses Config); client items independent
P4 schema/workbook ──── after P1-7 (PlanSessions required fields) + P5-2 (prices for P4-4)
P5 model catalog ────── independent of P2/P4 core; do after P3 (Config accessors reused)
P6 autonomy ─────────── last; requires P4 decisions
```

Phases 1 + 0 are shippable within days and stop real damage (double billing, silent 1 s timeouts, lost usage rows, white screens). Phases 2+3 are the performance/config payoff. 4–6 are structural and each deserves its own session with a handoff file (per SR-1).

## Verification per phase (summary)

- Phase-wide: `npm run check` (typecheck + tests + check gates), minify_guard, fresh-context code review before each commit (user rule).
- Phase 1: race test for dedup (two parallel api_loadCheckWhy with same opId → exactly one LLM call, one OpsDup row); blank-Timeout route fixture; malformed-`deep` bootstrap fixture.
- Phase 2: AppLog latency before/after on bootstrap + planDay.
- Phase 4: schema check on copy of live workbook → 0 schema_orphan / schema_empty_required.
- Phase 5: fixture tests for LiteLLM + OpenRouter payloads; drift-detector test.

## Decisions (user, 2026-12-22) — binding for the phases above

| # | Question | Decision | Effect on plan |
|---|----------|----------|----------------|
| 1 | WeekOverride | **Remove** | P4-2 as planned: drop from tabs.json + sheet |
| 2 | Prompts tab | **Seed** | P4-3 = seed the inline prompt templates into the tab (one-time; restores the audit trail for LlmUsage.Prompt_Version) |
| 3 | Profile / Anchors | **Remove both** | P4-5 = remove both tabs from sheet + schema/docs; re-add when the deferred features are actually built |
| 4 | SafetyEvents | **Remove gate read** | P4-6 = learning gate no longer reads SafetyEvents (S-size); SafetyEvents stays a manual log, gap documented |
| 5 | HorizonTargets | **Keep as prior** | P6-2 dropped from scope; HorizonTargets stays — Phase 2 must keep its read bounded + cached |
| 6 | OP_TYPES | **Implement all 8** | Replaces the prune option — new Phase 7 roadmap below |

## Phase 7 (roadmap, decision 6): implement the 8 missing OP_TYPES

Start only after Phases 0-2 are deployed; one handler per PR, failing test first.

1. **P7-0 (S) Inventory:** list the 8 op types, map each to its intended user story, confirm each with the user (name + one-line behavior) before building.
2. **Per type (M each):** handler with write path + idempotency via the existing OpsDedup pattern; schema/tabs.json entries if new columns/tabs are touched; client trigger where applicable; tests for happy path, lock-busy, invalid payload.
3. Reuse the P1-1 atomic dedup/lock pattern so every new op is race-safe from day one.
4. Gate: a test iterates OP_TYPES and asserts a 1:1 mapping to implemented handlers; each op reachable via the client op queue with idempotency verified.

Size: L overall (multiple sessions); depends on Phase 1 patterns existing.
