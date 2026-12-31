# Handoff: D209 week plan, learning gaps A-I, #141 mobile resume (28.12.2026)

## Done (on main, a76c3d5)
- D209 frozen week plan, WeekPlan tab (TAB-41): PR #148.
- Learning gaps from the lern-audit, all merged:
  - A: end-to-end learning test (#145).
  - B: missing RIR counts as unknown, D211 (#147).
  - C: settings shows a verified-sessions counter, and `shadow` is the seeded default (#150).
  - D: declined `time_cut` regression test, D213 (#151).
  - E: CL-03 falls back to the `Session_Type|Gym|*` scope (#155).
  - F: e1RM plateau, CL-07 (#153).
  - G: skip_pattern learning, CL-08 (#154).
  - H: RPE-to-volume modifier in `plan_core.js` (#152).
  - I: weekday pattern hint in Outlook, D218 (#156).
- Main checked 28.12. in a clean worktree: `npm run check` passed (106 test files, Python OK) and `node build.mjs` passed.

## Open
- **PR #157** (branch `fix/issue-141-mobile-resume`): `client/resume.js` retries retry-safe calls once after the phone was in the background. Job polls spend no tries while the page is hidden. Check and build pass, and the fresh-context `/code-review high` has run. Open findings:
  - IMPORTANT: a real server error (timeout, AG-03 failure) is also retried after backgrounding, which can mean a second ~25 s review and a second LLM charge. Fix: retry only failures that look like a lost connection ("Keine Verbindung", or no server message).
  - Nit: `api_enqueueJob` re-queues a failed job when `afterSessionId` or `deload` is set.
  - Nit: the `api_get*` and `api_list*` patterns make any future function with those prefixes retry-safe.
  - Nit: `visible()` has no timeout, and hidden polling has no time limit.
  - Nit: no bundle guard for `TcResume`, and no tests for the hidden-page branches in runner and screens.
- E nit: the oscillation guard compares the scope key as an exact string. No test runs the coarse key through `planDay`.
- I nits: the `api_getOutlook` catch hides errors silently, and the Sessions tab is read on every call.
- Known D209 limits: the hash does not cover the cycle split, `plan.lower_muscles`, RuleParams or the exercise catalogue. Two first requests in the same week can append a duplicate row, and the reader takes the last one.
- Uncommitted in the main checkout: `WORKSTREAMS.md` (stale B2/C rows), `reports/*.md`, `docs/webapp/handoff/weekgen-2026-12-28.md`.

## Next
1. Decide whether to fix the important finding in #157, then merge #157.
2. User: create the WeekPlan tab in the live sheet (Gemini prompt: `docs/webapp/sheet-prompts/gemini-d209-weekplan-tab-2026-12-28.md`). Then deploy (`node build.mjs`, `npx @google/clasp push -f` from `webapp/`).
3. User: set `learning_mode` in Einstellungen, or run the seed menu. The live value stays `off` until then.

## Not verified
Apps Script runtime, live sheet, UI on the phone, for everything above.
