# weekgen-b2 (D209 frozen week plan)
Status: done, PR open to main (not merged). Branch claude/weekplan-frozen-b2-3794bf.
Files: schema/tabs.json (+kit/Code.gs), server/plan_core.js, Api_plan.gs, plan_review_core.js, docs 02/09/decided_rules, sheet-prompts/gemini-d209-*.md, tests (week_freeze_test new + 5 edited).
Tests: npm run check (104 files ok), node build.mjs. Adapter tests run in Node vm only; Apps Script runtime/live sheet and UI NOT verified.
Deviations: Reason enum gained `invalid_stored`; PROMPT_VERSION 3->4. User must create the WeekPlan tab (Gemini prompt) before deploy; without it warning week_freeze_off.
Review findings not fixed (open): hash omits cycle split, plan.lower_muscles, RuleParams/catalogue (frozen until next week/outlook/config change); no re-read inside lock (concurrent first requests could append a duplicate row; reader takes last).
