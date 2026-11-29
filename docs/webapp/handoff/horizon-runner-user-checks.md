# Runner + HorizonTargets - user checks (D103-D107)

Nothing here could be run against a real Sheet (Apps Script). Do it in this order.

## Deploy
1. Run `node webapp/build.mjs`, then upload ALL `webapp/dist/*.gs` together plus the client files (Index.html, runner.js, ...). A partial upload gives `BUNDLE_STALE`.
2. Upload the regenerated kit `webapp/schema/kit/Code.gs`, run the schema creation (`ensureSchema`) so the tab `HorizonTargets` exists (or create it by hand: Week_Start, Session_Type, Muscle, Target_Sets, Notes, Rev).
3. Seed: `python -I migration/import_history.py`, `python -I migration/import_plan.py`, `python -I migration/make_horizon_seed.py`, then import `migration/out/HorizonTargets.csv` (plan import twice, or paste the rows). The live import never updates existing rows.
4. Exercises: `Is_Anchor` = yes for the anchor exercises (back squat, RDL, bench, ...); without anchors the pool is only the old templates.

## Plan generator (D103/D104)
5. Open today's plan: no warning `no_horizon` means the rows were found. With `no_horizon` the week/session type has no row (Week_Start must be the Friday of the week) - the template is used.
6. Change a Target_Sets value in the Sheet, reload the plan: the sets of that muscle group follow (never above the week corridor 16 / calves 8).
7. Next week the same session shows at most one different accessory; the anchors stay.

## Runner (D105-D107)
8. Overview before the start: a superset shows as one card with both exercises.
9. During training: move an exercise earlier/later (only one without sets); pick an alternative (before the first set); combine two exercises into a superset.
10. Delete a single logged set; the numbering continues, the sheet row is marked skipped, the set is not counted in the volume.
11. The duration/RPE sheet appears only after the last exercise, not after a middle one.
12. Closing report: tiles, set chips, delta vs last session, "Alles gesichert", Details collapsed; "Zum Report" button after opening an exercise tab.
13. Woche > Vergangene Einheiten after deleting a logged set: check the deleted set does not show up as a skipped set (the superseding `set_skip` row carries Notes "deleted"; history filtering of it was not checked, code review item).
14. Kill the app after the last set while the finish sheet is open, reopen: the sheet is back (resume), duration typed before tapping an RPE button stays.
15. Not verified in a browser: alternative picker list, gym selection, badges "Alternative"/"zusätzlich", overview screen. Weeks from 27.11. have no HorizonTargets rows yet (fallback `no_horizon`); nothing maintains the rows yet (weekly-review skill untouched).

11a. In the duration sheet type minutes, then tap a button in the same sheet that redraws it: the typed value must stay (no automated test).

## Weekly HorizonTargets upkeep (weekly-review)
16. Run `python -I tools/training_tools.py horizon <Friday of the current week>`; it writes `data/horizon_targets.csv`.
17. In the Sheet tab `HorizonTargets` delete the old rows of those weeks, then paste the CSV (the live import never updates existing rows).
18. Check that `Week_Start` is still an ISO Friday date (German Sheet locale can turn text into a date or number). `no_horizon` in the day plan means the week/type rows are missing or the date was mangled.
