"""MIG-21: freeze the corrected Python oracle (tools/training_tools.py, K1 fixed) as golden data.

Writes into this folder:
  inputs/training_log.csv       frozen copy of data/training_log.csv (input)
  inputs/exercise_map.csv       frozen copy of data/exercise_map.csv (input)
  volume_real_log.json          expected volumeWeek output for every training week (Fri-Thu), incl. cap violations
                                and unmapped names, plus generating commit and input hashes.
Run: python -I webapp/tests/golden/generate_volume_golden.py
"""
import hashlib
import json
import shutil
import subprocess
import sys
from datetime import timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import training_tools as tt  # noqa: E402


def sha(p):
    # hash after normalising line endings so a git checkout (LF/CRLF) does not change it
    return hashlib.sha256(Path(p).read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def main():
    (HERE / "inputs").mkdir(exist_ok=True)
    for src in (tt.LOG, tt.MAP):
        shutil.copyfile(src, HERE / "inputs" / Path(src).name)
    rows = tt.read_log(HERE / "inputs" / "training_log.csv")
    mapping = tt.load_map(HERE / "inputs" / "exercise_map.csv")
    dates = [tt.parse_date(r[tt.COLUMNS.index("Datum")]) for r in rows[1:]]
    start, last = tt.week_start(min(dates)), tt.week_start(max(dates))
    weeks = []
    d = start
    while d <= last:
        s, e, week, over, unmapped = tt.volume(rows, d, mapping)
        if week or unmapped:
            weeks.append({
                "week_start": s.isoformat(), "week_end": e.isoformat(),
                "volume": {g: round(v, 6) for g, v in sorted(week.items())},
                "cap_violations": sorted([[tt.parse_date(day).isoformat(), g, round(v, 6)] for day, g, v in over]),
                "unmapped": unmapped,
            })
        d += timedelta(days=7)
    commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    out = {
        "function": "volumeWeek", "oracle": "tools/training_tools.py volume() (K1 fixed, MIG-20)",
        "generated_from_commit": commit,
        "inputs": {"training_log.csv": sha(HERE / "inputs" / "training_log.csv"),
                   "exercise_map.csv": sha(HERE / "inputs" / "exercise_map.csv")},
        # RuleParams keys (migration/seed_rules.py); core groups are the oracle's CORE list
        "params": {"hard_set.max_rir": tt.HARD_RIR_MAX, "session.group_cap": tt.SESSION_CAP,
                   "indirect.weight": 0.5, "core_groups": tt.CORE},
        "not_covered": "Week_Override (D10), set_edit supersede and legacy_exercise rows: the Python oracle "
                       "buckets by Datum only; these are hand-written cases (hand_written/*.json).",
        "weeks": weeks,
    }
    (HERE / "volume_real_log.json").write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{len(weeks)} weeks, {sum(len(w['cap_violations']) for w in weeks)} cap violations, "
          f"{sum(len(w['unmapped']) for w in weeks)} unmapped entries")


if __name__ == "__main__":
    main()
