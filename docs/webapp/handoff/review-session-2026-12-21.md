# Handoff review session 21.12.2026 (release 2026.12.21 incl. Nachtrag 1)

## Done (no commit: worked on the zip archive, no git repo; patch `TrainingCoach-2026.12.21.patch`, 24 files)
- Review (Claude Doc "TrainingCoach code, data and frontend review"); Phase 0 fixes H2, H3, H6, M1, H5 budget gate (D194)
- Health Sync consolidation across overlapping exports (D195), verified on the real Drive exports
- CI hardening M10, AppLog uuid L5 (D196); Nachtrag 1: day split instead of auto-confirm, `access: MYSELF` (D197)
- Release notes, routing TSV (EUR prices), plan for 2026.12.x, review doc updated

## Decisions (final wording in `docs/webapp/decided_rules.md` D194 to D197)
- Personal tool now; rebuild trigger = first real second user or other people's health data
- Soft Health Sync hints need user validation; plan review stays before the start; 1 to 2 min latency acceptable
- 2026.12.x = features and refactors in one release (lazy loading accepted with background prefetch)

## Open
- H1: `fixtures/legacy-snapshot` missing in the archive; 6 test files and CI stay red without it
- Sheet actions of the release (routing TSV, `llm_debug`, `usd_eur`, second account removal) not done
- Release 2026.12.21 not deployed; release 2026.12.x not started

## Next
- First step: deploy 2026.12.21 per `docs/webapp/releases/release-2026.12.21.md` (backup BodyMetrics before `ApiDriveImport_backfill40`)
- Then WP9 L1 (`tests/run_all.js`) per `docs/webapp/plans/release-2026.12.x-plan.md`
- Read first: D197, the plan, `docs/webapp/handoff/review-phase0-2026-12-21.md`

## Verified
- Run: node syntax check (all .gs/client/server/rules/tests), 67 of 73 test files (1,109 cases), build (BUILD_ID 70882927568c), patch round-trip
- Not run: `tsc`, `eslint`, Apps Script runtime, CI, live Sheet; Python migration tests fail only on missing fixtures
