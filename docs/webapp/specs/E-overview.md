# E overview: six feature specs (2.2, 6, 7, 8, 9, 10)

Status: **27.11.2026, implemented and merged into master** (merge 77b7f7b from `claude/e-wave1-83082f`, Deploy @51 BUILD_ID 926a24b44747; follow-ups D148-D153 since then). All six specs plus step 0 (`decideProposal`) are in code; `npm run check` exit 0. Open items are the live user checks in `docs/webapp/handoff/E-*-user-checks.md` (real Sheet / Apps Script runtime / phone), the E-8b routing editor (deferred per D144), and the optional E-6 "Warum?" LLM tap (spec-optional, `loadcheck_llm=FALSE` default). Specs: [E-2.2](E-2.2-nl-input.md), [E-6](E-6-load-check.md), [E-7](E-7-post-session-review.md), [E-8](E-8-settings.md), [E-9](E-9-shared-devices.md), [E-10](E-10-outlook-editor.md).

## Decision IDs used (D130-D153, all recorded in `decided_rules.md`)
D130 text first, voice later (2.2) · D131 reuse Proposals with new Kinds (2.2) · D132 load check deterministic, LLM off by default (6) · D133 post-session review after every session, code facts first, cheapest route (7) · D134 findings are proposals only (7) · D135 routing editable in-app from existing aliases only (8) · D136 display settings per device (8) · D137 device entity supplements GymEquipment (9) · D138 load sharing only for identical model, opt-in per link (9) · D139 outlook = one row per day, defaults beat per-session entry (10) · D140 outlook edits re-plan via proposal (10). D141 notify actively, banner + mail (7) · D142 same-model links share after one confirmation (9) · D143 "kein Training" always offers re-plan (10). D144 routing editor (8b) deferred until a model needs swapping, then 3-step choice (8). D145 decideProposal (step 0) · D146 E-8 part 1 · D147 E-2.2 class mapping · D148 job chaining · D149 log retention · D150 cache bump · D151 exercise_alias proposals · D152 outlook_save queue op · D153 Sets.Equipment_ID write path.

## Shared prerequisite (not one of the six): `decideProposal`
`api_listProposals` is read-only today (`Api_jobs.gs:320`); FN-13 `decideProposal` (apply, `ChangeLog`, baseRev) is "later stage". E-2.2, E-7 and the re-plan path of E-10 all need it. Build it first (~25 tool calls, ~1.5 h, Sonnet), including the new Proposal Kinds `preference`, `session_edit`, `review_finding` in TAB-19.

## Recommended build order
| # | Step | Why here | Depends on |
|---|---|---|---|
| 0 | `decideProposal` + new Kinds | unblocks 2.2, 7, 10b | A (if A touches Proposals), otherwise none |
| 1 | E-8 part 1: Darstellung + Trigger (no routing editor) | independent of runner, quick visible gain, Config keys other specs read | none |
| 2 | E-10 outlook editor (list, sheet, save; prefill after A/C/D) | feeds plan generation, no LLM | 0 only for "Plan anpassen" |
| 3 | E-7 post-session review | cheap, uses 0; value grows with data | 0, A/C/D hook in `Api_jobs.gs` |
| 4 | E-2.2 natural-language input | reuses 0 and `Preferences` validator | 0, `runner.js` after A/C/D |
| 5 | E-6 load check | edits the hot path in `runner.js` | A/C/D merged (progression semantics) |
| 6 | E-9 shared devices | touches `lastLoad`/`nextLoad` and schema | D merged |
| 7 | E-8 part 2: routing editor | needs AG-10/11 rows to exist in ModelRouting | 3, 4 |

Rules of thumb: anything touching `webapp/client/runner.js`, `flow.js` or progression waits for packages A/C/D; B (body import) is independent of all six. Only one writer per file set at a time (use worktrees, `WORKSTREAMS.md`).

## Dependencies between the six
- 7 -> 2.2: review findings of kind `preference` reuse the 2.2 apply path. 7 -> 10: `horizon_adjust` writes HorizonTargets that 10 owns the capacity for.
- 8 reads the other specs: Config keys (`post_review_enabled`, `loadcheck_llm`, `plan_check_scopes`, `research_enabled`) and the Task_Keys AG-10 (2.2), AG-11 (7).
- 9 -> 6/7: both compare loads; with 9 they must use the device key, otherwise a shared device makes false deviations.
- 6 and 9 both change `LastSet`/`Deviation` semantics: agree once with package D.

## Package interplay A-D (parallel sessions)
A/C/D change `runner.js` and progression; B changes body import. These specs add code to `runner.js` (2.2, 6, 7 badge, 9 hint, 10 prefill) only after those merge. Docs and pure modules (`nl_core.js`, `loadCheck.js`, `review_facts.js`, `outlook_core.js`, `settings_core.js`) can start earlier in separate files.

## Routing and cost (all on existing aliases; the user cannot configure the LiteLLM proxy)
New ModelRouting Task_Keys: AG-10 (copy of AG-01 rows), AG-11 (copy of AG-07 rows), historically seeded in `migration/make_model_routing.py` (retired); no new proxy alias. Added LLM cost at normal use: roughly 0.1 EUR/month (2.2 ~0.05, 7 ~0.04, 10 ~0.02). Load check and settings cost 0. Budget guard D29 unchanged.

## Pitfall check (CLAUDE.md "Known pitfalls", each spec)
Applied in every spec: formula guard / `safeText` on every cell write, public Apps Script functions validate input, `window.confirm` not used, drafts kept across re-render, Live-Sheet import never updates (manual step with script-generated IDs in `handoff/`), stub contexts are not "verified" (user checks listed), Fr-Do week window, no copied numbers (counts come from commands), numeric config cells guarded against date coercion, bundle scope via `build.mjs`. Spec-specific: Gym-übergreifende Lasten (9, 6, 7), Filter blendet geteilte Ressourcen aus (9), Tagesweise Drift (7, 10), Kalibrierung/Abweichung (6, 7), Wartungsschritt ohne Besitzer (7, 10: owner steps named), Nutzerwunsch nur im Gespräch (2.2), Importer liest flüchtige Dateien (10: reads Sheet, not `next_session_plan.md`).

## Total estimate
| Item | Tool calls | Hours | Model |
|---|---|---|---|
| step 0 decideProposal | 25 | 1.5 | Sonnet |
| E-2.2 | 45 | 3 | Sonnet |
| E-6 | 30 | 2 | Sonnet |
| E-7 | 40 | 3 | Sonnet |
| E-8 | 45 | 3.5 | Sonnet |
| E-9 | 40 | 3 | Sonnet |
| E-10 | 50 | 4 | Sonnet |
| **Total** | **~275** | **~20** | plus ~25% for reviews (`/code-review high` per change) and fixes |
Each step also writes its `handoff/E-<n>-user-checks.md`; every code step is verified in the running app (preview/driver in a subagent, Haiku for inspection loops) before it counts as done.

## User answers 15.11.2026
1. Build order accepted as proposed.
2. E-7: notify actively, also "Keine Auffälligkeiten" -> D141: in-app banner plus e-mail via `MailApp` (no web push in Apps Script); needs `send_mail` scope.
3. E-9: same-model links share by default after the user confirms the link once -> D142.
4. E-8 free model switching: user asked "Where is the benefit?"; recommendation is to defer step 8b and later offer a 3-step choice (see E-8). Decided: defer 8b (D144).
5. E-10: "kein Training" always offers the re-plan -> D143.

## Open questions for the user
None. Step 7 (E-8 part 2, routing editor) is deferred (D144) and drops out of the build order until needed.
