"""E-9 (D137/D138/D142): PC-side `last` with `--device <Equipment_ID>` — parity with the JS rule webapp/rules/lastLoad.js.

In this repo the legacy tools/training_tools.py is a frozen snapshot (fixtures/legacy-snapshot, read-only), so the PC coach
lives here: it reads the exported tabs (migration/out/*.csv) and answers "last load of an exercise at a gym", optionally
keyed by the shared device (Equipment_ID) exactly like the app rule.

Lookup key (parity with lastLoad.js):
  - dumbbells/barbells/bodyweight (and every non-gym-bound exercise): any gym (KH/LH sind immer gleich), regardless of Load_Share
  - with --device EQ and the current gym's link Load_Share=shared: (Exercise_ID, Equipment_ID) over all gyms whose link
    for EQ is shared; historic rows without Equipment_ID fall back to gym-only (no guessing)
  - otherwise: (Exercise_ID, Gym_ID) as before

Run: python -I migration/last_load.py last <Exercise_ID> --gym GYM_ID [--device EQ_ID] [--out DIR]
Stdlib only. Deterministic.
"""
import argparse
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "migration" / "out"

ALWAYS_SHARED_TYPES = ("dumbbell", "barbell", "bodyweight")


def _cell(row, key):
    return (row.get(key) or "").strip()


def last_load(rows, exercise_key, gym, exercise_map, equipment_id=None, device_links=None):
    """Mirror of webapp/rules/lastLoad.js lastLoad(). rows: dicts with Set_ID, Date, Gym, Exercise_ID, Set_No, Granularity,
    Status, Role, Supersedes_ID, Equipment_ID. Returns {'rows': [...], 'crossGym': bool, 'found': bool}."""
    entry = exercise_map.get(exercise_key)
    gym_bound = bool(entry["Gym_Bound"]) if entry else True  # unknown exercise = gym-bound (D68)
    etype = (entry.get("Equipment_Type") or "").lower() if entry else ""
    always_shared = (not gym_bound) or etype in ALWAYS_SHARED_TYPES

    eq = equipment_id or ""
    shared_gyms = None
    if eq and device_links:
        mine = next((l for l in device_links if _cell(l, "Equipment_ID") == eq and _cell(l, "Gym_ID") == gym), None)
        if mine and _cell(mine, "Load_Share").lower() == "shared":
            shared_gyms = {_cell(l, "Gym_ID") for l in device_links
                           if _cell(l, "Equipment_ID") == eq and _cell(l, "Load_Share").lower() == "shared"}

    superseded = {r["Supersedes_ID"] for r in rows if r.get("Supersedes_ID")}

    def qualifies(r):
        if r.get("Exercise_ID") != exercise_key:
            return False
        if r.get("Granularity") not in (None, "", "set"):
            return False
        if r.get("Status") == "skipped" or r.get("Role") == "warmup":
            return False
        if r.get("Set_ID") in superseded:
            return False
        if always_shared:
            return True
        if shared_gyms is not None:
            # (Exercise_ID, Equipment_ID) over the shared gyms; historic rows without Equipment_ID stay gym-only
            return (r.get("Equipment_ID") == eq and (r.get("Gym") or "") in shared_gyms) or \
                   (not r.get("Equipment_ID") and r.get("Gym") == gym)
        return r.get("Gym") == gym

    qualifying = [r for r in rows if qualifies(r)]
    if not qualifying:
        return {"rows": [], "crossGym": False, "found": False}
    latest = max(r["Date"] for r in qualifying)
    session = sorted((r for r in qualifying if r["Date"] == latest), key=lambda r: int(r.get("Set_No") or 0))
    return {"rows": session, "crossGym": any(r.get("Gym") != gym for r in session), "found": True}


def load_tables(out_dir=OUT):
    """Read the exported tabs into the shapes last_load needs (Sets joined with Sessions.Gym_ID)."""
    def read(name):
        with open(Path(out_dir) / name, encoding="utf-8-sig", newline="") as f:
            return list(csv.DictReader(f))

    sessions = {r["Session_ID"]: r for r in read("Sessions.csv")}
    rows = []
    for r in read("Sets.csv"):
        rows.append({
            "Set_ID": r["Set_ID"], "Date": r["Date"][:10], "Gym": _cell(sessions.get(r.get("Session_ID"), {}), "Gym_ID"),
            "Exercise_ID": r["Exercise_ID"], "Set_No": r.get("Set_No") or 0, "Granularity": r.get("Granularity"),
            "Status": r.get("Status"), "Role": r.get("Role"), "Supersedes_ID": r.get("Supersedes_ID"),
            "Equipment_ID": _cell(r, "Equipment_ID"), "Weight_Kg": r.get("Weight_Kg"), "Reps": r.get("Reps"),
            "RIR": r.get("RIR"), "New_Device": r.get("New_Device"),
        })
    exercise_map = {r["Exercise_ID"]: {"Equipment_Type": r.get("Equipment_Type"), "Gym_Bound": (r.get("Gym_Bound") or "").upper() == "TRUE"}
                    for r in read("Exercises.csv")}
    device_links = read("GymEquipment.csv")
    return rows, exercise_map, device_links


def cmd_last(args):
    rows, exercise_map, device_links = load_tables(args.out)
    out = last_load(rows, args.exercise, args.gym, exercise_map, equipment_id=args.device, device_links=device_links)
    if not out["found"]:
        print("keine Sätze gefunden")
        return 1
    for r in out["rows"]:
        other = " [geteilt]" if r.get("Gym") != args.gym else ""
        dev = " @ " + r["Equipment_ID"] if r.get("Equipment_ID") else ""
        print(f"{r['Date']} | {r.get('Gym') or '?'}{other} | {r['Exercise_ID']}{dev} | Satz {r.get('Set_No')} | "
              f"{r.get('Weight_Kg') or '?'} kg | {r.get('Reps') or '?'} Wdh. | RIR {r.get('RIR') or '?'}")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="E-9 PC coach: last load of an exercise, optionally by shared device (parity with lastLoad.js)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    l = sub.add_parser("last", help="Letzte Sätze einer Übung an einem Gym [--device EQ_ID]")
    l.add_argument("exercise", help="Exercise_ID")
    l.add_argument("--gym", required=True, help="Gym_ID")
    l.add_argument("--device", default=None, help="Equipment_ID des verknüpften Geräts (Load_Share=shared -> geräteübergreifend)")
    l.add_argument("--out", default=str(OUT), help="Verzeichnis der Export-CSVs (default migration/out)")
    args = ap.parse_args(argv)
    if args.cmd == "last":
        return cmd_last(args)
    return 2


if __name__ == "__main__":
    sys.exit(main())
