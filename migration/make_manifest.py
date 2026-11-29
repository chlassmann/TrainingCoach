"""Writes migration/out/MANIFEST.csv (file, rows, bytes, sha256) for the manual Drive upload (MIG-11).
Run after import_history.py: python -I migration/make_manifest.py"""
import csv, hashlib, sys
from pathlib import Path

out = Path(__file__).resolve().parent / "out"
KNOWN = {"Sets", "Sessions", "Readiness", "BodyMetrics", "WeekOverride", "Exercises", "ExerciseMuscle", "ExerciseAlias", "Gyms", "Principles", "RuleParams"}
files = sorted(p for p in out.glob("*.csv") if p.stem in KNOWN) + [out / "reconcile.json"]  # stale files are ignored
if not files[:-1] or not files[-1].exists():
    sys.exit("no CSVs in migration/out; run import_history.py first")
with open(out / "MANIFEST.csv", "w", encoding="utf-8", newline="") as fh:
    w = csv.writer(fh, lineterminator="\n")
    w.writerow(["file", "data_rows", "bytes", "sha256"])
    for p in files:
        with open(p, encoding="utf-8", newline="") as f:
            rows = sum(1 for _ in csv.reader(f)) - 1 if p.suffix == ".csv" else ""
        w.writerow([p.name, rows, p.stat().st_size, hashlib.sha256(p.read_bytes()).hexdigest()])
        print(p.name, rows)
print("wrote", out / "MANIFEST.csv", "(upload the listed CSVs plus MANIFEST.csv and reconcile.json)")
