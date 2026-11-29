"""MIG-35 offline importer: Markdown session tables -> PlanHorizon.csv / PlanSessions.csv (TAB-10 / TAB-11).

Run (after `python -I migration/import_history.py`, which writes the Exercises/ExerciseAlias seeds):
    python -I migration/import_plan.py [--out DIR]
Python 3 stdlib only, deterministic (no clock). Contract: docs/webapp/09-plan-generator.md.

Reads the latest full table per session type from data/plan_horizon.md only (data/next_session_plan.md is overwritten after every
log, so no template may live there), maps each name
to an Exercise_ID (explicit NAME_MAP first, then the ExerciseAlias seed) and FAILS LOUDLY (nothing written) if any
name is unmapped. No Markdown parser ships in Apps Script: the Sheet only ever sees these CSV rows.
"""
import csv
import json
import re
import sys
from collections import OrderedDict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "fixtures" / "legacy-snapshot" / "tools"))
sys.path.insert(0, str(HERE))
import import_history as ih  # noqa: E402
from classify_notes import split_note  # noqa: E402

IMPORT_TS = ih.IMPORT_TS
HORIZON_ID = "HZ_tpl_20261110"
HORIZON_FROM, HORIZON_TO = "2026-11-10", "2026-11-19"
PLAN_MD = "fixtures/legacy-snapshot/data/plan_horizon.md"

# key -> template definition. Date/Gym_Confirmed follow the Block-Woche 5/6 tables of plan_horizon.md (Nutzerangaben 08.11.);
# a template whose gym is not the planned gym of that date is Gym_Confirmed FALSE. est: fallback if the text has no "geschätzt ~N Min".
SOURCES = [
    dict(key="pull_elz", file=PLAN_MD, heading=r"^### Fr 23\.10\. Pull \(voll\)", stype="Pull", gym="GYM_elz",
         date="2026-11-13", confirmed=True, label="Pull (Elz)"),
    dict(key="push_elz", file=PLAN_MD, heading=r"^### Sa 10\.10\. Push", stype="Push", gym="GYM_elz",
         date="2026-11-14", confirmed=True, label="Push (Elz)", est=65,
         est_src="plan_horizon.md Sa 24.10. Push '~65 Min' (Tabelle: Sa 10.10., 60 Min geloggt)"),
    dict(key="legsa_elz", file=None, heading=None, stype="LegsA", gym="GYM_elz",
         date="2026-11-15", confirmed=False, label="Legs A (Elz)", est=65,
         est_src="plan_horizon.md So 25.10. 'Elz-Version ~65 Min'"),
    dict(key="legsa_gym100", file=PLAN_MD, heading=r"^### So 11\.10\. Legs A \(gym100", stype="LegsA", gym="GYM_gym100",
         date="2026-11-15", confirmed=True, label="Legs A (gym100)"),
    dict(key="upper_gym100", file=PLAN_MD, heading=r"^### Mo 12\.10\. Upper", stype="Upper", gym="GYM_gym100",
         date="2026-11-16", confirmed=False, label="Upper (gym100)"),
    dict(key="fullbody_ff", file=PLAN_MD, heading=r"^### Mi 14\.10\. Full Body", stype="FullBody", gym="GYM_ff",
         date="2026-11-18", confirmed=False, label="Full Body (Fitness First)"),
    dict(key="lowera_sheraton", file=PLAN_MD, heading=r"^### Di 10\.11\. Lower A \(Sheraton\)", stype="LegsA", gym="GYM_sheraton",
         date="2026-11-10", confirmed=True, label="Lower A (Sheraton)"),
    # Short unit (~35 min, no chest/back/biceps): Session_Type Other (docs/webapp/02-data-model.md), so a later Sheraton Full Body day never inherits it as base plan.
    dict(key="fullbody2_sheraton", file=PLAN_MD, heading=r"^### Mi 11\.11\. Full Body Teil 2 \(Sheraton\)", stype="Other", gym="GYM_sheraton",
         date="2026-11-11", confirmed=True, label="Full Body Teil 2 (Sheraton)"),
]

# Legs A at the Elz exists only as prose (plan_horizon.md So 18.10. / So 25.10.); reps/RIR/rest taken from the gym100 table.
ELZ_LEGS_A_MD = """| Übung | Sätze | Wdh. | RIR | Pause | Hinweis |
|---|---|---|---|---|---|
| Leg Press | 3 | 10–12 | 1 | 2 Min | Elz-Version (plan_horizon.md So 18.10./25.10.) |
| Split Squat Maschine (tief) | 3 | 10–12 | 1 | 2 Min | Elz-Version, statt Hack Squat |
| A1 Leg Extension | 3 | 10–15 | 0–1 | 60–120 s | im Supersatz mit A2 |
| A2 Cable Reverse Fly | 3 | 12–20 | 0–1 | 60–120 s | Rear Delts +3 |
| Leg Curl (sitzend) | 5 | 8–12 | 0–1 | 60–120 s | einzeln, nicht im Supersatz |
| B1 Calf Raise (Beinpresse), 2 s Pause unten | 3 | 10–15 | 0–1 | 60–120 s | |
| B2 Hip Thrust (LH/Maschine) | 3 | 8–12 | 1 | 90 s | solo |
"""

# Plan label (prefix removed, lower-case, single spaces) -> canonical exercise name. Everything else must be an exact alias.
NAME_MAP = {ih.norm_name(k): v for k, v in {
    "Lat Pulldown (oder Weighted Pull-up)": "Lat Pulldown",
    "Seated Cable Row (volle Dehnung vorn)": "Seated Cable Row",
    "Cable Reverse Fly / Reverse Pec Deck": "Cable Reverse Fly",
    "Unilateral Incline Press (statt Incline DB Press, Nutzerregel 29.10.)": "Unilateral Incline Press",
    "Calf Raise (Maschine/Beinpresse), 2 s Pause unten": "Calf Raise (Beinpresse, 2 s Pause unten)",
    "Calf Raise (Beinpresse), 2 s Pause unten": "Calf Raise (Beinpresse, 2 s Pause unten)",
    "Hack Squat (Maschine, tief) statt Back Squat — **neu**": "Hack Squat (Maschine, tief)",
    "Leg Extension (Sitz zurückgelehnt)": "Leg extension",
    "Hip Thrust (LH/Maschine) — **neu**": "Hip Thrust (LH/Maschine)",
    "Standing Calf Raise, 2 s Pause unten": "Calf Raise (Maschine)",
    "Flat DB Press / Chest Press Maschine": "Flat DB Press",
    "Reverse Pec Deck / Face Pull": "Reverse Pec Deck",
    "Bulgarian Split Squat (tief, KH)": "Bulgarian Split Squat (KH)",
    "Seated Leg Curl (liegend nur, wenn kein sitzendes Gerät)": "Leg Curl (sitzend)",
    "Calf Raise, 2 s Pause unten": "Calf Raise (Maschine)",
    "Split Squat Maschine (tief)": "Split Squat Maschine (tief)",
    "Romanian Deadlift einbeinig (leichte KH, 3 s exzentrisch, tiefe Dehnung)": "Romanian Deadlift einbeinig (leichte KH)",
    "Bulgarian Split Squat (leichte KH, tief)": "Bulgarian Split Squat (KH)",
    "Sissy Squat (oder Leg Extension, falls Gerät vorhanden)": "Sissy Squat",
    "Glute Bridge einbeinig (Fuß erhöht, KH auf der Hüfte)": "Glute Bridge einbeinig (Fuß erhöht, KH)",
    "Hamstring Slider Curl (Handtuch)": "Hamstring Slider (Handtuch)",
    "Calf Raise einbeinig (Stufe, 2 s Pause unten)": "Calf Raise einseitig (2 s Pause unten, Zusatzgewicht)",
}.items()}


class UnmappedError(ValueError):
    def __init__(self, names):
        self.names = sorted(set(names))
        super().__init__("unmapped plan exercise names (%d): %s" % (len(self.names), "; ".join(self.names)))


# ----------------------------------------------------------------------------- parsing
def table_after(md, heading_re):
    """Rows (list of 6 cell strings) of the first Markdown table after the first line matching heading_re."""
    lines = md.replace("\r\n", "\n").split("\n")
    start = next((i for i, l in enumerate(lines) if re.search(heading_re, l)), None)
    if start is None:
        raise ValueError("heading not found: %s" % heading_re)
    est = None
    rows, in_table = [], False
    for l in lines[start:]:
        m = re.search(r"geschätzt:? ~(\d+) Min", l)
        if m and est is None and not in_table:
            est = int(m.group(1))
        if l.startswith("|"):
            in_table = True
            cells = [c.strip() for c in l.strip().strip("|").split("|")]
            if re.fullmatch(r"[-: ]+", cells[0]) or cells[0] == "Übung":
                continue
            rows.append(cells)
        elif in_table:
            break
    if not rows:
        raise ValueError("no table after heading: %s" % heading_re)
    return {"rows": rows, "est": est}


def parse_reps(s):
    m = re.search(r"(\d+)\s*[–-]\s*(\d+)", s)
    if not m:
        raise ValueError("reps not parseable: %r" % s)
    return int(m.group(1)), int(m.group(2))


def parse_rir(s):
    s = s.replace("–", "-").replace("—", "-").strip()
    if not re.fullmatch(r"\d(?:-\d)?", s):
        raise ValueError("RIR not parseable: %r" % s)
    return s


def parse_rest(s):
    """Midpoint of the range in seconds; '2–3 Min' -> 150, '60–120 s' -> 90, '2 Min/Runde' -> 120."""
    m = re.search(r"(\d+)(?:\s*[–-]\s*(\d+))?\s*(Min|s)\b", s)
    if not m:
        raise ValueError("rest not parseable: %r" % s)
    lo = int(m.group(1))
    hi = int(m.group(2)) if m.group(2) else lo
    return int(round((lo + hi) / 2 * (60 if m.group(3) == "Min" else 1)))


def resolve(label, alias, name_map):
    """label (prefix removed) -> Exercise_ID or None."""
    n = ih.norm_name(label)
    if n in name_map:
        n = ih.norm_name(name_map[n])
    return alias.get(n)


def parse_table_rows(table, alias, name_map):
    """-> list of row dicts; raises UnmappedError listing ALL unmapped labels."""
    out, bad = [], []
    for cells in table["rows"]:
        if len(cells) != 6:
            raise ValueError("expected 6 cells, got %d: %r" % (len(cells), cells))
        raw, sets_s, reps_s, rir_s, rest_s, hint = cells
        label, letter, num = ih.strip_prefix(raw)
        eid = resolve(label, alias, name_map)
        if eid is None:
            bad.append(label)
            continue
        rmin, rmax = parse_reps(reps_s)
        note = "Plan: %s" % re.sub(r"\*\*", "", label)
        topset = "Top" in sets_s
        if topset:
            m = re.search(r"/\s*(\d+)\s*[–-]\s*(\d+)", reps_s)
            note += "; Top-Satz %d-%d Wdh., Back-off %s Wdh." % (rmin, rmax, "%s-%s" % m.groups() if m else "8-10")
        if "/Bein" in reps_s or "/Seite" in reps_s:
            note += "; Wdh. je Bein/Seite"
        if hint.strip():
            note += " | " + re.sub(r"\*\*", "", hint.strip())
        out.append({"label": label, "tag": ("%s%s" % (letter, num or "")) if letter else "", "letter": letter, "num": num,
                    "eid": eid, "sets": int(re.match(r"\d+", sets_s).group(0)), "rmin": rmin, "rmax": rmax,
                    "structure": "topset_backoff" if topset else "straight", "rir": parse_rir(rir_s),
                    "rest": parse_rest(rest_s), "notes": note, "group": ""})
    if bad:
        raise UnmappedError(bad)
    return out


def assign_prefix_groups(rows):
    """A1+A2 -> group 'A'; a letter without digits (e.g. 'A Leg Extension', 'B Incline DB Curl') is never a superset."""
    by = OrderedDict()
    for r in rows:
        if r["letter"] and r["num"]:
            by.setdefault(r["letter"], []).append(r)
    for letter, mem in by.items():
        if len(mem) >= 2:
            for r in mem:
                r["group"] = letter


def reorder_groups(rows):
    """Make every superset contiguous (at its first member) with the member that has MORE sets first (preferences.md 17.10.)."""
    out, done = [], set()
    for r in rows:
        g = r["group"]
        if not g:
            out.append(r)
        elif g not in done:
            done.add(g)
            out.extend(sorted((x for x in rows if x["group"] == g), key=lambda x: -x["sets"]))
    return out


# ----------------------------------------------------------------------------- latest rules (preferences.md / newer plan prose)
def find(rows, *subs):
    return next(r for r in rows if all(s in r["eid"] for s in subs))


def add_note(r, text):
    r["notes"] += " | " + text


def apply_overrides(key, rows):
    """Newer facts than the table (each cited in Notes). Returns rows (possibly re-ordered)."""
    if key == "push_elz":
        ohp = find(rows, "overhead_press")
        ohp["sets"] = 3
        add_note(ohp, "3 Sätze (1 Top + 2 Back-off): plan_horizon.md Sa 24.10.; Tabelle Sa 10.10. nennt noch 2")
        calf = find(rows, "calf")
        calf["sets"] = 3
        add_note(calf, "3 Sätze: Calves-Cap 8/Woche (preferences.md 05.11.2026), Verteilung Sa 3/So 3/Mi 2")
    if key in ("legsa_gym100", "legsa_elz"):
        calf, lp, ht = find(rows, "calf"), find(rows, "leg_press"), find(rows, "hip_thrust")
        calf["sets"] = 3
        add_note(calf, "3 Sätze: Calves-Cap 8/Woche (preferences.md 05.11.2026); Calf Raise immer im Supersatz mit Leg Press, Calf beginnt (25.10.)")
        for r in rows:
            r["group"] = "" if r["group"] in ("B",) else r["group"]
        calf["group"] = lp["group"] = "B"
        ht["group"] = ""
        add_note(ht, "solo (preferences.md 25.10.2026)")
        # Leg Press directly after Calf Raise (Calf starts the round on ties); the superset is contiguous
        rows.remove(lp)
        rows.insert(rows.index(calf) + 1, lp)
    if key == "fullbody_ff":
        calf = find(rows, "calf")
        calf["sets"] = 2
        add_note(calf, "2 Sätze: Calves-Cap 8/Woche (preferences.md 05.11.2026); ohne Leg Press im Supersatz mit Seitheben (27.10.2026)")
    if key == "upper_gym100":
        pair = {"A1": "A", "A2": "A", "B1": "B", "C1": "B", "B2": "C", "C2": "C", "D1": "D", "D2": "D"}
        for r in rows:
            r["group"] = pair[r["tag"]]
        order = ["A1", "A2", "B1", "C1", "B2", "C2", "D1", "D2"]
        rows.sort(key=lambda r: order.index(r["tag"]))
        for r in rows:
            if r["tag"] in ("B1", "C1", "B2", "C2"):
                add_note(r, "Supersatz-Paarung B1+C1 / B2+C2 (preferences.md 20.10.2026)")
    return rows


# ----------------------------------------------------------------------------- build
def build_plan(root, alias, exercise_ids, columns=None):
    """-> {'PlanHorizon': rows, 'PlanSessions': rows, 'unmapped': []}. Raises UnmappedError after scanning all templates."""
    root = Path(root)
    cols = columns or ih.load_columns()
    texts = {}
    tables = OrderedDict()
    for s in SOURCES:
        if s["file"] is None:
            tables[s["key"]] = {"rows": [[c.strip() for c in l.strip().strip("|").split("|")]
                                         for l in ELZ_LEGS_A_MD.split("\n")[2:] if l.startswith("|")], "est": None}
            continue
        if s["file"] not in texts:
            texts[s["file"]] = (root / s["file"]).read_text(encoding="utf-8")
        tables[s["key"]] = table_after(texts[s["file"]], s["heading"])
    parsed, bad = {}, []
    for s in SOURCES:
        try:
            parsed[s["key"]] = parse_table_rows(tables[s["key"]], alias, NAME_MAP)
        except UnmappedError as e:
            bad.extend(e.names)
    if bad:
        raise UnmappedError(bad)
    items = []
    originals = {}  # Plan_Item_ID -> raw (unsplit) notes, for the cue review list (migration/classify_notes.py); not a sheet column
    for s in SOURCES:
        rows = parsed[s["key"]]
        assign_prefix_groups(rows)
        rows = reorder_groups(apply_overrides(s["key"], rows))
        rows = reorder_groups(rows)
        for r in rows:
            assert r["eid"] in exercise_ids, r["eid"]
        est = tables[s["key"]]["est"] or s.get("est")
        if est is None:
            raise ValueError("no estimate for %s" % s["key"])
        base = dict.fromkeys(cols["PlanSessions"], "")
        pid = lambda pos: "PI_%s_%02d" % (s["key"], pos)
        head = dict(base, Plan_Item_ID=pid(0), Horizon_ID=HORIZON_ID, Plan_Kind="horizon", Date=s["date"],
                    Session_Type=s["stype"], Gym_ID=s["gym"], Gym_Confirmed=s["confirmed"], Pos=0, Est_Min=est,
                    Status="planned", Rev=1,
                    Notes="Vorlage %s; Quelle %s%s" % (s["label"], s["file"] or PLAN_MD, ("" if s["file"] else " (Prosa So 18.10./25.10.)")))
        items.append(head)
        for pos, r in enumerate(rows, start=1):
            originals[pid(pos)] = r["notes"]
            items.append(dict(base, Plan_Item_ID=pid(pos), Horizon_ID=HORIZON_ID, Plan_Kind="horizon", Date=s["date"],
                              Session_Type=s["stype"], Gym_ID=s["gym"], Gym_Confirmed=s["confirmed"], Pos=pos,
                              Exercise_ID=r["eid"], Superset_Group=r["group"], Sets=r["sets"], Rep_Min=r["rmin"],
                              Rep_Max=r["rmax"], Structure=r["structure"], Target_RIR=r["rir"], Rest_s=r["rest"],
                              Status="planned", Notes=split_note(r["notes"])[1], Cue=split_note(r["notes"])[0], Rev=1))
    horizon = [dict(dict.fromkeys(cols["PlanHorizon"], ""), Horizon_ID=HORIZON_ID, From_Date=HORIZON_FROM, To_Date=HORIZON_TO,
                    Status="accepted", Generated_By="user",
                    Validation_Json=json.dumps({"source": "markdown_import", "templates": [s["key"] for s in SOURCES]}),
                    Group_Sums_Json="{}",
                    Assumptions="Session-Vorlagen aus data/plan_horizon.md (MIG-35); Lasten stehen nicht im Plan",
                    Created_At=IMPORT_TS, Accepted_At=IMPORT_TS, Rev=1)]
    return {"PlanHorizon": horizon, "PlanSessions": items, "unmapped": [], "NotesOriginal": originals}


def run(root=ROOT, out=None, seed_dir=None):
    """seed_dir holds Exercises.csv / ExerciseAlias.csv (default migration/out); out defaults to migration/out."""
    out = Path(out or HERE / "out")
    seed = Path(seed_dir or out)
    with open(seed / "ExerciseAlias.csv", encoding="utf-8", newline="") as f:
        alias = {r["Alias_Norm"]: r["Exercise_ID"] for r in csv.DictReader(f)}
    with open(seed / "Exercises.csv", encoding="utf-8", newline="") as f:
        ids = {r["Exercise_ID"] for r in csv.DictReader(f)}
    cols = ih.load_columns()
    res = build_plan(root, alias, ids, cols)
    out.mkdir(parents=True, exist_ok=True)
    ih.write_csv(out / "PlanHorizon.csv", cols["PlanHorizon"], res["PlanHorizon"])
    ih.write_csv(out / "PlanSessions.csv", cols["PlanSessions"], res["PlanSessions"])
    return res


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    out = argv[argv.index("--out") + 1] if "--out" in argv else None
    try:
        res = run(out=out)
    except UnmappedError as e:
        print("FAIL: %s" % e, file=sys.stderr)
        for n in e.names:
            print("  unmapped: %s" % n, file=sys.stderr)
        return 1
    print("PlanHorizon: %d row, PlanSessions: %d rows (%d templates)" % (len(res["PlanHorizon"]), len(res["PlanSessions"]), len(SOURCES)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
