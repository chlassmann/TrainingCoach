# Training Coach WebApp: context for Gemini

Snapshot: 26.11.2026, from the repo `Training Coach WebApp` (branch `master`, clean tree). The repo stays the
source of truth: if this file and `docs/webapp/decided_rules.md` disagree, the decision log wins. Refresh this
file after larger merges.

## 1. What the app is
A mobile-first web app for one user (the owner) that replaces the old PC/Claude-Code coaching workflow:
- **Run the gym session** on the phone: today's plan, set-by-set logging (weight, reps, RIR), weight
  suggestions, swaps, supersets, rest timer, closing report.
- **Track body data**: daily weight, body fat, kcal, protein, carbs, fat; circumferences; screenshots of
  scale/nutrition apps are read by a vision model.
- **Keep preferences**: training days, gyms and their equipment, time budget, exercise rules.
- **AI coach in the background**: plan drafts, plan review, weekly review, monthly research, all as
  proposals the user approves with a tap. The app is in **German** (UI, messages, LLM output, decimal
  comma, dates TT.MM.JJJJ).

Stack: Google Apps Script (server + HtmlService web app), Google Sheet as database, Google Drive for files,
LLM calls through a self-hosted LiteLLM proxy (OpenAI-compatible), plus a direct Gemini key for screenshot
OCR. Single user, web app runs as owner, access "only myself". Target device: Google Pixel, Chrome.

Online-first with a local write queue (localStorage) and idempotent op IDs for poor reception.

The old project "Training Coach" (Markdown/CSV files, Claude Code skills, coach chats) is **legacy and
separate**. Do not plan with it or refer to it; only a frozen read-only snapshot lives in
`fixtures/legacy-snapshot/` for migration tests.

## 2. Training rules the app enforces
- 5 sessions per week, target days Fr/Sa/So/Mo/Mi. **Training week = Friday to Thursday.**
- Split: Fr Pull · Sa Push · So Legs A · Mo Upper · Mi Full Body (lower focus).
- Hard time cap per session: **Mo–Fr 60 min, Sa/So 75 min**. Estimate: multi-joint set ~3.75 min,
  isolation set ~2 min, superset round ~3.75 min, + 8 min overhead. Too long → pair isolation into
  supersets, then cut sets of the group with the biggest weekly buffer.
- Weekly volume corridor **12–16 (10–20) fractional hard sets per muscle group**, ≤ ~11 per group and
  session, calves capped at 8. A hard set is ≤ 4 RIR; missing RIR counts as hard.
- Top-set structure on anchor exercises (1 top set 4–6 reps + back-offs at 85–90 %), double progression
  elsewhere. Missing RIR in history is no evidence against progression.
- Readiness before each session: sleep **A** ≥ 7 h / **B** 6–7 h / **C** < 6 h × energy **1** fresh /
  **2** normal / **3** flat. C or 3 → no top-set increase. C3 → drop one set per exercise (never below 1;
  on anchors drop a back-off), hold load.
- **Safety gate (code, not LLM)**: suffix `!` = pain or illness. Red flags (chest pain, fainting,
  unusual breathlessness, dizziness, fever) → no training, see a doctor. New musculoskeletal complaint
  with warning signs → get checked first. Without warning signs → only fully pain-free variants, no
  progression. The LLM can never lift a block.
- Deload is decided by the user: weight −20 %, reps +3 to +5 (max 15), **no set cuts**.
- No cardio, no warm-up lines in the plan, no Hyrox-style exercises.
- Machine/cable loads are gym-specific; dumbbell, barbell, kettlebell and bodyweight loads count across
  gyms. Strength trend only via e1RM of anchors, per gym.
- All numeric parameters live in the Sheet tab `RuleParams`; only logic changes need a release.
- User preferences (tab `Preferences`) beat default exercise selection.

## 3. Architecture in one page
- `webapp/rules/` – pure-JS rules module (volume, last/next load, top set/back-off, readiness, time
  estimate, deload, e1RM, safety gate, plan validator), bundled into server and client, Node-tested with
  hand-written goldens.
- `webapp/server/` – Apps Script API (`api_*` functions), deterministic plan generator `plan_core.js`,
  LLM gateway + job queue (time triggers, 270 s deadline per job), agents, screenshot import, admin menu.
- `webapp/client/` – HtmlService screens: **Heute**, **Woche**, **Session runner**, **Körper**, **Coach**,
  **Einstellungen**.
- `webapp/schema/` – Sheet schema (`tabs.json`, tabs TAB-01 onwards) and the setup kit.
- `migration/` – Python importers building Sheet seed CSVs from the legacy snapshot.
- `docs/webapp/` – design package (00–09), `decided_rules.md` (decision log D1…), user checks in `handoff/`.

Key tabs: `Sessions`, `Sets` (append-only, edits supersede), `Exercises` + `ExerciseAlias` +
`ExerciseMuscle`, `Gyms` + `GymEquipment` + `EquipmentCatalog`, `PlanHorizon`, `PlanSessions`,
`HorizonTargets`, `BodyMetrics`, `Readiness`, `SafetyEvents`, `Proposals`, `Jobs`, `ModelRouting`,
`LlmUsage`, `RuleParams`, `AppLog`.

## 4. LLM agents and models
Budget < 30 EUR/month; at 100 % every model call stops and the app runs on code only.
| Agent | Job | Primary / fallback |
|---|---|---|
| AG-01 Gym-floor assistant | live help during a session | Mistral medium / GPT mini |
| AG-02 Planner | daily plan, 2-week horizon draft | Mistral large / GPT |
| AG-03 Plan reviewer | checks AG-02 drafts | Claude Sonnet / GPT |
| AG-04 Weekly reviewer | weekly report in inbox | Claude Sonnet / GPT |
| AG-05 Research | monthly evidence review (PubMed, Europe PMC, Crossref) | Claude Opus / GPT mini |
| AG-06 Exercise mapper | match free-text exercises | embeddings, user confirms |
| AG-07 Data-quality explainer | nightly | Mistral medium |
| AG-08 Log intake parser | pasted log tables | Mistral medium |
| AG-09 Screenshot extractor | body/nutrition screenshots | direct Gemini key |

Exact model names are in the Sheet tab `ModelRouting`. The user cannot change the LiteLLM proxy config,
so new routes reuse existing aliases.

## 5. Current state (26.11.2026)
- **Phase E fully merged into master** (23.11., branch `claude/e-wave1-83082f`): E-2.2 natural-language
  input, E-6 load check, E-7 post-session review, E-9 shared devices, E-10 outlook editor, equipment
  catalog incl. matrix. Deploy @51, BUILD_ID 926a24b44747.
- Since then on master (all merged, clean tree): theme variables as single source of truth (hardcoded hex
  colors removed), critical guards (duplicate D-ID guard, single `safeText`, `New_Device` guard),
  dedup refactor (one `weekOf`, one `fmtNum`, dead endpoints removed), consistency fixes (API naming,
  localStorage keys, test filenames). Deploy doc: `api_ping` endpoint deleted — use `api_bootstrap` for
  the scope grant.
- P3 and P4 exit gates user-confirmed (10./14.11.2026). Live-sheet migration steps prepared
  (TC-migrateLive-E-2026-11-23, see commit dba3f47).
- **Not verified by any agent**: Apps Script runtime, real Sheet, Drive, Gemini calls. Those are user
  checks in `docs/webapp/handoff/`.

## 6. Working rules (for any assistant helping on this project)
- Read `docs/webapp/decided_rules.md` before proposing changes; new decisions get the next free D-ID
  (find it with `grep`, never reuse — there is a uniqueness test).
- Nothing counts as verified that only ran in tests: Apps Script, live Sheet, Drive and Gemini checks
  are user checks listed in `docs/webapp/handoff/`.
- Upload **all** `webapp/dist/*.gs` together; never a partial upload (`BUNDLE_STALE` guard exists).
- New Sheet columns never reach the live Sheet by import; they are a manual step with exact column
  letters. The CSV import skips existing keys and never updates them.
- Every cell write of free text goes through `ApiCore.safeText` (formula-injection guard); never copy
  the guard.
- No `window.confirm/alert/prompt` (blocked in the Apps Script iframe); use in-app confirms.
- Dates: server runs in UTC, the phone in local time; day boundaries use the local day.
- Every reported bug first becomes a failing regression test, then the fix.
- Quality gate: `npm run check` in `webapp/` (typecheck, lint, JS tests, Python migration tests).
  After schema changes run `python -I migration/import_history.py` first.

## 7. Glossary
RIR = reps in reserve · e1RM = estimated one-rep max · Top-Set/Back-off = one heavy set then lighter sets ·
Korridor = weekly set range per muscle group · Readiness code = e.g. `B2`, `B2!` · Horizon = rolling
2-week outlook · Proposal = LLM output waiting for the user's tap · Op ID = idempotent client write ID ·
Gym_Bound = load only valid at one gym · Einheit = session · Satz = set · Wdh. = reps.
