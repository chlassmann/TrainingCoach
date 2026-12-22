# Web-app design package (docs/webapp)

Design only (D4), no implementation code. Status: draft plus merge pass, 08.11.2026.
## Files
- `00-context.md` - constraints, model list, background of the web-app idea.
- `00-outline.md` - section outline, ID scheme, item template, shared decisions.
- `decided_rules.md` - decision log, binding, append-only (read before anything else).
- `consistency-notes.md` - cross-document conflicts with resolution status.
- `01-architecture.md` - components, ARCH-xx topics, quotas, budgets, ADRs.
- `02-data-model.md` - sheet tabs TAB-xx (canonical names), Drive layout, migrations.
- `03-data-flows.md` - flows FL-xx as sequence diagrams (set logging, gate, plans, research).
- `04-agents.md` - runtime LLM agents AG-xx, routing table, cost estimate, eval cases.
- `05-api-requirements.md` - server API FN-xx, rules module RM-xx, LLM gateway, LiteLLM LIT-xx.
- `06-research-approach.md` - monthly evidence review pipeline, grading, proposal format, cost.
- `07-frontend.md` - screens, navigation, session runner behaviour.
- `08-migration-plan.md` - legacy data findings, phases (per 08), golden tests, cut-over, risks.
- `reference-ui-patterns.md` - reusable UI patterns P1-P22 from an external Apps Script app ("how good looks like").
- `mockups/` - HTML mock-ups of the app screens. `perspectives/` - specialist inputs (coach, ux, health, ...).
## How to read
1. `decided_rules.md`, then `00-outline.md`. 2. `01` for the big picture, `02` for names (02 wins on any
tab or column name). 3. `03`-`06` for behaviour, `07` for UI, `08` for the road from the current repo.
Numeric rule parameters live in TAB-28 `RuleParams` (ADR-13); only logic changes need a release.
Golden tests: `volumeWeek`/`lastLoad`/validate from corrected `training_tools.py`, all other rule
functions hand-written from CLAUDE.md and skills, user-reviewed.
## Decision log
`decided_rules.md` (see there, append-only). Merge-pass resolutions are in `consistency-notes.md`.

## Open questions for the user (deduplicated)
1. Load convention for multi-number or per-side weights ("2x20"): per-exercise unilateral convention or stay unparsed? (03 FL-11)
2. Who owns the safety-gate keyword list, and how often is it reviewed? (03 FL-04)
3. Skip the proposal when a generated daily plan equals the horizon session? (03 FL-08, 07)
4. At 100 % LLM budget: hard stop for all calls, or exempt gym-floor assistant? Defaulted by D29 (hard stop, code only), confirm. (05)
5. May the app create the DB spreadsheet itself (enables narrower `drive.file` scope)? (05)
6. LiteLLM budget in EUR or USD? (05)
7. Calibrate `estimateMinutes` from `Session_Min` only, or add per-exercise timestamps? (02)
8. Accept monthly compaction of `OpsDedup` into `exports/`? Historical `AppLog` rows are removed by their configured retention and are not compacted. (02)
9. Approve the pre-build spikes: trigger plus self-started `processNextJob` latency, LiteLLM spend headers, `mistral-medium-2505` p95. (01, 05, 04)
10. Keep `training_tools.py` as frozen oracle and archive it after the final phase of 08 (stays in git)? (08)
11. Future-day gym confirmation: chip on the plan screen or question from the coach? (07)
12. Photos: defaulted by D30 (out of scope, no upload), confirm. Separately: if no LiteLLM search, a Brave or Tavily key? (06)
13. OCR model eval (D32): compare `ocr` (`mistral-medium-2505`) with `ocr-fb` (`mistral-small-2503`) on real screenshots (decimal comma, mixed units, 7-day week view, cropped screen); add a dedicated `mistral-ocr` model to the LiteLLM package? Screenshot retention in Drive `screens/` is 14 days (D108, confirmed). (04, 05)
