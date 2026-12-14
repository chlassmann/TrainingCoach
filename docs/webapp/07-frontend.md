# 07 Frontend: screens, navigation, forms

Status: design, 08.11.2026. Binding: `decided_rules.md` (append-only; D15–D19 apply wherever the same inputs
appear, not only in SCR-04). Mock-ups: `mockups/scr-session-runner.html` (SCR-04, approved, do not change),
`mockups/scr-app.html` (all other screens, clickable; contact sheet `mockups/scr-app.png`).
UI copy is German with decimal comma; this document is English.

## 1. Navigation
- Bottom tab bar, four tabs: **Heute · Körper · Woche · Einstellungen** (order and ids in `client/flow.js` `TABS`:
  `heute`, `koerper`, `woche`, `einst`). Einstellungen is its own tab (gear icon); there is no Coach tab.
  Default tab: Heute.
- SCR-04 (Session runner) takes over the full viewport; leaving it returns to Heute, which then shows "Weiter: Satz n".
- Sheets (Readiness, Duration/RPE, Swap, + Übung) are bottom sheets with a Close button; no deep stacks.
- Banner "Körperpaket fehlt seit n Tagen" (> 8 days) shows on Heute and Körper; it replaces `bodycheck`.
- Hash routes for testing: `scr-app.html#heute|koerper|woche|einst|readiness`.

## 2. Screen inventory
| ID | Screen | Entry |
|---|---|---|
| SCR-01 | Heute (today card, readiness, start) | tab |
| SCR-02 | Readiness sheet (+ safety gate) | SCR-01 |
| SCR-03 | Woche (volume vs corridor, horizon, past sessions) | tab |
| SCR-04 | Session runner incl. duration/RPE sheet, Swap, + Übung | SCR-01 "Training starten" |
| SCR-05 | Körper (weekly package, trend) | tab |
| SCR-06 | Coach (proposals inbox, chat) | no dedicated tab (NL "Anweisung" entry on SCR-01/SCR-03) |
| SCR-07 | Einstellungen (rules, gyms, time budget, days, model routing) | tab |
| SCR-08 | Zuordnung unmapped exercises (list, confirm suggested match) | link from SCR-03 |
| SCR-09 | Session correction (edit a past session, read-only until "Korrigieren") | SCR-03 |

SCR-08 and SCR-09 are specified here but not mocked up (simple list/edit views using SCR-04 components).

## 3. Per screen
### SCR-01 Heute
- Purpose: show today's session and get to the first set in under 10 s.
- Data: session name, date, gym, equipment, block week, estimated vs limit minutes (`estimateMinutes`), exercise list with set
  counts, week status for the groups this session touches, readiness chip, plan timestamp, body-package banner.
- Actions: open readiness, start (disabled until readiness is complete or safety gate passed), reload plan, change gym (chip).
- Form vs chat: form only. Pre-load of plan, last loads and preferences happens on open (D3); no cache indicator (D17).
- States: loading (skeleton card), plan missing ("Plan wird erstellt", job running, poll), readiness adjustment note after entry
  ("Top-Set nicht steigern", "−1 Satz je Übung"), error (retry button, last cached plan stays usable).

### SCR-02 Readiness sheet
- Fields: Schlaf A/B/C chips, Frische 1/2/3 chips, toggle "!" (tut weh / krank). Nothing preselected; "Los" needs 2 taps (3 with "!").
- `!` opens the fixed safety questions (code, D7): red flags yes/no; if no, musculoskeletal warning signs yes/no.
  Outcomes: red flag = block with fixed text (override only via logged "Fehlklick" confirm); warning sign = "Abklärung vor Belastung";
  none = "nur schmerzfreie Varianten, keine Progression" and `pain_mode` flag. The LLM never appears here.
- Live preview of the rule effect (A/B with 1/2 as planned; C or 3 no top-set increase; C3 minus one set per exercise).
- States: unsaved until "Los"; error on save keeps the code locally and retries.

### SCR-03 Woche
- Data: per core group fractional sets so far → planned, bar with corridor 12–16 (acceptable 10–20 shown by colour of the number),
  Calves with user cap 8, horizon list (~2 weeks, gym marked "unbestätigt" when assumed), past sessions.
- Unmapped hint (D19): "N Übung nicht zugeordnet, zählt noch nicht" with link to SCR-08.
- Actions: correct a past session (SCR-09), confirm gym for a future day, open unmapped list.
- D180 week-plan popup: button "Wochenplan" in the Woche header opens a bottom sheet (fixed overlay, z 60 above the tab bar) listing every outlook day of the week — weekday + date, session type, gym, minutes, estimated minutes, and the planned exercises per day (supersets as "A + B · n Sätze (Supersatz)", unavailable flagged). Past days are marked "bereits trainiert"/"vergangen, nicht trainiert"; week-level warnings (`week_gap_open`) show on top. Data: `api_weekPlan` (Api_plan.gs), model `weekPlanModel` in screens.js.
- Form vs chat: no free text. States: loading skeleton, empty week, error with retry.

### SCR-04 Session runner
Approved mock-up. Free-text weight, skip/add sets and exercises, free-text new exercises, unsaved dot only when needed
(D15–D19). Not repeated here. The duration and session-RPE sheet (bottom sheet) opens when the last set of the last exercise becomes active (D31, user rule 06.11.2026, FL-08), can be skipped, and its values go into the `session_finish` op. The runner offers "Gerät bekannt" on a machine with only gym-less history (sets `New_Device=nein`).

- Woche > "Vergangene Einheiten" filter bar (D92, P9): session type, exercise and free-text search over the loaded week (client-side, `filterHist`), count "N Sätze", "Filter zurücksetzen"; view tabs Einheiten/Tabelle/Trend (D94/D95, e1RM chart per gym via `api_e1rmTrend`, P10/P11: sortable read-only table, `?tab=&view=&period=` deep link), search filters per keystroke; the choice survives week changes (not an app reload) unless this week does not have it; a retro save resets it.

### SCR-05 Körper
- Data: 7 morning weights (Fr–Do), weekly mean, previous mean, trend vs 0,25–0,5 %/week, Taille/Oberarm/Oberschenkel, Ø kcal, Ø Protein,
  note. Mean is shown only with 4+ weigh-ins; below that "kein Urteil". Photos are out of scope (D30).
- Actions: save package (one write; re-saving a week appends a row with `Supersedes_ID`), **"Screenshot hinzufügen"** (D32).
- Screenshot intake (FL-05, FN-18, AG-09): the button (48 px, above the weight fields) opens the file picker for one or more screenshots (scale app, nutrition tracker). The client downscales to a 1568 px long edge (JPEG), uploads and shows "Screenshot wird gelesen …" while the job is polled; the form stays usable. **Prefill/confirm state:** extracted values fill the form fields (weights, Taille, Oberarm, Oberschenkel, Ø kcal, Ø Protein), the box states the source ("Aus Screenshot erkannt (Waagen-App)") and how many values are marked. Fields with low confidence (below 0,8) or failing the plausibility rule are highlighted amber with the text "Bitte prüfen" (colour plus text); editing a field clears its mark. **"Übernehmen"** confirms all values and clears the marks, saving still needs "Paket speichern", so nothing is written without confirmation. Failure: "Screenshot konnte nicht gelesen werden, bitte manuell eintragen". Extracted and user text is rendered as text, never as HTML. Mock-up: `scr-app.html#koerper`.
- States: prefilled from screenshot (amber chip "ungespeichert", marked fields, Übernehmen visible), pristine ("nichts geändert", Save disabled), unsaved (amber chip), sending, saved (green), error (red, local copy kept, retry).
- Verlauf (D90): above the list of weeks a line chart of the weekly means (`TcChart`, `client/chart.js`), zoom "4 Wochen" / "Alles" (`aria-pressed`, 48 px), the period counts back from the LATEST value, not from today. Weeks without a mean (< 4 weigh-ins) are gaps, not zeros. Empty state: a note instead of an empty plot. No target line yet (no weight target in `profile`/params). The e1RM trend per anchor exercise uses the same module once a read API exists (history screen, open point).
- Plausibility (one rule): a morning weight differing > 1,5 kg from the previous weigh-in asks a confirm chip; hard reject only outside 30–200 kg.

### SCR-06 Coach
- Proposals inbox: card per proposal (weekly review change, rule from chat, principle change from the monthly evidence review) with
  source, check status from the rules module, **Annehmen / Ablehnen**. Only the tap writes (D7 spirit, outline: "only a user tap applies it").
  Accepted proposals leave a line in the change log.
- Chat: free text, synchronous, answers labelled "Coach, KI". Numbers come from tool calls. Pain/illness keywords bypass the LLM and open
  the fixed safety questions (client and server).
- States: job running ("Wird erstellt", polling), LLM error (fallback model, then plain message), over budget (soft warning at 80 %, D12).

### SCR-07 Einstellungen
- Sections: Regeln, Gyms und Geräte, Trainingstage und Zeitbudget, Modell-Routing (read-only, source sheet tab `ModelRouting`).
- Save model: edits are local until "Speichern"; header chip "ungespeichert / gespeichert"; "Verwerfen" restores last saved state.
- No rule exists only in chat: chat may propose, SCR-06 or SCR-07 writes.

## 4. Forms versus LLM chat
| Input | Where | Why |
|---|---|---|
| Readiness, safety questions, weights, body package, time budget, days, gym, equipment | Form | deterministic, validated, one-hand |
| Preference rule | Form (one sentence + scope chip); chat may propose | must persist (CLAUDE.md pitfall "only in conversation") |
| Exercise swap, free question on the floor | LLM sync (SCR-04 sheet) | D13 model, output labelled KI |
| Daily plan, weekly review, deload narrative, research | Job result as proposal | schema-validated, tap to apply |
| Pain description | Fixed gate first; free text only after, as a note | D7 |

## 5. Form field specs
### 5.1 Weekly body package (`body_metrics`)
| Field | Type | Rule |
|---|---|---|
| Gewicht Fr…Do (7) | text, `inputmode="decimal"`, comma or dot | 30,0–200,0 kg (reject outside), empty allowed, > 1,5 kg off the previous weigh-in asks confirm; stored as number, raw text kept; mean only with 4+ weigh-ins |
| Taille, Oberarm, Oberschenkel | decimal | 10–200 cm, optional |
| Ø kcal | integer | 500–10 000, optional |
| Ø Protein | integer | 0–500 g, optional; hint if outside 1,6–2,2 g/kg |
| Notiz | text | max 500 chars |
Week key = Friday date (`Week_Start`); saving an existing week appends a new row with `Supersedes_ID`, readers take the latest non-superseded row per week.

### 5.2 Preferences and settings
| Field | Type | Rule |
|---|---|---|
| Regel | one sentence, max 300 chars | stored with date and `Source` enum `chat`/`app`/`migration`/`proposal`; `Scope_Type` enum `global`/`exercise`/`superset`/`muscle`/`week_count`/`session_type` (chip labels: Allgemein, Übung, Supersatz, Muskelgruppe, Wochenzählung, Session-Typ) |
| Trainingstage | 7 toggles | stored in Cycle key `Training_Days`; default Mo, Mi, Fr, Sa, So; exactly 5 recommended, other counts warn, never block |
| Zeitbudget je Wochentag | integer minutes, 20 up to the cap | stored in Cycle key `Day_Budget_Min`; default Mo–Fr 60, Sa/So 75; may be lower than the `RuleParams` caps (60/75), never higher, field max = cap; hard limit used by `estimateMinutes` |
| Gym | name, equipment level (Full, Basic, Free), notes | notes carry facts like "Hack Squat: Plattengewicht gesamt", "kein Rack" |
| Gerät/Übung je Gym | `Equipment_Type` (KH/LH vs Maschine/Kabel) | KH/LH loads gym-independent, machines per gym; applied silently (D16) |
| Übungsregeln | rules above | e.g. superset order, solo cable lateral raise |
| Modell-Routing | read-only | `ModelRouting` tab, edited only in the sheet |

## 6. Cross-cutting states
- **Language (D33, general rule for every screen):** all UI text, labels, errors, safety messages and LLM output are German. Numbers use the decimal comma and dates are displayed as TT.MM.JJJJ (short form "Fr 06.11." allowed), parsing accepts comma or dot. Storage and payloads stay ISO `YYYY-MM-DD` with a decimal point, enums and IDs stay English and are mapped to German labels in the client (for example `LegsA` -> "Legs A", `pain_mode` -> "Schmerzmodus"). Server `err.msg` is already German (05); the client keeps German fallback texts per `err.code`. This document and the code stay English. LLM text is checked for German by the validator (04 guardrail 9).
- Loading: skeletons, no spinner-only screens. Error: inline message plus retry, cached data stays visible.
- Unsaved: amber chip in the screen header (forms) or per-set dot (SCR-04, D17). Nothing unsaved shows nothing.
- No connectivity indicator or timing bar anywhere in the runner (D17); other screens show errors only when an action fails.
- LLM content always carries a badge "KI"; rule-computed content carries "Regel, sofort".
- Destructive actions (delete rule, reject proposal) are undoable for the session via a toast.

### 6.1 Sheet admin menu (D97, P18-P20)
Menu "Training Coach" in the Sheet (`Admin_menu.gs`, core `menu_core.js`): start tab (A1:B16, written only on change), Soll/Ist tab `Wochenstatus` for the last complete week, whitelisted target setter, read-only row check. Apps Script only, not part of the web app UI.

## 7. Accessibility and tap targets
- Minimum tap target 48×48 px (as in SCR-04), primary action 60–64 px; ≥ 8 px gap between adjacent targets.
- Contrast: text on dark theme ≥ 4.5:1; state is never colour-only (labels "ungespeichert", "gespeichert", badges with text).
- Numeric fields use `inputmode="decimal"`/`numeric` and accept comma; every input has a label or `aria-label`.
- Icon-only buttons (gear, send, delete) carry `aria-label`. Respect `prefers-reduced-motion` for the pulse animation.
- One-handed: primary actions in the lower half, bottom tab bar, sheets from the bottom. Dark theme is the only theme.
- Font scale: layout must survive 130 % system font size without clipping (tables wrap).

## Depends on
`decided_rules.md`, SCR-04 mock-up, `perspectives/ux.md`, `perspectives/health.md`; data tabs from `02-data-model.md`; FN-xx from `05-api-requirements.md`.

## Open points
- SCR-08 matching UI depends on the embedding design in `04-agents.md`.
- Gym confirmation for future days: chip on SCR-03 vs question from the coach; to decide with the user.
