"""MIG-13 reconcile report (P1 exit gate). Reads the written Sheet CSVs in migration/out/ (not the importer's
in-memory result) and compares them with the legacy log through training_tools.
Run after import_history.py:  python -I migration/reconcile_report.py   -> migration/out/RECONCILE.md, exit 1 on a difference."""
import csv
import json
import sys
from collections import Counter, defaultdict
from datetime import date, datetime
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")  # project pitfall: Windows console encoding
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "fixtures" / "legacy-snapshot" / "tools"))
import training_tools as tt  # noqa: E402

OUT = HERE / "out"
EPS = 1e-9


def read(name, out=OUT):
    with open(Path(out) / (name + ".csv"), encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def fnum(s):
    try:
        return float(str(s).strip().replace(",", "."))
    except ValueError:
        return None


def natural_week(d):
    return tt.week_start(d).isoformat()


def volume_check(log_rows, sets, em, mapping):
    hdr = log_rows[0]
    muscles = defaultdict(list)
    for r in em:
        muscles[r["Exercise_ID"]].append((r["Muscle"], 1.0 if r["Role"] == "direct" else 0.5))
    tab = defaultdict(lambda: defaultdict(float))
    for r in sets:
        w = natural_week(date.fromisoformat(r["Date"]))
        cnt = 1 if r["Granularity"] == "set" else float(r["Sets_Count"] or 0)
        for g, f in muscles.get(r["Exercise_ID"], []):
            tab[w][g] += f * cnt
    diffs = []
    for w in sorted(tab):
        _, _, py, _, _ = tt.volume(log_rows, date.fromisoformat(w), mapping)
        for g in sorted(set(py) | set(tab[w])):
            if abs(py.get(g, 0) - tab[w].get(g, 0)) > EPS:
                diffs.append((w, g, py.get(g, 0), tab[w].get(g, 0)))
    log_weeks = {natural_week(datetime.strptime(r[hdr.index("Datum")], "%d.%m.%Y").date()) for r in log_rows[1:]}
    for w in sorted(log_weeks ^ set(tab)):
        diffs.append((w, "(week missing on one side)", "log" if w in log_weeks else "-", "sheet" if w in tab else "-"))
    return sorted(tab), diffs, tab


def sets_per_session(log_rows, sets, sessions):
    """Per Session_ID: log lower-bound set count (via Sessions.Date + Session_Type_Raw) vs Sheet Sets rows."""
    sid = {(x["Date"], x["Session_Type_Raw"].strip()): x["Session_ID"] for x in sessions}
    hdr = log_rows[0]
    raw = Counter()
    missing = Counter()
    for r in log_rows[1:]:
        d = dict(zip(hdr, r))
        iso = datetime.strptime(d["Datum"], "%d.%m.%Y").date().isoformat()
        k = sid.get((iso, d["Session_Type"].strip()))
        if k is None:
            missing[(iso, d["Session_Type"])] += 1
            continue
        raw[k] += _lower(d["Sets"])
    tab = Counter()
    for r in sets:
        tab[r["Session_ID"]] += 1 if r["Granularity"] == "set" else int(float(r["Sets_Count"] or 0))
    diffs = [(k, raw[k], tab[k]) for k in sorted(set(raw) | set(tab)) if raw[k] != tab[k]]
    return len(set(raw) | set(tab)), diffs, missing


def _lower(s):
    return int(str(s).strip().split("-")[0])


def _list(s):
    return [x.strip().replace(",", ".") for x in str(s).split(";")]


def weight_reps_check(log_rows, sets):
    """Sum of weight x reps per typed exercise name over comparable per-set rows (raw side parsed independently)."""
    hdr = log_rows[0]
    raw = defaultdict(float)
    skipped = []
    n_mismatch = 0
    excluded = set()
    for i, r in enumerate(log_rows[1:], start=2):
        d = dict(zip(hdr, r))
        n = str(d["Sets"]).strip()
        if not n.isdigit():
            continue  # legacy plan range: no per-set values
        ws, rs = _list(d["Weight"]), _list(d["Reps"])
        if len(ws) != int(n) or len(rs) != int(n):
            excluded.add((d["Datum"], d["Exercise"].strip()))
            n_mismatch += 1  # the importer keeps these as legacy_exercise with import_flag list_length_mismatch
            continue
        vals = [(fnum(w), fnum(x)) for w, x in zip(ws, rs)]
        if any(a is None or b is None for a, b in vals):
            excluded.add((d["Datum"], d["Exercise"].strip()))
            skipped.append((i, d["Datum"], d["Exercise"], d["Weight"], d["Reps"]))
            continue
        raw[(d["Datum"], d["Exercise"].strip())] += sum(a * b for a, b in vals)
    tab = defaultdict(float)
    for r in sets:
        if r["Granularity"] != "set":
            continue
        w, rp = fnum(r["Weight_Kg"]), fnum(r["Reps"])
        if w is None or rp is None:
            continue
        d = date.fromisoformat(r["Date"])
        tab[("%02d.%02d.%d" % (d.day, d.month, d.year), r["Exercise_Typed"].strip())] += w * rp
    diffs = []
    for k in sorted(set(raw) | set(tab)):
        if k not in raw and k in excluded:
            continue  # same (date, exercise) also has a row the raw side cannot parse per set
        if abs(raw.get(k, 0.0) - tab.get(k, 0.0)) > 1e-6:
            diffs.append((k, raw.get(k), tab.get(k)))
    return len(raw), n_mismatch, skipped, diffs


def signoff(log_rows, sets, ex, sessions, flags):
    hdr = log_rows[0]
    recs = [dict(zip(hdr, r)) for r in log_rows[1:]]
    exd = {e["Exercise_ID"]: e for e in ex}
    f4 = [r for r in sets if r["Weight_Parse"] == "negative"]
    f4_ids = Counter(r["Exercise_ID"] for r in f4)
    f4_bad = [r for r in f4 if str(exd[r["Exercise_ID"]]["Assisted_OK"]).upper() != "TRUE"]
    gymless = [r for r in recs if not r["Gym"].strip()]
    by_month = Counter(r["Datum"][3:] for r in gymless)
    with_gym = Counter(r["Datum"][3:] for r in recs if r["Gym"].strip())
    kA = sum(1 for r in recs if r["Session_Min"].strip().lower().startswith("k.a"))
    dash = [r for r in sets if r["RPE_Raw"].strip() in ("–", "-")]
    dash_ok = all(not r["RPE"].strip() for r in dash)
    odd = [r for r in sets if r["RPE_Raw"].strip() and not all(c in "0123456789,.;-– " for c in r["RPE_Raw"])]
    # F7: gym-less rows by exercise equipment (via Exercise_ID of the imported Sets rows without session gym)
    sess_gym = {s["Session_ID"]: s["Gym_ID"] for s in sessions}
    f7 = Counter()
    for r in sets:
        if not sess_gym.get(r["Session_ID"]):
            e = exd[r["Exercise_ID"]]
            f7[(e["Equipment_Type"], str(e["Gym_Bound"]).upper() == "TRUE")] += 1
    bound_ex = sorted({exd[r["Exercise_ID"]]["Name_Canonical"] for r in sets
                       if not sess_gym.get(r["Session_ID"]) and str(exd[r["Exercise_ID"]]["Gym_Bound"]).upper() == "TRUE"})
    return {"f4": f4, "f4_ids": f4_ids, "f4_bad": f4_bad, "gymless": len(gymless), "by_month": by_month,
            "with_gym": with_gym, "kA": kA, "dash": len(dash), "dash_ok": dash_ok, "odd": len(odd), "f7": f7, "bound_ex": bound_ex, "exd": exd}


def main(out=OUT):
    out = Path(out)
    log_rows = tt.read_log(ROOT / "fixtures" / "legacy-snapshot" / "data" / "training_log.csv")
    with open(ROOT / "fixtures" / "legacy-snapshot" / "data" / "exercise_map.csv", encoding="utf-8", newline="") as f:
        mp = list(csv.DictReader(f))
    sys.path.insert(0, str(HERE))
    import import_history as ih
    mapping = ih.mapping_from_rows(mp)
    sets, em, ex, ses = read("Sets", out), read("ExerciseMuscle", out), read("Exercises", out), read("Sessions", out)

    weeks, vdiffs, tab = volume_check(log_rows, sets, em, mapping)
    last8 = weeks[-8:]
    n_ses, sd, unmatched = sets_per_session(log_rows, sets, ses)
    n_cmp, n_mismatch, skipped, wdiffs = weight_reps_check(log_rows, sets)
    gran = Counter(r["Granularity"] for r in sets)
    with open(out / "reconcile.json", encoding="utf-8") as fh:
        flags = json.load(fh)["import_flag_classes"]
    so = signoff(log_rows, sets, ex, ses, flags)

    L = ["# MIG-13 reconcile report", "",
         "Generated by `migration/reconcile_report.py` from the written CSVs in `migration/out/` and `data/training_log.csv` (no clock, reproducible).", "",
         "**Basis**: the oracle is the corrected `training_tools.volume` (MIG-20/K1: hard sets only, RIR > 4 excluded, null RIR counts as hard; natural Fri-Thu weeks by date, without the 27.-28.10. `Week_Override`).", "",
         "## Result", "",
         "| Check | Result |", "|---|---|",
         "| Fractional volume per group per week, full history (%d weeks) | %s |" % (len(weeks), "0 differences" if not vdiffs else "%d DIFFERENCES" % len(vdiffs)),
         "| Same, last 8 weeks (%s .. %s) | %s |" % (last8[0], last8[-1], "0 differences" if not [d for d in vdiffs if d[0] in last8] else "DIFFERENCES"),
         "| Sets per session (%d sessions, log lower bound vs Sheet) | %s |" % (n_ses, "0 differences" if not (sd or unmatched) else "%d DIFFERENCES" % (len(sd) + len(unmatched))),
         "| Sum weight x reps per exercise and date (%d comparable log rows) | %s |" % (n_cmp, "0 differences" if not wdiffs else "%d DIFFERENCES" % len(wdiffs)),
         "| Log rows excluded from the weight x reps check (no per-set lists: %d, unparsable: %d) of %d | listed in the sections below / flagged in the import, not compared |" % (n_mismatch, len(skipped), len(log_rows) - 1),
         "| Rows per Granularity | %s |" % ", ".join("%s %d" % kv for kv in sorted(gran.items())), "",
         "Log rows with an integer `Sets` but list lengths that do not match (kept as `legacy_exercise` with `list_length_mismatch`, excluded from the weight x reps check): %d. Rows with an unparsable weight or reps value (also excluded): %d." % (n_mismatch, len(skipped)), ""]
    if vdiffs:
        L += ["### Volume differences", ""] + ["- %s %s python %s tabs %s" % d for d in vdiffs] + [""]
    if sd or unmatched:
        L += ["### Set-count differences", ""] + ["- %s log %d sheet %d" % d for d in sd] + ["- log rows without a Sheet session: %s" % (k,) for k in unmatched] + [""]
    if wdiffs:
        L += ["### Weight x reps differences", ""] + ["- %s raw %s sheet %s" % (k, a, b) for k, a, b in wdiffs] + [""]
    if skipped:
        L += ["### Unparsable weight/reps rows (kept in the Sheet with an import flag)", ""]
        L += ["- line %d, %s, %s, weight `%s`, reps `%s`" % s for s in skipped] + [""]

    L += ["## Sign-off list (you confirm F4, F6, F7)", "",
          "### F4 assisted dips (negative weights)", "",
          "%d rows with `Weight_Parse = negative`. Exercises: %s. Rows on an exercise with `Assisted_OK` not TRUE: %d (flagged, not rejected)." % (
              len(so["f4"]), ", ".join("%s x%d" % (so["exd"][k]["Name_Canonical"], v) for k, v in so["f4_ids"].items()), len(so["f4_bad"])), "",
          "| Date | Exercise | Raw weight | Assisted_OK |", "|---|---|---|---|"]
    L += ["| %s | %s | %s | %s |" % (r["Date"], so["exd"][r["Exercise_ID"]]["Name_Canonical"], r["Weight_Raw"], so["exd"][r["Exercise_ID"]]["Assisted_OK"]) for r in so["f4"]]
    L += ["", "### F6 empty fields (no default values invented)", "",
          "- Log rows without Gym: %d by month %s; with Gym: %s (doc snapshot: 476 Jun-Sep + 19 Oct = 495; 6 Sep + 129 Oct)." % (
              so["gymless"], dict(sorted(so["by_month"].items())), dict(sorted(so["with_gym"].items()))),
          "- `Session_Min = k.A.`: %d log rows; flags `legacy_session_min_na` in the import: %d." % (so["kA"], flags.get("legacy_session_min_na", 0)),
          "- RPE `–` (a real en dash, U+2013, not encoding damage; the F6 wording 'mangled character' does not match the data): %d Sets rows, parsed `RPE` empty for all of them: %s. Sets rows with any other odd RPE character: %d. Flags `legacy_rpe_mangled` in the import: %d." % (
              so["dash"], "yes" if so["dash_ok"] else "NO", so["odd"], flags.get("legacy_rpe_mangled", 0)), "",
          "### F7 rows without Gym (no backfill; D23/D25)", "",
          "Sets rows in sessions without any Gym, by exercise equipment and Gym_Bound:", "",
          "| Equipment_Type | Gym_Bound | Sets rows |", "|---|---|---|"]
    L += ["| %s | %s | %d |" % (k[0], "yes" if k[1] else "no", v) for k, v in sorted(so["f7"].items())]
    L += ["", "Gym-bound exercises that have gym-less rows (excluded from last-load/progression until a gym is logged; first app session counts as `New_Device = ja`):", "",
          ", ".join(so["bound_ex"]) or "none", ""]
    text = "\n".join(L)
    (out / "RECONCILE.md").write_text(text, encoding="utf-8", newline="\n")
    print(text.split("## Sign-off")[0])
    return 1 if (vdiffs or sd or unmatched or wdiffs) else 0


if __name__ == "__main__":
    sys.exit(main())
