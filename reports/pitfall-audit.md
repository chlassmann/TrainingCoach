# Pitfall audit 16.11.2026 (CLAUDE.md "Known pitfalls", 49 bullets; Haiku read-only, code reading, not executed)

Default runner = `npm run check` in `webapp/` or `python -I -m unittest discover -s tests` / `-s migration/tests`.
Counts: GUARDED 26, PARTIAL 12, NONE 7, MANUAL 4 (27 Live-Sheet-Import, 33 Test-Stubs, 36 Eingabe beim Neuzeichnen, 49 Stub-Kontext).

## Gaps (PARTIAL / NONE) with proposed mitigation
| # | Pitfall | Class | Existing guard | Proposed mitigation |
|---|---|---|---|---|
| 4 | Week nicht eindeutig | PARTIAL | volume() keys on Datum, no test | Test: set all Week values constant, volume/horizon output unchanged |
| 8 | Tagesweise Drift | NONE | TestHorizonTargets only | Test: per-muscle sets of next_session_plan for the week <= plan_horizon targets |
| 10 | Widersprüchliche Regeln in Doku | PARTIAL | TestDocConsistency (named rules) | Test: key rule phrases consistent across CLAUDE.md, coaching_rules.md, addendum, SKILL.md |
| 11 | Log-Commit mit fremden Änderungen | NONE | `.claude/hooks/post_write_training_log.sh` does `git add data/` (works AGAINST the pitfall) | Hook: add only training_log.csv / body_metrics.csv; skip commit if other data/ paths are staged |
| 12 | Kalibrierung/Abweichung nicht markiert | NONE | prose in log-workout / daily-plan skills | validate() warning: New_Device=ja or top-set RIR above target without Notes hint |
| 13 | Nutzerwunsch nur im Gespräch | PARTIAL | TestUserRulesAndPlanHandover | Check each preferences.md rule is referenced where it applies (plan_horizon / addendum) |
| 17 | Mobiler Chat plant ohne PC-Plan | PARTIAL | addendum prose, PC freshness test | Test: addendum has the ask-first clause; next_session_plan has a block per upcoming day |
| 18 | Week mit Training_Phase verwechselt | NONE | validate() Week format only | validate() warning when Training_Phase "Block N" disagrees with current_cycle.md |
| 19 | Chat-Exporte im Inbox-Ordner | PARTIAL | sync-inbox prose; first-table parse test | append refuses `*_chat_export.md` |
| 22 | Doku-Fix ohne Quelle | PARTIAL | a few seed assertions (D43-D48, Sheraton) | Narrow: documented seed facts with D-IDs get seed assertions (list-driven) |
| 26 | Tabellenzeile ≠ Wirkung im Code | PARTIAL | TestSheratonEquipmentSeed, availability test | Test: no GymEquipment Present=no without a confirmation marker |
| 32 | Schreibpfad ohne Formel-Guard | PARTIAL | server_core_test covers Api_log_ only | Test: scan server/*.gs for setValues/Api_append_ callers, each goes through safeText |
| 35 | window.confirm/alert/prompt | NONE | none | `'no-alert': 'error'` in webapp/eslint.config.js |
| 39 | Wartungsschritt ohne Besitzer | PARTIAL | weekly-review HorizonTargets step | Test: each generator-written tab/file is named in some SKILL.md |
| 42 | Server-Tag (UTC) ≠ Handy-Tag | PARTIAL | body_import_test weekOf at Berlin midnight | Test: "today" helpers at Berlin midnight and 23:30Z |
| 43 | Neue Sheet-Spalten erreichen Live-Sheet nicht | PARTIAL | D120 guard BodyMetrics only | Test: every column a server write uses exists in tabs.json; toRow fails/flags unknown keys |
| 45 | Regel liest Felder, die es nicht gibt | NONE | none generic | Test: `.<Field>` reads in webapp/rules and server mappers are tabs.json columns |
| 46 | Commit-Gate unvollständig | PARTIAL | npm check excludes Python | `check:py` script (both discover runs) in the check chain, or commit hook |
| 47 | UI-Control ersetzt, Test an altem Handler | NONE | none | fake_dom harness fails when a test dispatches on a selector absent from the rendered DOM |

## Extra (not a bullet yet)
- Generated files: no test that `webapp/schema/kit/Code.gs` equals `node webapp/schema/build_kit.js` output; no staleness check for `migration/out/*.csv` (tests regenerate into tempdirs only). Mitigation: freshness tests like `TestCopilotPack.test_generated_files_are_current`.
