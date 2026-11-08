# Handoff MIG-P1: Sheet + import (migration phase P1), status 08.11.2026
(Not to be confused with `P1.md`, the design-package handoff.) Branch claude/quizzical-pascal-991a20.

**Done**: P0 spikes recorded in `spikes.md` (f3f4adf, 62cc9f4): MIG-01 GO (Pixel result user-asserted), MIG-02 and MIG-03 GO-with-restriction. Spike fixes applied to 00/01/03/04/05/06/08 (3017191, 7ebb874): real model aliases, partial `getRanges` bootstrap + cache, 20 M cells, cache 1,000-item cap, 200 versions, safety-net trigger >= 2 min (billed 1-min = 64 min/day, fails 50 %). User approved P1 on 08.11.2026.
**In progress**: MIG-08..10 import script in `migration/` (Python, reads `data/*.csv`, rules in 08 section 4).

## User checks (do when you have time; nothing blocks the work until MIG-06/13)
1. ~~DONE (user, 08.11.2026)~~ **Cleanup of the spike**: stop the trigger (page `?page=mig03`, button 4b), then delete the Drive sheet "P0-Spike Trainingscoach (loeschen)". Optionally delete old script versions (limit 200).
2. ~~DONE (user, 08.11.2026)~~ **Optional re-tests (not blocking)**: MIG-03 at 5x scale (current run was 2x) and trigger >= 30 min; MIG-02 timeout test (does the proxy honour a 6 s timeout?), `mistral-large-3`/Claude aliases, a deliberately over-budget call with a small-budget key. If skipped they are verified in P3/P4.
3. ~~DONE (user, 08.11.2026; asserted, no log pasted)~~ **MIG-01 evidence**: if you still have the Pixel log, paste it; `spikes.md` marks the result as user-asserted.
4. **Review rounds I will bring (10-15 items each, reply with exceptions only)**: MIG-06 equipment table (`Equipment_Type`, `Gym_Bound`, `Assisted_OK` per exercise), MIG-07 preferences/rules coverage, MIG-09 week-override list (27.-28.10. rebooking), MIG-13 sign-off of flagged rows (F4, F6, F7).
5. **Real-sheet run of MIG-05 (needed for its acceptance)**: `createSchema.js` is only tested in Node. Create an empty spreadsheet "Trainingscoach DB", run `ensureSchema` twice in a throwaway Apps Script project (I give you the files and exact steps once the review is done), paste back: second run reports zero ops, header diff empty, dropdowns and frozen row visible.
6. **Decision (propose)**: add `// @ts-check` + eslint to `webapp/` (global rule: propose, not silent). Answer yes/no.
7. **MIG-06 review rounds (the import script is done, but MIG-06 is NOT)**: run `python -I migration/import_history.py`, then review in batches (reply with exceptions): (a) `migration/out/review_equipment.csv` (Equipment_Type, Gym_Bound, Assisted_OK; low confidence first); (b) **canonical merges**: today every distinct log spelling is its own exercise (e.g. "Face Pull"/"Face Pulls"/"Face Pulls (Kabel)"), which would split lastLoad/progression/e1RM history; I will propose merge clusters in `migration/merges.csv`, you confirm; (c) the keyword collisions listed in `reconcile.json` (winning exercise per collision; acceptance needs zero unreviewed); (d) Gyms seed (class, rack, quirks) and Is_Anchor/Has_E1rm guesses.
8. **Drive upload** for MIG-11 (you upload `migration/out/` files; I give a manifest with SHA-256).

**Data sync**: master merged into this branch (log up to Legs A 08.11.2026, 673 rows, `validate` OK; master head 4f63c81). Master keeps getting log commits, so before the final import/reconcile run `git merge master` again; the import is idempotent (Op_ID), so later sessions append only.
**Import basis**: MIG-08..10 run on real data (`reconcile.json` for counts); volume parity was checked against the *uncorrected* `tt.volume` (no hard-set filter, no overrides), documented basis for MIG-13; corrected oracle comes with MIG-20 (P2). RIR ranges become midpoints (RIR column is `num`); revisit for the MIG-21 'RIR exactly 4' golden.
**MIG-05**: committed fe1b603 (Node-verified, reviewed once; grid-size fix not re-reviewed).
**Decisions**: none new beyond `decided_rules.md` D1-D33. Poll interval >= 2 min is a spike finding, apply in P3/P4 (01 ARCH-07).
**Next (first step)**: read this file, `08-migration-plan.md` section 3 (MIG-05..13) and 4, the subagent report, then proceed as above.
**Verified**: only doc edits (grep for leftover old aliases / "1-min"). **Not verified**: schema files, anything in Apps Script, import.
