"""D103 seed for the HorizonTargets tab (TAB-34): planned sets per muscle group and session for the next training weeks.

Run (after `python -I migration/import_history.py` and `python -I migration/import_plan.py`):
    python -I migration/make_horizon_seed.py [--from 2026-11-13] [--weeks 2] [--out DIR]
Stable sources only: migration/out/PlanSessions.csv (templates built from data/plan_horizon.md) and ExerciseMuscle.csv, never
data/next_session_plan.md. Python 3 stdlib only, deterministic.

Week 1 = the fractional sets of the newest template per session type (what is trained today). Each later week raises every muscle whose
weekly total is still below the corridor minimum (12) by one set in the session that already carries most of it, so the volume rises
step by step and never leaves the corridor (the generator clamps to the week corridor, cap.week.* and the session cap anyway).
The coach maintains the rows afterwards (weekly review); the file is a starting point, not a plan.
"""
import argparse
import csv
import datetime as dt
from collections import OrderedDict
from pathlib import Path

HERE = Path(__file__).resolve().parent
INDIRECT_WEIGHT = 0.5
CORRIDOR_MIN = 12
CAPPED = {"Calves"}  # weekly cap below the corridor (cap.week.calves = 8): never ramped
SESSION_ORDER = ["Pull", "Push", "LegsA", "Upper", "FullBody"]  # 'Other' (short extra units) is not part of the weekly outlook


def read(path):
    with open(path, encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def template_volume(plan_rows, em_rows):
    """session type -> muscle -> fractional sets of the newest template (ties: the one with more lines)."""
    muscles = {}
    for r in em_rows:
        muscles.setdefault(r["Exercise_ID"], []).append((r["Muscle"], r["Role"]))
    groups = OrderedDict()
    for r in plan_rows:
        if r["Pos"] == "0" or not r["Exercise_ID"]:
            continue
        groups.setdefault((r["Session_Type"], r["Date"], r["Horizon_ID"]), []).append(r)
    best = {}
    for (stype, date, _hz), lines in groups.items():
        key = (date, len(lines))
        if stype not in best or key > best[stype][0]:
            best[stype] = (key, lines)
    out = {}
    for stype, (_key, lines) in best.items():
        vol = {}
        for ln in lines:
            sets = float(ln["Sets"] or 0)
            for m, role in muscles.get(ln["Exercise_ID"], []):
                vol[m] = vol.get(m, 0.0) + sets * (1.0 if role == "direct" else INDIRECT_WEIGHT)
        out[stype] = vol
    return out


def build(plan_rows, em_rows, first_friday, weeks):
    base = template_volume(plan_rows, em_rows)
    types = [t for t in SESSION_ORDER if t in base]
    for m in set().union(*[set(base[t]) for t in types]):
        cap = 8 if m in CAPPED else 16
        total = sum(base[t].get(m, 0) for t in types)
        if total > cap:
            scale = cap / total
            for t in types:
                if m in base[t]:
                    base[t][m] = base[t][m] * scale
    rows = []
    current = {t: {m: int(v + 0.5) for m, v in base[t].items() if int(v + 0.5) > 0} for t in types}
    for w in range(weeks):
        week = (first_friday + dt.timedelta(days=7 * w)).isoformat()
        if w > 0:
            current = {t: dict(v) for t, v in current.items()}
            total = {}
            for t in types:
                for m, v in current[t].items():
                    total[m] = total.get(m, 0) + v
            for m, tot in sorted(total.items()):
                carriers = [(current[t][m], t) for t in types if m in current[t]]
                if m not in CAPPED and tot < CORRIDOR_MIN and max(carriers)[0] >= 3:
                    top = sorted(carriers, key=lambda c: (-c[0], types.index(c[1])))[0][1]
                    current[top][m] += 1
        for t in types:
            for m in sorted(current[t]):
                note = "Start = Vorlage" if w == 0 else "Wochenaufbau +1 (unter Korridor-Minimum)" if current[t][m] > int(base[t].get(m, 0) + 0.5) else ""
                rows.append({"Week_Start": week, "Session_Type": t, "Muscle": m, "Target_Sets": current[t][m], "Notes": note, "Rev": 1})
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="first", default="2026-11-13")
    ap.add_argument("--weeks", type=int, default=2)
    ap.add_argument("--out", default=str(HERE / "out"))
    a = ap.parse_args()
    first = dt.date.fromisoformat(a.first)
    if first.weekday() != 4:
        raise SystemExit("--from must be a Friday (training week Fri-Thu), got " + a.first)
    out = Path(a.out)
    rows = build(read(out / "PlanSessions.csv"), read(out / "ExerciseMuscle.csv"), first, a.weeks)
    with open(out / "HorizonTargets.csv", "w", encoding="utf-8", newline="") as fh:
        wr = csv.DictWriter(fh, fieldnames=["Week_Start", "Session_Type", "Muscle", "Target_Sets", "Notes", "Rev"])
        wr.writeheader()
        wr.writerows(rows)
    weeks = OrderedDict()
    for r in rows:
        weeks.setdefault(r["Week_Start"], {}).setdefault(r["Muscle"], 0)
        weeks[r["Week_Start"]][r["Muscle"]] += r["Target_Sets"]
    for wk, tot in weeks.items():
        print(wk, ", ".join("%s %d" % (m, v) for m, v in sorted(tot.items(), key=lambda x: -x[1])[:10]))
    print("HorizonTargets: %d rows -> %s" % (len(rows), out / "HorizonTargets.csv"))


if __name__ == "__main__":
    main()
