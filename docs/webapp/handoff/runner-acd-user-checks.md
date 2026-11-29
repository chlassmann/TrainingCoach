# runner-acd: user checks (A progression, C runner UI, D data model)

Everything here is only provable in the live sheet / Apps Script / on the phone. IDs below were generated from `migration/out/Exercises.csv` (`python -I migration/import_history.py`), not typed by hand.

## Automatic live-sheet migration (replaces the manual steps A-1, D-1 and the BodyMetrics header paste)

`webapp/schema/kit/Code.gs` now contains `migrateLiveDryRun` and `migrateLiveApply` (source `webapp/schema/migrateLive.js`, values from `docs/webapp/handoff/upload/*.tsv`). Use them in the throwaway Apps Script project where `TEST_SS_ID` already points at the live sheet (same as `importApply`); paste the regenerated `kit/Code.gs` over the old one first.
1. Run `migrateLiveDryRun`, read the log: per tab the column to insert, columns to drop (and how many values they hold), rows to change, edited rows that stay untouched. Nothing is written.
2. Close the app/runner (nobody writes to the sheet meanwhile), run `migrateLiveApply`. It drops `Pull_Pattern` / `Overhead_Triceps` (Exercises), inserts `Movement_Pattern` and `Cue` before `Rev`, and writes **only the changed cells**: empty Exercises cells, and PlanSessions rows whose `Notes` still equal the seed text (an empty `Cue` is filled, a set one never overwritten). It writes the six BodyMetrics headers after `Op_ID` and sets plain-text format only for the empty rows below the existing `Measure_Date` data (existing cells stay as they are; the log shows `measure_date_cells_that_are_dates`). The log ends with `schema_check`: expected `planned: 0` and no `header_mismatch`.
3. Run `migrateLiveApply` again: every tab must report 0 rows changed and no column to insert (idempotent; no cell is written).
4. Stops with an error (nothing written) if a column is missing, a BodyMetrics header cell holds something unexpected, or a seed value starts with `= + - @`. The log also lists seed ids that are not in the sheet (`seed_ids_not_in_sheet`) and rows with edited cells that were left alone.
Not verified in Apps Script (only the pure planning is tested in Node): the dry run is the check. The manual steps below remain as fallback.

## Package A

**A-1. Exercises: one new column `Movement_Pattern` (D115, replaces D112's two columns) – live sheet is never updated by the import.**
1. Open tab `Exercises`. If you already added `Pull_Pattern` / `Overhead_Triceps`, delete both columns first. Then insert one column directly **before `Rev`** (the last column), i.e. new column **T** (`Rev` becomes U), header in `T1` exactly `Movement_Pattern`. Spelling matters: lower case, underscores, no trailing space (the validator compares exactly).
2. Create a temporary tab `tmp_mp`, paste `docs/webapp/handoff/upload/exercises_movement_pattern.tsv` into A1 (tab-separated, keyed by `Exercise_ID`).
3. In `Exercises`, cell `T2` (`Exercise_ID` is column A): `=WENNFEHLER(SVERWEIS(A2;tmp_mp!A:B;2;FALSCH);"")`, fill down to the last row, copy the column, paste **values only** over itself, then delete `tmp_mp`.
4. Run `createSchema` once afterwards: expected result = no `header_mismatch` for Exercises (before step 1 it reports one and leaves the tab untouched; the app keeps working because it reads by header name).
5. Expected: every exercise listed in the tsv has its value (count: data rows of the tsv); a week plan (`validatePlan` kind=week) no longer warns `no_vertical_pull` / `no_horizontal_pull` / `no_overhead_triceps` when the week has such exercises. Push and biceps values are tags only (no warning).

**A-2. Upload the complete `webapp/dist/*.gs` bundle** (never partial; pitfall "bundle partially uploaded"). `Api.gs` now passes `Movement_Pattern` into the exercise map; no test covers the Apps Script side.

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
1. Open tab `PlanSessions`. Insert one column directly **before `Rev`**, i.e. new column **T** (`Rev` becomes U), header in `T1` exactly `Cue`. (`Plan_Item_ID` is column A, `Notes` is column S.)
2. Create a temporary tab `tmp_cue`, paste `docs/webapp/handoff/upload/plansessions_cue.tsv` into A1 (columns A-D: `Plan_Item_ID`, `Notes_original`, `Cue`, `Notes_new`). Only rows whose live `Notes` equals `Notes_original` are changed; edited rows stay untouched.
3. `PlanSessions!T2`: `=WENNFEHLER(WENN(S2=SVERWEIS(A2;tmp_cue!A:B;2;FALSCH);SVERWEIS(A2;tmp_cue!A:C;3;FALSCH)&"";"");"")`, fill down, copy the column, paste **values only** over itself.
4. Helper column `W2`: `=WENNFEHLER(WENN(S2=SVERWEIS(A2;tmp_cue!A:B;2;FALSCH);SVERWEIS(A2;tmp_cue!A:D;4;FALSCH)&"";S2);S2)`, fill down, copy `W2:W`, paste **values only** over `S2:S` (Notes). Then delete `W` and `tmp_cue`. (Do step 3 before this one: the `T` formulas read the old Notes.)
5. Optional: rows with an edited Notes cell (not changed above) show up with `=WENNFEHLER(WENN(S2=SVERWEIS(A2;tmp_cue!A:B;2;FALSCH);"";A2);"")` in a helper column; enter their cue by hand.
6. Run `createSchema` once: expected = no `header_mismatch` for PlanSessions.
7. Skim the rows with a cue first; a wrong split only changes what the runner shows.

**D-2. Upload the complete `webapp/dist/*.gs` bundle** (never partial). `Api_plan.gs` hands PlanSessions rows to the planner as whole header-keyed objects (checked by reading, not run in Apps Script), so `Cue` needs no code change there; without D-1 the runner simply shows no cue.

**D-3. Phone, runner:**
- An exercise with a cue (e.g. Seated Cable Row) shows the cue line under the name; the internal note is only behind the collapsed "Interne Notiz". On a superset the cue line names its part ("Seated Row: Volle Dehnung vorn | Face Pull: …").
- Superset: log all rounds of A2 (fewer sets than A1), then A1 continues alone: the card says "Runde n · nur A1", logging saves only that part.
- "Satz + A1" / "Satz + A2" add one extra set to that part only (row text "solo A2"); "Runde +" adds a full round. Reload mid-session: rows and solo state persist.
- "Training abschließen": "x von y geplanten Sätzen" counts sets per part (a full superset round = 2, a solo round = 1).
