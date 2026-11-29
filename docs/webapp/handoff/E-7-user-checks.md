# E-7 user checks — Post-Session-Review (post_review job)

Merged into master (77b7f7b) and deployed (@51, BUILD_ID 926a24b44747; current dist rebuilt since). Remaining steps are live checks only: after the next `clasp push -f` + new version/deploy, run:

1. **OAuth**: the new `script.send_mail` scope needs one re-authorisation of the TrainingsApp script (consent screen); without it the review still works, only the mail is skipped (logged as WARN in AppLog).
2. **Config**: set `post_review_enabled = TRUE` (Einstellungen → Trigger card or the Config tab); `post_review_notify` = `banner+mail` (default) or `banner`. Seed `safety_keywords` as a JSON array, e.g. `["schmerz"," Ziehen","stechend"]`.
3. **ModelRouting**: load the regenerated `migration/out/ModelRouting.csv` rows for `AG-11` (order 1 `mistral-medium-3`, order 2 `azure_ai/gpt-5.4-mini`) into the ModelRouting tab.
4. **Jobs.Type dropdown** gains `post_review` (via `createSchema` validation enum).
5. Finish a real session (report card) → within ~1 min a `post_review` job runs (Jobs tab, Status done); the Woche inbox shows either a report "Keine Auffälligkeiten" or `review_finding` cards; with `banner+mail` a German mail arrives at the owner address.
6. Finish a session WITH one skip and one new device → finding cards appear (max 3); a safety keyword in a note shows the code-only "Sicherheitshinweis" text first. Accept one finding with a suggested change via "Übernehmen" → applied through `decideProposal` (ChangeLog row, Source `proposal`).
7. Idempotency: re-running the same `postrev-<sessionId>` enqueue (or a replayed finish) creates no second job/proposal (deterministic `PR_<jobId>_<n>`).
8. Empty session (no anomalies) → report "Keine Auffälligkeiten" and **0 rows in LlmUsage** for AG-11 (short-circuit, no LLM call).
9. Editor check: `api_enqueueJob` rejects `post_review` from the client (server-only type); the job is enqueued only by the finish hook.

NOT verified by the agent (harness only): real MailApp delivery, real gateway call for AG-11, real Sheets reads in `ApiJobs_loadPostReviewInput_`, the inbox rendering of review_finding cards (runner badge/report line = wave 2).
