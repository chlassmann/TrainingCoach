# Reference UI patterns ("how good looks like")

Source: the external Apps Script app "Trainingstagebuch" V7.20.1 (`Code.gs`, 07.11.2026) and its
`UiAssets.gs` (v7.12, three embedded HTML apps: `TRAINING_HTML_V5` athlete, `HISTORY_HTML_V53`
history, `COACH_HTML_V64` coach). The files are not in this repo; names below are the original
function/element names, for lookup. Reviewed 12.11.2026 at the user's request. These are patterns
to copy in spirit, not code to import (our rules, wording and bundle build win).

## Masks worth reusing
| # | Pattern | Origin | Use here |
|---|---|---|---|
| P1 | Exercise card: three stat tiles (planned sets, reps, weight) plus a table "Vorherige Runde, Woche N" (set, kg, reps) | Training `renderExercise` | Session runner: show the previous round, not only the prefill |
| P2 | Set-row editor: grid set no. / kg / reps / remove. Planned sets cannot be removed, extra sets can. Max 20. kg is a text field with decimal keyboard and comma, reps numeric keyboard | Training `addRow` | `log-correction` and back-filling a session in the app |
| P3 | Draft per exercise: inputs survive switching exercise; prefill only from rows of *this* session, never from week-wide rows | Training `captureDraft`, comment in `renderExercise` | Runner and any edit screen |
| P4 | Request fingerprint: the request id only changes when the content changes, so a retry with the same content reuses the id | Training `saveExercise` | Check against our `opId` queue (`queue.js`) |
| P5 | Stale-response guard: request counter plus a check that week/unit/exercise still match before drawing an answer | Training `openRequestV718`, `stateRequestV718` | Rule for every async view |
| P6 | Two-step finish: summary first (x/y exercises, actual vs planned sets, "ausgelassen" per exercise), then a binding finish with confirm, then "Session nachträglich bearbeiten" | Training `reviewSession`, `finishSession`, `reopen` | Extends our finish sheet (D31) |
| P7 | Setting inside `<details>`: current state with link, "prüfen und speichern" (server verifies write access), note on what stays unchanged | Training `videoFolderSettings` | `renderEinst` |
| P8 | Chunked upload with resume: progress in %, on failure ask the server for the offset, max 2 resumes, reject "no progress" | Training `uploadExerciseVideoV76` | Only if large uploads come (video, screenshots) |
| P9 | Filter bar: week, plan, exercise (depends on plan), search; "Filter zurücksetzen", "Daten aktualisieren", count "N Sätze"; selection kept on reload | History `populate`, `applyFilters` | A history screen (none yet) |
| P10 | Sortable table: click header, `aria-sort` with ▲/▼, sticky header, scroll box with max height, nulls always last, `localeCompare('de',{numeric:true})` | History `renderTable`, `comparator` | Same |
| P11 | Tabs with `role=tab`/`aria-selected` and deep link `?tab=charts&period=month` | History tabs, `doGet` in `Code.gs` | Tab bar / `TcFlow` |
| P12 | Global period 7/30/90 days/all, counted from the **latest data point**, not from today | History `periodFilterV67` | Body and trend charts |
| P13 | Dependency-free SVG line chart: actual solid, target dashed with gaps, zoom mode for body weight, max ~9 x labels, empty state "Keine Messwerte vorhanden", de-DE numbers, `role=img` + `aria-label` | History/Coach `lineChart` | Body "Verlauf" (today a text card, `screens.js`) and e1RM trend |
| P14 | Stat tiles plus an honest caveat under charts ("more sets can raise volume without more performance per set") | History `renderCharts`, footnote | Week screen |
| P15 | List → editor: table with "Öffnen" per row, editor card in an auto-fit grid, defaults for new rows (3 sets, next free position), validation before save, cancel | Coach `draw`, `editExercise`, `saveExercise` | Plan/template editing |
| P16 | Weekly target form: week select includes next week, status "noch keine Ziele hinterlegt", all fields required | Coach `loadGoalsV68` | Nutrition targets per week |
| P17 | Destructive action: danger button plus a confirm text that names what is kept | Coach `disableUnit` | Any delete/deactivate |
| P18 | Menu dialog helpers: prompt with example, numeric prompt, run wrapper with "Erledigt"/"Nicht ausgeführt"; "selected row" action checks tab, row ≥ 2 and id column | `Code.gs` `uiPromptV63_`, `uiNumV63_`, `uiRunV63_`, `uiSelectedV63_` | Admin menu in the live sheet (manual seed fixes, user checks) |
| P19 | Start page: manages only A1:B16, writes only on change, missing targets shown grey as "Noch nicht verfügbar" | `Code.gs` `UPDATE_START_LINKS_V70_INTERNAL_` | Live-sheet start tab |
| P20 | Target/actual dashboard: metric, target, actual, deviation, unit, data basis ("5 Messtage"), status with per-metric tolerance | `Code.gs` `buildDatentrackerV5_` | Week status vs corridor |
| P21 | Formula-injection guard: free-text columns get a leading `= + - @` neutralised in the central write path | `Code.gs` `safeTextV5_`, `cellV7201_` | **Missing here**: Notes from the app reach the sheet unguarded |
| P22 | Admin-only guard: admin functions throw unless called from the sheet menu | `Code.gs` `requireMenuContextV7201_` | Our `admin_*` functions |

Cross-cutting: one message bar (info/error), `busy()` disables save buttons during a call, each
section has its own `role=status` line, all text via `textContent` (we do this already).

## Implementation plan (12.11.2026, to be approved by the user before the build)
Order by risk and value. Each step: regression test first where it fixes a gap, `npm run check`
in `webapp/` green, decisions with a new free D-ID in `decided_rules.md` (`grep` first).
1. **P21 formula guard** (gap, small): one helper in the server write path (`api_core.js`, the
   batch write), applied to free-text columns only; failing test first, then fix; add the bug class
   to "Known pitfalls" in CLAUDE.md (main branch only).
2. **P22 admin guard**: `admin_*` callable only from the sheet menu/editor, not via `google.script.run`; test.
3. **P5 stale-response guard + P4 fingerprint**: audit `runner.js`, `screens.js`, `flow.js`, `shot.js`
   for answers drawn after the context changed; check whether a retried op with unchanged content keeps its `opId`.
4. **P13/P12 chart module**: one dependency-free SVG line chart (actual/target, zoom, empty state,
   period from the latest data point) as its own module in the bundle; use it for the Körper "Verlauf"
   and the e1RM trend of anchor exercises. Spec update in `07-frontend.md`.
5. **P1 previous round + P6 finish summary/reopen + P17 confirm texts** in the runner.
6. **P9-P11 history screen** (needs a read API and a spec section in `07-frontend.md`; user decision before the build).
7. **P18-P20 live-sheet admin menu, start tab, target/actual dashboard** (Apps Script only; user checks in `docs/webapp/handoff/`).
Out of scope unless the user asks: P8 (uploads, D30), P15/P16 (plan editor, nutrition targets), P2/P3 beyond the runner, P7.

## Do not copy
- `prompt()` chains in the coach app (copy week, new unit): poor on mobile, no validation UI.
- Copy-pasted `lineChart`/`periodFilterV67` in two HTML strings: here one module in the bundle.
- Inline `onclick`, hard-coded colours, version suffixes in function names (`_V63`, `_V7201`).
- One-line functions (`weeklyReportV5_`, `formatTablesV5_`) and hard-coded row offsets (`ORIGINAL_SYNC_V77`).
- Volume in kg as the main metric (we steer by fractional sets and e1RM); cardio fields.
- No offline queue in the athlete app: our runner with `queue.js` is the better model.
