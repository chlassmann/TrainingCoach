# Handoff index

- **Web app, combined (09.11.2026)**: block below. History: `docs/webapp/handoff/MIG-P1.md` (migration), `docs/webapp/handoff/P1.md` (design package), `docs/webapp/handoff/P0.md` (spikes).
- Copilot-Logweg open items (publish, watcher, review of 89d82e7/9a19369): **ignored by user**, not tracked here.

# Handoff web app, combined (09.11.2026, worktree `.claude/worktrees/quizzical-pascal-991a20`, branch claude/quizzical-pascal-991a20, nothing pushed)

**Done**: MIG-05 PASS on a real Sheet; MIG-06 merges/equipment/Gyms/anchors confirmed (D35-D38); MIG-07 round 1 + MIG-09 overrides (D42); MIG-12/13 `Principles` + `RuleParams`, reconcile 0 differences (D40-D41); ts-check/eslint declined (D39). Web-app design branch `claude/reload-skills-c0a88b` merged in; its worktree and branch removed.
**Decisions**: `docs/webapp/decided_rules.md` D1-D45 (re-read it, not the chat). New: D43 round-2 answers, D44 abductor rule dropped, D45 gym100 has a rack. D44/D45 edits on master await go-ahead.
**Next (first step after go-ahead)**: (1) apply D44/D45 on master, re-sync Copilot pack; (2) on this branch: Preferences seed (TAB-03, `Text_DE` verbatim) and `Gyms.Quirks` from D43; (3) `git merge master`, re-run `python -I migration/import_history.py` and `python -I migration/reconcile_report.py`; (4) code review of unreviewed code commits, then merge to master if approved; (5) MIG-11 upload (user does it).

**Open, waiting for user input**
1. Go-ahead to apply D44/D45 on master (another session is active on master).
2. Plan abductors/adductors later? Default: no.
3. Run `/code-review high` on MIG code commits e7d46e2, 05c9079, a2c1287, 1ff3c83 (not run) before merging to master: yes/no.
4. Equipment catalog tab design (D34, only proposed): now or later?
5. MIG-11 Drive upload after master merge: user does it, compare sha256.
6. Delete throwaway sheet "Trainingscoach DB (MIG-05 Test)".
7. P0 spike user tests (Pixel MIG-01, MIG-02 aliases, MIG-03 buttons 2-4; build 4 deploy): still pending? Confirm.

**Verified**: earlier session: unit tests, real-data import, fresh-context review of MIG-06 and MIG-12/13. This combine (b9b7196): `migration/tests` 42 OK; `reconcile_report.py` exit 0, 0 differences in all checks.
**Not verified**: 64 high-confidence equipment rows one by one; rules-source numeric scan (MIG-22); Drive upload; P0 spikes on device.
