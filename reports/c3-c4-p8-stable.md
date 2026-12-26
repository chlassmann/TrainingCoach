# c3-c4-p8-stable
Status: fertig, PR https://github.com/chlassmann/TrainingCoach/pull/125 (Branch claude/fix-p8-gaps-maxload-ad282b, gegen main).
Dateien: server/plan_core.js, Api_jobs.gs, Api_loadscale.gs, load_scale_core.js, Api_plan.gs, Api_learning.gs, client/runner.js (minimal, Konfliktrisiko C1/C2), 7 Testdateien, docs/webapp/p8-user-checklist.md, docs/webapp/sheet-prompts/max-load-scale-gemini.md.
Tests: npm run check grün; /code-review xhigh (frischer Kontext) – alle Findings behoben mit Tests.
Nicht verifiziert: Apps-Script-Redeploy (api_maxLoadUndo), Live-Sheet, Freitags-Trigger, kein Browser-Klicktest (nur jsdom), Gemini-Formeln UNVERIFIED.
Offen: Scales nur über Change_ID-Präfix CHG_ls gefunden; PR-Review/Merge durch dich.
