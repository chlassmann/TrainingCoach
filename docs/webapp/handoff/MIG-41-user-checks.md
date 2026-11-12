# MIG-41 user checks, stage 1 (jobs adapter + AG-02 daily plan), stand 11.11.2026

Agent-side "done" = Node tests only (`npm run check` in `webapp/`). Nothing ran in Apps Script, no real proxy call was made. Stage 1 = job runner + one agent (AG-02, job type `daily_plan`). Not in stage 1: AG-03 review, weekly review, horizon, deload proposal, `api_enqueueJob`/`api_getJob`, `decideProposal`, trigger from `session_finish` (FL-08), replay of the last 4 real weeks.

## Locking (the open question of MIG-40)
`ApiLlm_writeUsage_` takes the script lock and locks are not reentrant. The worker therefore never holds the script lock while calling the gateway: `AgentsCore.tick` = (1) claim + write under the lock, (2) run the job OUTSIDE the lock, (3) re-read the row under the lock and write done/failed only if `JobsCore.holdsLease(stored, claimed)`. Proposals append and LlmUsage write each take their own short lock, never nested. Tested with a fake lock (the run step sees lock depth 0). Not verifiable here: real Apps Script lock behaviour (steps 5 to 7 below).

## Steps (editor, after `node build.mjs` and `clasp push -f`)
1. Prerequisites from `MIG-40-user-checks.md` (ModelRouting incl. an active `AG-02` row, Script properties, `usd_eur`). Check that the live `ModelRouting` has `Task_Key = AG-02`; the seed has no AG-02 fallback (D80), add one if wanted.
2. Tabs `Jobs` and `Proposals` must exist with the columns of `schema/tabs.json` (the job rows are written as plain text on purpose, do not format the columns as dates).
3. Run `jobsStatusLog`: expect `window:0`, `triggers:0`.
4. Run `jobsDailyPlanLog` (a real planner call, a few cents; needs `PlanSessions`/`Exercises` filled). Expect log lines: `enqueue {ok:true, created:true}`, `tick {ran:true, outcome:"done"}`, `proposal {status:"pending", ...}`. Jobs row: `Status done`, `Result_Ref = PR_<job id>`. Proposals row: `Status pending`, `Summary_DE` German, `Validation_Json.passed` true/false (false = warnings present, that is the intended behaviour, not an error). `LlmUsage` gets one row with `Job_ID`.
5. Run `jobsDailyPlanLog` while another editor execution runs `llmBudgetLog` or twice quickly: no `LlmUsage lock busy` error in `AppLog`.
6. Failure paths (optional): clear `LITELLM_KEY` and run again -> job ends `failed` with `NOT_CONFIGURED` after one attempt (permanent code); restore the key.
7. Run `jobsInstallTrigger` -> trigger `jobsTick` every 5 min (ClockTriggerBuilder only allows 1/5/10/15/30; spikes MIG-03 wants >= 2 min). Run `jobsStatusLog`: `triggers:1`. After ~10 min check Executions: ticks short (empty tick ~2,7 s billed), no errors. Remove with `jobsRemoveTrigger` if not wanted yet.
8. Open: (a) real `getLastRow()`/`getRange` behaviour of text-formatted Jobs columns after `setNumberFormat('@')`; (b) whether the Jobs tail window (300 rows) is enough once finished rows pile up (rows are never deleted); (c) the Gate_State format in `Cycle` (JSON or plain mode string both handled).

## Stage 2 (11.11.2026): repair loop, AG-03 review chain, horizon, deload, client job API, replay

Same rule: agent-side "done" = `npm run check` in `webapp/` (new: `tests/agents_stage2_test.js`, `tests/replay_plan_test.js`). Nothing ran in Apps Script, no real LLM or proxy call.

What exists
- Repair loop (`AgentsCore.runPlanner`): hard `validatePlan` failure -> up to `MAX_REPAIRS` (2) repairs back to AG-02 (issues as feedback) -> ONE attempt with `req.skipPrimary` (new field in `LlmCore.call`, starts at the fallback row; no fallback row = NO_ROUTE) -> still failing = pending proposal with blocker warnings (`payload.planner.unresolved`). A gateway error after a first draft also ends as a flagged proposal. A crashed validator is not repaired.
- AG-03 (`ReviewCore.executePlanReview`, job `plan_review`, task `AG-03`): chained by `executeJob` through `env.enqueueJob('plan_review', {proposalId}, 'rev-<proposalId>')`. Trigger (`ReviewCore.reviewState`): horizon always; daily when repaired, fallback used, or validatePlan soft warnings (the own `est_min_mismatch` hint does not count); never after an unresolved hard failure. The review is written into `Validation_Json.review` (+ Summary_DE, Rev+1) of a still-pending proposal; plan and Status are never touched. `accept` on a failed validatePlan becomes `revise`. `revise` enqueues one re-plan job (`rev2-<proposalId>`, findings in params, revisions are not revised again). `reject` sets `review.offered=false`.
- `horizon_update` (scope horizon, validated week by week Fri-Thu; later weeks as full weeks) and deterministic deload (`horizon_update` with `params.deload===true`, `Rules.deloadSets`, kind `deload`, no LLM, sets unchanged, a load that cannot be read stays missing with a hint).
- Client API in `Api_jobs.gs` (guard envelope): `api_enqueueJob(type, params, opId)`, `api_getJob(jobId)`, `api_processJobs()`. Allowed client types: daily_plan, horizon_update, weekly_review (plan_review is server-only). FL-08: `api_enqueueJob('daily_plan', {afterDate, afterSessionId, ...})` -> date = next split day after `afterDate`, opId `fl08-<sessionId>` (idempotent). `api_core.js` OP_TYPES untouched (jobs are not offline-queue ops).

Open decisions (not guessed)
1. `weekly_review` is NOT executable: `Proposals.Kind` has no value for a review report (enum: daily_plan, horizon, deload, principle_*, exercise_alias). The job ends `failed DECISION_PENDING` before any LLM call. Options: add Kind `weekly_review` (schema + tabs.json + sheet validation), or store the report elsewhere. Prompt, schema, deload signals and the numeric-traceability check exist and are tested.
2. FL-08 wiring (done server-side, 11.11.2026): `api_batchWrite` calls `ApiJobs_afterFinish_` after releasing the lock for every `session_finish` with status `finished` that was acked or duplicate. It reads the session date from the Sessions row, enqueues `daily_plan` with opId `fl08-<sessionId>` (idempotent, never throws; a failed job is NOT re-created by the hook, and a plan day already in the past is skipped; the user re-requests via `api_enqueueJob`). The client may still call `api_enqueueJob` (same opId, no second job) and must fire `api_processJobs` and poll `api_getJob`. User check: finish a session on the live app, then Jobs has one row `fl08-<Session_ID>` (Status queued/running/done within 5 min via the trigger).
3. `revise`/`reject` have no Status value: stored as `review.verdict` / `review.offered=false` inside Validation_Json, the client inbox must render it. A review job that fails permanently leaves `review.state='queued'` (no sweeper).
4. e1RM trend and body/nutrition tables for AG-04 are not assembled by any loader yet.
5. Each planner attempt has `maxTotalMs` 90 s; 4 attempts + review can exceed the 6 min Apps Script execution limit: the lease (5 min) then expires and the idempotent retry applies. Consider a per-job deadline.

User checks (editor, after `node build.mjs`, `clasp push -f`)
- Live `ModelRouting` has active rows for `AG-02` (order 1 and 2 = planner, planner-fb) and `AG-03` (reviewer, reviewer-fb). The seed (`migration/make_model_routing.py`) has them; confirm the live sheet.
- Run `jobsDailyPlanLog`, then check the proposal row: `Validation_Json.review.state` is `not_needed`, `queued` or `skipped_hard_fail`; if `queued`, run `jobsTick` once more (or wait 5 min) and check `review.state='done'` and the Summary_DE prefix.
- Enqueue a horizon job (`api_enqueueJob('horizon_update', {date:'<today>'}, '<8+ char key>')` from a web app console call) and a deload job (`deload:true`): expect pending proposals of kind `horizon` / `deload`; for the deload compare 3 rows by hand (weight -20 %, sets unchanged). `ApiJobs_loadDeloadInput_` (Rules.lastLoad row shape: fields `Weight`, `Reps`) is UNVERIFIED in Apps Script.
- `api_enqueueJob` twice with the same opId: same jobId, `created:false`. `api_getJob` returns status and a proposal summary, no params.
- The replay test uses a fake LLM: real planner quality (repair rate target < 15 %, 04 eval cases) is measured only with live calls.

## Stage 2 review round (fixes)
- Gate now fails CLOSED: Cycle key `Gate_State` must exist with `none` (or JSON `{"mode":"none"}`); a missing or unreadable value is mode `unknown` and blocks planning (GATE_BLOCKED, no LLM call). USER CHECK: confirm the live Cycle tab has `Gate_State`.
- Deload loads: machine/cable loads count only at the asked gym (needs `Gym_Bound` on the Exercises rows, else equipment type decides, else the load stays missing). `Plate_Step_Kg` is passed through. USER CHECK: deload proposal for a gym with a cable exercise logged only elsewhere shows the hint.
- FL-08: a failed job can be requested again (opId suffix -r2, -r3); an over-limit proposal fails permanently with PAYLOAD_TOO_LARGE; runPlanner stops starting paid attempts after about 4 min.

## Weekly review = Proposals.Kind `report` (D82, user-confirmed 11.11.2026)
- Open decision 1 above is closed: `weekly_review` writes ONE read-only Proposals row `Kind=report` (Payload = German review + code tables, nothing to apply, no review chain; a number not found in the tables is kept with a blocker warning). Open item 4 is closed for the sources that exist: e1RM per anchor/gym/week (Sets + `Rules.e1rm`), BodyMetrics (last 4 weekly packages), Readiness codes (deload signals). A source without rows is listed in `payload.missing`.
- LIVE SHEET (import never updates existing tabs, so this is manual): open the live `Proposals` tab -> select column `Kind` (column B, rows 2 to end) -> Data -> Data validation -> edit the list rule -> add `report` to the list (daily_plan, horizon, deload, principle_param, principle_text, principle_logic, exercise_alias, report) -> Save. Without it the append of a report row is rejected or flagged by the sheet.
- `webapp/schema/kit/Code.gs` embeds tabs.json (SCHEMA_JSON): regenerate with `node schema/build_kit.js` once the other session's uncommitted kit/importCsv changes are committed (not touched here).
- USER CHECK: enqueue a weekly_review job, run a tick, confirm the Proposals row (Kind report), `Gate_State=none`, and that the Sets/BodyMetrics/Readiness column names read correctly (UNVERIFIED in Apps Script).

## Decisions 12.11.2026 (user)
- Item 1: Kind added, shipped as `report` (D82). Nothing further.
- Item 2 (FL-08 wiring): deferred to MIG-43; the server hook stays as built, client wiring comes with MIG-43.
- Item 3: accepted (revise/reject live in `Validation_Json.review`, client inbox renders it).
- Item 4: closed (e1RM, BodyMetrics, Readiness loaders exist, see D82 section).
- Item 5: implemented. One deadline per job execution: claim time (Started_At) + 270 s (`AgentsCore.JOB_DEADLINE_MS`), enforced by `deadlineCall` around every gateway call: cap = min(own cap, remaining - 15 s), no call starts with < 30 s left (TIME_BUDGET: planner = flagged proposal, other jobs retry). 270 s < lease 300 s < Apps Script limit 360 s. Replaces the 240 s planner budget.
