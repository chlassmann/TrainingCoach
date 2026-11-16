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

## Package C (phone, runner UI; the browser test harness does not cover touch/DOM input)

**C-1. RIR −/+:** open a set. RIR shows "–" until tapped; the first "+" sets the lower end of the target range, "−" the upper end; range 0–5; the target ("Ziel a–b") stays visible and is ticked when the value is inside it. No dropdown. "Satz OK" stays disabled until RIR is chosen.
**C-2. Layout:** "Ziel kg · Wdh. @ RIR" is clearly larger than before (superset: one line per part). "Satz OK"/"Runde OK", "Überspringen" and "Satz/Runde löschen" sit in one row, same width, thumb-sized.
**C-3. Nächste Übung:** finish the last set of an exercise: "Nächste Übung" appears next to "Satz +" and jumps to the next exercise (with open sets). It goes to the next exercise with open sets and wraps around to earlier open ones; not shown while sets are open or when no exercise has open sets left.
**C-4. "Neu":** on a gym-bound machine the checkbox "Neu" sits in the exercise header (right of the name; supersets and non-gym-bound exercises have none) (no more "Gerät bekannt/neu"). Tick it, log a set: the row is saved with `New_Device` = TRUE and the note about calibration appears. Untick: later sets are FALSE.
**C-5. Narrow screen (375 px):** the RIR line ("✓ Ziel 0–1" beside the value), the three-button row (also "Korrektur speichern" / "Abbrechen" / "löschen") and the other `.acts` rows ("Satz +", "↑ früher/↓ später") do not wrap or squeeze. The RIR range is now 0–5: a set logged with RIR 5 is accepted by the sheet.

## Package D

**D-1. PlanSessions: new column `Cue` (D114) – live sheet is never updated by the import.**
1. Open tab `PlanSessions`. Insert one column directly **before `Rev`**, header exactly `Cue`.
2. For every row listed in `docs/webapp/handoff/runner-acd-cue-review.md` (generated from the seed, not typed by hand), matched by `Plan_Item_ID`: **only if the live `Notes` cell equals the column "Notes (original, seed)"**, paste `Cue` and replace `Notes` with "Notes (internal, new)" ("–" = empty). If the live note differs (edited since the import), leave it and note the ID: the cue is then entered by hand.
3. Run `createSchema` once: expected = no `header_mismatch` for PlanSessions.
4. Skim the rows with a cue first; a wrong split only changes what the runner shows.

**D-2. Upload the complete `webapp/dist/*.gs` bundle** (never partial). `Api_plan.gs` hands PlanSessions rows to the planner as whole header-keyed objects (checked by reading, not run in Apps Script), so `Cue` needs no code change there; without D-1 the runner simply shows no cue.

**D-3. Phone, runner:**
- An exercise with a cue (e.g. Seated Cable Row) shows the cue line under the name; the internal note is only behind the collapsed "Interne Notiz". On a superset the cue line names its part ("Seated Row: Volle Dehnung vorn | Face Pull: …").
- Superset: log all rounds of A2 (fewer sets than A1), then A1 continues alone: the card says "Runde n · nur A1", logging saves only that part.
- "Satz + A1" / "Satz + A2" add one extra set to that part only (row text "solo A2"); "Runde +" adds a full round. Reload mid-session: rows and solo state persist.
- "Training abschließen": "x von y geplanten Sätzen" counts sets per part (a full superset round = 2, a solo round = 1).
