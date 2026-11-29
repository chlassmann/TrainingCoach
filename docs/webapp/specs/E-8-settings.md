# E-8 Settings

Status: spec, 15.11.2026. Decisions D135 (routing editable in-app, only existing aliases), D136 (display settings are per device, not in the Sheet). Not built.

## Scope change (15.11.2026)
Question "free model switching?" was answered with "Where is the benefit?". Honest answer: for one user the routing editor mostly duplicates a Sheet edit; value is only (a) a retired/failing model can be swapped from the phone, (b) a cost-aware choice per function. **Recommendation: build Darstellung, Trigger, Anker now; defer the routing editor (8b) until a model actually needs swapping, and then offer only a 3-step choice per function (günstig/Standard/stark = rows already in ModelRouting) instead of free alias picking.** **Decided 15.11.2026 (D144): routing editor deferred; build the rest.**

## Goal
Replace the read-only Einstellungen screen (`screens.js` `renderEinst`, "Regeln (nur Anzeige)") with real settings: theme, font and button size, LLM model per function, triggers for research and plan check, anchor exercises.

## User flow (mobile)
Einstellungen becomes a list of cards, each one screen high:
1. **Darstellung:** theme Hell / Dunkel / System; font size S/M/L/XL; button size Normal/Groß (min height 44/56 px). Applies at once, stored in `localStorage` (per device, D136); no server call.
2. **KI-Modelle:** one row per function (Plan, Plan-Prüfung, Wochenreview, Recherche, Gym-Floor-Assistent, Anweisungen, Nach-Einheit-Review, Screenshot). Tap -> list of the active `ModelRouting` rows of that Task_Key in `Order`; user can reorder (primary/fallback), switch a row on/off, or pick another alias **from the aliases already present in ModelRouting** (picker lists distinct Alias values; a new alias can only be typed in the Sheet). Shows price per 1M and "~EUR/Monat" from `LlmUsage`. Save = one tap; a "Testen" button runs one cheap call on the primary and shows ok/latency/error.
3. **Trigger:** switches and intervals: monthly research (on/off, day of month), plan check after each plan generation (consistency, sense, rule conformity: three checkboxes, AG-03 scope), post-session review (E-7 on/off), load-check explanation (E-6 on/off), weekly review reminder.
4. **Ankerübungen:** list per muscle group with the current anchor; tap to choose from `Exercises` mapped to that muscle; changes e1RM anchors and trend charts.
5. Existing cards (Verbindung, Regeln, Version) stay below.

## Data model changes
- `ModelRouting` (TAB-22): no new columns needed; edits write rows with `Rev`+1 (column exists) and a `ChangeLog` row (`Entity=model_routing`, enum exists). Inactive rows are deactivated, never deleted (like Preferences).
- `Config` keys (TAB-01): `research_enabled`, `research_day`, `plan_check_scopes` (json list), `post_review_enabled`, `loadcheck_llm`, `review_reminder`.
- New tab `Anchors` (S, key `Anchor_ID`): `Muscle`, `Exercise_ID`, `Gym_ID` (empty = all), `Active`, `Updated_At`. Today anchors are only text in `data/muscle_map.md`; the app needs a tab. Seed from `muscle_map.md` by script (not by hand).

## Touch points
- Server: new `Api_settings.gs` with `api_getSettings`, `api_saveRouting` (validated, ScriptLock, one write per call), `api_saveConfig`, `api_testRoute` (reuses `ApiLlm_run_`); pure `settings_core.js` (validation: allowed Task_Keys, Order uniqueness, at least one active row per task, alias in existing list, price present, `Timeout_s`/`Max_Tokens` untouched). Existing `api_*` naming rule: functions with arguments end in `_` only if not meant to be public; these are public by design, so each validates caller input (pitfall "Öffentliche Apps-Script-Funktionen sind Web-Endpunkte").
- Client: `screens.js` (`renderEinst`), new `settings.js` module; CSS variables for theme/size in `Index.html`; `ctx.lsSet` for display settings.
- Rules: Config keys read through bootstrap `params`, not constants in code.

## LLM route and cost
No LLM for the screen itself. "Testen" = 1 call of ~20 tokens (<0.0001 EUR). Cost display only reads `LlmUsage`.

## Risks
- User picks a model that does not exist on the proxy: validated against aliases already used in ModelRouting; unknown aliases impossible in-app; `Testen` shows the failure. The user has no proxy access (memory: no LiteLLM access), so no step asks them to create aliases.
- All rows of a task switched off: validator blocks save (D29 would otherwise run code-only silently).
- Pitfall "Live-Sheet-Import aktualisiert nie": edits must write to the live sheet through `api_saveRouting`, not re-import the seed; seed changes stay a user check.
- Pitfall "Zahlenfeld wird Datum": numeric Config values (day, interval) parsed with a guard; reject dates/text.
- Pitfall "Formelzeichen / Schreibpfad ohne Formel-Guard": every text through `ApiCore.safeText`, aliases through a whitelist without `= + - @`.
- Pitfall "Eingabe geht beim Neuzeichnen verloren": settings drafts kept in `ui` state.
- Pitfall "window.confirm im iframe": use in-app confirmation.
- Concurrent edit (Sheet and app): `Rev` check, conflict message instead of overwrite.

## Test plan (tests first)
1. `settings_core_test.js`: reject empty task, duplicate Order, unknown alias, price missing, formula alias, last active row switched off; accept reorder.
2. Server: `api_saveRouting` writes new Rev + ChangeLog, old row inactive; stale Rev -> conflict.
3. `llm_core_test.js`: routing read after save yields the new order (gateway honours `Order`).
4. `client_screens.js`: theme/size apply and persist; drafts survive re-render.
5. Contrast check of dark theme against ADS-like thresholds via script (>= 4.5:1).
6. `npm run check`.

## User checks (-> `handoff/E-8-user-checks.md`)
Change theme/font on the phone, reload; switch the Gym-Floor primary and back, run "Testen"; switch research off and confirm no job next tick; set an anchor and see it in the trend chart; Sheet shows `Rev` and ChangeLog rows.

## Effort
~45 tool calls, ~3.5 h. Model: Sonnet. Largest risk is the routing editor; ship Darstellung + Trigger first (~1 h) and the routing editor second.
