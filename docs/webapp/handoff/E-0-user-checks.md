# E-0 user checks: decideProposal (FN-13), D145

Nothing here was run in live Apps Script. The rules are tested offline (`webapp/tests/proposal_core_test.js`); `Api_proposals.gs` runs in a vm against in-memory sheets (`api_proposals_test.js`), which does not prove real Sheets behaviour or lock contention. The client buttons are not verified against a live server (the browser harness has no server).

Upload all `webapp/dist/*.gs` together (new: `ProposalCore.gs`, `Api_proposals.gs`; changed: `ReviewCore.gs`, `Api_jobs.gs`, kit `Code.gs`).

1. **Live Proposals.Kind**: if the sheet has data validation on `Proposals.Kind`, add `preference`, `session_edit`, `review_finding` (or run the kit again; import never updates existing validation).
2. **Preference proposal, accept**: add a Proposals row by hand (Kind `preference`, Status `pending`, Rev `1`, `Payload_Json` = `{"rule":{"Priority":"soft","Scope_Type":"exercise","Scope_Value":"Seitheben","Rule_Type":"note","Rule_Json":{"x":1},"Text_DE":"Test"}}`, `Validation_Json` = `{"passed":true}`). In the app: Woche -> Vorschläge -> "Übernehmen". Expect: status `accepted`, new row in `Preferences` (Source `proposal`, Active `TRUE`), `ChangeLog` row (Source `proposal`), the list no longer shows it.
3. **Stale Rev**: change `Rev` in the Sheet while the app list is open, tap a button: expect the German "inzwischen geändert" line and a reloaded list, nothing written.
4. **Later**: "Später" -> status `deferred`, the item stays visible with "Auf später verschoben."; "Übernehmen" afterwards still works.
5. **Plan draft**: a `daily_plan` proposal shows only "Verwerfen" (no "Übernehmen", no "Später"); applying plan drafts is not built yet.
6. **Cache**: after an accepted preference, a fresh app start shows the new rule (bootstrap version was bumped).
7. **Replay**: tap "Übernehmen" twice quickly; expect one Preferences row, one ChangeLog row.
