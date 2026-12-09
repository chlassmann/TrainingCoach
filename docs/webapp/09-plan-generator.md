# 09 Plan generator (MIG-35, deterministic, no LLM)

Status: contract for two parallel workstreams. Decisions from the user (10.11.2026): planner is part of P3; deterministic; replanning inputs are time, gym/equipment, readiness, shifted days; evidence research stays offline (Claude Code monthly review) and only arrives as data/rule changes; time cuts are PROPOSALS the user approves; free exercise choice waits for P4.

## Facts found (do not re-derive)
- `PlanSessions` has no alternatives column and no technique/Evidence_Note column. No schema change in P3 (user did not approve one): use `Notes`.
- Alternatives are DERIVED: same direct muscles (`ExerciseMuscle` role=direct), present at the gym (`GymEquipment.Present`, `Gyms.Equipment_Class`, `Has_Rack`), allowed by `Preferences` Rule_Json. Offered only as proposals.
- `GymEquipment` seed holds Sheraton rows (`migration/gym_equipment_seed.csv`, Life-Fitness-Liste 10.11.2026): no barbell, no leg curl, no leg extension (not on the list, user confirmed 10.11.2026), no hip thrust; DB up to 25 kg. `Present=yes` rows are inventory: Sheraton is class `basic`, so `availability()` is decided by the `no` rows alone (test in `webapp/tests/server_plan_test.js`). Sheraton facts live in `data/preferences.md` prose; keep both in sync (test `TestSheratonEquipmentSeed`).
- Runner (`client/runner.js`) and safety (`client/safety.js`, `safetyOwnsReadiness:true`) own readiness. `planDay` must NOT apply `applyReadiness` (C3 would cut twice). Loads are computed by the runner (`lastLoad`/`nextLoad`): plan output is load-free.
- Session templates: the latest full table per session type in `data/plan_horizon.md` only (Pull, Push, Legs A Elz, Legs A gym100, Upper, Full Body, Lower A and Full Body Teil 2 Sheraton). `data/next_session_plan.md` is overwritten after every log, so the importer never reads it (test `test_templates_do_not_depend_on_next_session_plan`). Future weeks are one-line prose; the generator picks a template by session type + gym. Sheraton Teil 2 is typed `Other` (short unit): a Sheraton Full Body day has no own template and falls back to the Fitness First one (warning `template_other_gym`, availability-filtered); `Other` never borrows another gym's table.
- Supersets: the exercise with MORE sets starts the round, the other drops out of later rounds (`PlanRound.solo`). Calf Raise pairs with Leg Press when Leg Press is in the session. Side raise in a superset only with dumbbells. Leg Extension/Leg Curl at gym100 not in a superset. All in `Preferences`/`data/preferences.md`.

## planDay contract (`webapp/server/plan_core.js` -> `dist/PlanCore.gs`, pure, Node-testable)
```
planDay(input, params) -> { ok, plan, proposals, estMin, weekAfter, validation, warnings, err? }
input = { date, sessionType?, gymId, timeBudgetMin, templates: PlanSessionsRow[], exercises, exerciseMuscle, gymEquipment, gyms, prefs,
          weekRows (logged sets of the current Fri-Thu week), accepted: string[] /* proposal ids the user approved */ }
proposals[i] = { id, kind: 'time_cut'|'swap'|'superset', exerciseId, label (German), minSaved, weekImpact: {group: delta}, reason }
plan = runner Plan typedef (client/runner.js lines 11-19), load-free
```
- Base plan = template filtered for availability; unavailable exercise -> `swap` proposal (derived alternative) or, if none, it stays flagged `unavailable` (never silently dropped).
- Time fit: if `estimateMinutes` > budget, produce proposals in CLAUDE.md order: (1) iso into superset, (2) cut sets of the group with the largest week buffer (`volumeWeek` + corridor). Apply only proposals whose id is in `accepted`. Never cut silently.
- Shifted day: when `sessionType` is absent, take the next not-yet-logged session of the rotation Pull, Push, Legs A, Upper, Full Body from `weekRows`.
- Result must pass `validatePlan`; its issues/warnings are returned.
- Acceptance is property-based, not equality with the hand-made plan: every exercise available at the gym, validatePlan ok, preferences respected, unequal supersets follow the round rule. Case: Sheraton Lower A (10.11.) and Elz Pull (13.11.).

## Horizon-driven build (D103, D104)
`input.horizon` = `HorizonTargets` rows (TAB-34). When the week (Friday of `date`) and session type have rows, `planDay` builds the items from them instead of replaying the template (`source:'horizon'`); otherwise it falls back to the latest template (`source:'template'`, warning `no_horizon`).
- Pool: earlier templates of the session type (this gym first, newest first) + catalogue anchors (`Is_Anchor`), filtered by availability and mapping.
- Targets are fractional sets (direct 1.0, indirect 0.5), clamped to min(session cap 11, week corridor max minus logged week sets minus the targets of the other not-yet-logged sessions); calves to the weekly cap 8.
- Grow/shrink one set at a time, largest gap first; max 5 sets per exercise, top-set floor 2.
- Variety: one non-anchor accessory per session may be swapped for a pool exercise with the same direct muscles; deterministic djb2 hash of `weekStart|sessionKey|gymId`.
- Warnings: `horizon_clamped`, `horizon_unknown_muscle`, `horizon_bad_target`, `horizon_unfillable`, `no_horizon`.
- Swap proposals, `dissolveInvalid`, calf/leg-press pairing, time fit and `validatePlan` are unchanged and run after the build.
- Seed: `python -I migration/make_horizon_seed.py` -> `migration/out/HorizonTargets.csv`.

## Week gap closing (D175)

The app plans the week so that every core muscle group reaches `corridor.target.min` by week end; the LAST planned session of the week closes the remaining gaps instead of following the hard-wired split blindly. "Last session" = at most one planned session type of the Fr-Do week not yet logged (planned types = the week's HorizonTargets rows, fallback the full rotation; logged = `weekRows`).

- No session type given: the rotation unit whose templates cover the most open gaps (direct muscles, capped at the open need) is picked over the blind rotation order; warning `week_gap_close` when the pick changes the unit. The rotation-complete gap pick is unchanged.
- Fixed type (split/outlook) on the last session: a `session:<key>` proposal offers the switch when another unit covers the gaps strictly better; applied only when its id is in `accepted`.
- Content: on the last session the horizon targets are raised to the residual week gaps (targetMin - logged - reserve of the other not-yet-logged sessions - own target). No HorizonTargets rows for the session -> targets synthesized from the gaps (`source:'gapfill'`, warning `week_gap_fill`). Fills run through the existing clamps (week cap / corridor, session cap, max 5 sets, top-set floor 2) and the time-fit proposals; nothing is cut silently.

### Outlook-aware rest-of-week check (D176)

`input.weekPlan` = the week's outlook plan (`[{date,type,...}]`, split days overlaid with OutlookDays, built in `Api_plan.gs`); before EVERY session the remaining week is checked:

- The outlook decides whether today is the last session of the week (no planned training day after today).
- A gap is filled by the current session only when the later planned sessions cannot cover it: open gap (corridor target capped at the group's week cap, minus logged) - reserve (horizon targets of the other not-yet-logged sessions) - template coverage of later planned sessions without horizon rows - own horizon target. On the last session reserve/cover are zero, so the D175 behavior is unchanged; fill runs only when the rest of the week is known or today is last.
- Same clamps and time-fit proposals as above; warning `week_gap_fill` says whether it is the last session or the rest of the week does not cover the gap.

## Server adapter (`server/Api_plan.gs`, untestable I/O)
`api_planDay(params)` reads tabs through `Api_ss_`, calls `PlanCore.planDay`; `api_bootstrap` fills `session` with the base plan for today (no proposals applied). Owner guard like the other endpoints. Failure -> envelope `retryable`.

## Import (offline, migration style)
Python/Node script parses the Markdown plan tables into `PlanHorizon`/`PlanSessions` rows (Plan_Kind horizon, Pos=0 header), maps names via `ExerciseAlias`, FAILS LOUDLY on unmapped names. No Markdown parser in Apps Script. Real files as test fixtures.

## Out of scope (P4)
LLM planner AG-02, free exercise choice, automatic evidence research, new schema columns.
