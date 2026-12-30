# P8 — manual steps (not doable from the dev machine)

Waves A–C are in code (see `git log --grep "p8"`). These steps touch the live Sheet / Apps Script:

1. **RuleParams (live tab)**: `backoff.sets` → 3, `top.reps.min` → 3, `top.reps.max` → 5, add `loadcheck.step_pct` = 8, remove `loadcheck.max_changes`. Seed changes do not sync to live rows.
2. **Movement patterns (historical manual step)**: the old `migration/make_upload_files.py` generator is retired. The checked-in `docs/webapp/handoff/upload/exercises_movement_pattern.tsv` remains an input to `webapp/schema/build_kit.js`; review edits to that file and rebuild the kit rather than restoring the legacy importer.
3. **Friday trigger**: in the Apps Script editor run `weekPlanInstallTrigger` once (Friday 04:00). `weekPlanRunNow` tests it; `weekPlanRemoveTrigger` removes it.
4. **Verify in the app**: Ausblick → "Deload starten" (two taps) → proposal appears in the week; a week plan shows top sets per pattern with 3 back-offs; a proposal accepts without "ungültig".

## Known gaps (deferred)
- Pre-session readiness check: the existing re-plan on gym/budget/readiness change covers it; no explicit "same as approved week plan" comparison.
- Week-start job is a plain `horizon_update` proposal; whether it surfaces at app start (vs. only the inbox) is unverified.
- Fixed (C3): the time-fit chain no longer cuts a top set below its form; if the time limit still cannot be met the plan carries the warning `topset_time_unfit`. A weekly-minimum pattern whose promotion fails at funding falls back to another candidate, else warns `topset_week_min_missed`. A failed week-start/deload job can be re-enqueued (`retryFailed`, opId gets a `-r2` suffix).

## Max-Load messen (new baseline)
Usage: open a single exercise in the runner, tap "Max-Load messen", enter one heavy set (kg, 1-5 reps, RIR), "Faktor berechnen" shows the factor (new e1RM / old e1RM of the last 28 days), "Skalierung speichern" writes it. Earlier working weights of that exercise are then multiplied by the factor (rounded to 0.5 kg) wherever they are read from history.
- Stored as one ChangeLog row (Entity `exercise`, Action `update`, After_Json `kind: load_scale`); no schema change. Redeploy the Apps Script project so `Api_loadscale.gs` is live.
- Undo: the Max-Load dialog has "Letzte Skalierung rückgängig" (preview, then confirm). It appends a cancelling ChangeLog row (`kind: load_scale_undo`, `cancels` = Change_ID of the scale, `Change_ID` prefix `CHG_lsu_`); the log stays append-only. After an undo the same day can be measured again (opId suffix `-r2`, `-r3`). Redeploy Apps Script so `api_maxLoadUndo` is live.
- Limits: the factor must be 0.5-2.0; one active scale per exercise and day. All ChangeLog rows are scanned for scales (no 2000-row window); scales are found by the Change_ID prefix `CHG_ls`, so a hand-entered row without that prefix is not seen. No schema change, no manual sheet step.
- The new loads show up after the next app load (bootstrap is cached); sets already in the open session are unchanged.
- Scaled weights round to the exercise's `Plate_Step_Kg` (0.5 kg if unset). Weekly review, deload, e1RM trend and bootstrap all read the scaled history; the plan-review and learning inputs read the scaled history too. NL input sends no set history (only session/exercise ids), so there is nothing to scale; `post_review` sees only the session's own sets and stays raw on purpose.
- Check the scales and scaled weights in the sheet with the Gemini prompt `docs/webapp/sheet-prompts/max-load-scale-gemini.md` (formulas UNVERIFIED in Gemini).
- Gym-bound (machine) exercises have no "Max-Load messen" button: a scale applies to every gym, which would be wrong for different machines.
- Sets logged on the measuring day are not rescaled and are not part of the old baseline (the baseline is the 28 days before).
- Not verified on the dev machine: live Sheet / Apps Script / UI behaviour.
