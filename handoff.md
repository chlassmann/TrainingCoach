# Handoff index

- **Web app, combined (09.11.2026)**: block below. History: `docs/webapp/handoff/MIG-P1.md` (migration), `docs/webapp/handoff/P1.md` (design package), `docs/webapp/handoff/P0.md` (spikes).
- Copilot-Logweg open items (publish, watcher, review of 89d82e7/9a19369): **ignored by user**, not tracked here.

# Handoff web app, combined (09.11.2026, worktree `.claude/worktrees/quizzical-pascal-991a20`, branch claude/quizzical-pascal-991a20, nothing pushed)

**Done**: MIG-05 PASS on a real Sheet (user-asserted); MIG-06 (D35-D38); MIG-07 rounds 1-2 + MIG-09 (D42-D43); MIG-12/13 (D40-D41); ts-check/eslint declined (D39); D44/D45 applied on master (b92c269); design branch merged (b9b7196); TAB-32/33 equipment catalogue (D46); `Gyms.Brands` added and `GymEquipment.Present` made yes/no/unknown (D48). User-asserted: throwaway sheet deleted; P0 Pixel tests done; build 4 deploy closed.
**Decisions**: `docs/webapp/decided_rules.md` D1-D48 (re-read it, not the chat). D47: `/code-review high` declined.
**Verified**: `node webapp/schema/test_schema.js` 16 ok / 0 fail (after D48); kit rebuilt; `migration/tests` 42 OK and `reconcile_report.py` exit 0 (before D48; not re-run).
**Not verified**: TAB-32/33 and the new `Brands` column in Apps Script on a real Sheet; 64 high-confidence equipment rows one by one; rules-source numeric scan (MIG-22); Drive upload.
**Review to check**: `docs/webapp/02-data-model.md` TAB-04 (line 78), TAB-32/33 (lines 241-247); `webapp/schema/tabs.json` TAB-04, TAB-32/33; `decided_rules.md` D46-D48.

**Gym facts (user, 09.11.2026)**
- Limburg (gym100): Gym80. Sheraton: Matrix and Technogym. Elz: mixed, no brand mapping.
- Frankfurt = Fitness First at **myZeil** (not Skyline Plaza). Current page (fetched): EGYM, Hammer Strength, Glutebuilder. User says the 2009 list (Life Fitness, Technogym, Star Trac) is correct. Not seeded.
- Item presence is entered by the user during sessions; everything else stays `unknown`.

**Open, waiting for user input**
1. myZeil brands: record the 2009 list, the current page's brands, or both?
2. Confirm the brand seeds for Limburg (Gym80) and Sheraton (Matrix, Technogym) for `Gyms.Brands`.
3. Plan abductors/adductors later? Default: no.
4. MIG-05 re-run on a real Sheet: kept open (checks tab, column and dropdown creation). Say "skip" to drop it.
5. MIG-11 Drive upload after the master merge (you do it, compare sha256).

**Next**: after answer 1–2: seed `Gyms.Brands` (migration importer and reconcile to re-run); `git merge master`; merge to master with "code review not run (user declined 09.11.2026)".
