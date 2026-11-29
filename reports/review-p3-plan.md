# Review MIG-35 plan generator (fresh context, read-only; scratch in temp dir only)
Method: temp copy of server/rules/tests, 12 mutations; harness on REAL migration/out CSVs (Sheets-typed: booleans, numbers) for all 8 templates.

## Findings (severity order)
1. HIGH  gym100 quirk rule is dead on real data. plan_core.js:214 matches `'not in superset'` (English fixture); real Gyms.Quirks (migration/out/Gyms.csv, GYM_gym100) reads "Leg Extension und Leg Curl nicht im Supersatz". Real run LegsA@GYM_gym100, budget 40: first proposal is `superset:leg_extension+leg_curl_sitzend`, the pair the user forbade (preferences.md:29). Test server_plan_test.js:254 uses the English string, so it is green. Fix: match both languages, or better a Rule_Json/Preferences rule; test with the real seed string.
2. HIGH  Planner flips session type mid-workout. Api_plan.gs:49 takes ALL Sets of the Fri-Thu week incl. today; plan_core.js:170 then treats today's session as logged. Real run, Elz 13.11. with 1 Lat Pulldown set logged today: sessionType before = Pull, after = Push (bootstrap is rebuilt after batchWrite bumps the cache). weekAfter/weekVol also double-count today's sets. Fix: exclude rows with Date == input.date (or the open session) from weekRows for rotation and for volume.
3. HIGH  Zero-minute proposals. Real Pull@Elz, budget 30: `cut:cable_reverse_fly:1 -0` and `:2 -0` (equal-set superset member, estimate does not drop). Accepting the "full chain" removes 2 Rear-Delt sets for 0 min. The `minSaved > 0` assertion (test:148) only runs on a fixture without supersets. Fix: skip candidates with saved <= 0 (pick next best), and assert across superset fixtures.
4. MED   coreGroups never reaches the planner in production. Api_plan.gs:68-73 sets no `coreGroups` and params from Api_params_ are numbers only; Api_screens.gs:26 shows the correct source (MuscleGroups.Core). With [] validatePlan skips all week caps: real Push@Elz with 7 calf sets logged -> Calves after = 10, core given: ok=false group_over_week_cap; core missing (as adapter): ok=true, no issue. Calves cap 8 is therefore not enforced in the app. Fix: build coreGroups like ApiScreens_muscleGroups_; test via the adapter-shaped input.
5. MED   Preferences has no seed. No migration script writes a Preferences CSV (grep: none). Empty tab => the `dumbbell_only` rule (plan_core.js:205, validatePlan) and Family derivation are inactive in the real Sheet; cable side raise can be offered as swap/superset member. All pref tests inject a hand-made PR_001.
6. MED   Cut proposals have no week-cap or session-cap logic: cuts are ordered by week buffer only; over-cap sessions (validation group_over_session_cap) get no corrective proposal. Calves cap only reported (via 4, not even that).
7. MED   Importer gym for Upper wrong: import_plan.py SOURCES upper_elz = GYM_elz, 16.11.; plan_horizon.md Block-Woche 6 says Mo 16.11. = gym100 Limburg. Upper@gym100 yields warning template_other_gym and uses the Elz template (no data loss, wrong provenance and Gym_Confirmed).
8. LOW   Stale bootstrap: Api.gs:43 caches 6 h keyed by dataVersion, bumped only by batchWrite. Edits to PlanSessions/GymEquipment/Preferences/Gyms in the Sheet do not show up (incl. cached `session:null`).
9. LOW   Bootstrap cost: hook (Api_plan.gs:26-79) re-reads 6 of the same tabs again (RuleParams, Gyms, Exercises, ExerciseMuscle, Sets, Sessions) plus 3 new (PlanSessions, GymEquipment, Preferences) and recomputes volumeWeek: ~+9 getRangeList reads on cache miss. try/catch covers errors (never throws; verified by reading), but Api_log_ INFO at Api_plan.gs:89 writes an AppLog row on every cache-miss bootstrap when no template matches (log spam). No timing measured (needs Apps Script).
10. LOW  Gym fallback (Api_plan.gs:58) takes the LAST header dated today; 15.11. has Legs A at Elz and gym100 -> gym100 regardless of the user's gym. pickTemplate ignores Status/Plan_Kind (done/skipped/daily rows can be picked).
11. LOW  Importer: Legs A Elz table is code-embedded (ELZ_LEGS_A_MD), Leg Press is moved from slot 1 to after Leg Curl for Calf pairing (import_plan.py apply_overrides); overrides all cite dates in Notes, none undated. Pairings checked against sources: Upper B1+C1/B2+C2 (preferences.md:32), Calf+Leg Press (25.10.), FF Calf+Seitheben (27.10.), Sheraton A1+A2, C1+C2, D1+D2 all match. Names: no mis-mapping found in the 8 templates (all resolve; no unavailable false positives on Sheraton Lower A/B).

## Adapter type seam (item 2): OK, with caveats
tabs.json: text/id/json/date columns are '@'-formatted, so Date, Target_RIR ("1-2"), Rule_Json, Superset_Group arrive as strings (Date also via Rules.isoDateCell, Date objects handled). Bool columns arrive as real booleans: Has_Rack, Gym_Bound, Unilateral, Superset_Eligible, Assisted_OK, Active -> core uses truthy()/isNo() which accept boolean and CSV strings; blank Superset_Eligible = eligible (default true). Ints (Pos, Sets, Rep_*, Rest_s, Plate_Step_Kg) are numbers -> Number() fine; Present is enum text yes/no/unknown. Harness ran on boolean/number-typed real CSVs: no seam bug found. Residual: blank Has_Rack (GYM_ff) = no rack (fine). Seam test is absent from the suite (all fixtures are hand-typed), see 1/4/5: the bugs are seam-of-DATA (language, missing seeds, missing input), not types.

## Mutation check (temp copy; "red" = server_plan_test.js fails)
| # | Flip | Result |
|---|---|---|
| a1 | accepted time proposals never applied | RED (accept-all test) |
| a2 | all time proposals applied regardless of accepted | RED |
| a3 | swaps applied without accepted | RED (2 tests) |
| a4 | cuts applied unaccepted, supersets gated | RED |
| a5 | superset applied unaccepted | RED |
| b1 | fewer sets starts the round | RED (3 tests) |
| b2 | other member does not drop out of later rounds | RED (2) |
| b3 | `solo` flag never set | RED |
| b4 | tie (equal sets) -> later position starts | GREEN = VACUOUS (tie rule "Slider beginnt/Calf beginnt bei Gleichstand" untested) |
| c1 | readiness C3 cuts a set (applyReadiness-like) | RED |
| c2 | load field on plan | RED |
| c3 | load field on set | RED |
| c4 | load field on superset round part | RED (regex /weight|kg/ over JSON) |
Also untested (no mutation needed to see it): partial acceptance (my run: ids stable, accepting only the last cut applies exactly that one cut: consistent but cut `:2` without `:1` is allowed); superset+cut chain interaction; `weekRows` containing today (finding 2); Calves cap through planDay; real-language quirk (finding 1).

Verdict: not ready to commit as is; fix 1-4 (each needs a failing test first: real-string quirk, today's rows excluded, supersets with saved<=0, coreGroups via adapter shape).
