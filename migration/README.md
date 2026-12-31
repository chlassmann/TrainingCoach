# Archived migration artifacts

The private CSV import, seed, replay, and Python cross-check pipeline has been retired. Its source scripts, private-data tests, and generated CSV inputs are no longer part of the repository or CI; do not restore private training data to make those checks run.

The frozen `sources/principles_v1.md` snapshot remains as historical provenance; its signed-off SHA-256 is checked by `webapp/tests/frozen_migration_source_test.js`. The TSV files in `docs/webapp/handoff/upload/` were inputs of the Sheet migration kit, which was removed on 2026-12-31 (the app runs on Firestore); they stay as historical provenance only.
