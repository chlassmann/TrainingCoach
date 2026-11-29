# UX perspective (design input, not final)

Context: single user, one-handed on the gym floor, Apps Script web app inside an HtmlService iframe,
online-first with pre-load + local write queue. Source of flow: `next_session_plan.md`, `preferences.md`.

## 1. Screen inventory and navigation
Bottom tab bar, 4 tabs (thumb zone). The session screen takes over the whole viewport when active.
| Tab | Screens | Notes |
|---|---|---|
| Heute | Today card (session, gym, est. min, week status) > Readiness sheet > **Session runner** > Finish sheet | Default tab. If a session is running, the tab shows "Weiter: Satz 3/3 Bench". |
| Woche | Plan horizon (2 weeks), volume bars per muscle group vs corridor, past sessions (read-only, tap to correct) | Replaces `plan_horizon.md` and `volume` output. |
| Körper | Weekly package form, weight trend, "Paket fehlt seit 9 Tagen" banner | Banner also on Heute (replaces `bodycheck`). |
| Coach | Chat + review inbox (weekly review, evidence review, proposed changes to accept/reject) | Only tab that is free text. Settings reachable from here (gear icon), not a 5th tab. |
Settings (gear): Gyms and equipment, training days and time caps, preferences (rule list), exercise
catalogue, sync status and queue. Rarely used, so no tab.

## 2. Gym-floor flow (Session runner)
1. **Pre-load** on "Heute" open (Wi-Fi/at home or in the car): plan, last values per gym, preferences, exercise
   catalogue are cached. Show "Offline bereit" chip with cache time. Runner must work with zero network.
2. **Readiness (<10 s):** one bottom sheet, two rows of 3 big chips (Schlaf A/B/C, Frische 1/2/3) plus a
   `!` toggle ("tut weh / krank"). Defaults empty, so "Los" stays disabled until 2 taps; total 3 taps. `!` opens the
   safety-gate questions as short yes/no chips (red flags first); never a free-text first step. C or 3 changes the plan
   immediately and visibly ("Top-Set nicht steigern", "-1 Satz") with a chip showing why.
3. **Set row = the unit of work.** Each planned set is a pre-filled row: weight (from `last --gym` + progression rule),
   reps (last session's reps as value, target range as hint), RIR. One tap on the big check button logs the set as
   planned. Deviations: tap the field, a stepper
   (weight +/-2,5 kg, reps +/-1, RIR 0/1/2/3+ chips) opens inline; no keyboard unless "Zahl eintippen" is chosen.
   RIR is always an explicit tap per set (rule: never adopt a target value silently), so the check button stays
   disabled until RIR is touched once per exercise, then it carries over as default for later sets and is marked "übernommen".
4. **Supersets as one card** (preference 06.11.): rounds are rows, each with two half-cells (A1 | A2); the exercise
   with more sets starts the round and later rounds show only that half. One check button per round after both halves are filled.
5. **Rest timer** starts on confirm, as a non-blocking strip at the top (target 2-3 min multi-joint, 60-120 s isolation,
   with +30 s). Vibrates/beeps at target (user can mute). Next set row is already expanded so the user can edit while resting.
6. **Back-off auto-fill:** after the top set is confirmed, back-off weight = 85-90 % of actual, rounded to plate steps,
   shown immediately (local calculation, no server round trip).
7. **Swap exercise:** long-press or "..." on a card > sheet with 3-5 ranked substitutes (same muscle and pattern,
   respecting preferences, equipment, "Gerät belegt" reason chips) + "Anderes suchen". Result is stored as
   substitution in Notes and the catalogue mapping stays valid. Offline: rank locally from the catalogue; LLM only for "Anderes suchen".
8. **New device (New_Device = ja):** when swap/plan picks a machine without a log at this gym, the card gets a
   "Kalibrierung" badge; set 1 is labelled "Einstellen", weight pre-filled conservatively from the other gym
   (-15 %, editable) and the user logs actual weight/reps/RIR. After set 1 a banner asks "Das ist deine Basis, passt?",
   which then re-computes sets 2-3 in under 1 s locally (rule of thumb: keep weight or +/-1 step by RIR). It is excluded from progression and
   fatigue. Free weights never get the badge (preference 28.10.).
9. **Weight adaptation:** if a set deviates (reps below range or RIR 0 early), the next row re-suggests weight locally using the same
   deterministic rule as the server; the server confirms in the background and may overwrite only unconfirmed rows.
10. **Finish:** before the last exercise's last set is confirmed, the finish sheet appears: Dauer (prefilled from the timer, +/-5 min
    chips) and Session-RPE 1-10 chips (preference 06.11.). Then save; summary shows weekly volume per muscle and tomorrow's session.

## 3. Weekly body-data form (Körper)
One scroll form, not a wizard: 7 morning-weight fields (Fr..Do, dates as labels, empty allowed), Taille/Oberarm/Oberschenkel
(cm), Ø kcal, Ø Protein, "Foto gemacht" toggle (monthly) with Drive upload, Notiz. Weights prefilled with last week's values as
placeholders only. Numeric keypad with comma (`inputmode="decimal"`). Inline plausibility ("+1,8 kg vs. Vorwoche?", confirm chip).
Saves as one package; confirmation shows the weekly average and trend vs. 0,25-0,5 %/week target.

## 4. Preferences and settings
- Preference rules: list of rule cards (text, date, source), each with a scope tag (exercise, superset, gym, week counting).
  New rule via a short form: type (chip), exercise/gym picker, free sentence. Chat can propose a rule ("Als Regel speichern?")
  but only a tap on the card writes it, so rules never live only in conversation.
- Gyms: name, equipment level (Full/Basic/Free), exercise-specific facts (Hack Squat weight basis, no rack).
- Training days, time caps (Mo-Fr 60, Sa/So 75), exercise catalogue with keyword mapping (add on swap).
- Calves cap and other overrides are fields in a "Wochenkorridor" screen, not free text.

## 5. Free text / LLM vs structured
| Structured form | Chat / LLM |
|---|---|
| Readiness, set logging, swap picks, finish sheet, body package, rules CRUD, deload toggle ("Deload diese Woche") | Weekly review narrative, "why this weight", research questions, deload advice, free-form pain description after `!`, explaining plan changes, bulk fixes of past logs |
Rule: anything that mutates data goes through a card with Accept/Reject. LLM output is never the only record. Chat is not
required during a session; an "Frag den Coach" button in the runner is allowed but queued behind logging.

## 6. German copy conventions
Informal "du", short imperatives. Decimal comma everywhere shown and typed (`62,5 kg`); store as number, never as string
with comma (pitfall: CSV decimal comma). Dates `TT.MM.JJJJ` and weekday abbreviations Fr/Sa/So/Mo/Mi. Units always visible
("kg", "Wdh.", "RIR"). Keep the user's own vocabulary: Top-Set, Back-off, Supersatz, Kalibrierung. Exercise names are the
log names (one spelling). "Je Seite" label on unilateral loads. Errors say what to do ("Offline, wird gespeichert").

## 7. Tap targets and latency budgets
- Targets >= 48 px (primary check button 64 px, bottom-right for right thumb, mirrored option in settings); 8 px gaps; no
  swipe-only actions; sweaty/gloved use means no tiny steppers. High contrast, no hover.
- Budgets: tap-to-visual feedback < 100 ms (local only); next-set pre-fill < 300 ms (local); rest timer start instant; swap
  list (cached) < 500 ms; server confirm of a set <= 3 s, never blocking; new-device re-suggestion < 1 s local, server refine <= 5 s;
  LLM answers up to 20 s with streaming-like progress text; app open to Heute card < 2 s from cache.
- No full-screen spinners during a session; all runner actions are optimistic.

## 8. Pending-save states
Each set row shows a small status dot: grey (local), amber pulse (sending), green check (server confirmed), red (failed, tap to
retry). Top bar chip aggregates: "3 offen" with a tap target to the queue screen. Never block the next set on a pending
save; never discard on failure; confirm at finish ("Alles gesichert" vs "2 Sätze noch offen, bitte Empfang abwarten, nicht
App schließen"). Idempotent client IDs mean retries are silent. Leaving the page triggers a `beforeunload` hint if the queue is non-empty.

## 9. Wireframes
Heute:
```
+------------------------------+
| Sa 07.11.  Push  Block-Wo 5  |
| Sportpark Elz | ~65 / 75 Min |
| [Offline bereit 07:12]       |
| ! Körperdaten-Paket fehlt 9d |
|                              |
| 1 Bench 3x  2 OHP 3x         |
| 3 Incline 2x  A Seitheben..  |
| Woche: Chest 7/12  Back 9/12 |
|                              |
| [      Training starten     ]|
+------------------------------+
| Heute | Woche | Körper | Coach|
+------------------------------+
```
Readiness sheet:
```
+------------------------------+
| Wie fit heute?               |
| Schlaf  [A>=7h][B 6-7][C<6]  |
| Frische [1 fit][2 ok][3 platt]|
| [ ] Etwas tut weh / krank (!)|
| [         Los  (B2)         ]|
+------------------------------+
```
Session runner (single exercise):
```
+------------------------------+
| Rest 1:42  (+30s)   [3 offen]|
| Barbell Bench Press  1/6     |
| Top-Set 4-6 @ RIR 1-2        |
| 1  65,0 kg  [-][+]  6 Wdh  RIR[1] o |
| 2  57,5 kg  8-10  RIR [ ]  . |
| 3  57,5 kg  8-10  RIR [ ]  . |
| Letzte Zeit: 62,5 x 6 @1     |
|  [Tauschen]  [Notiz]         |
|                  [ OK  Satz ]|
+------------------------------+
```
Superset card with finish prompt:
```
+------------------------------+
| A  Seitheben | Cable Fly     |
| R1  8,0 x 14 R2 | 15,0 x 14 R1 [OK]
| R2  8,0 x __ R_ | 15,0 x __   [OK]
| R3  8,0 x __ R_ | solo
| Dauer 62 Min [-5][+5]  RPE 1-10
+------------------------------+
```
New-device calibration banner:
```
| Unilateral Incline Press  [Kalibrierung]
| Satz 1 "Einstellen": 17,5 kg je Seite
| Basis ok? [Ja, weiter] [Anpassen]
```

## Open questions
- Does the HtmlService iframe allow vibration/audio for the rest timer when the screen locks? (Probably not; needs a fallback).
- Is the cache loaded explicitly ("Vorladen" button) or automatically on app open? I recommend both.
- Chat tab: is one thread enough or one per topic (review, research, session)?
