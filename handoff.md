# Handoff index

- **Web app (10.11.2026)**: block below. History: `docs/webapp/handoff/MIG-P1.md` (migration), `docs/webapp/handoff/P1.md` (design package), `docs/webapp/handoff/P0.md` (spikes).
- Copilot-Logweg open items (publish, watcher, review of 89d82e7/9a19369): **ignored by user**, not tracked here.

# Handoff web app (10.11.2026, on master, nothing pushed)

**Done**: Web-app branch merged into master (963872e): design package, migration scripts (MIG-05..13), MIG-22 rule functions in JS with goldens (D62-D78), tsc strict + eslint + bundle build (D77, supersedes D39). Fresh-context code review high of the rule functions, fixes test-first (D78). K1 docs + test committed (47c2320). Worktree and branch deleted.
**Decisions**: `docs/webapp/decided_rules.md` D1-D78 (re-read it, not the chat). D47: `/code-review high` declined for the early migration commits (MIG-05 kit, MIG-06, gym seeds): they stay unreviewed.
**Verified**: on master: `python -I -m unittest discover -s tests` and `-s migration/tests` OK; `cd webapp && npm ci && npm run check` green (typecheck, eslint, goldens, real-log parity, schema test, bundle test); bundle loaded in headless Edge.
**Not verified**: real Apps Script load; TAB-32/33 and `Gyms.Brands` on a real Sheet; the new seeds in a real Sheet; 64 high-confidence equipment rows one by one; rules-source numeric scan (MIG-22); Drive upload. No web app exists to run.

**Open (waiting for you)**
1. MIG-11 Drive upload (you do it, compare sha256). Instructions: `docs/webapp/08-migration-plan.md` line 84; manifest: `python -I migration/make_manifest.py`.
2. Real Apps Script load of the bundle: `cd webapp && npm run build`, then `include('js/rules')` / `clasp push` of `dist/rules.gs`, `dist/js/rules.html` (`dist/` is gitignored).
3. Coach review of the goldens with status `draft` (deload D76 cases, D75/D78 review cases): list with `grep -l '"status": "draft"' webapp/tests/golden/hand_written/*.json`.
4. Deload prescription +3 reps (lower end of +3..5) is my assumption (D76).

**Next**: coach review of draft goldens (review-rounds, 10-15 per round), then the Apps Script load; Sheraton = Technogym only (user, 09.11.2026).
