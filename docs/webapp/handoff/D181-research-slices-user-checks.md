# D181 Recherche-Frage in Stücken: Nutzer-Checks

Was die Node-Tests **nicht** beweisen: dass der Trigger die Stücke wirklich nachzieht, dass die Fortschritts-Zelle klein bleibt und dass die Wartezeit des Berichts im Live-Sheet aufgeht. Logik und Grenzen sind in `webapp/tests/research_core_test.js` (Block „D181“) und `webapp/tests/agents_core_test.js` belegt.

Vorher: **alle** `webapp/dist/*.gs` zusammen hochladen (`npm run build` in `webapp/`). Geändert: `ResearchCore.gs`, `AgentsCore.gs`, `Api_jobs.gs`. Ein Teil-Upload zeigt sich als `BUNDLE_STALE`/`NOT_CONFIGURED`.

## 1. Stückelung ohne manuellen Trigger
1. Eine aktive Frage in `ResearchQueries` mit breitem `Search_String` (viele Treffer im Fenster), Lauf wie gewohnt starten (`api_startResearch`).
2. Tab `Jobs` beobachten, Zeile `res-<RunID>-q-<Query_ID>`: `Attempts` steigt über mehrere Ticks (1, 2, 3 …), `Error` enthält zwischenzeitlich `CHUNK: … Studien gesichtet, Fortsetzung im nächsten Lauf.` Erwartung: **ohne** weiteres Zutun, allein durch den 2-Minuten-Trigger (bzw. den laufenden Tick), bis `Status = done` und `Result_Ref` gefüllt ist.
3. `Params_Json` dieser Zeile nach dem ersten Stück: Feld `slice` mit `w` (Fenster), `screened` (Refs), `included`, `excluded`, `cap`, `done`. Erwartung: Zellinhalt deutlich unter 50 000 Zeichen (typisch 1–4 kB); das Sheet zeigt keine abgeschnittene Zelle.
4. `LlmUsage`: Für dieselben Studien darf pro Lauf **eine** Screening-Zeile entstehen, nicht eine je Stück. (Nachweis: Anzahl `AG-05-screen`-Aufrufe ≈ `ceil(Studien/20)`, nicht `Studien/20 × Versuche`.)
5. Nach `done`: `Proposals` enthält den Vorschlag/das Ergebnis, `EvidenceLog` alle eingeschlossenen Studien der **gesamten** Frage (nicht nur des letzten Stücks).

## 2. Grenze statt Endlosschleife
6. Eine Frage absichtlich überfordernd machen (sehr breiter Suchstring). Erwartung: nach höchstens 8 Versuchen `Status = failed`, `Error` beginnt mit `CHUNK:` oder `TIME_BUDGET:`, danach **kein** weiterer Versuch mehr (kein Dauerlauf über Stunden).
7. Danach erscheint der Abschlussbericht trotzdem (`res-<RunID>-done` → `done`), mit Blocker `run_incomplete`.

## 3. Bericht wartet und nennt den Grund
8. Bei einer laufenden Frage (Fall 1, während `Status = queued`/`running`) darf **kein** `report`-Vorschlag entstehen. Stattdessen im Tab `Jobs` eine Kette `res-<RunID>-done`, `res-<RunID>-done-w2`, `res-<RunID>-done-w3` … (je `done`, ohne `Proposals`-Zeile). Erwartung: Der Bericht entsteht erst, wenn die Frage `done` oder `failed` ist.
9. Nach einem Lauf mit endgültig gescheiterter Frage: im Wochen-Review steht jetzt der Grund, z. B. „1 von 1 Fragen sind nicht abgeschlossen (RQ_volume_01 – Zeitbudget des Laufs überschritten): Suchfenster bleibt unverändert, endgültig fehlgeschlagen — bitte manuell neu starten." Bei noch laufenden Fragen (queued/running) darf dagegen "die restlichen Teile laufen automatisch weiter" stehen. Keine internen Kürzel im Text — weder im Report noch im Job-Polling (api_getJob).
10. Gleicher Lauf ohne ausgewertete Frage: die erste Zeile lautet „Evidenz-Review …: keine Frage ausgewertet, kein Ergebnis.“ und **nicht** mehr „keine Änderung nötig“.
11. `Cycle Last_Evidence_Review` bleibt in allen Fällen 8–10 unverändert; nur ein vollständiger, ungedeckelter Lauf setzt es.

## Nicht verifiziert (nur live möglich)
- Ob der 2-Minuten-Trigger bei sehr langen Fragen wirklich lückenlos nachzieht (Apps-Script-Triggerquote, Execution-Limit 6 min, Lease 5 min).
- Ob `Params_Json` in der Live-Zelle unverändert bleibt (Format `@`, keine Formel-Interpretation ab führendem `{`).
- Ob die Warte-Kette bei 15 Schritten (~30 min) im Live-Betrieb ausreicht oder für breite Fragen angehoben werden muss (`MAX_WAIT_STEPS` in `research_core.js`).
