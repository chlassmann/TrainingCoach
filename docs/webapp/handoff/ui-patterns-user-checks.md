# UI patterns - user checks (steps 1-4)

Nothing here could be run locally (Apps Script, browser).

1. Körper screen: open Verlauf, check the chart renders, "4 Wochen"/"Alles" toggle works, decimal comma, empty state text.
2. Körper form: type a value, wait for the background refresh - typed text must stay (D89).
3. Apps Script: re-upload the kit `Code.gs`; confirm `adminImportCsv_` is no longer callable via `google.script.run` and the editor entry `importApply` still works.
4. Re-upload client files (Index.html, chart.js, screens.js) after deploy.
5. Runner: exercise card shows "Vorherige Runde" table; finish sheet shows the summary line; "Einheit beenden" (blocked card) asks a confirm - check the confirm appears (a sandboxed iframe without modal permission would make the button do nothing).
6. Woche > Vergangene Einheiten: filter by type/exercise, search (applies on blur/Enter, not per keystroke), count, reset; after "Einheit nachtragen" the new session is visible.
