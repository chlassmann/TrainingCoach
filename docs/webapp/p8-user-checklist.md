# P8 — manual steps (not doable from the dev machine)

Waves A–C are in code (see `git log --grep "p8"`). These steps touch the live Sheet / Apps Script:

1. **RuleParams (live tab)**: `backoff.sets` → 3, `top.reps.min` → 3, `top.reps.max` → 5, add `loadcheck.step_pct` = 8, remove `loadcheck.max_changes`. Seed changes do not sync to live rows.
2. **Movement patterns**: re-run `migration/make_upload_files.py` (needs the local legacy data), upload `exercises_movement_pattern.tsv` to the Exercises tab. P8 added squat/lunge/hinge/hip_extension tags; `EX_back_squat` is not in the import, so tag it by hand if present.
3. **Friday trigger**: in the Apps Script editor run `weekPlanInstallTrigger` once (Friday 04:00). `weekPlanRunNow` tests it; `weekPlanRemoveTrigger` removes it.
4. **Verify in the app**: Ausblick → "Deload starten" (two taps) → proposal appears in the week; a week plan shows top sets per pattern with 3 back-offs; a proposal accepts without "ungültig".

## Known gaps (deferred)
- Max-load mode (new baseline, rescale all working weights of an exercise by new/old): not built. Weights derive from set history, so it needs a stored baseline/scale marker first.
- Pre-session readiness check: the existing re-plan on gym/budget/readiness change covers it; no explicit "same as approved week plan" comparison.
- Week-start job is a plain `horizon_update` proposal; whether it surfaces at app start (vs. only the inbox) is unverified.
- The time-fit chain can still cut a top-set below its shape as a last resort; a weekly-minimum pattern can be missed if its only promoted item fails funding.
- A failed week-start/deload job blocks re-enqueue for the same opId (no retryFailed).
