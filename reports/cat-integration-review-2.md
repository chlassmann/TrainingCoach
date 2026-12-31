# Review 2: integration/catalog-week-planner fix commits (1b3daf1..22eaad9)
Method: manual read of the diff (code-review skill ran on the same range); node tests/run_all.js in webapp/: 111/111 ok. iconv UTF-8 check on all changed files: clean; the old U+FFFD bytes in plan_core.js (fixed_day_conflict message) are replaced by proper umlauts. git diff --check only flags trailing whitespace in added lines, no EOL flips found.

Verdict: F1-F10 are closed as described. No blocker. Findings, ranked (all low):

1. Api_plan.gs:~187-196 (freezeApply deviation branch, busy lock) - plausible
   The early `return;` yields undefined, so buildInput skips the F7 merge: fixed days missing from the live outlook are not in the returned weekPlan/weekDay on that call (null weekDay, wrong plannedGymId/budget). Fix: return the merged weekPlan there too.
2. Api_weekplan.gs:44-49 + Api_jobs.gs weekPlanTick_ - confirmed (by reading)
   A stale-served week (busy lock) ends as ok:true, stale:true after the last attempt; weekPlanTick_ only logs `!w.ok`, so a persistently busy lock is silent and the deviation replan is postponed unlogged. Fix: also log weeks with stale:true.
3. Api_learning.gs:121-124 (F10) - confirmed
   Rebaseline runs before the mode/safetyActive checks, so with mode 'off' (or safety inactive) the first status read still appends LearningExperiments + ChangeLog rows. Outcomes/invalidations are gated, rebaselines are not. Fix: gate on mode !== 'off' && safetyActive, or confirm it is intended.
4. Api_plan.gs persistRevision_ (~176) - plausible, latent
   Without `b` it calls a full ApiPlan_buildInput_ (which may freeze/write WeekPlan) outside the lock. The only caller passes b, so no current bug; make `b` required.
5. Time-zone helper adoption incomplete (Api_retention.gs:62,89,200,297; Api_screens.gs:77; Api_shot.gs:70) - plausible
   Still Session.getScriptTimeZone(). Harmless if script TZ == sheet TZ; otherwise retention "today" and screensLog/shot date can differ by one day from the planner's today. weekPlanTick_ now uses sheet-TZ today while its trigger fires on script clock (API_JOBS_WEEKPLAN_HOUR comment): same-zone assumption should be documented or enforced.
6. Api_plan.gs freezeSave_ Rev check - verified OK
   storedRev is always numeric (default 0), so the check is always active; a missing row gives 0 == 0; after a successful save fz.storedRev = rev keeps a second save in the same call consistent. staleRetry recurses once only. If the retry also goes stale the result is a week_freeze_unsaved warning, which ensure handles (no infinite loop). No bug found.
7. plan_core.js replanFrom (F5 loggedOn / fixed_day_performed) - checked
   weekWrite excludes the same date (d !== s.date), so persistRevision_ with performedDates will not reject a revision of a day already partly logged. Past days with logged-but-unresolved ids get `unresolved:true` instead of `missed`; consumers of `unresolved` were not traced (plausible minor: downstream treats it as a scheduled day without exercises).
8. Tests: catalog_review_fixes_test.js asserts real outcomes (rows written, skipped flag, UTF-8 decode of dirs); no trivially passing test found. The Rev-conflict and busy-lock paths are only exercised through the harness, not against a concurrent real write; plausible gap, not verified.

Not verified: no run in the live app / Apps Script (reading and unit tests only).
