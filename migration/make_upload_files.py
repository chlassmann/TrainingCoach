"""Live-sheet upload files (tab-separated, paste into a temporary tab or row 1). The import never updates the live sheet, so each
schema change needs a manual step; these files carry the values, derived from the seed and tabs.json (never typed by hand).
Run `python -I migration/make_upload_files.py` to (re)write docs/webapp/handoff/upload/. Tests: migration/tests/test_import.py."""
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UPLOAD = ROOT / "docs" / "webapp" / "handoff" / "upload"
OUT = ROOT / "migration" / "out"
sys.path.insert(0, str(ROOT / "migration"))


def exercises_movement_pattern():
    """A-1 (D115): Exercise_ID -> Movement_Pattern for every tagged exercise."""
    rows = csv.DictReader(open(OUT / "Exercises.csv", encoding="utf-8", newline=""))
    return "Exercise_ID\tMovement_Pattern\n" + "".join("%s\t%s\n" % (r["Exercise_ID"], r["Movement_Pattern"]) for r in rows if r["Movement_Pattern"])


def plansessions_cue():
    """D-1 (D114): Plan_Item_ID, Notes (original, seed), Cue, Notes (new, internal); empty cell = empty."""
    import classify_notes as cn
    import import_plan as ip
    review = cn.run(write=False, originals=ip.run()["NotesOriginal"])
    return "Plan_Item_ID\tNotes_original\tCue\tNotes_new\n" + "".join(
        "%s\t%s\t%s\t%s\n" % (r["Plan_Item_ID"], r["Notes_original"], r["Cue"], r["Notes_internal"]) for r in review)


def bodymetrics_headers():
    """Package B: header cells Q1.. of BodyMetrics (columns after Op_ID), tab-separated = one row to paste into Q1."""
    tabs = json.load(open(ROOT / "webapp" / "schema" / "tabs.json", encoding="utf-8"))
    tabs = tabs if isinstance(tabs, list) else tabs["tabs"]
    cols = [c["name"] for c in next(t for t in tabs if t["tab"] == "BodyMetrics")["columns"]]
    return "\t".join(cols[cols.index("Op_ID") + 1:]) + "\n"


FILES = {"exercises_movement_pattern.tsv": exercises_movement_pattern, "plansessions_cue.tsv": plansessions_cue,
         "bodymetrics_headers_Q1.tsv": bodymetrics_headers}

if __name__ == "__main__":
    UPLOAD.mkdir(parents=True, exist_ok=True)
    for name, fn in FILES.items():
        (UPLOAD / name).write_text(fn(), encoding="utf-8", newline="\n")
        print("wrote", name)
