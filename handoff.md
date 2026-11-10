# Handoff index



- **Web app (10.11.2026)**: block below. History: `docs/webapp/handoff/MIG-P1.md` (migration), `docs/webapp/handoff/P1.md` (design package), `docs/webapp/handoff/P0.md` (spikes).

- Copilot-Logweg open items (publish, watcher, review of 89d82e7/9a19369): **ignored by user**, not tracked here.



# Handoff web app (10.11.2026, on master, nothing pushed)



**Done**: Web-app branch merged into master (963872e): design package, migration scripts (MIG-05..13), MIG-22 rule functions in JS with goldens (D62-D78), tsc strict + eslint + bundle build (D77, supersedes D39). Fresh-context code review high of the rule functions, fixes test-first (D78). K1 docs + test committed (47c2320). Worktree and branch deleted.

**Decisions**: `docs/webapp/decided_rules.md` D1-D78 (re-read it, not the chat). D47: `/code-review high` declined for the early migration commits (MIG-05 kit, MIG-06, gym seeds): they stay unreviewed.

**Verified**: on master: `python -I -m unittest discover -s tests` and `-s migration/tests` OK; `cd webapp && npm ci && npm run check` green (typecheck, eslint, goldens, real-log parity, schema test, bundle test); bundle loaded in headless Edge.

**Not verified**: real Apps Script load; TAB-32/33 and `Gyms.Brands` on a real Sheet; the new seeds in a real Sheet; 64 high-confidence equipment rows one by one; rules-source numeric scan (MIG-22); Drive upload. No web app exists to run.



**Open (waiting for you)**

1. ~~MIG-11 Drive upload~~ done by user; `verify_manifest.py` on the Downloads copy: 44 files, 0 problems (10.11.2026). Frozen copies of muscle_map/current_cycle/plan_horizon/training_log differ from today's repo by design (upload snapshot 09.11.).
2. ~~Real Apps Script load~~ done 10.11.2026: bundle (RULES_HASH c8656744...) pushed via clasp to the script project, `smoke` ran OK in the editor (user-confirmed). Smoke.gs is a throwaway in that project. Still open: TAB-32/33 / `Gyms.Brands` / new seeds on a real Sheet.
3. ~~Coach review of draft goldens~~ done (4966528; no draft left).
4. Deload prescription +3 reps (lower end of +3..5) is my assumption (D76).



**MIG-13 (10.11.2026)**: `import_history.py` + `reconcile_report.py` rerun: volume (full history, last 8 weeks), sets per session, weight x reps: 0 differences; 436 legacy_exercise / 744 set rows. Flagged-row sign-off (F4, F6, F7) and equipment/draft reviews: user, during workouts (user, 10.11.2026).
**MIG-05 real Sheet (10.11.2026)**: kit run by user: `verifySchema` PASS (33/33 tabs, Sets 39 columns, 2nd run plans 0 ops). Test sheet id 1Z_UiehE7iZf9qBQhsbbU4ANA5IrL1jlnTBPOUzavEfg.
**MIG-08 real Sheet (10.11.2026)**: `importApply` OK, 0 errors; all 12 tabs now match the CSV row counts (Sets 1180, Sessions 113, Alias 130 = 127 new + 3 seed). Second `importApply` confirmed by user: 0 new rows on every tab (idempotent). Enum-check delta not separately reviewed.
**MIG-08 EquipmentCatalog (10.11.2026)**: generator `migration/make_equipment_catalog.py` (fc26a7c, reviewed); user ran dry run, apply, apply: success (235 rows, idempotent). Equipment_ID = slug of Manufacturer+Line+Model, frozen once imported.
**Gyms.Brands (10.11.2026)**: seed values (Sheraton = Technogym only, gym100 = Gym80, FF = 4 brands, Elz/fremd empty = unknown) came from the checked CSV via the idempotent import; not read back cell by cell. P1 real-Sheet work done.
**MIG-23 (10.11.2026)**: `crosscheckVolume` on the real Sheet (rules b382ce05, = current dist hash): 21/21 weeks PASS vs Python oracle (6672626). Timing: volumeWeek total 334 ms (max 41 ms/call), full Sheet read 4094 ms (feeds NFR; bootstrap must use bounded read + cache). `week_start_mismatch=12` = the 12 Sets rows on 27./28.10. covered by WeekOverride WO_001/WO_002 (expected).
**P3 decisions (user, 10.11.2026)**: D25-D31 confirmed (incl. D31 finish sheet). MIG-34: screenshot extraction server part built in P3 as optional/stub (real vision call = P4 MIG-40). Estimate: MIG-30 ~80-110 calls then 31/32/33/34 in parallel; gate after MIG-30 = airplane-mode test of 20 sets on the Pixel (user).
**MIG-30 (10.11.2026, code built, not yet on a real deployment)**: server (`webapp/server/api_core.js`, `Api.gs`, `Config.gs`), client (`webapp/client/queue.js`, `Index.html`), build with BUILD_ID (`build.mjs`), `appsscript.json`, `docs/webapp/deploy.md`. `npm run check` green. Fresh-context review (Sonnet) found 9 points, all fixed; fix round not re-reviewed.
**User to do (gate for MIG-31+)**: `node build.mjs`, clasp push dist, set Script properties OWNER_EMAIL and TEST_SS_ID, run `api_ping` (ownerConfigured true), then airplane-mode test of 20 sets on the Pixel via `?page=dev` (rows once, Replay adds nothing, build-mismatch banner). Steps in `docs/webapp/deploy.md`.
**MIG-30 gate PASSED (10.11.2026, user, Pixel)**: 20 sets once in Sheet, Replay adds nothing, build-mismatch banner shown. Fixes found on the real Sheet: Api_ss_ read SHEET_ID instead of TEST_SS_ID; AppLog Level must be lowercase; added pingLog() editor entry and console.error in guard. Fixes not code-reviewed (I/O adapter, no Node test possible).
**Next**: MIG-31 (runner), MIG-32, MIG-33, MIG-34 in parallel. Unverified: all Sheets/CacheService/LockService calls in Api.gs, real browser run.
