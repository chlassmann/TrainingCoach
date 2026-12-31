# weekgen B1 review (D208 split), uncommitted diff on feat/weekplan-split
Run: server_plan_test.js ok, `npm run check` ok (102 JS files + py). No file modified.

## Important
1. plan_core.js:659-675 Gaps day with no open targets: `gapsDay` = `[]` (truthy) -> pick=[] -> `tplRows` empty -> `fail('Keine verfügbaren Übungen ...')` -> PLAN_FAILED. Scenario: 7-day week, Gaps is the last day, week volume already covered -> today's plan errors. Same when earlyDay targets are all 0. Fix: empty gap list -> fall back to coreGroups/anchors (or a warning + normal skeleton). No test covers this.
2. plan_core.js:633 + client/runner.js:264: pool-mode plan.sessionType = UNIT_LABEL ('Ganzkörper Push', 'Full Body', 'Lücken', 'Legs A') or template Session_Type ('FB Push A'); `buildState` only accepts the enum ('FBPush', 'FullBody', ...) and otherwise logs 'Other'. Since template-free pool mode is the main path of the auto split, FB/Gaps/Lower/Full Body days get logged as 'Other'. Then `loggedOn` in Api_plan.gs:150 gives fixed type 'Other' (consumes no unit), so the split drifts after the first logged day. (Legs A/Full Body had this before; D208 widens it.) Fix: map plan.sessionType to the enum (stRot key -> enum) in planDay or buildState.
3. D205 reviewNeed (Api_plan.gs:223 / :373, plan_review_core.js:~303): `plannedType` = weekDay.type, now 'FB Push A'/'Push B' (with space and letter); `sessionType` from the client is the catalogue key ('fbpush', 'push') or enum. Raw string compare -> `type_changed` for every explicit type choice (always was raw, but the new auto types make a mismatch near-certain even when the user picks the planned unit) -> LLM review is forced. Compare via PlanCore.stRot(stKey(.)) on both sides.

## Nits / notes
4. stRot (plan_core.js:75-82): regex only strips a/b/c when the base is a known unit/alias, so "Pulldowns"-type words are safe (pulldowns ends in s; no UNITS key ends up matching). Real behaviour change: historic template types "Upper A/B", "Full Body A/B", "Legs B" now merge with their unit (Legs B -> legsa, "Lower B" stays alias fullbody, "Lower C" -> lower). Intended per D208, but plan.split_by_days "Lower" (unit lower) never finds templates named "Lower A" (alias legsa): pool mode only. Template pool at :841 / templateCoverOf also merge A and B templates of a unit.
5. Client picker.js typeKeyIn:31 has no variant stripping and no new unit logic (only 'legs' alias) while the server does: a catalogue type 'Push B' would not match client-side. Currently dead because the enum has no variants; the comment "same normalisation as PlanCore" is no longer true.
6. Api_plan.gs:145-153: assignSplit runs over the whole Fri-Thu week incl. past days. A past, unlogged planned day (missed session) still consumes a sequence entry, and Training=no days shrink n (the whole sequence changes mid-week). A logged session on a non-split day is not in the list, so it consumes no unit. Document or restrict to days >= today plus logged days.
7. plan_core.js assignSplit:~115: if fixed types are not in the sequence (e.g. 'Other'), the last sequence entries are silently dropped; if fixed days exceed matches, `rest` is empty and `seq` cycles -> duplicates (Pull A twice). No warning in either case.
8. Variant only affects the pool skeleton and vkey. With a real template, Push A and Push B (or Legs A/Legs B, both legsa, no exact template) yield the same template -> near-identical sessions.
9. Gaps targets sorted alphabetically, not by gap size (plan_core.js:659): with the 6-exercise cap, the biggest gaps may be cut.

## Checked, fine
- ApiConfig_json_ throw is inside Api_guardCall_ (api_planDay); a missing Config tab -> {} -> null. No test calls ApiPlan_buildInput_ (no stub breakage). Config read happens before the try: an invalid JSON blocks planDay/weekPlan/jobs loader (intended, CONFIG_INVALID).
- weekRows r.Date is ISO (weekOf(r.Date) is used on it). Client sends sessionType only when the user picks a type in the dropdown (runner.js:2056); default flow is auto.
- planDay `stKey(todayEntry.type)` hits pickTemplate exact, then falls back to the stRot pool: ok.
## Tests
Weak: Gaps test (`for g of groups`) passes vacuously on an empty set; no test for empty-gap Gaps day, no Api_plan wiring test (loggedOn/override/splitWarnings), no assignSplit test with a fixed type outside the sequence or with all-fixed days.
