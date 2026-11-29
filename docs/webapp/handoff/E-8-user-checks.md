# E-8 part 1 user checks: Darstellung + Trigger (D146), E-8-settings spec step 1

Nothing here was run in live Apps Script. Display settings are pure client + localStorage (tested in `tests/client_screens.js` with a fake DOM, not in a real browser); `Api_settings.gs` runs in a vm against in-memory sheets (`tests/api_settings_test.js`), which does not prove real Sheets behaviour or lock contention. The dark palette contrast is computed, not eyeballed (`tests/contrast_test.js`), but not checked on a real phone screen.

Upload all `webapp/dist/*.gs` together (new: `SettingsCore.gs`, `Api_settings.gs`; new client include `js/settings.html` in `Index.html`; dist is rebuilt, `rm -rf dist && npm run build`).

## Smartphone regression (Darstellung)
1. **All themes**: Einstellungen -> Darstellung -> Hell / Dunkel / System. Each applies immediately (no reload); reload the app (/exec) and the choice is still active. System follows the phone's light/dark setting.
2. **Font sizes**: S / M / L / XL — text scales (body + buttons), nothing overlaps on a 360 px wide screen; reload keeps it.
3. **Button sizes**: Normal (44 px) / Groß (56 px) — primary buttons 60/68 px; the runner's own targets stay tappable; reload keeps it.
4. **Dark theme readability**: every screen (Heute incl. safety gate, Körper form, Woche incl. table + trend, Einstellungen, runner) in Dunkel — text readable, no light-on-light (the palette is computed >= 4.5:1, verify on the device in sunlight).
5. **Runner owns the screen**: start a session with theme/size set — the bottom nav stays hidden (`body.running`), no layout jump.
6. **localStorage**: `tc.display.v1` in the iframe's localStorage holds `{"theme":...,"size":...,"buttons":...}`; a second device (other browser/profile) starts at System/M/Normal (per device, D136) — no server call is made for display (check AppLog: no `saveConfig` rows from theme taps).

## Trigger (Config keys)
7. **`/exec` smoke**: open the app, go to Einstellungen -> Trigger; the six rows show the current Sheet values (or the defaults when the key is missing: Recherche Aus, Tag 1, alle drei Prüf-Umfänge, Nach-Einheit-Review Aus, Last-Check Aus, Wochenreview An).
8. **Switch**: toggle "Recherche (monatlich)" on -> expect `Config` row `research_enabled` = TRUE with Rev+1, one `ChangeLog` row (Entity `config`, Source `user`, Action create/update, `CHG_<opId>`), AppLog `saveConfig`. Reload Einstellungen -> shows An. No research job enqueued by this alone (the tick reads the key — next monthly research runs on the configured day).
9. **Day**: set "Recherche am Monatstag" to 15 -> Config `research_day` = 15 (Type int), Rev+1. Entering a date-like value is impossible in the app (select 1-31); the server guard rejects date coercion (tested).
10. **Scopes**: uncheck "Sinn" -> `plan_check_scopes` = `["consistency","rule_conformity"]` (Type json, canonical order), Rev+1.
11. **Conflict**: change the row's Rev in the Sheet while the app shows the Trigger card, then toggle -> German "inzwischen geändert" message, the list reloads, nothing is overwritten.
12. **Replay**: kill the app mid-save (or airplane mode after the tap, then reconnect) -> at most one ChangeLog row per tap (Change_ID derives from opId); the value is not double-applied.
13. **createSchema / fresh sheet**: on a fresh sheet the six keys are absent; the card shows defaults and the first toggle creates the row (Action create, Rev 1). `createSchema` needs no change (Config is TAB-01, columns unchanged).
14. **Offline**: airplane mode, toggle -> "Keine Verbindung: nicht gespeichert.", the toggle falls back to the server value; with connection again the next tap saves.

## Deferred (not in this step)
- Routing editor (E-8b, D144): no UI, no `api_saveRouting`; only the pure validator `SettingsCore.validateRoutingEdit` exists (tested in `settings_core_test.js`).
- Anchors tab: later step.
- "Testen" button for a route: belongs to E-8b.
