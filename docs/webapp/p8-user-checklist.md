# P8 — manual steps (not doable from the dev machine)

Waves A–C are in code (see `git log --grep "p8"`). These steps touch the live Sheet / Apps Script:

1. **RuleParams (live tab)**: `backoff.sets` → 3, `top.reps.min` → 3, `top.reps.max` → 5, add `loadcheck.step_pct` = 8, remove `loadcheck.max_changes`. Seed changes do not sync to live rows.
2. **Movement patterns**: re-run `migration/make_upload_files.py` (needs the local legacy data), upload `exercises_movement_pattern.tsv` to the Exercises tab. P8 added squat/lunge/hinge/hip_extension tags; `EX_back_squat` is not in the import, so tag it by hand if present.
3. **Friday trigger**: in the Apps Script editor run `weekPlanInstallTrigger` once (Friday 04:00). `weekPlanRunNow` tests it; `weekPlanRemoveTrigger` removes it.
4. **Verify in the app**: Ausblick → "Deload starten" (two taps) → proposal appears in the week; a week plan shows top sets per pattern with 3 back-offs; a proposal accepts without "ungültig".

## Known gaps (deferred)
- Pre-session readiness check: the existing re-plan on gym/budget/readiness change covers it; no explicit "same as approved week plan" comparison.
- Week-start job is a plain `horizon_update` proposal; whether it surfaces at app start (vs. only the inbox) is unverified.
- The time-fit chain can still cut a top-set below its shape as a last resort; a weekly-minimum pattern can be missed if its only promoted item fails funding.
- A failed week-start/deload job blocks re-enqueue for the same opId (no retryFailed).

## Max-Load messen (new baseline)
Usage: open a single exercise in the runner, tap "Max-Load messen", enter one heavy set (kg, 1-5 reps, RIR), "Faktor berechnen" shows the factor (new e1RM / old e1RM of the last 28 days), "Skalierung speichern" writes it. Earlier working weights of that exercise are then multiplied by the factor (rounded to 0.5 kg) wherever they are read from history.
- Stored as one ChangeLog row (Entity `exercise`, Action `update`, After_Json `kind: load_scale`); no schema change. Redeploy the Apps Script project so `Api_loadscale.gs` is live.
- Limits: the factor must be 0.5-2.0; one scale per exercise and day; no undo (a wrong value needs a correcting scale on a later day); only the last 2000 ChangeLog rows are searched for scales.
- The new loads show up after the next app load (bootstrap is cached); sets already in the open session are unchanged.
- Scaled weights round to the exercise's `Plate_Step_Kg` (0.5 kg if unset). Weekly review, deload, e1RM trend and bootstrap all read the scaled history; other LLM inputs (e.g. NL input context) still see raw history.
- Gym-bound (machine) exercises have no "Max-Load messen" button: a scale applies to every gym, which would be wrong for different machines.
- Sets logged on the measuring day are not rescaled and are not part of the old baseline (the baseline is the 28 days before).
- Not verified on the dev machine: live Sheet / Apps Script / UI behaviour.
