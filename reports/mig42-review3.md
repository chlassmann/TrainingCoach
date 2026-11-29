# mig42-review3 — status: done, commit a40ee9a on branch claude/mig42-review3-fbbbc2 (not merged, not pushed)
- code-review high on b1de161~1..b1de161 (+ glance at MIG-42 interactions): 4 findings.
- CONFIRMED (fixed, test first): tick swallowed onExhausted failure; the failed job is never re-claimed, so a transient LOCK_BUSY left the run without a final report. Now one retry (test failed 1!==2, then passed).
- PLAUSIBLE (noted in handoff): evidence rewrite also hits an empty Proposal_ID of another job (same month/query/ref); GAS rewrite + ChangeLog lookup untested offline (live checks 22/23 exist); `n===of` duplicated 3x.
- Reviewed with no defect found: reuse filter (cap/lq/unknown), loggedChangeId repair, evidence rewrite text format (matches Api_append_ since EvidenceLog has no typed columns).
- Files: webapp/server/agents_core.js, webapp/tests/agents_core_test.js, docs/webapp/handoff/MIG-42-research-user-checks.md.
- Tests: `npm run check` in webapp/ exit 0 (migration/out copied, node_modules junction to main checkout; both gitignored).
- Open: if the retry also fails, recovery is manual (command in handoff). No extra live-Sheet step needed beyond existing checks 21-23.
- Note: a hook blocked writing this file to the base checkout path; it lives in the worktree at reports/mig42-review3.md (uncommitted).
