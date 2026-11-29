# pg-browser-check: UI verification of claude/pitfall-guards-f8035d (444f832) vs master
Status: DONE. 3 UI paths PASS, 4 paths not verifiable (server-side, harness cannot stub).
Scope: webapp/client/Index.html (Neu-laden banner) and webapp/client/safety.js (incomplete-answer hints). Checked in a browser harness (built dist + stubbed google.script.run), not in Apps Script.
PASS: (1) Neu laden with pending queue: button text -> "Erst Warteschlange leeren (1 offen)", reverts to "Neu laden" after 4 s, no reload, no dialog.
PASS: (2) safety red-flag questions, Weiter unanswered -> in-app p.hint role=alert "Bitte alle Fragen beantworten.", view stays, cleared once complete.
PASS: (3) safety MSK questions, Los unanswered -> same hint; completed -> result view, hint gone.
NOT VERIFIABLE: Neu laden with empty queue (location.reload, unchanged branch; needs real bootstrap); real server replies (api_bootstrap, api_planDay, real CLIENT_STALE/BUILD_MISMATCH); PLAN ANSE result content; end-to-end save.
Files touched: none in tracked source. Generated webapp/dist/harness/index.html (gitignored); untracked .claude/launch.json (pg-harness static server, port 8765).
Tests run: `node build.mjs` OK; preview-browser checks above; console errors: none; native dialogs: none recorded (alert/confirm/prompt stubbed to record; grep finds no remaining calls in webapp/client).
Open questions: none blocking. Harness clicks are DOM .click()/change events, not pointer input.
