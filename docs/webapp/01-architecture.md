# 01 Architecture: Training Coach web app

> **Stand 31.12.2026:** The app no longer runs in Apps Script. `server.mjs` (Node/Express) runs the `.gs` sources in an emulator (`gas_runtime.mjs`) against Firestore and is hosted as a Google AI Studio app; see `deploy.md`. clasp, the Apps Script deployment and the Sheet as system of record are gone. Apps-Script-specific parts of this design are historical.

Date: 08.11.2026. Status: design only (D4), no implementation code. Binding inputs: `decided_rules.md`
(append-only, later rows override perspectives), `00-outline.md` target picture, `00-context.md`.
Item template: `### <ID> <Name>` with Purpose, Details, Depends on, Open points.

## ARCH-01 Component diagram

Purpose: show every runtime part, its owner and the trust boundary.
```mermaid
flowchart LR
  subgraph Phone["Pixel / Chrome (D20)"]
    UI["SPA in HtmlService iframe<br/>Heute, Woche, Koerper, Coach, Settings<br/>Session runner"]
    RM_C["rules module (client build)"]
    Q["localStorage: bundle cache + write queue (opIds)"]
    UI --- RM_C
    UI --- Q
  end
  subgraph GAS["Standalone Apps Script (execute as owner, only myself)"]
    API["API layer: guard(fn), envelope, owner check"]
    RM_S["rules module (server build) + validators"]
    SG["Safety gate (code, D7)"]
    JOB["Job runner: processNextJob + safety-net trigger (>= 2 min, P0)"]
    GW["LlmGateway (routing, schema check, budget)"]
    RES["Research connectors"]
    MNT["Maintenance: backup, export, trim, migrate"]
    API --- RM_S
    API --- SG
    JOB --- GW
    JOB --- RES
  end
  subgraph G["Google (private account, D11)"]
    SH[("Sheet: Trainingscoach DB<br/>event tabs + state tabs")]
    DR[("Drive: backups, exports, research, principles")]
    CS["CacheService / Script Properties"]
  end
  LIT["LiteLLM proxy (EU, public HTTPS, virtual key, D1/D12)"]
  LLM["Providers: Mistral, OpenAI, Anthropic"]
  EXT["PubMed, Europe PMC, Crossref, optional search (D21)"]
  UI -->|google.script.run| API
  API --> SH
  API --> CS
  JOB --> SH
  GW -->|UrlFetchApp| LIT --> LLM
  RES -->|UrlFetchApp| EXT
  MNT --> SH
  MNT --> DR
```

Details:
- Only the SPA talks to `API`; only `LlmGateway` talks to LiteLLM; only `API` and `Job runner` write to the Sheet,
  always through one `toCell`/`appendEvents` module (schema-driven, `safeText` on every free-text cell).
- Boundary rules: LLM sees data only through whitelisted read tools and context builders; LLM output never writes,
  it creates a row in `Proposals` (ADR-06). Admin functions end with `_` and are unreachable from `google.script.run`.
Depends on: ADR-01, ADR-03, ADR-06. Open points: none.

Screenshot intake (D32): the client sends downscaled JPEGs to `api_uploadScreenshot` (FN-18), the job runner stores them in Drive `screens/` and calls AG-09 through `LlmGateway` (alias `ocr`); results only prefill the Körper form. The UI and all LLM output are German (D33, ADR-14).

## ARCH-02 Deployment

| Item | Decision |
|---|---|
| Sheet | One spreadsheet "Trainingscoach DB" in the owner's private account; tabs per `02-data-model.md` (TAB-xx). Header row = schema. |
| Script | Historical: one standalone Apps Script project managed with clasp. Today the `.gs` sources run in the Node emulator (`gas_runtime.mjs`) inside `server.mjs`. |
| Web app | Deployed as web app, **execute as: me**, **access: only myself** (D2). A versioned deployment keeps a stable `/exec` URL (needed so localStorage survives, D20); `/dev` (HEAD) is for owner tests only. |
| Deploy | `npm run build` (dist bundle + client bundle), then the Node server (`npm start`) is published as a Google AI Studio app; see `deploy.md`. The clasp CI deploy was removed on 2026-12-31. `BUILD_ID` (git short hash) and `SCHEMA_V` embedded in server and client. |
| LLM | Self-hosted LiteLLM in the EU, public HTTPS, one virtual key (budget, rate limit, model allowlist, no admin). Key only in Script Properties. |
| Drive | Private root folder `Trainingscoach/` with `db/` (the Sheet), `backups/` (sheet copies: 8 weekly + 12 monthly), `exports/` (monthly CSV), `screens/` (D32 screenshots, retention in 02), `legacy/` (read-only import originals), `research/` (YYYY-MM evidence reports), `principles/` (approved text, versioned), `cache/` (`exercise_embeddings.json` incl. model name). No physique-photo folder (D30). No link sharing. |
| Triggers | (1) job safety net (>= 2 min), (2) weekly backup, (3) monthly export, (4) daily log trim + budget roll-up, (5) Thursday-evening weekly-review enqueue (optional). Installed by an owner-only `installTriggers_()`. |
| Environments | One Firestore database (id pinned in `firestore-database.json`); tests run in Node against in-memory stores. |

Depends on: ADR-01, ADR-10. Open points: Q-A1 whether the safety-net trigger (>= 2 min, P0) plus self-started `processNextJob()` meets the job latency budgets (spike).

## ARCH-03 Repository layout (`webapp/`)

```
webapp/
  server/        Api.gs + Api_*.gs (FN-xx entry points, guard), *_core.js (api, jobs, llm, plan,
                 screens, runner, safety, agents, review, shot, nl, outlook, settings, devices,
                 history, proposals, research, retention, export, menu, form, logparse, devices, plan_revision),
                 Config.gs, Admin_menu.gs, Crosscheck.gs
  client/        Index.html (template), *.js modules (flow, runner, screens, safety, shot, queue,
                 picker, chart, settings, outlook) bundled to dist/js/*.html
  rules/         pure JS rule modules (volumeWeek, volumeAdapter, nextLoad, lastLoad, loadCheck,
                 topSetBackoff, e1rm, estimateMinutes, deloadSets, applyReadiness, safetyGate,
                 validatePlan, parseWeight; no GAS globals)
  schema/        tabs.json, export_for_gemini.js,
                 test_schema.js
  tests/         node:test suites (server_*, client_*, agents_*, golden/, harness helpers:
                 dispatch.js, fake_dom.js, client_build.js, run_goldens.js, ...)
  spikes/        spike scripts (not shipped)
  build.mjs      assembles dist/ (loaded by gas_runtime.mjs), embeds BUILD_ID/SCHEMA_V
  dist/          generated, git-ignored; the build removes files it no longer produces
  package.json, tsconfig.json, eslint.config.js
```
Conventions: ES2017 only; client JS as IIFE namespaces (no `import` in HtmlService); `include()` uses
`getContent()` only, never `evaluate()` on data; no versioned function suffixes (git + `BUILD_ID` instead).
Depends on: ADR-03. Open points: none.

## ARCH-04 Build pipeline and rules-module double build (D8)

1. `rules/*.js` are written as UMD-light pure functions (no `SpreadsheetApp`, `Date.now()` injected via argument)
   and exported through `index.js` with a guarded `if (typeof module !== 'undefined') module.exports = ...`.
2. `build.mjs` produces from the same sources: (a) `dist/rules.gs` (each module in its own function scope with a `require` registry, merged into one `Rules` namespace
   object, server; plain concatenation collides on top-level `const` names, D77), (b) `dist/js/rules.html` (`<script>` wrapper, client, loaded via `include('js/rules')`).
   Both carry the same `RULES_HASH` (SHA-256 of the generated code incl. wrapper and module names); server and client expose it and the
   envelope returns it (shape: see 05). Mismatch = client shows the reload banner (ARCH-07).
3. Gates in order: typecheck (`// @ts-check` + JSDoc via `tsc --noEmit`) and eslint, Node unit tests, harness tests,
   build, check that `RULES_HASH` in `rules.gs` equals the one in `rules.html`, then deploy (see `deploy.md`).
4. Golden files: CSV in, numbers out. `volumeWeek`/`lastLoad`/validate come from a corrected `training_tools.py` (K1: hard-set filter); the other rule functions (`nextLoad`, `topSetBackoff`, `applyReadiness`, `estimateMinutes`, `deloadSets`, `e1rm`, `validatePlan`, `safetyGate`) are hand-written from CLAUDE.md and the skills and user-reviewed. Stored in
   `tests/golden/` with the generating commit; the Node tests fail on any drift.
5. Function names fixed by the outline: `volumeWeek`, `lastLoad`, `nextLoad`, `topSetBackoff`, `applyReadiness`,
   `estimateMinutes`, `deloadSets`, `e1rm`, `validatePlan`, `safetyGate`; plus `parseWeight` (D15).
Depends on: ADR-03, ADR-09. Open points: tsc over IIFE-style client files needs a thin `d.ts`; decide in build phase.

## ARCH-05 Security and access

| Control | Design |
|---|---|
| Identity | Web app "only myself", 2-step verification on the account. Server guard compares `Session.getActiveUser().getEmail()` to the owner address in Script Properties on every FN (second guard). |
| Secrets | LiteLLM key, optional Brave/Tavily key, owner e-mail, Sheet ID only in Script Properties; never in cells, client bundle, logs or envelopes. Rotate on suspicion and about every 6 months. |
| Proxy | LiteLLM: TLS, no exposed admin UI, rate limits, virtual key with monthly budget (D12) and model allowlist; request/response logging off or redacted. |
| Injection | `safeText` in central `toCell` (prefix on `= + - @`, tab, CR); client renders user text with `textContent` only; tool arguments validated against schemas; fetched or pasted text is data, never instructions (research agents have no write tools). |
| Validation | Server validates every field (types, ranges reps 0-50, weight -100…500 kg where numeric with negatives only for `Assisted_OK` exercises, RIR 0-5, enums from config, length caps). Out-of-range or unparsed weights (D15) are flagged, not rejected. |
| Privacy | D5: free text may go to LiteLLM, no pseudonymisation layer (overrides the health perspective's alias table). Photos are out of scope (D6, D30). Prompt bodies are not logged in Apps Script, only metadata. |
| Sharing | Sheet and Drive private; no link sharing; Apps Script project not shared; periodic sharing check in `maint`. |
| Safety | Gate is code (ADR-07); write tools for plans reject when gate state forbids them. |
Depends on: ADR-07. Open points: provider retention terms are out of scope per D5 (record only).

## ARCH-06 Non-functional requirements and latency budgets

Budgets are p95 on the Pixel over mobile data. Measure with per-action `ms` in structured Cloud Logging and adjust after the spike.

| Action | Budget | Notes |
|---|---|---|
| Tap to visual feedback | < 100 ms | purely client |
| Set commit to local queue | < 50 ms | localStorage write |
| Set ack from server (batch) | < 3 s, shown only if unacked (D17) | `api_batchWrite`, lock held ~100-300 ms |
| Bootstrap (session start) | < 3 s; cached bundle shown instantly | one call, bounded window per tab read with one `getRanges` batch (never the whole sheet; P0: full read 8,7-9,1 s at 2x, batch 0,9-1,3 s server / ~2 s client), CacheService hit ~0,1 s server |
| Weight adaptation / new-device baseline | instant client (rules module), server confirm < 4 s | no LLM (D3, D8) |
| Time-running-out, readiness adjustment, rest timer | instant client | |
| Safety gate decision | instant client, server re-check < 3 s | |
| Gym-floor LLM (swap suggestion, free question, log parsing) | 6 s per attempt, 8 s total incl. one fallback; client gives up at 8 s | `Timeout_s` = 6 for sync tasks; client falls back to rule-based suggestion; applies only after tap |
| Job LLM call (per call inside a job step) | `Timeout_s` <= 50 s | UrlFetch limit ~60 s is not configurable; research synthesis split per question |
| Job enqueue ack | < 3 s | row in `Jobs` |
| Job result (daily plan, validation) | < 90 s typical | self-start after enqueue, trigger as net |
| Weekly review / horizon update | < 5 min | split into steps if needed |
| Research step | < 4 min per step | monthly, multi-step jobs |
| Client poll interval | 3 s first 30 s, then 5 s | `getJob(job_id)` |

Other NFRs: availability best effort (single user, Google/LiteLLM outages degrade to rules-only); data durability via
weekly backups; no data loss on poor reception (persisted queue, ADR-04); every public FN returns the envelope defined only in 05,
`{ok, data, err:{code,msg}, retryable, schemaV, rulesHash, serverTs}`; maintainability: no file over ~500 lines.
Depends on: ADR-04, ADR-08. Open points: LLM p95 for `mistral-medium-3` is unmeasured; the eval (D13) decides.

## ARCH-07 Quotas (consumer account, D11)

Every figure below is an assumption from documentation as known at design time: **verify on current Google quota page**.

| Resource | Consumer figure (verify on current Google quota page) | Our expected use | Design consequence |
|---|---|---|---|
| Script runtime per execution | 6 min (verify on current Google quota page) | jobs split to < 4 min | step-wise jobs, one job per execution |
| Trigger total runtime per day | ~90 min (verify on current Google quota page) | jobs plus maintenance, a few min | P0: a 1-min trigger is billed ~2,7 s/tick = ~64 min/day (71 %), fails the 50 % rule; poll interval >= 2 min (~32 min/day) or install the trigger only while `Jobs` has open rows. Budget on billed Executions durations |
| Triggers per script | 20 (verify on current Google quota page) | 5 | none |
| Simultaneous executions | 30 (verify on current Google quota page) | 1-2 | queue is serialised per client |
| UrlFetch calls per day | 20,000 (verify on current Google quota page) | a few hundred (LLM, research) | daily counter in `Config`, hard stop at 80 % |
| UrlFetch timeout | ~60 s, not configurable (verify on current Google quota page) | sync calls 6 s per attempt, job calls <= 50 s | `max_tokens` cap, `Timeout_s` in `ModelRouting`, LiteLLM-side timeout |
| Script lock wait | `tryLock` max in ms | 250 ms ordinary interactive; 8,000 ms critical/background and `LlmUsage` | retryable `LOCK_BUSY` |
| Cache value size / lifetime | 100 KB per value, 6 h max, **cap 1,000 items** (read 08.11.2026) | bundle slices (532 KB = 6 chunks measured) | chunk or split keys; keep slices few; invalidate on write |
| Properties storage | ~500 KB total, 9 KB per value (verify on current Google quota page) | keys, ids | no data in properties |
| Spreadsheet size | 20 M cells or 100 MB (read 08.11.2026; also 200 versions per script, prune old ones) | per-set rows, a few thousand per year | far from limit; yearly archive tab optional |
| Drive/Spreadsheet create/copy per day | consumer limits apply (verify on current Google quota page) | 1 weekly copy | n/a |
| External APIs | PubMed ~3 req/s without key, ~10/s with key; Europe PMC and Crossref polite use (verify at build time) | monthly | throttle in `research.gs` |

Depends on: ADR-05. Open points: whether `UrlFetchApp` daily quota counts retries separately (assume yes).

## ARCH-08 Budget enforcement (D12)

- Hard ceiling: LiteLLM virtual key `max_budget` = 30 EUR/month (reset monthly); the proxy returns 429/budget error that
  `LlmGateway` maps to `BUDGET_EXHAUSTED` (not retryable, no fallback attempt).
- Soft layer: `LlmUsage` tab, one row per call (ts, job_id, agent, model, fallback_used, prompt/cached/completion tokens,
  latency_ms, cost from `x-litellm-response-cost` or price table, schema_valid, repair_used, prompt_version). Day and month sums are
  computed on read from `LlmUsage` (no rollup in `Config`).
- Thresholds: 80 % of 30 EUR (24 EUR) raises a warning banner in Coach and Settings; at 100 % the proxy blocks every key call, including the gym floor (D29), and the app runs on code only (instant
  rules, catalogue swap list); the safety gate and the rules module are code and unaffected. Per-agent daily caps and
  max tool-loop iterations live in `ModelRouting`/`Config`, not in code.
- Cost drivers watched first: `claude-opus-5-5` (research) and `claude-sonnet-5-5` (reviews); research runs only on
  user start, so monthly cost is bounded by explicit taps.
Depends on: ADR-08. Open points: LiteLLM must expose spend per key via response header or `/key/info` (LIT-xx in 05).

## ARCH-09 Failure modes

| Failure | Behaviour |
|---|---|
| Offline / poor reception | local queue, per-set dot and "N offen" chip only when unsaved (D17); rules run locally |
| Lock busy / 5xx / timeout | retryable, backoff 2-30 s with jitter, max 8 attempts, then `failed-permanent` shown |
| LiteLLM down | fallback model, then visible "could not generate", plan and rules still usable |
| Budget out (100 %) | `BUDGET_EXHAUSTED`, no fallback attempt (D29); code-only mode, plan and rules still usable |
| Schema-invalid LLM output | one repair retry, fallback model, then no write |
| Build/schema mismatch | finish current set, then reload banner; never auto-reload with non-empty queue |

Depends on: ADR-04, ADR-05, ADR-07, ADR-11. Open points: none beyond ARCH-06/08.

## ADRs

### ADR-01 Google Sheets as the database
Context: single user, tiny volume (a few thousand set rows per year), constraint 2 and 3, data must stay portable and editable by hand.
Decision: One Sheet "Trainingscoach DB"; header row is the schema; columns read by name; only additive migrations (`migrate_<n>`, `SCHEMA_V` in `Config` plus a `ChangeLog` entry); weekly Drive copies and monthly CSV.
Consequence: no joins or transactions, so hot reads come from one `getValues` per tab plus CacheService; ~1-3 s call latency; Sheets cell limits are irrelevant at this scale; manual edits are possible but must keep headers (checked by `migrate()` on start).

### ADR-02 Append-only event tabs plus small state tabs
Context: concurrent phone retries, two possible devices, audit needs (health perspective: undo, audit trail).
Decision: `Sets`, `Readiness`, `BodyMetrics`, `OpsDedup` and `LlmUsage` are append-only, subject to the documented BodyMetrics upsert exception; corrections are new rows referencing the old one. `AppLog` receives only ERROR-level entries (D204: one buffered append per execution, capped, deduplicated); info/warn go to Cloud Logging only (D203). Mutable records (preferences, plan horizon, config, principles) are keyed state tabs with a `Rev` counter; writes send `baseRev`, stale writes are rejected with the current record.
Consequence: no write conflicts on events, lock held only 100-300 ms; volume and last-load are derived, never hand-maintained; history grows (yearly archive later).

### ADR-03 One shared pure-JS rules module, double build (D8)
Context: the same logic (volume, progression, readiness, estimate) is needed instantly on the phone and authoritatively on the server; duplication caused the pitfall class "rules in several places".
Decision: single source in `src/shared/rules`, built into `rules.gs` and `rules.html` with a shared `RULES_HASH`; Node unit tests with golden files; no rule logic anywhere else, including prompts. Numeric parameters are not constants: the module receives `params` from TAB-28 `RuleParams` via bootstrap (see ADR-13). Goldens: only `volumeWeek`, `lastLoad` and validate-type checks are generated from the corrected `training_tools.py`; `nextLoad`, `topSetBackoff`, `applyReadiness`, `estimateMinutes`, `deloadSets`, `e1rm`, `validatePlan` and `safetyGate` are hand-written from CLAUDE.md and the skills and reviewed by the user (the Python tool does not implement them).
Consequence: build step required; hash mismatch forces reload; the LLM never does arithmetic (numbers come from rules via tools).

### ADR-04 Online-first with localStorage write queue (D3, D20)
Context: gym floor with poor reception, no service worker in the HtmlService sandbox, Android/Pixel/Chrome only.
Decision: queue items `{opId, type, payload, createdAt, attempts, state}` are persisted synchronously to localStorage on every enqueue. Ordinary kicks batch for 500 ms and at most 2 s; critical ops and explicit saves flush immediately. Single-flight flushes use `api_batchWrite` under ScriptLock with dedup by `opId` (tab `OpsDedup`, every op) and, for `set_log`/`set_add` only, natural key `Session_ID|Slot_ID|Set_No`; `set_edit` writes a new row with `Supersedes_ID`. Bootstrap bundle is cached and refreshed (stale-while-revalidate). A spike (write, close app, reopen next day) is a go/no-go before build.
Consequence: tolerates reception loss and retries safely; storage may be partitioned per deployment URL; no connectivity or timing header in the UI (D17); IndexedDB is not used.

### ADR-05 LLM proposes, code decides
Context: LLM errors in numbers, volume or safety are unacceptable; known pitfalls are all deterministic.
Decision: every LLM output is schema-validated JSON, then re-checked by `validatePlan` (volume corridor, session cap, 60/75 min, preferences, no cardio/Hyrox, anchors unchanged). Result is a proposal row; only a user tap applies it. Read tools only; write tools exposed to the model are `propose_*`.
Consequence: LLM cannot corrupt data; extra latency for validation; some good drafts get rejected by code and trigger repair or fallback.

### ADR-06 Job queue for LLM work
Context: no streaming in `UrlFetchApp`, 6-min cap, consumer quotas, `google.script.run` is unreliable for long calls.
Decision: the gym-floor assistant and log parsing are synchronous (<= 8 s, with rule-based fallback). All else is a row in `Jobs` (`job_id` = idempotent client ID); the web app calls `processNextJob()` immediately after enqueue, the safety-net trigger (>= 2 min, P0) is the safety net; jobs claim under lock, run outside it; long jobs are split into steps; the client polls. D186-D188 are the explicit user-approved exception for the post-readiness suggestion: a 25 s AG-03 review (issue #141, Config `plan.review_budget_ms`, 6-60 s) and, only after a negative result, one bounded 30 s AG-02 planner run followed by another code/AG-03 check. An initial unchecked review has a deterministic fallback; an unresolved revision is blocked instead of being presented as approved.
Consequence: results arrive in seconds to minutes, not instantly; polling traffic is small; a crashed job is re-claimed after a lease expiry.

### ADR-07 Safety gate as code (D7)
Context: CLAUDE.md principle 7 is explicit and safety-critical; the LLM must not soften or lift it.
Decision: `safetyGate` in the rules module (client and server), decision table for `!` suffix, red-flag keywords (DE/EN) in any free text, and the musculoskeletal questionnaire; fixed German texts; outcomes stored with timestamp and branch; `pain_mode` flag blocks progression. LLM is reachable only on the "no warning signs, pain-free variant" branch and receives the flag as a hard constraint; server rejects plan writes when the gate forbids them.
Consequence: false positives accepted (cheap); texts change only via code review; gate runs before any agent call.

### ADR-08 Model routing and prompts in sheet tabs (D13, D14)
Context: models change faster than deploys; provisional choices until evals.
Decision: tab `ModelRouting` (columns per 02 TAB-22: `Task_Key`, `Order`, `Alias`, `Model`, `Timeout_s`, ...) and `Prompts` with versions; every routed model has a LiteLLM alias; defaults: gym floor and log parsing `mistral-medium-3` then `azure_ai/gpt-5.4-mini` (no Haiku), planning `mistral-large-3` then `gpt-5.4`, review only `claude-sonnet-5-5`, research synthesis `claude-opus-5-5`, embeddings `text-embedding-3-small` (alias `embed`, no fallback; needed for D19 mapping; overrides the research perspective's "no embeddings"). Model change triggers the Golden set first.
Consequence: switching is a sheet edit; typos in model names fail at call time, so `ModelRouting` is validated against the proxy's model list on save.

### ADR-09 Per-set logging with Granularity flag (D9)
Context: legacy rows are per exercise (`62,5;52,5`), per-set RIR was never recorded; K1 shows the hard-set filter was missing.
Decision: `Sets` has one row per set with `Op_ID` and `Granularity` (`set` or `legacy_exercise`); legacy rows are migrated readable, never split into invented per-set RIR; `volumeWeek` applies the hard-set filter; skipped sets/exercises are logged as skipped, added ones as unplanned (D18).
Consequence: exact volume going forward; two row shapes to support in rules and golden tests; week window always from `Datum` plus `Week_Override` (D10).

### ADR-10 Free-text inputs: weight (D15) and new exercises (D19)
Context: machines report "Stufe 7" or "KG"; users add exercises on the floor; rejection costs a set.
Decision: `parseWeight` stores raw text and a numeric value when parseable (decimal comma ok); unparsed values are flagged and excluded from progression and volume-load, never rejected. New exercises are stored as typed, flagged `unmapped`, excluded from volume with a visible hint in Woche, and mapped later by an embeddings match plus user confirm.
Consequence: no data loss at the gym; volume can be temporarily understated (visible); an extra confirm step in Coach.

### ADR-11 Standalone script, versioned deployment, additive migrations
Context: stable URL needed for localStorage; clients can be mid-session during deploys.
Decision: standalone script via clasp, versioned deployment with constant ID, `SCHEMA_V`/`RULES_HASH` in every envelope (05) and `BUILD_ID` in the bootstrap bundle, server rejects clients below the minimum `schemaV`, `migrate()` runs once under lock with a Drive copy first.
Consequence: deploy is a deliberate step; HEAD is never used by the phone; one-time online reload after each deploy.

### ADR-12 Retire the PC stack
Context: the web app replaces skills, `training_tools.py`, inbox sync, Copilot pack, gym-floor addendum and the log watcher; two parallel sources of truth would recreate "rules in several places" and doc-drift pitfalls.
Decision: after a parallel run and cut-over (`08-migration-plan.md`) the listed PC parts are archived and the Windows scheduled task from `register_log_watcher_task.ps1` is unregistered; `training_tools.py` survives only as golden-file generator until the last regression is green, then is archived too. The repo `CLAUDE.md` is replaced by a short pointer plus the approved principles text (the app's `Principles` tab is the source) and keeps a "Known pitfalls" section (or points to the web-app list); `CLAUDE.md` is edited on master only.
Consequence: one source of truth; a rollback path (CSV export in git-compatible format) must exist until the cut-over is accepted; the "Known pitfalls" list stays in the project `CLAUDE.md` (master only) and each entry is mirrored by a test in `tests/golden/`. Web-app pitfalls (bug classes, not instances): (1) **Keyword safety filters:** German compounds need substring stems, short stems need word boundaries; test both directions (trigger and non-trigger cases). (2) **UI demo state:** no hard-coded loads or constants, derive from the exercise or from RuleParams.

### ADR-13 Numeric rule parameters in data (RuleParams)
Context: the research flow can propose changing corridor, session cap, time caps or back-off %; as code constants each approval would need a release (consistency C3/C19).
Decision: TAB-28 `RuleParams` (`Param_ID`, `Scope`, `Value`, `Unit`, `Principle_ID`, `Valid_From`, `Status`) holds all numeric rule parameters; bootstrap delivers active rows as `params` to every rules function (05 section 2). Approving a numeric `principle` proposal writes a new row and a ChangeLog entry, effective at the next bootstrap, no release. Only changes of rule logic need a release.
Consequence: `RULES_HASH` covers logic only; a golden test fixes the initial `params`; params edits by hand are possible but audited via ChangeLog.

### ADR-14 Screenshot intake (D32) and German app (D33)
Context: body and nutrition data often exist only as screenshots of scale and tracker apps, and the user wants the app in German.
Decision: screenshots (not physique photos, D6/D30) are downscaled on the phone to a 1568 px long edge, uploaded via FN-18 into Drive `screens/` and read by the vision agent AG-09 (alias `ocr` = `mistral-medium-3`, fallback `ocr-fb`) as a `screenshot_extract` job. The result only prefills the Körper form with per-field confidence, the user confirms, then the normal `saveBodyWeek` write follows (`Source = screenshot`). All UI text, error and safety messages and LLM output are German (decimal comma, TT.MM.JJJJ); storage stays ISO, enums and IDs stay English, design docs stay English. Every prompt demands German output and the schema validator checks it (04 guardrail 9).
Consequence: one more job type, two more LiteLLM aliases, a Drive retention rule (unverified, 02 section 5); a German check can reject valid English-looking output (repair, then fallback); no screenshot content is ever written without a tap.

## Pitfall mapping (summary, full table in `08-migration-plan.md`)
Duplicate append: `OpsDedup` dedup + natural key `Session_ID|Slot_ID|Set_No` for `set_log`/`set_add` (ADR-04). Decimal comma/free weight: `parseWeight`, typed columns (ADR-10). Sets numeric: per-set rows (ADR-09). Week not unique / week window: `Datum` + `Week_Override` (ADR-09). Gym-specific loads and KH/LH: `lastLoad` + `Equipment_Type` (ADR-03). Deload without set reduction: `deloadSets` + `validatePlan` (ADR-05). Values copied to many places: loads only from `Sets`. Follow-up forgotten: job `FL-08` after session end (ADR-06). Stdout encoding / truncated output: n/a in Apps Script; tool results are size-limited and flagged `truncated`. Mobile chat plans without PC plan: bootstrap always carries the horizon slice. Keyword collisions: exact alias match only (TAB-30 `ExerciseAlias`), embeddings + user confirm for new names (ADR-10).
