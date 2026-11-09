# Handoff index

- **Web app, combined (09.11.2026)**: block below. History: `docs/webapp/handoff/MIG-P1.md` (migration), `docs/webapp/handoff/P1.md` (design package), `docs/webapp/handoff/P0.md` (spikes).
- Copilot-Logweg open items (publish, watcher, review of 89d82e7/9a19369): **ignored by user**, not tracked here.

# Handoff web app, combined (09.11.2026, worktree `.claude/worktrees/quizzical-pascal-991a20`, branch claude/quizzical-pascal-991a20, nothing pushed; tip 9fb2b8f)

**Done**: MIG-05 PASS on a real Sheet (user-asserted); MIG-06 (D35-D38); MIG-07 rounds 1-2 + MIG-09 (D42-D43); MIG-12/13 (D40-D41); ts-check/eslint declined (D39); D44/D45 applied on master (b92c269); design branch merged (b9b7196); TAB-32/33 equipment catalogue (D46, 9fb2b8f). User-asserted: throwaway sheet deleted; P0 Pixel tests MIG-01/02/03 done (results not needed); build 4 deploy closed.
**Decisions**: `docs/webapp/decided_rules.md` D1-D47 (re-read it, not the chat). D47: `/code-review high` declined.
**Verified**: `node webapp/schema/test_schema.js` 16 ok / 0 fail; `migration/tests` 42 OK; `reconcile_report.py` exit 0, 0 differences.
**Not verified**: TAB-32/33 in Apps Script on a real Sheet; 64 high-confidence equipment rows one by one; rules-source numeric scan (MIG-22); Drive upload.
**Review to check (D46)**: `docs/webapp/02-data-model.md` lines 241-247 (TAB-32/33); `webapp/schema/tabs.json` entries TAB-32/33; `decided_rules.md` D46.

**Brands per gym (user, 09.11.2026)**
- Elz: mixed (breakdown not given).
- Limburg (gym100): Gym80.
- Sheraton: Matrix and Technogym.
- Frankfurt = Fitness First (user, 09.11.2026). Sheraton and Fitness First are separate gyms in the repo, so no conflict.
- Elz: mixed equipment, no brand mapping possible (user). Seed Elz items only if the user later gives item-level data.
- Frankfurt Fitness First = **myZeil** (user correction 09.11.2026; not Skyline Plaza). Web search found no current equipment list. Old press (2009 report) lists Life Fitness, Technogym, Star Trac; likely outdated after a refit. Other Frankfurt clubs (Bockenheim) advertise MATRIX equipment. Club to be confirmed by the user's list or a call to the studio.
- Gym80 (Limburg): product catalogue is seeded (`docs/webapp/equipment/catalog_gym80.csv`). Gym-level presence is not on the website, so it needs the user's list.
- Item-level presence is not given for any gym, so `GymEquipment` cannot be seeded yet. Brand-level `Gyms.Brands` column is left open (user, 09.11.2026).

**Open, waiting for user input**
1. Confirm Frankfurt = Sheraton (and whether the brand lists conflict).
2. Elz: which brands or items?
3. Seed brand-level now via a `Brands` json column on `Gyms` (TAB-04), with item-level `GymEquipment` later? Changes D46 "no link tab" default; needs your OK.
4. Plan abductors/adductors later? Default: no.
5. MIG-05 re-run on a real Sheet: kept open. It checks tab, column and dropdown creation, not only timing; say "skip" to drop it.
6. MIG-11 Drive upload after the master merge (you do it, compare sha256).

**Next**: after answers 1-3: seed `GymEquipment` / `Gyms.Brands`; `git merge master`; re-run importer and reconcile; merge to master noting "code review not run (user declined 09.11.2026)".
