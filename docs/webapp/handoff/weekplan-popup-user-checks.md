# User checks: Wochenplan-Popup (D180)

Not verified in the harness (no live Sheet / browser here) — please check in the deployed app:

1. Woche tab: button "Wochenplan" next to "Aktualisieren" in the header. Tap -> bottom sheet opens with title "Wochenplan <Fr> – <Do>".
2. Each outlook day of the week shows weekday + date, session type, gym, minutes, "geschätzt n Min" and the planned exercises (name · n Sätze; supersets as "A + B · n Sätze (Supersatz)"; unavailable exercises marked "[nicht verfügbar]").
3. Past days of the week show "bereits trainiert" (or "vergangen, nicht trainiert"); days without a planned session show no exercise list.
4. If the week plan reports `week_gap_open` (a muscle group no remaining planned session covers), the warning text shows at the top of the popup.
5. "Schließen" closes the sheet; reopening reloads when the data was not loaded yet; offline shows the error line with "Erneut laden".
6. The per-day plans in the popup match what the runner preloads for today (same PlanCore.planDay path, `source: 'weekplan'`).
