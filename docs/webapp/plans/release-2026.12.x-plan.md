# Release 2026.12.x - Plan

## Goal

Hinted Health Sync days can be checked in Körper, the remaining grilling decisions (D197) are built, and the agreed refactors land in the same release, with the full test suite and a rendered check of every tab green.

## Context

- Decisions: D197 in `docs/webapp/decided_rules.md` (grilling session 21.12.2026); review: Claude Doc "TrainingCoach code, data and frontend review".
- Prerequisite: release 2026.12.21 incl. Nachtrag 1 is deployed (day split already holds hinted days back and logs them).
- Constraints: personal tool, new logic only in pure cores (`server/*_core.js`, `client/*.js` logic parts), adapters stay thin; no schema change where an existing column or enum fits; offline at the gym must keep working for training, swaps and saving.

## In Scope

| WP | Deliverable | Key decisions |
|---|---|---|
| WP1 | Validation of held Health Sync days | Held days parked in `DataQuality` (`Tab=BodyMetrics`, `Row_Key=<date>`, `Field=day`, `Type=import_flag`, `Raw_Value`=day values JSON, `Handling`=hint, `Status=open`). Körper: card "N Tage prüfen" + tab badge; actions Übernehmen (`body_week` with `confirm: true`), Korrigieren (day form), Verwerfen (`ignored`, permanent). Nightly import skips a (day, values hash) already decided; a changed value is new. |
| WP2 | Manual Health Sync as background job | Job type `health_sync` (JobsCore, client allow-list, executor); status in Körper ("Sync läuft", "fertig: N Tage, M zu prüfen"); overlapping manual and nightly runs wait for each other (script lock or a run flag). Nightly 05:45 import stays. |
| WP3 | Plan review: Undo and override | Automatic fixes stay; "Rückgängig" restores the original plan; an unresolved revision becomes a warning with "Trotzdem starten" (ChangeLog entry + session flag visible to AG-11 facts). |
| WP4 | AG-12 session assessment repaired | Trigger on swap, add, remove during a running session; changes within 30 s bundled; max 10 calls per session. The assessment text appears in a dismissible in-app dialog after any open sheet or focused input is left; a status line remains visible. Unavailable assessments use a rule-based fallback; after the call limit the fallback stays in the status line. Routing per `ModelRouting-2026.12.21.tsv`. |
| WP5 | Research fixes (stays monthly) | Crossref 429: retry after 30 s, 60 s, 120 s; User-Agent with contact `OWNER_EMAIL`; failed screening schema: one retry, then partial result. |
| WP6 | Legacy removal | AG-08 log intake (`logparse_core.js`, its parts of `Api_research.gs`, ModelRouting AG-08), `export_legacy_csv`, `webapp/spikes/`, `migration/live-migrate/`, legacy full-replace body payload in `screens_core.js`; Principles `data/*.md` references corrected. Fixtures and migration scripts stay. |
| WP7 | Schema check (M8) | Read-only check of the Sheet against `tabs.json` (missing columns, enum violations, empty required fields, orphan tabs) writing findings to `DataQuality`; no automatic correction. |
| WP8 | Dev panel and accessibility | Dev panel and Replay removed from the production build (L6/F5); `role="alert"` on banners, tablist semantics on `#flow-nav` (F4). |
| WP9 | Refactors | M11 `SPREADSHEET_ID` (read order SPREADSHEET_ID, TEST_SS_ID, SHEET_ID; warning once per execution on a legacy name; `CROSSCHECK_SS_ID` stays); M12 `catalog_data.gs` to a Drive JSON file (file ID in a script property, read by `catalogReviewLoad`), `report_data.gs` stays; L1 `tests/run_all.js` (all files, summary, exit code); L2 `server/*_core.js` in `tsconfig.json`, 3 real errors fixed; L3 `guard` renamed `Api_guardCall_`. |
| WP10 | Client modules (F3, F2) | F3: `screens.js` and `runner.js` split by screen, plain JS, behaviour and tests unchanged. F2: build-time minification (esbuild devDependency in `build.mjs`); lazy loading of `screens` (Woche), `shot` (Körper), `outlook` (Ausblick), `settings` + `debug` (Einstellungen), `chart`; eager: `rules`, `queue`, `flow`, `safety`, `runner`, `picker`, `exmap`; after the first online load every lazy module is prefetched in the background and cached per `BUILD_ID`. |

## Out of Scope

- Asynchronous plan review, ConfigStore, read batching, client call timeout (dropped in D197).
- Owner guard on editor entries (parked: access MYSELF).
- Git, clasp and CI changes (user decision R2-Q4); fixtures commit (H1).
- Models table refactor (M6 code part); prices are aligned as Sheet data.

## Tasks (order)

1. WP9 L1 first (the runner gives a summary for every later step), then L2, L3, M11.
2. WP6 legacy removal (smaller surface before feature work).
3. WP1, WP2 (share the Health Sync adapter), then WP3, WP4, WP5, WP7, WP8.
4. WP9 M12.
5. WP10 last (largest diff; runs against a stable feature set).

## Acceptance Criteria

- [ ] A held day appears in Körper within the next import; Übernehmen writes it once; Verwerfen is never asked again for the same values; a changed value is asked again.
- [ ] Manual sync returns at once, shows progress, and never runs in parallel with the nightly import.
- [ ] "Rückgängig" restores the original plan; "Trotzdem starten" starts the session and leaves a ChangeLog row and a session flag.
- [ ] AG-12: at most 10 calls per session in a scripted swap storm; bundling verified with a fake clock.
- [ ] Research: a stubbed Crossref 429 sequence is retried 3 times with growing delays, then the job finishes with a partial result instead of failing.
- [ ] Legacy items gone, no reference left (`grep` clean), tests green.
- [ ] Schema check reports the known drift of the MIG-05 test workbook (orphan tabs, enum violations) into `DataQuality`.
- [ ] Production build has no Dev panel; a11y attributes present.
- [ ] `node tests/run_all.js` reports all files; `tsc` passes including `server/*_core.js`.
- [ ] Training, swaps and saving work in airplane mode after one online load; Woche, Körper, Ausblick, Einstellungen work offline after the background prefetch; first offline open of an unfetched module shows a clear message.
- [ ] Every tab rendered and screenshot-checked with Playwright (light and dark theme).

## Verification

- Automated: `node tests/run_all.js`; `npm run typecheck && npm run lint` (user machine, needs `npm ci`); `node build.mjs`.
- Manual: Playwright render of each tab; offline test in the browser (network off after first load); on the phone: one held day confirmed, one discarded.
- Independent review: required (large diff, client restructuring).
- QA: required (high impact on the gym flow, high uncertainty in WP10).

## Risks and Decisions

- WP10 restructures the two largest client files while lazy loading changes load order: highest regression risk; done last, behind the full suite and the rendered check.
- Lazy modules are injected as script elements from cached text; the HtmlService sandbox must allow it (verify early in WP10 with one small module, fallback: eager load).
- esbuild needs `npm install` with network on the user machine; the sandbox build cannot fetch it.
- Held days keep all their values back, not only the hinted field; WP1 shows the full day so nothing is lost.

## Next Action

Dev: start WP9 L1 (`tests/run_all.js`) once release 2026.12.21 incl. Nachtrag 1 is deployed.
