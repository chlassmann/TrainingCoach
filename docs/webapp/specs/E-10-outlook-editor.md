# E-10 Outlook editor (per-day horizon)

Status: spec, 15.11.2026. Decisions D139 (one row per calendar day, defaults beat per-session entry), D140 (outlook edits change capacity, the generator re-plans via proposal). Not built.

## Goal
For the next ~3 weeks the user sets per day: gym, training day yes/no, time budget, note. Today gym and time are asked per session in `runner.js`/`flow.js` and there is no day view. The outlook feeds `plan_horizon`/`HorizonTargets` and the daily plan.

## User flow (mobile)
1. New tab/card "Ausblick" (Woche screen, link on Heute): 21 days as a vertical list grouped by training week (Fr-Do). Row: weekday + date, split session type (from the template/horizon), gym chip, minutes chip, training switch, note icon.
2. Tap row -> bottom sheet: Training Ja/Nein, Gym (list of active gyms), Minuten (steppers 15; limit shown: Mo-Fr 60, Sa/So 75 = hard cap, higher input rejected), Notiz.
3. "Mehrere Tage" action: set the same gym/budget for a range (travel week).
4. Saving shows a diff line ("2 Einheiten verschoben, Rücken 11 statt 14 Sätze") when the change affects capacity. User decision 15.11.2026 (D143): every day set to "kein Training" **always** triggers the offer "Plan anpassen": enqueues `horizon_update` (existing job) and the result arrives as a proposal (D140); nothing is rewritten silently.
5. Heute / the session start reads the day row: gym, minutes and "kein Training" prefilled; the user can still override in the runner (override is logged, row not changed).

## Data model changes
- New tab `OutlookDays` (S, key `Date`): `Date` date, req; `Training` enum(yes|no|auto), default `auto` (= split default); `Gym_ID` id (empty = default gym of the weekday rule); `Time_Budget_Min` int 15-75 (guarded by weekday cap); `Session_Type_Override` enum(Pull|Push|LegsA|Upper|FullBody|Other|empty); `Note` text; `Source` enum(user|proposal); `Updated_At` ts; `Rev` int.
- Rows older than today are kept as history (read-only), editing allowed only for today and later.
- `HorizonTargets` (TAB-34) unchanged; the generator reads `OutlookDays` to know how many sessions and which minutes each week really has. `WeekOverride` (TAB-09, manual rebooking into a block week) stays separate: it moves a session into another block week, the outlook only sets availability.
- `ChangeLog` `Entity=horizon` for each saved batch.

## Touch points
- Server: new `Api_outlook.gs` (`api_getOutlook(from,to)`, `api_saveOutlook(opId, days[], baseRev)`; ScriptLock, validated, idempotent by opId); pure `outlook_core.js` (validation, caps from `RuleParams`, capacity diff, week mapping Fr-Do); `plan_core.js`/`AgentsCore.assembleHorizonInput` read OutlookDays; `Api_plan.gs` daily plan defaults (gym, minutes) from the day row; `Config` flag `outlook_enabled`.
- Client: new `outlook.js` (list + sheet), `screens.js` (entry), `flow.js` (prefill gym/minutes at session start; **after A/C/D merge**), `queue.js` op `outlook_save` (offline queue like `body_week`).
- Repo coach side: `tools/training_tools.py horizon` stays the generator for `data/horizon_targets.csv`; add a read of the exported outlook rows (CSV export from the Sheet) as an optional input so PC and app agree; `weekly-review` skill step "Ausblick prüfen" (pitfall "Wartungsschritt ohne Besitzer": the outlook gets an owner step) and handoff to the user.
- Docs: 02 (new TAB-35), 07-frontend, 09-plan-generator, `docs/gym-floor-chat-addendum.md`.

## LLM route and cost
No LLM for entry/validation. "Plan anpassen" = existing `horizon_update` job on the existing AG-02 rows (mistral-large-3, fallback per ModelRouting), ~3k in / 1.5k out ≈ 0.004 EUR per use (AG-03 check adds ~0.02 EUR with Sonnet if enabled in E-8); expected 1-3 uses per week.

## Risks
- Pitfall "Wochenfenster": all week sums Fr-Do, mapping in `outlook_core.js` tested, never Mo-So.
- Pitfall "Tagesweise Drift": changing one day must be judged against the week (corridor, caps) through the generator, not by moving sets by hand.
- Pitfall "Zahlenfeld wird Datum" / "Formelzeichen": minutes and dates parsed with guards, note via `safeText`.
- Pitfall "Eingabe geht beim Neuzeichnen verloren": sheet draft kept in `ui` state.
- Pitfall "Live-Sheet-Import aktualisiert nie": the new tab must be created in the live Sheet by the admin function; exact tab name/columns go into the handoff.
- Pitfall "Importer liest flüchtige Dateien": the outlook feeds from the Sheet tab, not from `next_session_plan.md`.
- Time-budget conflicts with the hard session limit: input above the weekday cap is rejected with the reason text.
- Two devices editing: `baseRev` conflict message.

## Test plan (tests first)
1. `outlook_core_test.js`: Fr-Do week mapping (Thu/Fri boundary), weekday caps, auto/yes/no, capacity diff, range set, rejected values (over cap, date-as-number, formula note).
2. Server: save idempotent by opId; stale `baseRev` -> conflict; old days read-only.
3. `plan_core`: day with 45 min gives a plan within 45 min estimate; day `no` produces no session; generator receives fewer sessions.
4. Client: queue op offline then sync; sheet draft survives re-render; prefill in flow.
5. Python: `horizon` with outlook CSV fixture; `TestDocConsistency` stays green.
6. `npm run check`.

## User checks (-> `handoff/E-10-user-checks.md`)
Set a travel week with another gym and 45 min; see capacity diff; "Plan anpassen" proposal readable; Heute prefilled the next morning; offline edit syncs.

## Effort
~50 tool calls, ~4 h. Model: Sonnet (server + client + generator integration). Depends on `decideProposal` for the re-plan path; the plain editor (list, sheet, save, prefill) can ship first (~2 h).
