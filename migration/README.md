# migration/ - offline import of the legacy repo data (MIG-06 mechanical part, MIG-08, MIG-09, MIG-10)

Run: `python -I migration/import_history.py [--out DIR]`. Test: `python -I -m unittest discover -s migration/tests`.
Python 3 stdlib only; reuses `tools/training_tools.py` (not modified). Deterministic: no clock, same input = identical bytes.

Reads `data/training_log.csv`, `data/body_metrics.csv`, `data/exercise_map.csv`. Writes to `migration/out/`:
- One CSV per tab (Sets, Sessions, Readiness, BodyMetrics, WeekOverride, Exercises, ExerciseMuscle, ExerciseAlias, Gyms),
  columns and order from `webapp/schema/tabs.json`, ISO dates, no decimal commas. No row is dropped; problems are flagged in `Import_Flag`.
- `reconcile.json`: counts per tab/granularity, flag classes, unmapped, keyword collisions, set-count and volume-parity checks.
- `review_equipment.csv`: DRAFT proposals for Equipment_Type, Gym_Bound, Assisted_OK (low-confidence first).

Not decided (needs the user): the equipment proposals, Gym seed data (class, rack, quirks), the Week_Override list
(Pull 27.-28.10.2026 -> week of 30.10.2026), Is_Anchor/Has_E1rm guesses. Nothing is written to the Sheet by this script.
