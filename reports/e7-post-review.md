# E-7 post-session review (wave 1: server pipeline + notify, no runner badge)

Built 23.11.2026 on `claude/e-wave1-83082f`, test-first. `npm run check` exit 0.

## What shipped
- **Facts (code, no LLM)** `server/review_facts_core.js` (`ReviewFactsCore.collectFacts`): skipped / substituted / unplanned
  exercises (a substitution is not also "unplanned"), RIR outliers (|RIR−Target_RIR|>2, missing RIR counts as 0, plan target
  else 2), `New_Device` first uses, `Deviation` flags, safety-keyword hits scanned over EVERY set incl. skipped, over-time
  (> budget+10 min), week volume vs corridor. Empty facts → `hasFindings=false` = short-circuit (no LLM, 0 EUR).
  `safetyText()` = code-only German safety text (never LLM-worded). Tests: `tests/review_facts_test.js` (6).
- **Job**: `post_review` in `JobsCore.TYPES` + TAB-17 enum + doc 02. `ApiJobs_afterFinish_` enqueues one job per finished
  session (idempotent `postrev-<sessionId>`), gated by Config `post_review_enabled`, one Config read per batch.
- **Executor** `agents_core.js executePostReview`: loader `ApiJobs_loadPostReviewInput_` (plan tabs only via
  `Api_readPlanInputs_` — guard test), short-circuit → read-only `report` proposal "Keine Auffälligkeiten" (D141: notified too,
  no LLM row in LlmUsage); else one **AG-11** call (copy of AG-07 rows in `make_model_routing.py`, no new alias, ~0.0016 EUR)
  over the compact facts JSON, schema `POST_REVIEW_SCHEMA` (max 3 findings), dedupe vs open `review_finding` proposals,
  deterministic proposal ids `PR_<jobId>_<n>` (retry-safe). Findings → `review_finding` proposals only (D134; apply via
  `decideProposal` D145); `suggested_change` whitelisted to horizon_adjust/preference/calibration_note/none, `none` → no apply
  button. Tests: `tests/agents_post_review_test.js` (6).
- **Notify (D141)**: `ApiJobs_notifyPostReview_` in the tick hook — one German `MailApp.sendMail` to OWNER_EMAIL per finished
  post_review when Config `post_review_notify=banner+mail` (new enum trigger key in Einstellungen, client select; mail failure
  never fails the job); in-app via the proposal inbox. `script.send_mail` scope added to `appsscript.json` (re-auth once — user check).

## Open (wave 2 / later)
- Runner report-card line + Heute badge (after A/C/D runner changes; inbox cards already work).
- `safety_keywords` Config seed (JSON array) — user check.
- Browser check of the review_finding cards → `docs/webapp/handoff/E-7-user-checks.md`.

## Guards hit
server_plan_test reader guard (plan tabs via Api_readPlanInputs_), FL-08 read-count test updated (one Config read per batch),
settings key-list drift tests (client TRIGGER_UI ↔ server TRIGGER_KEYS), write_paths (no new sheet-write file), today_guard,
kit/migration regenerated (`build_kit.js`, `import_history.py`, `make_model_routing.py` — AG-11 rows in ModelRouting.csv).
