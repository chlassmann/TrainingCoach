# learn-gap-h (audit gap #2, D217)
Status: PR https://github.com/chlassmann/TrainingCoach/pull/152 open, not merged.
Files: webapp/server/plan_core.js (rpeVolMod + planWeek), webapp/server/Api_plan.gs (gate), webapp/tests/server_plan_test.js, docs/webapp/decided_rules.md (D217).
Design: off unless learning_mode=active AND 4 unseeded RuleParams learning.rpe_mod.{sets,weeks,threshold,min_sessions}; floor corridor.ok.min; frozen weeks untouched on reuse.
Tests: npm run check + node build.mjs pass; node --check ok; fresh Sonnet review: no findings. Not run in live Apps Script.
Open: owner must add the 4 RuleParams to enable; no proposal/approval step (audit suggested one); rpe_vol_mod warning shows even if no goal changed.
