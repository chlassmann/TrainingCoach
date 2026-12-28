# 09 Plan generator (MIG-35, deterministic core, optional daily LLM review)

Status: contract for two parallel workstreams. Decisions from the user (10.11.2026): planner is part of P3; deterministic; replanning inputs are time, gym/equipment, readiness, shifted days; evidence research stays offline (Claude Code monthly review) and only arrives as data/rule changes; time cuts are PROPOSALS the user approves; free exercise choice waits for P4.

## Terminology since Phase 6 (23.12.2026): PlanSessions = "exercise templates"
`PlanSessions` is documented as the **exercise templates** tab (Übungsvorlagen): per session type a latest-date-wins list of exercise lines the generator uses as a skeleton. The tab name stays `PlanSessions` (no rename in `tabs.json`, `ApiPlan_readPlanInputs_` and `api_formCatalog` still read it by that name); older sections below keep the historic wording. It is optional input, not a hard dependency: when a session type has no template (`pickTemplate` -> null) `planDay` builds the day from the exercise pool (up to 4 usable `Is_Anchor` exercises of the unit, THEN one gym-available exercise per core group not yet covered, at most 6 picks in total; unit scope = lower vs non-lower from Config `plan.lower_muscles`, Pull/Push/Upper are not told apart) and returns `source:'pool'` with warning `no_template_pool` (`pool_thin` when fewer than 2 picks, `pool_unit_unscoped` when `plan.lower_muscles` is empty). `PLAN_FAILED` remains for an empty pool (nothing available at the gym) and for a unit type the planner does not know (e.g. Cardio) without a template. HorizonTargets stay an optional prior (user decision 5): with HorizonTargets rows, sets are grown from the whole pool toward the targets. D207: a unit without any template covers the catalogue muscles of its unit scope in `planWeek`, so pool days receive week targets and grow from the pool (`source:'weekplan'`); every day also carries per-group `limits`, so no group (with or without an open gap) passes its week maximum. Limitation: Pull/Push/Upper are not told apart in the scope yet, and `planWeek` does not yet size targets by the session's time budget (time-fit proposals handle overruns).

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
input = { date, sessionType?, gymId, timeBudgetMin, templates: PlanSessionsRow[], exercises, exerciseMuscle, gymEquipment, gyms, prefs,
          weekRows (logged sets of the current Fri-Thu week), weekPlan (D179: the week's outlook plan [{date,type,gymId,minutes}], null = unknown),
          accepted: string[] /* proposal ids the user approved */ }
proposals[i] = { id, kind: 'time_cut'|'swap'|'superset', exerciseId, label (German), minSaved, weekImpact: {group: delta}, reason }
plan = runner Plan typedef (client/runner.js lines 11-19), load-free
```
- Base plan = template filtered for availability; unavailable exercise -> `swap` proposal (derived alternative) or, if none, it stays flagged `unavailable` (never silently dropped).
- Time fit: if `estimateMinutes` > budget, produce proposals in CLAUDE.md order: (1) iso into superset, (2) cut sets of the group with the largest week buffer (`volumeWeek` + corridor). Apply only proposals whose id is in `accepted`. Never cut silently.
- Shifted day: when `sessionType` is absent, take the next not-yet-logged session of the rotation Pull, Push, Legs A, Upper, Full Body from `weekRows`.
- Result must pass `validatePlan`; its issues/warnings are returned.
- Acceptance is property-based, not equality with the hand-made plan: every exercise available at the gym, validatePlan ok, preferences respected, unequal supersets follow the round rule. Case: Sheraton Lower A (10.11.) and Elz Pull (13.11.).

## Target-driven build (D103/D104 mechanics; D206: no HorizonTargets tab)
The `HorizonTargets` tab (TAB-34) was removed by D206 (never filled in the live sheet; retired id). The build mechanics of D103/D104 stay and now take their targets from the week plan (D179): when the day has targets, `planDay` builds the items from them instead of replaying the template (`source:'weekplan'`); otherwise it uses the latest template (`source:'template'`, warning `no_horizon`).
- Pool: earlier templates of the session type (this gym first, newest first) + catalogue anchors (`Is_Anchor`), filtered by availability and mapping.
- Targets are fractional sets (direct 1.0, indirect 0.5), clamped to min(session cap 11, week corridor max minus logged week sets); calves to the weekly cap.
- Grow/shrink one set at a time, largest gap first; max 5 sets per exercise, top-set floor 2.
- Variety: one non-anchor accessory per session may be swapped for a pool exercise with the same direct muscles; deterministic djb2 hash of `weekStart|sessionKey|gymId`.
- Warnings: `horizon_clamped`, `horizon_unfillable`, `no_horizon` (codes kept for the client).
- Swap proposals, `dissolveInvalid`, calf/leg-press pairing, time fit and `validatePlan` are unchanged and run after the build.

## Automatic split (D208)
`Api_plan.gs` builds the week's training days (Cycle.split_json weekdays overlaid with OutlookDays) and, when Config `plan.split_by_days` exists, `PlanCore.assignSplit` gives them the sequence for their count (outlook override / logged session = fixed, keeps its type). Units: Pull, Push, Legs A (alias Legs), Upper, Full Body, FB Push, FB Pull, Lower, Gaps; a trailing A/B/C is a variant of the unit (different pool order and variety key). Config `plan.unit_groups` names each unit's muscle groups for template-free planning. Mapping and research: `docs/webapp/research/2026-12-split-auswahl.md`; decision D208.

## Week planning at week start (D179, supersedes D175/D176)

The week is planned AS A WHOLE from the outlook, not re-derived before every session: `PlanCore.planWeek(input, params)` (pure, deterministic) takes `input.weekPlan` = the week's outlook plan (`[{date,type,gymId,minutes}]`, Cycle.split_json days overlaid with OutlookDays, built in `Api_plan.gs`) and `input.date` as the reference day (days before it are already logged). The week's open muscle gaps (`corridor.target.min` capped at the group's week cap, minus logged week volume) are distributed over the planned sessions whose unit template COVERS the group (direct muscles of the unit's template pool) - a session never receives a target for a group its unit does not cover, so units are never mixed inside one session (no Lower+Upper in one session, no extra sets stuffed into a single exercise to cover a group).

- Coverage (D207): the unit's template pool, or, without any template of the unit, its catalogue scope (`unitScopeFits`).
- Limits (D207): every day carries `limits[g]` for every covered group = own target + minutes-weighted share of the week room left after all targets, clamped by `session.group_cap`; `planDay` trims every group above its limit (also without an open gap).
- Gap = need, capped by the week-cap room (D206: no per-day base from HorizonTargets any more); split proportionally to the day's minutes (equal without minutes) (fractional sets) over the covering days, clamped per day by `session.group_cap`; leftovers go to later covering days, the rest is reported.
- Warnings: `week_gap_open` (no remaining planned session covers the group, or caps leave a residual) - gaps are reported, never stuffed into an unrelated session.
- `planDay` reads its day out of the week plan (`source:'weekplan'`; targets through `fromTargets`, because the week plan already balanced the whole week). No session type given -> the outlook decides today's unit (fallback: the blind rotation order). Without an outlook: the plain template (`source:'template'`, warning `no_horizon`) - no per-session gap fill.
- The D175/D176 machinery (last-session gap closing, `weekGapFill`/`gapfill`, warnings `week_gap_close`/`week_gap_fill`, `session:<key>` proposals) is removed.
- Availability/swap proposals, superset rules, rest rules, time-fit proposals and `validatePlan` run unchanged after the build.

## Frozen week plan (D209)
The week plan is computed once per week and stored in the `WeekPlan` tab (TAB-41, one row per `Week_Start`, `Plan_Json` = `{weekPlan:[{date,type,gymId,minutes}], planWeek:{...}}`). `ApiPlan_buildInput_` (phase 1, `ApiPlan_freezeLoad_`) builds the key with `PlanCore.weekInputHash` (OutlookDays rows of the week: Date, Training, Gym_ID, Time_Budget_Min, Session_Type_Override; plus Config `plan.split_by_days` and `plan.unit_groups`) and asks `PlanCore.freezeDecision`:
- **Reuse** when the row of the week exists, the key is equal and `Plan_Json` is usable: the stored split replaces the live one and `input.frozenWeek` carries the stored `planWeek`; `planDay` reads its day out of it and does not call `planWeek`. `api_weekPlan` (popup) uses it too.
- **Recompute + upsert** (Rev+1) on a new week (`new_week`), a changed outlook part (`outlook_changed`), a changed config part (`config_changed`) or an unusable row (`invalid_stored`). Phase 2 (`ApiPlan_freezeApply_`) runs `planWeek` and writes the row under the script lock.
- Not triggers: logged sessions, readiness, learning, catalogue/template/preference changes. Live safety limits in `planDay` (week cap, corridor max, rest rules) still apply on top of the frozen targets.
- Fail-soft: no `WeekPlan` tab -> warning `week_freeze_off`; lock busy / write error / over 49000 chars -> warning `week_freeze_unsaved`; in both cases the week is planned live as before D209.
- Outlook override (D208): override fields are in the key, so an edit recomputes; an explicit client parameter for one session still wins.
- LLM review: `PlanReviewCore` (PROMPT_VERSION 4) adds `ctx.frozen_week` (`{weekStart, rev, reason, days:[{date, sessionType, targets}]}`) and tells the reviewer to judge the day against the frozen week targets without proposing a whole-week redistribution.

## Server adapter (`server/Api_plan.gs`, untestable I/O)
`api_planDay(params)` reads tabs through `Api_ss_`, calls `PlanCore.planDay`; `api_bootstrap` fills `session` with the base plan for today (no proposals applied). Owner guard like the other endpoints. Failure -> envelope `retryable`.

## Daily context review and revision (D186-D188, gated by D205)
D205: the review path below runs only on a deviation. `PlanReviewCore.reviewNeed` skips it (no AG-03, no revision, no AG-02; the plan carries `llmReview.reason='no_deviation'`) when a week-plan day exists, readiness is at baseline (sleep A/B, freshness 1/2, no pain flag), the gate is present and ok (a missing gate or branch is the deviation `no_safety_gate`), and gym, time budget and session type equal the plan; any deviation, a missing week plan or a failed deterministic validation runs it.

After the readiness check-in, the client sends `readiness` and gate context with `api_planDay` and forces a fresh request. Only this path calls `PlanReviewCore.review`: the deterministic candidate is compacted together with up to 10 completed sessions from the bounded history window, today's readiness, 10 outlook calendar days, week-after volume and preferences. Open/future sessions and superseded/deleted sets are hidden; ordinary skips and warm-ups are labelled separately and never counted as working sets; truncation is explicit. The existing AG-03 route reviews the context synchronously with a 6 s budget before the response is returned. The client renders `llmReview` before the exercise list and includes readiness in the stale-plan key.

AG-03 remains advisory: it cannot edit the plan, apply readiness, lift a safety block or override `validatePlan`. D187 requires an explicit experienced-coach approval assessment (`coachApproval`, prompt version 3), rendered as `Coach-Urteil (KI)` before the exercises; it is not a human approval. Under D188 a hard deterministic failure first triggers a deterministic rebuild with the time-fit chain and first swap per unavailable exercise instead of ending at `hard_fail`. A valid result goes to AG-03. On revise/reject, or when the hard failure remains unresolved, one bounded synchronous AG-02 planner run receives the draft, findings and the same daily context. Its rows are converted to a synthetic latest template, rebuilt and validated by `PlanCore.planDay`, repaired deterministically if needed, and reviewed once more by AG-03. Only a revised result with `revision.state='approved'` (code pass plus coach accept) can start; an unresolved revision shows the German reason and disables start. This automatic repair changes only the returned suggestion, never a stored PlanSessions row, and the user still taps Start; it is the explicit D188 exception to the older proposal-only time-fit wording above.

No readiness, a safety block/needs-answers or (D205) no deviation from the week plan means no LLM call. An initial gateway/budget/schema failure returns the deterministic plan with an explicit German „nicht KI-geprüft“ notice (D29); a failure during an already started revision instead leaves it unresolved and blocked. Successful reviews are deduplicated as `plan_day_review`, successful planner answers as `plan_day_planner`, and terminal approved/negative revisions as `plan_day_revision` in `OpsDedup`. Failed calls and transient revision failures are not cached as terminal results; payloads over 45000 chars are not cached. See `decided_rules.md` D186-D188 and `handoff/d186-daily-plan-review-user-checks.md` for the live check.

## Import (offline, migration style)
Python/Node script parses the Markdown plan tables into `PlanSessions` rows (Plan_Kind horizon, Pos=0 header; P4: the `PlanHorizon` header tab is gone — the `Horizon_ID` stays a plain batch label), maps names via `ExerciseAlias`, FAILS LOUDLY on unmapped names. No Markdown parser in Apps Script. Real files as test fixtures.

## Out of scope (P4)
Free exercise choice outside the allowlisted AG-02 catalogue, automatic evidence research, new schema columns.
