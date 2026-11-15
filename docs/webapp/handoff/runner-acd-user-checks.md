# runner-acd: user checks (A progression, C runner UI, D data model)

Everything here is only provable in the live sheet / Apps Script / on the phone. IDs below were generated from `migration/out/Exercises.csv` (`python -I migration/import_history.py`), not typed by hand.

## Package A

**A-1. Exercises: two new columns (D112) – live sheet is never updated by the import.**
1. Open tab `Exercises`. Insert two columns directly **before `Rev`** (the last column), headers exactly `Pull_Pattern` and `Overhead_Triceps`.
2. `Pull_Pattern` (enum vertical|horizontal), set per row:
   - vertical: `EX_lat_pulldown`, `EX_unilateral_cable_lat_pulldowns`, `EX_unilateral_lat_pulldown_maschine_gewicht_gesamt`, `EX_weighted_pull_ups_or_lat_pulldowns`
   - horizontal: `EX_barbell_rows`, `EX_close_grip_dumbbell_rows`, `EX_machine_rows_chest_supported_or_seated`, `EX_seated_cable_row`, `EX_t_bar_rows`
3. `Overhead_Triceps` = TRUE: `EX_overhead_cable_triceps_extension`, `EX_overhead_dumbbell_triceps_extension`, `EX_overhead_triceps_extension_einarmig_kh`, `EX_overhead_triceps_extension_kh`
4. Run `createSchema` once afterwards: expected result = no `header_mismatch` for Exercises (before step 1 it reports one and leaves the tab untouched; the app keeps working because it reads by header name).
5. Expected: a week plan (`validatePlan` kind=week) no longer warns `no_vertical_pull` / `no_horizontal_pull` / `no_overhead_triceps` when the week has such exercises.

**A-2. Upload the complete `webapp/dist/*.gs` bundle** (never partial; pitfall "bundle partially uploaded"). `Api.gs` now passes `Pull_Pattern`/`Overhead_Triceps` into the exercise map; no test covers the Apps Script side.

**A-3. Runner, real history (phone):** open a Pull day in the runner.
- Superset parts (e.g. Seated Row + Face Pull) show their own "Ziel kg · min–max Wdh. @ RIR a–b" and prefill their own next load/reps (a part at the top of its range gets +1 plate step, reps from the bottom; the other holds and keeps the top reps).
- Top-set exercise: the top set prefills from the last **top** set only; the back-off sets prefill ~88 % of the next top load with 8 reps; after the top set the line "Nächstes Mal Top-Set: +x kg" appears when the top range was reached at RIR ≥ 1.
- An exercise whose history has no RIR logged progresses (D110) instead of holding forever.
