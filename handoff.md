# Handoff index

- **Web app (current, 09.11.2026)**: block below; long history in `docs/webapp/handoff/MIG-P1.md` (`P1.md` = older design-package handoff).

# Handoff web app, migration P1 (09.11.2026, worktree `.claude/worktrees/quizzical-pascal-991a20`, branch claude/quizzical-pascal-991a20, nothing pushed)

**Done**: MIG-05 PASS on a real Sheet; MIG-06 merges/equipment/collisions/Gyms/anchors confirmed (D35-D38); MIG-12 `Principles` + `RuleParams` seed (D40), MIG-13 reconcile report signed off (D41), commits d67ce6c, d2c7667; ts-check/eslint declined (D39). 42 migration tests green; `python -I migration/import_history.py` then `python -I migration/reconcile_report.py` = 0 differences.
**Decisions**: `docs/webapp/decided_rules.md` D1-D41 (re-read it, not the chat).
**Open (user)**: MIG-07 review round 1 (12 `preferences.md` rules, proposed Priority/Scope/Rule_Type) and MIG-09 week-override list (WO_001/WO_002: Pull 27. + 28.10.2026 -> week start 2026-10-30) were posted in chat 09.11.; answers pending. Round 2 (gyms/devices + general bullets of `preferences.md`, ~9) still to be posted. Delete the throwaway sheet "Trainingscoach DB (MIG-05 Test)".
**Next (first step)**: (1) record the user's MIG-07/09 answers in `decided_rules.md`; write the Preferences seed (TAB-03 rows, `Text_DE` verbatim, coverage script bullets vs rows, MIG-07 acceptance) and gym facts -> `Gyms.Quirks`; (2) `git merge master`, re-run importer + `reconcile_report.py` (Principles are read from CLAUDE.md); (3) MIG-11 Drive upload (`python -I migration/make_manifest.py`, upload CSVs + MANIFEST.csv + reconcile.json + RECONCILE.md, compare sha256; user does it); (4) equipment catalog tab design (D34, only proposed).
**Verified**: unit tests, real-data import, fresh-context code review of MIG-06 and MIG-12/13. **Not verified**: the 64 high-confidence equipment rows one by one; rules-source numeric scan (deferred to MIG-22); Drive upload.
- Copilot log path (05.11.2026): below, unchanged.

# Handoff – Copilot-Logweg (05.11.2026)

**Done**: Pack-Builder (04 Plan + 06 Mapping, `--check/--publish`), `notebook_instructions.txt` (<8000 Zeichen), Mapping-Aliase, Watcher `tools/watch_copilot_logs.ps1`, README, Konzept, `patches_01_03.md`, Skills (sync-inbox, log-workout, daily-plan, weekly-review: Publish-Schritt). 38 Tests grün.
**Decisions**: 02 entfällt; 04 (Markdown) einzige Plan-/Regelquelle; 07 nie von Copilot beschrieben; Körperdaten per Wochenpaket; Incline Press je Seite; Logs `Working Store\logs\JJJJ-MM-TT_log.md`.
**Open**
- Nutzer: Notebook-Anweisungen aus `notebook_instructions.txt` einfügen; 01/03 nach `patches_01_03.md` anpassen; Watcher-Task per README registrieren (`tools/register_log_watcher_task.ps1`, ereignisgesteuert statt 5-Min-Takt).
- `--publish` noch nicht gelaufen; echter Watcher-Lauf und `claude -p`-Rechte ungetestet.
- Daten: Elz-Incline 31.10. auf je Seite, Backfill 31.10.–05.11., `plan_horizon.md` neu, Plan Fr 06.11., Session_Min=50, "Block 4"-Labels.
- Addendum-Sync, CLAUDE.md-Pitfalls nur auf `main`. `/code-review high` nicht gelaufen (Commits 89d82e7, 9a19369 + neu).
**Next**: Daten-Korrekturen, dann `--publish`, Watcher mit Beispiellog testen.
**Verified**: `build_copilot_pack.py --check`, Unit-Tests. Nicht: Copilot-Seite, OneDrive, Scheduler.
