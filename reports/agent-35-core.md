# agent-35-core
Status: done, `npm run check` green in webapp/ (tsc, eslint, all tests, bundle, server). Not committed, not code-reviewed.
Files: webapp/server/plan_core.js (new, global PlanCore -> dist/PlanCore.gs), webapp/tests/server_plan_test.js (new, 20 tests), webapp/package.json (test script, one line).
Tests: node tests/server_plan_test.js (Sheraton Lower A, Elz Pull, gym100 fixtures inline; property assertions).
Adapter contract: planDay(input, params); in Apps Script pass `input.rules = {estimateMinutes, volumeWeek, validatePlan, weekOf}` (Rules.*); Node defaults to ../rules. Optional input.coreGroups (else params.core_groups).
weekRows need volumeWeek fields plus `Session_Type` per row (adapter joins Sessions) for shifted-day detection. Preferences Rule_Json may be string or object.
Proposal ids: swap:<from>:<to>, superset:<a>+<b>, cut:<ex>:<n>; each has `applied`. Chain assumes earlier steps applied. Unavailable w/o alternative stays in plan with `unavailable:true` + warning (ok stays validation.ok).
Open: availability = GymEquipment Present=no Generic_Name (equals Equipment_Type/id or whole word of name), Class free_weight blocks machine/cable, barbell squat needs Has_Rack; Sheraton seed rows (Barbell, Hip Thrust, Leg Curl) still to add by importer. Leg Ext/Curl rule reads Gyms.Quirks 'not in superset'. Lower A/B alias to Legs A/Full Body for rotation.
