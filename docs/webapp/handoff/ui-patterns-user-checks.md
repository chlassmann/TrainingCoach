# UI patterns - user checks (steps 1-4)

Nothing here could be run locally (Apps Script, browser).

1. Körper screen: open Verlauf, check the chart renders, "4 Wochen"/"Alles" toggle works, decimal comma, empty state text.
2. Körper form: type a value, wait for the background refresh - typed text must stay (D89).
3. Apps Script: re-upload the kit `Code.gs`; confirm `adminImportCsv_` is no longer callable via `google.script.run` and the editor entry `importApply` still works.
4. Re-upload client files (Index.html, chart.js, screens.js) after deploy.
5. Runner: exercise card shows "Vorherige Runde" table; finish sheet shows the summary line; "Einheit beenden" (blocked card) asks a confirm - check the confirm appears (a sandboxed iframe without modal permission would make the button do nothing).
6. Woche > Vergangene Einheiten: filter by type/exercise, search (filters while typing, keyboard stays open), count, reset; after "Einheit nachtragen" the new session is visible.
7. Same card: tap "Tabelle" - columns Datum/Einheit/Übung/Satz/kg/Wdh/RIR, tap a header twice (▲/▼), empty values stay at the bottom, header stays visible while scrolling; "Einheiten" switches back and the open session is still open.
8. Deep link (the deployed /exec URL plus parameters): `?tab=woche&view=tabelle` opens Woche on the table; `?tab=koerper&period=4w` opens Körper with the 4-week chart; `?tab=<junk>` opens the normal start screen. Note: Apps Script passes the parameters only on the /exec URL, not inside the iframe.
9. Woche > Vergangene Einheiten > "Trend": the most used exercise opens with one e1RM line per gym (title shows the gym); change the exercise in the list; "4 Wochen"/"Alles" zoom; with two gyms the note about non-comparable loads is shown. `?tab=woche&view=trend` opens it directly. Compare one value with the Sets sheet: best of `Weight_Kg x (1 + (Wdh + RIR) / 30)` of that week and gym (no warm-up).
10. Heute (runner) after the last set: tap "Wieder öffnen" - hint "Die Einheit ist wieder offen", the button disappears; in the Sessions sheet the row shows Status `open` and an empty Ended_At. Correct a set ("Ändern") or add one, the finish sheet appears again, save: Status `finished` again. No second plan is requested (known limit, D96).
