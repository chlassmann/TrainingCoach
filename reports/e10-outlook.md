# E-10 outlook editor (wave 1: plain editor + server + generator defaults)

Built 23.11.2026 on `claude/e-wave1-83082f` (HEAD after this work), test-first. `npm run check` exit 0 (typecheck, eslint,
all node tests incl. the 3 new suites, bundle scope test, python suites via check:py).

## What shipped
- **Schema**: TAB-35 `OutlookDays` (key `Date`; Training yes|no|auto, Gym_ID, Time_Budget_Min, Session_Type_Override, Note,
  Source user|proposal, Updated_At, Rev) in `tabs.json` + doc 02; ChangeLog `Entity` enum + `outlook`; `test_schema.js` counts 34→35.
- **Pure core** `server/outlook_core.js` (global `OutlookCore`): Fr-Do `weekOf`, strict `parseIsoDay` (rejects date-like input /
  Excel serials — pitfall "Zahlenfeld wird Datum"), weekday caps from RuleParams `time.cap.*` (fallback 60/75), `validateDay`
  (read-only history, enum checks, formula-note rejection, 15..cap minutes with hard-cap reason), `validateBatch` (unique dates,
  ≤31), `capacityDiff` (per-week sessions/minutes before/after), `rangeSet` ("Mehrere Tage"), `applyToRows` (Rev+1 rewrite /
  Rev-1 append), `resolveDefaults`, `applyToDays` (horizon overlay: `no` drops the day). Tests: `tests/outlook_core_test.js` (15 tests).
- **Server** `Api_outlook.gs`: `api_getOutlook(from,to)` (≤62 days, sorted rows + baseRev/today/enabled), `api_saveOutlook(opId, days, baseRev)`
  — one ScriptLock, Config flag `outlook_enabled` (default TRUE), opId-idempotent via ChangeLog `CHG_<opId>` written FIRST (crash replay
  re-applies the stored after-state), tab-level `STALE_REV`, all cells via `ApiCore.safeText` (registered in `write_paths_test.js`),
  `replanOffered=true` on any `no` day (D143), capacity diff in the response, `Api_bumpVersion_` after write. Tests: `tests/api_outlook_test.js`
  (5 vm-harness tests: range read, write+ChangeLog+lock+bump, replay, STALE_REV/validation/read-only rejections, disabled flag + LOCK_BUSY).
- **Client** `client/outlook.js` (`TcOutlook`, include `js/outlook.html` in Index.html): new **Ausblick** tab in `screens.js` — 21 days
  grouped by Fr-Do week, tap row → bottom sheet (Training radio, Gym select from `api_formCatalog`, Minuten stepper ±15 with cap,
  Einheit chips, Notiz), range mode, draft kept in module state across re-render, save via `api_saveOutlook` with generated opId,
  STALE_REV → reload, capacity diff line, "Plan anpassen" → `api_enqueueJob('horizon_update', …)`. Pure helpers tested in
  `tests/client_outlook.js` (5 tests); DOM not harness-covered → user checks.
- **Generator**: `Api_plan.gs` `ApiPlan_run_` reads the day row — `Training=no` → empty plan with `noTraining:true` + warning
  `outlook_no_training`; else gym/budget/session-type defaults (explicit params win, D139). `Api_jobs.gs` horizon_update input
  overlays OutlookDays via `OutlookCore.applyToDays` (D140).
- **Docs**: D139/D140/D143 in `decided_rules.md`; `docs/webapp/handoff/E-10-user-checks.md`; doc 02 TAB-35 + ChangeLog enum.

## Open / not done (wave 2 or later)
- Runner prefill from the day row (flow.js gym/minutes at session start) — wave 2 per WORKSTREAMS.
- Offline queue op `outlook_save` (save is a direct call with opId; crash-retry works, offline does not).
- `tools/training_tools.py horizon` CSV input for exported outlook rows + weekly-review "Ausblick prüfen" step (owner step, pitfall guard).
- Browser check of the new tab (no harness) → E-10-user-checks.md.

## Guards hit
write_paths_test (Api_outlook.gs registered, 3 write sites), field_reads (tabs.json columns), today_guard (server
`ApiJobs_todayIso_`, client `ctx.isoToday()`), no-alert (no window.confirm), test_schema counts, kit/migration regenerated
(`build_kit.js`, `import_history.py`, `import_plan.py`).
