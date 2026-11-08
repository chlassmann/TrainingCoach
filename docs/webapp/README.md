# Web-app design package (docs/webapp)

Design only (D4), no implementation code. Status: draft plus merge pass, 08.11.2026.
## Files
- `00-context.md` - constraints, model list, background of the web-app idea.
- `00-outline.md` - section outline, ID scheme, item template, shared decisions.
- `decided_rules.md` - decision log D1-D24, binding, append-only (read before anything else).
- `consistency-notes.md` - cross-document conflicts C1-C24 with resolution status.
- `01-architecture.md` - components, ARCH-xx topics, quotas, budgets, ADR-01..13.
- `02-data-model.md` - sheet tabs TAB-01..28 (canonical names), Drive layout, migrations.
- `03-data-flows.md` - flows FL-01..11 as sequence diagrams (set logging, gate, plans, research).
- `04-agents.md` - runtime LLM agents AG-01..08, routing table, cost estimate, eval cases.
- `05-api-requirements.md` - server API FN-xx, rules module RM-xx, LLM gateway, LiteLLM LIT-xx.
- `06-research-approach.md` - monthly evidence review pipeline, grading, proposal format, cost.
- `07-frontend.md` - screens, navigation, session runner behaviour.
- `08-migration-plan.md` - legacy data findings, phases P0-P6, golden tests, cut-over, risks.
- `mockups/` - HTML mock-ups of the app screens. `perspectives/` - specialist inputs (coach, ux, health, ...).
## How to read
1. `decided_rules.md`, then `00-outline.md`. 2. `01` for the big picture, `02` for names (02 wins on any
tab or column name). 3. `03`-`06` for behaviour, `07` for UI, `08` for the road from the current repo.
Numeric rule parameters live in TAB-28 `RuleParams` (ADR-13); only logic changes need a release.
Golden tests: `volumeWeek`/`lastLoad`/validate from corrected `training_tools.py`, all other rule
functions hand-written from CLAUDE.md and skills, user-reviewed.
## Decision log
`decided_rules.md` (D1-D24). Merge-pass resolutions are in `consistency-notes.md`.

## Open questions for the user (deduplicated)
1. Load convention for multi-number or per-side weights ("2x20"): per-exercise unilateral convention or stay unparsed? (03 FL-11)
2. Who owns the safety-gate keyword list, and how often is it reviewed? (03 FL-04)
3. Skip the proposal when a generated daily plan equals the horizon session? (03 FL-08, 07)
4. At 100 % LLM budget: hard stop for all calls, or exempt gym-floor assistant? (recommended: hard stop) (05)
5. May the app create the DB spreadsheet itself (enables narrower `drive.file` scope)? (05)
6. LiteLLM budget in EUR or USD? (05)
7. Calibrate `estimateMinutes` from `Session_Min` only, or add per-exercise timestamps? (02)
8. Accept monthly compaction of `AppLog` and `OpsDedup` into `exports/`? (02)
9. Approve the pre-build spikes: trigger plus self-started `processNextJob` latency, LiteLLM spend headers, `mistral-medium-2505` p95. (01, 05, 04)
10. Keep `training_tools.py` as frozen oracle and archive it after P6 (stays in git)? (08)
11. Future-day gym confirmation: chip on the plan screen or question from the coach? (07)
12. Photo upload path (Drive picker vs camera) and, if no LiteLLM search, a Brave or Tavily key? (07, 06)
