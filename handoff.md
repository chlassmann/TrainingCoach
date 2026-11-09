# Handoff index

- **Web app, combined (09.11.2026)**: block below. History: `docs/webapp/handoff/MIG-P1.md` (migration), `docs/webapp/handoff/P1.md` (design package), `docs/webapp/handoff/P0.md` (spikes).
- Copilot-Logweg open items (publish, watcher, review of 89d82e7/9a19369): **ignored by user**, not tracked here.

# Handoff web app, combined (09.11.2026, worktree `.claude/worktrees/quizzical-pascal-991a20`, branch claude/quizzical-pascal-991a20, nothing pushed)

**Done**: MIG-05 PASS on a real Sheet (user-asserted); MIG-06 (D35-D38); MIG-07 rounds 1-2 + MIG-09 (D42-D43); MIG-12/13 (D40-D41); MIG-22 rules JS + goldens (D62-D77), tsc strict + eslint + bundle build (D77, supersedes D39), fresh-context code review high done; D44/D45 on master (b92c269); design branch merged (b9b7196); TAB-32/33 (D46); `Gyms.Brands` + `GymEquipment.Present` yes/no/unknown (D48); brand and item seeds (D49). Importer gym seed fixed: gym100 has a rack (regression test added first, failed, then passed).
**Decisions**: `docs/webapp/decided_rules.md` D1-D49 (re-read it, not the chat). D47: `/code-review high` declined.
**Verified**: `migration/tests` 44 OK; importer re-run exit 0; `reconcile_report.py` exit 0; `webapp/schema/test_schema.js` 16 ok (before D49, which is data only).
**Not verified**: TAB-32/33 and `Gyms.Brands` in Apps Script on a real Sheet; the new seeds in a real Sheet; 64 high-confidence equipment rows one by one; rules-source numeric scan (MIG-22); Drive upload.
**Pitfall for main CLAUDE.md (not edited, branch rule)**: "docs fixed on master, importer seed still old (D45)". Add to Known pitfalls on main.
**Review to check**: `migration/import_history.py` (GYM_SEED, GYM_BRANDS, gym_equipment_rows, OUT_TABS), `migration/gym_equipment_seed.csv`, `migration/tests/test_import.py` (2 new tests), `docs/webapp/decided_rules.md` D46-D49.

**Still open (waiting for you)**
1. MIG-11 Drive upload after the master merge (you do it, compare sha256). Instructions: `docs/webapp/08-migration-plan.md` line 84 ("MIG-11 Drive layout and archive"); manifest: `python -I migration/make_manifest.py`. `migration/README.md` does not cover MIG-11.
2. Real Apps Script load of `webapp/dist/rules.gs` / `dist/js/rules.html` (`include('js/rules')`, `clasp push`): you do it; only verified so far in a bare Node vm and headless Edge. Run `cd webapp && npm run check` first.
(Sheraton = Technogym only, confirmed by user 09.11.2026; items logged during sessions.)

**Next**: `git merge master`, re-run importer and reconcile, merge to master (MIG-22 code reviewed in a fresh context 09.11.2026; the earlier migration commits stay "code review not run, declined D47").
