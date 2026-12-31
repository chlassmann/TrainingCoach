# Outline: Training Coach web app (Google Sheets + Apps Script + LiteLLM)

> **Stand 31.12.2026:** Historical target picture. The app now runs as a Node server with Firestore (see `01-architecture.md`, `deploy.md`); clasp and the Apps Script deployment are gone.

Read first: `00-context.md` (constraints, model list), `decided_rules.md` (append-only, binding),
`perspectives/*.md` (specialist input: ux, ui-robustness, coach, health, research-llmops).
Language of all design docs: English. UI copy in mock-ups: German, decimal comma.

## Target picture (one paragraph, every section must be consistent with it)
A single Google Sheet ("Trainingscoach DB") is the system of record. One standalone Apps Script
project (managed with clasp, source in this repo under `webapp/`) serves a single-page web app
(HtmlService, executes as owner, access "only myself") with four tabs **Heute · Woche · Körper ·
Coach** plus settings, and a full-screen **Session runner** for the gym floor. A shared pure-JS
**rules module** (D8) computes everything deterministic on the phone instantly and again on the
server for validation. Writes go phone → local queue (op IDs) → `api_batchWrite` under ScriptLock →
append-only event tabs + small state tabs; the server confirms in the background (D3). LLM work goes
through one `LlmGateway` to the EU LiteLLM proxy: the gym-floor assistant is synchronous; the D186-D188 post-readiness review and one bounded AG-02 revision (only on a deviation from the week plan, D205) are an explicit synchronous exception;
other planning, weekly review, research and the other validations run as jobs in a `Jobs` tab (started immediately
after enqueue, safety-net trigger (>= 2 min, P0) as safety net), the client polls. LLM output is schema-validated JSON
and becomes a **proposal**; only a user tap applies it. Safety gate is code (D7). Drive holds
backups, monthly CSV exports, research notes and the approved principles text.
The PC parts (Claude Code skills, `training_tools.py`, inbox sync, Copilot pack, log watcher,
gym-floor addendum) are retired after migration.

## Sections (one writer each)
| File | Content | Must include |
|---|---|---|
| `01-architecture.md` | Component diagram (Mermaid), deployment, repo layout `webapp/`, build (clasp + rules module double build), security & access, NFR (latency budgets, quotas — mark every quota "verify on current Google quota page"), ADR list | ADR-01…ADR-n, each: context / decision / consequence |
| `02-data-model.md` | Every sheet tab: purpose, columns (name, type, required, example), key, append-only vs state; Drive folder layout | TAB-xx IDs; tabs for config, profile, preferences (rule rows), gyms, exercises (incl. `Equipment_Type`, muscle mapping), plan horizon, sessions, sets (per set, `Granularity`, `Op_ID`), readiness, body metrics, jobs, proposals, change log/principles, model routing, prompts, LLM usage, ops dedup, app log, data quality |
| `03-data-flows.md` | Mermaid sequence diagrams + short text | FL-01 session start & pre-load, FL-02 set logging & queue/dedup, FL-03 in-session weight adaptation / new-device baseline, FL-04 safety gate, FL-05 weekly body data, FL-06 weekly review → horizon proposal → accept, FL-07 monthly research → principle proposal → accept, FL-08 daily plan generation after session end, FL-09 backup/export |
| `04-agents.md` | (a) design-time specialist team (the 5 perspectives + how to reuse them in build/QA), (b) runtime agents | AG-xx: purpose, trigger, sync/job, model primary/fallback from the 34-model list, tools (Apps Script functions as OpenAI tool defs), input context, output JSON schema (sketch), guardrails, eval cases |
| `05-api-requirements.md` | Server API (google.script.run functions), LLM gateway contract (OpenAI-compatible request/response, tool calling, timeouts, retries, fallback, cost headers), LiteLLM proxy requirements (EU, virtual key with budget, model aliases, optional search tool), external research APIs (PubMed E-utilities, Europe PMC, Crossref), Google services & OAuth scopes | FN-xx with signature, envelope defined only here in 05 (shape `{ok, data, err:{code,msg}, retryable, schemaV, rulesHash, serverTs}`), idempotency, lock scope, max latency; LIT-xx requirements for the proxy |
| `06-research-approach.md` | Monthly evidence review run from mobile: question list per principle, sources, search strings, inclusion criteria, grading, synthesis by agent, proposal format, approval, update of principles + plans; also "how the design itself was researched" (specialist panel) | RES-xx steps, example proposal |
| `07-frontend.md` + `mockups/*.html` | Screen inventory, navigation, states (loading/pending/offline/error), forms vs chat; clickable static HTML mock-ups (one self-contained file per screen or one file with tabs) | SCR-xx: Heute, Readiness sheet, Session runner (set card, superset card, rest timer, swap, new-device baseline, finish sheet), Woche (volume vs corridor), Körper (weekly package form + trend), Coach (proposals inbox + chat), Einstellungen (preferences, gyms, time budget, training days, model routing read-only) |
| `08-migration-plan.md` | Phased plan from today's repo to the app, data migration, parallel run, cut-over, retirement list | MIG-xx steps with acceptance check; mapping table CSV/MD → tabs; legacy per-exercise rows (`62,5;52,5` weights, empty Gym/Readiness); golden-file tests from **corrected** `training_tools.py` (see Known issue K1); retirement: skills, inbox, `sync-inbox`, Copilot pack + `docs/copilot/`, addendum, `watch_copilot_logs*.ps1` **and unregister the Windows scheduled task** from `register_log_watcher_task.ps1`; localStorage persistence spike as go/no-go |

## Shared decisions (all writers)
- IDs: ADR-, TAB-, FL-, AG-, FN-, LIT-, RES-, SCR-, MIG- with two digits. Cross-reference by ID.
- Rules module functions (names fixed): `volumeWeek`, `lastLoad`, `nextLoad` (double progression),
  `topSetBackoff`, `applyReadiness`, `estimateMinutes`, `deloadSets`, `e1rm`, `validatePlan`,
  `safetyGate`. Spec source: CLAUDE.md principles + `data/muscle_map.md` + `tools/training_tools.py`.
- Instant (client, no LLM): back-off load after top set, RIR off target, new-device baseline,
  time running out, readiness adjustment, rest timer. LLM (sync, gym floor): exercise swap
  suggestion, free question. LLM (job): daily plan, horizon update, weekly review, research, deload
  proposal narrative. D188 additionally allows one bounded synchronous AG-02 revision of the post-readiness suggestion, followed by a fresh code and AG-03 check.
- Models (D13, D14; provisional until evals): gym floor + log parsing `mistral-medium-3`
  (fallback `azure_ai/gpt-5.4-mini`; eval vs `mistral-small-3` and `mistral-large-3`; **no Haiku**),
  planning drafts `mistral-large-3` (fallback `gpt-5.4`), review tasks only `claude-sonnet-5-5`
  (weekly review, check of plan drafts), research synthesis `claude-opus-5-5`, embeddings
  `text-embedding-3-small`. Routing lives in a sheet tab, not in code. Budget < 30 EUR/month (D12).
- **German app (D33):** all UI text, error and safety messages and everything the LLM shows the user are German, display with decimal comma and TT.MM.JJJJ. Storage stays ISO `YYYY-MM-DD`, enums, IDs and JSON keys stay English, design docs stay English. Every prompt demands German output (shared guardrail block, 04) and the schema validator checks user-visible string fields; `err.msg` in the 05 envelope is German, `err.code` English.
- **Screenshot intake (D32):** body data and kcal/protein may arrive as screenshots: client downscale to 1568 px (JPEG) -> FN-18 `api_uploadScreenshot` -> Drive `screens/` -> job `screenshot_extract` -> AG-09 (`ocr` = `mistral-medium-3`, `ocr-fb` = `mistral-small-3`) -> prefill with per-field confidence -> user confirms -> normal body write (`Source = screenshot`). Nothing is written without that confirmation. Not applicable to physique photos (D6/D30).
- Week = Fri–Thu; time caps Mo–Fr 60 / Sa–So 75 min; KH/LH loads gym-independent, machines per gym.
- Every CLAUDE.md "Known pitfall" must map to a design element; `08` contains that mapping table.
- Single-user: no multi-tenant features. Privacy per D5 (light); still owner-only access, key in
  Script Properties, LiteLLM virtual key with monthly budget.

## Known issue K1 (found during design)
`tools/training_tools.py volume()` counts the `Sets` column without the "hard set = ≤ 4 RIR"
filter from `data/muscle_map.md`. Practically small (warm-ups are not logged), but golden files
must come from a corrected version; per-set logging (D9) makes the filter exact.

## Open questions for the user (checkpoint)
Q1 answered: private account (D11). Q2 answered: < 30 EUR/month (D12).
Q3 answered: Android / Pixel / Chrome (D20). Q4 answered: all reasonable sources combined (D21).
User changes to SCR-04 after checkpoint 1: D15–D19 (free-text weight, no equipment hint, no
connectivity/timing header, skip/add sets and exercises, free-text new exercises).

## Template for one item (all sections)
`### <ID> <Name>` → Purpose (1–2 lines) → Details (table or bullets) → Depends on (IDs) → Open points.
