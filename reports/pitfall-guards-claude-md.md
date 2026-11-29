# Proposed CLAUDE.md update: guard per pitfall (append `Guard:` to each entry; no counts)
- 4 Week not a key: `tests/test_doc_guards.py` TestWeekIsNotAKey (scrambles Week, aggregation must not change).
- 8 Tagesweise Drift: `weekly_sums_over_limits` (tt.ACCEPT corridor + Calves cap) on plan_horizon.md.
- 10/13/17/39: `tests/test_doc_guards.py` (KEY_FACTS, PREF_REFERENCES + KNOWN_GAPS, header-date plan block, generated artefacts have an owner).
- 11 Log-Commit fremde Änderungen: `tests/test_hooks.py` runs the real hook (pathspec commit).
- 12 alert/confirm: eslint `no-alert` + `webapp/tests/no_dialog_scan_test.js` (HTML).
- 18/19: `training_tools.py validate` warnings (New_Device hint from WARN_FROM, Training_Phase) and `refuse_chat_export` for `append`/`correct`.
- 22/26: `migration/tests/test_seed_facts.py` (FACTS, absence needs dated user confirmation).
- 32/35/43/45: `webapp/tests/write_paths_test.js`, `field_reads_test.js`, P43 in `server_core_test.js` (dropped keys), harness dispatch guard in `client_runner.js`.
- 42 UTC today: `webapp/tests/today_guard_test.js` (scan pinned by count + behavioural isoToday).
- 46/generated files: `kit_fresh_test.js`, `migration/tests/test_out_fresh.py`; `npm run check` runs `check:py`.
- 47 unrendered control: `assertRendered` in client_runner.js (`unchecked` opt-out is explicit).
Pitfall class to add: "Test dispatches on a control that is not rendered" (covered by 47).
