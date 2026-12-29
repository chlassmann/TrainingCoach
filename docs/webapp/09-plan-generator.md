# 09 Plan generator (MIG-35, deterministic core, optional daily LLM review)

Status: contract for two parallel workstreams. Decisions from the user (10.11.2026): planner is part of P3; deterministic; replanning inputs are time, gym/equipment, readiness, shifted days; evidence research stays offline (Claude Code monthly review) and only arrives as data/rule changes; time cuts are PROPOSALS the user approves; free exercise choice waits for P4.

## Catalogue week planning (replaces templates and split rotation)
The planner picks concrete exercises from the catalogue for the whole Fri–Thu week. The user only enters training days, gym and time budget (`OutlookDays`, `Training=yes`). There is no unit-type selection, weekday split or exercise template; `PlanSessions` is only read for the post-review of sessions without a stored plan snapshot (retrofit). Each exercise appears in at most one session per week (`validatePlan` issue `exercise_repeated_in_week`), and history is used to vary exercises between weeks. Design and gates: `2026-12-katalog-wochenplan-big-bang.md`.

## Facts found (do not re-derive)
- `PlanSessions` has no alternatives column and no technique/Evidence_Note column. No schema change in P3 (user did not approve one): use `Notes`.
- Alternatives are DERIVED: same direct muscles (`ExerciseMuscle` role=direct), present at the gym (`GymEquipment.Present`, `Gyms.Equipment_Class`, `Has_Rack`), allowed by `Preferences` Rule_Json. Offered only as proposals.
- `GymEquipment` seed holds Sheraton rows (`migration/gym_equipment_seed.csv`, Life-Fitness-Liste 10.11.2026): no barbell, no leg curl, no leg extension (not on the list, user confirmed 10.11.2026), no hip thrust; DB up to 25 kg. `Present=yes` rows are inventory: Sheraton is class `basic`, so `availability()` is decided by the `no` rows alone (test in `webapp/tests/server_plan_test.js`). Sheraton facts live in `data/preferences.md` prose; keep both in sync (test `TestSheratonEquipmentSeed`).
- Runner (`client/runner.js`) and safety (`client/safety.js`, `safetyOwnsReadiness:true`) own readiness. `planDay` must NOT apply `applyReadiness` (C3 would cut twice). Loads are computed by the runner (`lastLoad`/`nextLoad`): plan output is load-free.
- Session templates: the latest full table per session type in `data/plan_horizon.md` only (Pull, Push, Legs A, Upper, Full Body, Lower A, Full Body Teil 2). `data/next_session_plan.md` is overwritten after every log, so the importer never reads it (test `test_templates_do_not_depend_on_next_session_plan`). Future weeks are one-line prose; the generator picks a template by session type (latest Date wins).
- Supersets: the exercise with MORE sets starts the round, the other drops out of later rounds (`PlanRound.solo`). Calf Raise pairs with Leg Press when Leg Press is in the session. Side raise in a superset only with dumbbells. Leg Extension/Leg Curl at gym100 not in a superset. All in `Preferences`/`data/preferences.md`.

## planDay contract (`webapp/server/plan_core.js` -> `dist/PlanCore.gs`, pure, Node-testable)
```
planDay(input, params) -> { ok, plan, proposals, estMin, weekAfter, validation, warnings, err? }
input = { date, gymId, timeBudgetMin, exercises, exerciseMuscle, gymEquipment, gyms, prefs, substitutions?,
          weekRows (logged sets of the current Fri-Thu week), weekPlan (the week's outlook plan [{date,gymId,minutes}]), frozenWeek?,
          accepted: string[] /* proposal ids the user approved */ }
proposals[i] = { id, kind: 'time_cut'|'swap'|'superset', exerciseId, label (German), minSaved, weekImpact: {group: delta}, reason }
plan = runner Plan typedef (client/runner.js lines 11-19), load-free
```
- Base plan = the day's entry in the week plan (`source:'weekplan'`); an unplanned day is planned alone around the other days' exercises. `unitType`/`sessionType` are derived from the trained muscles.
- Time fit: if `estimateMinutes` > budget, produce proposals in CLAUDE.md order: (1) iso into superset, (2) cut sets of the group with the largest week buffer (`volumeWeek` + corridor). Apply only proposals whose id is in `accepted`. Never cut silently.
- Result must pass `validatePlan`; its issues/warnings are returned.
- Acceptance is property-based, not equality with a hand-made plan: see `webapp/acceptance/`.

## Week planning (`PlanCore.planWeek`, pure, deterministic)
Takes `input.weekPlan` and `input.date` (earlier days are already logged) and returns `{ok, weekStart, days:[{date,gymId,minutes,estMin,exercises:[{exerciseId,sets,kind,supersetGroup,repMin,repMax,targetRir,restSec,structure}],targets}], warnings, weekAfter}`. It distributes the open weekly muscle volume over the days within week caps, session caps, rest rules, preferences, gym equipment and time budget. Unreachable targets are reported as warnings, never forced.

## Frozen week plan (D209)
The week plan is computed once per week and stored in the `WeekPlan` tab (TAB-41, one row per `Week_Start`, `Plan_Json` = `{version:2, weekPlan:[{date,gymId,minutes}], planWeek:{...}}`). `ApiPlan_buildInput_` (phase 1, `ApiPlan_freezeLoad_`) builds the key with `PlanCore.weekInputHash` from the week's OutlookDays rows and a stable fingerprint of all planner inputs: RuleParams, lower-muscle Config, Preferences, Exercises/ExerciseMuscle, aliases, GymEquipment/Gyms, muscle groups and relevant Sets history. A changed input therefore invalidates the frozen week.
- **Reuse** when the row of the week exists, the key is equal and `Plan_Json` is usable: the stored split replaces the live one and `input.frozenWeek` carries the stored `planWeek`; `planDay` reads its day out of it and does not call `planWeek`. `api_weekPlan` (popup) uses it too.
- **Recompute + upsert** (Rev+1) on a new week (`new_week`), a changed outlook part (`outlook_changed`), a changed config part (`config_changed`) or an unusable row (`invalid_stored`). Phase 2 (`ApiPlan_freezeApply_`) runs `planWeek` and writes the row under the script lock.
- **Deviation re-plan (D219):** on reuse, a new deviation (load per muscle group >= `week.replan.load_sets`, readiness flag/C3 today, other gym, session time >= `week.replan.time_min`) re-plans only the days from today on; past days stay frozen; Reason `deviation_*`; key = 3rd segment of `Outlook_Hash`. RuleParams must exist in the sheet (no default).
- The `WeekPlan` write re-reads the key row under the script lock and upserts it, so simultaneous first requests cannot create duplicate rows for the same week. Live safety limits in `planDay` (week cap, corridor max, rest rules) still apply on top of the frozen targets.
- Accepting a daily-plan proposal rechecks that its date is a scheduled training day, every exercise is available at the selected gym, and the estimated duration fits both the day budget and the configured weekday/weekend cap.
- Fail-soft: no `WeekPlan` tab -> warning `week_freeze_off`; lock busy / write error / over 49000 chars -> warning `week_freeze_unsaved`; in both cases the week is planned live as before D209.
- Outlook edit: the edit changes the key, so the week is re-planned from the requested date; earlier days are kept.
- LLM review: `PlanReviewCore` (PROMPT_VERSION 4) adds `ctx.frozen_week` (`{weekStart, rev, reason, days:[{date, sessionType, targets}]}`) and tells the reviewer to judge the day against the frozen week targets without proposing a whole-week redistribution.

## Server adapter (`server/Api_plan.gs`, untestable I/O)
`api_planDay(params)` reads tabs through `Api_ss_`, calls `PlanCore.planDay`; `api_bootstrap` fills `session` with the base plan for today (no proposals applied). Owner guard like the other endpoints. Failure -> envelope `retryable`.

## Daily context review and revision (D186-D188, gated by D205)
D205: the review path below runs only on a deviation. `PlanReviewCore.reviewNeed` skips it (no AG-03, no revision, no AG-02; the plan carries `llmReview.reason='no_deviation'`) when a week-plan day exists, readiness is at baseline (sleep A/B, freshness 1/2, no pain flag), the gate is present and ok (a missing gate or branch is the deviation `no_safety_gate`), and gym, time budget and session type equal the plan; any deviation, a missing week plan or a failed deterministic validation runs it.

After the readiness check-in, the client sends `readiness` and gate context with `api_planDay` and forces a fresh request. Only this path calls `PlanReviewCore.review`: the deterministic candidate is compacted together with up to 10 completed sessions from the bounded history window, today's readiness, 10 outlook calendar days, week-after volume and preferences. Open/future sessions and superseded/deleted sets are hidden; ordinary skips and warm-ups are labelled separately and never counted as working sets; truncation is explicit. The existing AG-03 route reviews the context synchronously with a 25 s budget (issue #141; optional Config `plan.review_budget_ms`, clamped 6-60 s) before the response is returned. The client renders `llmReview` before the exercise list and includes readiness in the stale-plan key.

AG-03 remains advisory: it cannot edit the plan, apply readiness, lift a safety block or override `validatePlan`. D187 requires an explicit experienced-coach approval assessment (`coachApproval`, prompt version 3), rendered as `Coach-Urteil (KI)` before the exercises; it is not a human approval. Under D188 a hard deterministic failure first triggers a deterministic rebuild with the time-fit chain and first swap per unavailable exercise instead of ending at `hard_fail`. A valid result goes to AG-03. On revise/reject, or when the hard failure remains unresolved, one bounded synchronous AG-02 planner run receives the draft, findings and the same daily context. Its rows are converted to a synthetic latest template, rebuilt and validated by `PlanCore.planDay`, repaired deterministically if needed, and reviewed once more by AG-03. Only a revised result with `revision.state='approved'` (code pass plus coach accept) can start; an unresolved revision shows the German reason and disables start. This automatic repair changes only the returned suggestion, never a stored PlanSessions row, and the user still taps Start; it is the explicit D188 exception to the older proposal-only time-fit wording above.

No readiness, a safety block/needs-answers or (D205) no deviation from the week plan means no LLM call. An initial gateway/budget/schema failure returns the deterministic plan with an explicit German „nicht KI-geprüft“ notice (D29); a failure during an already started revision instead leaves it unresolved and blocked. Successful reviews are deduplicated as `plan_day_review`, successful planner answers as `plan_day_planner`, and terminal approved/negative revisions as `plan_day_revision` in `OpsDedup`. Failed calls and transient revision failures are not cached as terminal results; payloads over 45000 chars are not cached. See `decided_rules.md` D186-D188 and `handoff/d186-daily-plan-review-user-checks.md` for the live check.

## Import (offline, migration style)
Python/Node script parses the Markdown plan tables into `PlanSessions` rows (Plan_Kind horizon, Pos=0 header; P4: the `PlanHorizon` header tab is gone — the `Horizon_ID` stays a plain batch label), maps names via `ExerciseAlias`, FAILS LOUDLY on unmapped names. No Markdown parser in Apps Script. Real files as test fixtures.

## Out of scope (P4)
Free exercise choice outside the allowlisted AG-02 catalogue, automatic evidence research, new schema columns.
