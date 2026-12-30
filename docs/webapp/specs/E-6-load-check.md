# E-6 Mid-exercise load check

Status: spec, 15.11.2026. Decision D132 (deterministic rule first, LLM off by default). Not built.

## Goal
After each logged working set the app compares reps and RIR with the target and, if clearly off, suggests a weight for the **remaining sets** of this exercise. The deviation is stored as a note so the next session's `nextLoad` starts from the truth.

## User flow (mobile)
1. User logs set 1 (62.5 kg x 8, RIR 0; target 8-10 @ RIR 1-2).
2. A one-line banner under the logged chip: "Zu schwer (RIR 0, Ziel 1-2). Vorschlag Satz 2-3: 60 kg." Buttons "Übernehmen" / "Bleibt". The banner never blocks logging and disappears when the next set is logged.
3. "Übernehmen" rewrites the planned weight of the remaining sets (client state) and writes the note `Lastanpassung: 62.5 -> 60 (RIR 0)`; "Bleibt" stores nothing.
4. No banner for warmups, new-device calibration sets (`New_Device`), back-off sets (they follow the back-off rule), or pain mode.

## Rule (deterministic, `webapp/rules/loadCheck.js`, numbers from `RuleParams`)
- Input: logged set (weight, reps, RIR), rep range, target RIR, plate step, remaining sets, flags, readiness.
- Too heavy: reps < range.min **or** RIR < targetRir.min - margin -> one plate step down (assisted: more assistance, `inc.assisted`).
- Too light: reps >= range.max **and** RIR > targetRir.max + margin -> one plate step up; suppressed for readiness C or 3 and when the top-set rule (D53/D66) forbids a raise.
- At most one change per exercise per session (no oscillation), at most one plate step.
- Output `{suggest:number|null, direction, reason_de}`; missing RIR or unknown plate step -> no suggestion.
- Next time: the note marks `Deviation=true`, so `nextLoad` does not read the adapted weight as progression of the planned load (`LastSet.Deviation` in `nextLoad.js`).

## Data model changes
- `RuleParams` new keys `loadcheck.rir_margin`, `loadcheck.max_changes` (historically seeded by the retired `migration/seed_rules.py`).
- `Sets.Notes` structured prefix `Lastanpassung:`; no new column.
- `Config` key `loadcheck_llm=FALSE` (optional explanation, see below).

## Touch points
`webapp/rules/loadCheck.js` (new; built through `build.mjs`, own scope per pitfall "JS-Module im selben globalen Scope"), `webapp/client/runner.js` (banner after `logSet`, remaining-set rewrite; **being changed by packages A/C/D, implement after they merge**), `webapp/rules/nextLoad.js` (reference, unchanged), `docs/webapp/05-api-requirements.md` (RM entry).

## LLM route and cost
Default none, 0 EUR. Optional "Warum?" tap uses the existing `AG-01` rows (no new Task_Key, no new alias), ~0.0005 EUR per tap, sync 6 s, fallback = the rule's `reason_de`.

## Risks
- Pitfall "Gym-übergreifende Lasten": the check uses only this session's set and this gym's plate step.
- Noise: one mistyped set triggers a change -> max one change, user confirms.
- Back-off structure: the drop to back-off must not be re-flagged (`Role`, `topSetBackoff.js`).
- Pitfall "Kalibrierung/Abweichung nicht markiert": accepted change must write the note and `Deviation`, else the next progression is wrong.
- Concurrency with package D (progression): both read `nextLoad`; agree on `Deviation` semantics before merge.

## Test plan (tests first)
1. `loadCheck_test.js`: tables for too heavy / too light / in range, assisted, missing RIR, warmup, `New_Device`, readiness C3, second change blocked, back-off.
2. Property: output never exceeds one plate step, never negative.
3. `client_runner.js`: banner shows after logSet, "Bleibt" leaves plan, remaining sets rewritten, note written, banner survives re-render.
4. Regression: next-session `nextLoad` unchanged when no adaptation happened.
5. `npm run check`.

## User checks (-> `handoff/E-6-user-checks.md`)
In the gym: one deliberately too-heavy and one too-light set; banner wording; accepted weight applies to remaining sets; next session's suggestion makes sense.

## Effort
~30 tool calls, ~2 h. Model: Sonnet (rule + client change). Depends on A/C/D finishing `runner.js` / progression.
