# Handoff index

- **Web app (current, 09.11.2026)**: see `docs/webapp/handoff/MIG-P1.md` (migration P1; `P1.md` is the older design-package handoff).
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
