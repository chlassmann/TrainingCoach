# E-7 Post-session review agent

Status: spec, 15.11.2026. Decisions D133 (review after every session, cheapest route, code facts first), D134 (findings are proposals, never direct writes). Not built.

## Goal
After each finished session a review runs: deviations from plan, notes, pain/safety mentions, new-device calibrations, load/RIR outliers. Findings become **Proposals** that adjust the horizon/outlook (HorizonTargets, next sessions) or add a rule/flag. Nothing is applied without a tap.

## User flow (mobile)
1. Session ends (report card, D107). The server hook that already chains the follow-up plan job (`afterSessionId`, `runner.js:382`, `Api_jobs.gs:296`) also enqueues `post_review` (idempotent by sessionId).
2. No waiting: the report card shows "Auswertung läuft". User decision 15.11.2026 (D141): the result is **actively notified**, also "Keine Auffälligkeiten". Apps Script web apps cannot send web push, so: (a) in-app banner on next open + badge on Heute, (b) e-mail via `MailApp` to the script owner when the review is done (one mail per session, German, no personal data beyond findings; quota 100/day is ample). Config `post_review_notify` = banner|banner+mail (default banner+mail). Mail text built in code from findings; needs the `script.send_mail` OAuth scope (re-authorise once, user check). Tap -> inbox card per finding (text, evidence = set rows, buttons "Übernehmen / Später / Verwerfen").
3. Pain/red-flag words in notes: shown first, as safety text from code (no LLM wording), pointing to the Prinzip-7 questions.
4. No finding = one line "Keine Auffälligkeiten", no proposal row.

## Pipeline (code first, LLM second)
1. **Facts (code, no LLM):** `webapp/server/review_facts.js` computes per session: skipped/extra/substituted exercises, sets vs plan, RIR outliers (> 2 off target), `New_Device` first uses, `Deviation` notes, week volume vs corridor (`volumeWeek.js`), time vs budget, readiness, safety keywords in notes (`safetyGate.js`).
2. **Short-circuit:** all facts empty and no notes -> done, 0 EUR, no LLM call.
3. **LLM (only with something to interpret):** the compact facts JSON (~1k tokens) -> findings `{type, severity, text_de, suggested_change?}`; `suggested_change` is limited to `horizon_adjust` (HorizonTargets delta), `preference` (E-2.2 kind), `calibration_note`, `none`.
4. Validators (`validatePlan`, corridor, caps) check every `suggested_change`; failures stay as text findings without apply button.

## Data model changes
- `Jobs.Type` enum += `post_review` (02 TAB-17); `Params_Json {sessionId}`.
- `Proposals.Kind` enum += `review_finding`, uses `horizon` payload for applyable deltas; `Payload_Json` carries `sessionId`, evidence Set_IDs.
- `Sessions.Review_State` enum(none|running|done|failed) (optional, for the badge; else derive from Jobs).
- Seed `ModelRouting` rows for `AG-11` (below).

## Touch points
Server: `Api_jobs.gs` (job type, hook next to the follow-up plan enqueue), `agents_core.js` (spec `post_review`, schema), new `review_facts.js`, `review_core.js` (jobView); Client: `screens.js` (badge, finding cards; shares the proposal inbox UI from FN-13), `runner.js` report card line (**after A/C/D merge**). Apply path = `decideProposal` (not built, see E-overview).

## LLM route and cost
New `Task_Key` **AG-11**. Rows copy the existing **AG-07** setup (mistral-medium-3, fallback azure_ai/gpt-5.4-mini; job call <= 50 s). 1.5k in / 0.5k out = ~0.0016 EUR per session; 5/week = ~0.04 EUR/month; sessions with empty facts cost 0. No new proxy alias; the user can later switch the model in Settings (E-8). If the cheap model fails validation twice: code-only findings (facts text), no escalation to Sonnet automatically.

## Risks
- Pitfall "Tagesweise Drift": a finding adjusting one week must be checked against `plan_horizon`/corridor, not the day alone (validator step 4).
- Pitfall "Kalibrierung/Abweichung nicht markiert": calibration findings are the main output; do not turn first-use loads into progression input.
- Pitfall "Gym-übergreifende Lasten": facts compare only within the same gym/device model (see E-9).
- Pitfall "Wartungsschritt ohne Besitzer": the horizon changes land in HorizonTargets, owned by weekly review + E-10; no second writer without a proposal.
- Noise/fatigue: max 3 findings per session, dedupe against open proposals (same type+exercise).
- Safety: LLM must never phrase medical advice; code text only for pain findings.
- Cost drift if the model is changed in Settings: `LlmUsage` budget guard stays (D29).

## Test plan (tests first)
1. `review_facts_test.js`: fixtures for each fact type (skip, substitution, outlier RIR, new device, safety word, over time) + empty session -> no LLM.
2. `agents_core` stage test: fake gateway returns valid / invalid JSON / forbidden `suggested_change`; invalid is repaired once then code-only.
3. Idempotency: same sessionId twice -> one job, one proposal set (cf. once-only append in `Api_jobs.gs`).
4. Validator: `horizon_adjust` outside corridor rejected.
5. `german_scan.js`: all texts German; safety text from code only.
6. `npm run check`.

## User checks (-> `handoff/E-7-user-checks.md`)
Finish a real session with one skip and one new device; badge appears within ~1 min; finding wording; accept one -> HorizonTargets row changes; a session without anomalies shows "Keine Auffälligkeiten" and costs 0 in `LlmUsage`.

## Effort
~40 tool calls, ~3 h. Model: Sonnet (server, schema, validators). Depends on `decideProposal`; hook edit in `Api_jobs.gs` coordinates with A/C/D.
