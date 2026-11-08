# Handoff index

- **Web app (current, 08.11.2026)**: see `docs/webapp/handoff/P1.md` (design package reviewed and committed; next: P0 spikes).
- **Web app P0 spikes (08.11.2026, partial, NO go/no-go yet)**: `docs/webapp/handoff/P0.md` on branch `claude/quizzical-pascal-991a20` (worktree `quizzical-pascal-991a20`). Spike code reviewed (`/code-review high`), all 10 findings fixed and committed (f813f5c, fixes not re-reviewed); build 4 not deployed yet. Open: deploy build 4, user test pastes (Pixel MIG-01, MIG-02 real aliases, MIG-03 buttons 2-4), then spikes.md + MIG-04. Do not start P1.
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
