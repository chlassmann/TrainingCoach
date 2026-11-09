# Handoff index

- **Web app, combined (09.11.2026)**: block below. History: `docs/webapp/handoff/MIG-P1.md` (migration), `docs/webapp/handoff/P1.md` (design package), `docs/webapp/handoff/P0.md` (spikes).
- Copilot-Logweg open items (publish, watcher, review of 89d82e7/9a19369): **ignored by user**, not tracked here.

# Handoff web app, combined (09.11.2026, worktree `.claude/worktrees/quizzical-pascal-991a20`, branch claude/quizzical-pascal-991a20, nothing pushed)

**Done**: MIG-05 PASS on a real Sheet (user-asserted); MIG-06 confirmed (D35-D38); MIG-07 round 1 + round 2 + MIG-09 (D42-D43); MIG-12/13 (D40-D41); ts-check/eslint declined (D39); D44/D45 applied on master (b92c269). Design branch merged in (b9b7196); its worktree and branch removed. Equipment catalogue tabs TAB-32/33 added (D46): `tabs.json`, `02-data-model.md`, `test_schema.js` (33 tabs), kit rebuilt.
**Decisions**: `docs/webapp/decided_rules.md` D1-D47 (re-read it, not the chat).
**Verified**: `node webapp/schema/test_schema.js` 16 ok / 0 fail; `migration/tests` 42 OK; `reconcile_report.py` exit 0, 0 differences. User-asserted, no results in repo: MIG throwaway sheet deleted; P0 Pixel tests MIG-01, MIG-02, MIG-03 done.
**Not verified**: TAB-32/33 in Apps Script on a real Sheet; 64 high-confidence equipment rows one by one; rules-source numeric scan (MIG-22); Drive upload; spikes on device after build 4.
**Next (in order)**: (1) user: deploy build 4 (below); (2) user: re-run MIG-05 `applySchema` on a real Sheet, expect 33/33 tabs (it must add TAB-32/33 to an existing Sheet, unverified); (3) seed `EquipmentCatalog` from `docs/webapp/equipment/*.csv` (strip "(unverified)", set `Muscles_Verified` FALSE) and `GymEquipment` from D43 (Sheraton list); (4) `git merge master`, re-run importer and reconcile; (5) merge to master with "code review not run (user declined 09.11.2026)"; (6) MIG-11 upload (user).

**Open, waiting for user input**
1. Build 4 deploy (interactive, your Google login). In `webapp/spikes/`: `npx @google/clasp login`, then `npx @google/clasp push -f`, then `npx @google/clasp create-deployment --description "P0"` (older clasp: `clasp deploy`). For a version update: bump `BUILD` in `Code.js`, push, then `create-deployment -i <deploymentId>`. Steps 5-6 of `webapp/spikes/README.md`.
2. Brands per gym (Elz, Limburg, Sheraton): which manufacturer? Needed to seed `GymEquipment`; the schema works without it.
3. D46 catalogue design: veto or change? Default as written.
4. Plan abductors/adductors later? Default: no.
5. Re-verify MIG-05 on a real Sheet after TAB-32/33 (item 2 above): run it now or after the master merge?
6. MIG-11 Drive upload after the master merge (you do it, compare sha256).
7. P0 spike results: paste the Pixel results if they need to be on record (MIG-01, MIG-02 aliases, MIG-03 buttons 2-4).
