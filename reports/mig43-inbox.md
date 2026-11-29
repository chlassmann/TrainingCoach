# MIG-43 inbox
Status: done, committed `feat(MIG-43): client proposal inbox ...` (npm run check green; /code-review high NOT run).
Files: webapp/server/review_core.js (inboxView), webapp/server/Api_jobs.gs (api_listProposals), webapp/client/screens.js (inboxModel, Woche card), tests/agents_stage2_test.js, tests/client_screens.js.
Findings: no client proposal list existed; added read endpoint + a "Vorschläge" card in the Woche tab (loaded with loadWeek). Review verdict/findings/re-plan state (Job_ID rev2-<id>) in German; reject = "Nicht zur Übernahme angeboten"; Kind report = read-only report.
Open: no accept/decline buttons exist anywhere in the client (no proposal_decide UI), so inbox is view-only; `acceptable`/canAccept flags are ready for it. Not verified in a real browser / Apps Script (user check: deploy, open Woche with a pending proposal). docs/webapp/handoff/MIG-42-user-checks.md has an uncommitted change from another session, not touched.
