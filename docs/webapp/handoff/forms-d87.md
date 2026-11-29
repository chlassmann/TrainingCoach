# Handoff forms D86/D87 (12.11.2026, master, nothing pushed)

## Done
- D86 (form simplification) merged earlier; D87 committed as d626bd6 (HEAD at write time: 6fd7d56). `npm run check` green.
- Dropdowns for exercise (picker), Einheitstyp, Gym (flow step 1, runner start, Nachtrag), RIR (runner + Nachtrag row with weight/reps).
- Variable exercise order: Nachtrag up/down (0-based exerciseOrder), runner logs performed order (1-based), up/down for unstarted exercises, backfillOrder on resume.

## Decisions
- D87 in `docs/webapp/decided_rules.md`. Type and gym are dropdowns everywhere; RIR dropdown in runner too.
- A `<select>` never shows a value the state does not hold (placeholder, "Anderes Gym" clears the answer).
- Accepted: a dismissed open select keeps the refresh guard until blur.

## Open
- User live checks `docs/webapp/handoff/forms-d87-user-check.md` (11 items); walkthrough started with block A (checks 1-3), no answers yet.
- Upload only Index.html + js/picker|runner|screens|flow.html from `webapp/dist`.
- Review fixes after the fresh-context review were not re-reviewed.
- Untracked, not committed: `reports/mig43-gemini-native.*`, `reports/st-keys-single-source.md`.

## Next
- Collect user results for checks 1-11 (blocks A: 1-3, B: 4-5, C: 6-11); fix test-first.
- Read: webapp/client/{picker,screens,runner,flow}.js, tests/client_{picker,runner,flow}.js.

## Verified
- Run: `npm run check` (typecheck, lint, tests, bundle, server test), fresh-context review.
- NOT run: real browser, native selects, live Sheet.
