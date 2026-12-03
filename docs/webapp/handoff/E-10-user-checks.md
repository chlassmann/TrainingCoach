# E-10 user checks — Outlook editor (Ausblick)

Merged into master (77b7f7b) and deployed (@51, BUILD_ID 926a24b44747; current dist rebuilt since). Note: saves now go through the offline queue op `outlook_save` (D152) — the direct `api_saveOutlook` FN below stays for editor checks. Remaining steps are live checks only:

1. **Live-Sheet**: run `createSchema` in the TrainingsApp project — TAB-35 `OutlookDays` must be created with headers
   `Date, Training, Gym_ID, Time_Budget_Min, Session_Type_Override, Note, Source, Updated_At, Rev` (column letters A–I).
   ChangeLog `Entity` dropdown gains `outlook`.
2. **App**: bottom nav shows the new **Ausblick** tab; it lists 21 days from today, grouped by Fr-Do week.
3. Tap a future day → bottom sheet: Training Ja/Nein/Auto, Gym (list from the catalogue, "Standard" = empty), Minuten stepper
   (±15, hard cap shown: Mo-Fr 60, Sa-So 75 — 75 on a Tuesday must be rejected with the reason text), Einheit, Notiz.
4. Save → row appears with the values; the diff line shows when capacity changed ("Woche ab …: X statt Y Einheiten …").
5. "Mehrere Tage": set a travel week (other gym, 45 Min) over a range; every day saved; past days not editable.
6. Set a day to **kein Training** → save → "Plan anpassen" offer → tap → a `horizon` proposal appears in Woche/Inbox
   (decide via the existing buttons). The saved day is not rewritten silently.
7. Editor entry in Apps Script: `api_getOutlook('2026-11-23','2026-12-14')` returns days/baseRev/today/enabled;
   `api_saveOutlook('<8-64 char opId>', [{Date:'…', Training:'yes', Gym_ID:'GYM_sheraton', Time_Budget_Min:45}], <baseRev>)`
   writes the row + a ChangeLog row (`Entity=outlook`, `Change_ID=CHG_<opId>`); repeating the same opId is a duplicate, no second row.
8. Stale baseRev (save, then save again with the old baseRev) → `STALE_REV`, nothing written.
9. Config key `outlook_enabled=FALSE` → saves refused; `api_getOutlook` still works and reports `enabled:false`.
10. `api_planDay` for a day with `Training=no` in OutlookDays → plan with `noTraining:true`, no exercises, warning `outlook_no_training`;
    a day with Gym_ID/minutes in the row prefills the plan's gym/budget (visible in `planLog` output).

**Klarstellung zum Tab-Zustand:** „Abgeschlossen" heißt Code + Deploy fertig — das `OutlookDays`-Tab bleibt **by design leer**, bis der Nutzer
selbst Outlook-Daten eingibt (es gibt keinen Seed für OutlookDays; `migration/out/OutlookDays.csv` wird nicht generiert). Eine leere
OutlookDays-Tabelle ist der Normalzustand nach dem Schema-Import und kein Fehler: `api_getOutlook` liefert dann einfach 21 leere Tage,
`api_planDay` fällt auf Gym/Zeit der Einheit bzw. die RuleParams-Caps zurück.

NOT verified by the agent (harness only): real Sheets writes, real lock contention, real script timezone, the browser rendering
of the list/sheet (Node-tested pure helpers only), offline behaviour (no queue op yet — save is a direct call with opId).
