# MIG-46 report
Status: done, committed on claude/mig46-retention-521236 (2 commits, not pushed/merged). `npm run check` green; /code-review high (Sonnet subagent) run, 5 of 7 findings fixed, 2 accepted (package Date is client-supplied; ±1 day TZ skew).
Decision: user chose 14 days (not 30) -> D108 (D109+ for MIG-42/44; collision risk at merge, test_decision_ids_are_unique).
Files: webapp/server/retention_core.js, Api_retention.gs, tests/retention_core_test.js, package.json (test line), appsscript.json (+drive scope), docs 02/08/README/decided_rules, handoff/MIG-46-user-checks.md.
Tests: Node core tests (acceptance, boundary, missing dates, outside screens/, stub-Drive adapter). Apps Script/DriveApp behaviour UNVERIFIED -> user checks.
Open: new `drive` scope = re-authorise + redeploy (MIG-44 likely edits the same appsscript.json line). MIG-44 contract: uploads + AG-09 JSON directly in screens/, one Source_File_ID per package; see side-notes/mig46-for-mig44.md.
Confirmation anchor = BodyMetrics.Date (client may send a past date -> earlier deletion, never before upload+14).
Local note: migration/out seeds (gitignored) were regenerated to run the test suite.

UPDATE (contract fix): retention_core now parses MIG-44's `drive:<id>[,<id>]` (bare id still ok); every listed id is confirmed by that package; unreferenced files (orphans, <jobId>_result.json) follow upload+14. Malformed value: counted + logged, its ids are kept. Tests added; check green; commit on branch. MIG-44 folder matches: SCREENS_FOLDER_ID, direct children of screens/ (folder named 'screens', passes my name check). The earlier 'one id per package' note is obsolete. Not re-reviewed by a subagent (small change).

UPDATE 2 (fail closed, commits 7bf0646 + follow-up): Source_File_ID split on strict commas, `drive:` any case; ANY row with an id counts (Source ignored); malformed value (URL, ;, whitespace, repeated prefix, empty token) holds EVERY id-like substring of the row; value >=200 chars (writer cap) or numeric cell => blockAll: whole run deletes nothing (chosen over per-file hold, truncated ids are unrecoverable). Unreadable Date holds files + AppLog WARN with row index/date. Tests extended (kept-for-malformed, shared id, prefix case, adapter blockAll). Fresh /code-review high run twice; findings fixed. Check green.
