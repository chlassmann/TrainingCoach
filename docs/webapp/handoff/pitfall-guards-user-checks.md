# Pitfall guards: user checks (not provable in the test harness)

Two UI changes were made while adding the no-dialog guard (pitfall "window.confirm/alert/prompt im Sandbox-iframe"). Both are covered only by the
fake-DOM harness (`webapp/tests/client_safety.js`), never tried in a real browser (pitfall "Stub-Kontext erreicht UI-Pfad nicht").

1. **Safety gate, incomplete answers.** Start a session, open the safety questions (readiness / complaints) and tap "Weiter" without answering everything:
   a hint line (`role=alert`, text "incomplete") must appear inside the sheet, no browser dialog, and it disappears once you move on.
2. **Reload banner with queued writes.** Show the "Neu laden" banner (new build available) while sets are still queued (offline, log a set, then tap "Neu laden"):
   the button must read "Erst Warteschlange leeren (n offen)" and fall back to "Neu laden" after ~4 s; with an empty queue it reloads immediately.
3. After deploying, nothing else needs a Sheet step: no schema or seed change in this branch.
