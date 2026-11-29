# fix-plan (MIG-35 review fixes; nothing committed)
All tests written first and run RED, then fixed GREEN. `npm run check` exit 0, migration unittest 74 OK.
1 German quirk: test 'gym100 with the REAL German quirk string' red (no superset_dissolved) -> plan_core.js soloOnly matches /not in superset|nicht im supersatz/ -> green.
2 Today's rows: test 'sets logged TODAY' red (Push != Pull) -> planDay filters weekRows with Date == input.date (rotation + weekAfter/weekVol); earlier days still count; Api_plan.gs unchanged for this.
3 0-min cuts: Pull fixture lat_pulldown(multi)+face_pull superset 3/3, budgets 20-40: red ('cut:EX_face_pull:1 saves 0') -> cut loop tries candidates and takes the first that saves > 0 (else stops). The earlier equal-iso-sets fixture was NOT red (only multi+iso pairs save 0).
4 coreGroups: Api_plan.gs now passes coreGroups from ApiScreens_muscleGroups_(ss) (Core TRUE) like Api_screens.gs:26; source-grep test red -> green. Calves-over-cap planDay test was already green (core logic fine; the gap was the adapter), kept as guard. Adapter itself not run in Apps Script.
5 Tie-break: new test (equal sets -> earlier slot starts); mutation `b.pos - a.pos` makes it RED, reverted.
6 import_plan.py: Upper template key upper_gym100, Gym GYM_gym100 (plan_horizon.md Mo 16.11.); test asserts Gym_ID, red (KeyError PI_upper_gym100) -> green. migration/out CSVs not regenerated (not asked).
Files: webapp/server/plan_core.js, webapp/server/Api_plan.gs, webapp/tests/server_plan_test.js, migration/import_plan.py, migration/tests/test_import_plan.py. Open: review items 5,6,8-11 untouched; cut proposals still no cap logic.
