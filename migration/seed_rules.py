"""MIG-12 seed: Principles v1 (verbatim from CLAUDE.md) and the RuleParams rows (the only place for numeric rule values).
Pure functions, no clock, no I/O except what the caller passes in."""
import re

VALID_FROM = "2026-11-08"
IMPORTED_NOTE = "[]"  # Evidence_Refs is the DOI list; the "imported, not re-reviewed" marker is recorded in decided_rules.md (D40)

# CLAUDE.md principle number -> Principle_ID; the nutrition section is the 8th row.
PRINCIPLE_IDS = {1: "PRI_volume", 2: "PRI_session", 3: "PRI_deload", 4: "PRI_load",
                 5: "PRI_progression", 6: "PRI_selection", 7: "PRI_readiness"}
NUTRITION_ID = "PRI_nutrition"

# (Param_ID, Scope, Value, Unit, Principle_ID); spec: docs/webapp/02-data-model.md TAB-28
RULE_PARAMS = [
    ("corridor.target.min", "global", 12, "sets_per_week", "PRI_volume"),
    ("corridor.target.max", "global", 16, "sets_per_week", "PRI_volume"),
    ("corridor.ok.min", "global", 10, "sets_per_week", "PRI_volume"),
    ("corridor.ok.max", "global", 20, "sets_per_week", "PRI_volume"),
    ("indirect.weight", "global", 0.5, "fraction", "PRI_volume"),
    ("hard_set.max_rir", "global", 4, "rir", "PRI_volume"),
    ("cap.week.calves", "Calves", 8, "sets_per_week", "PRI_volume"),
    ("session.group_cap", "global", 11, "sets_per_session", "PRI_session"),
    ("time.cap.weekday", "global", 60, "minutes", "PRI_session"),
    ("time.cap.weekend", "global", 75, "minutes", "PRI_session"),
    ("est.multi.min", "global", 3.75, "minutes", "PRI_session"),
    ("est.iso.min", "global", 2, "minutes", "PRI_session"),
    ("est.superset_round.min", "global", 3.75, "minutes", "PRI_session"),
    ("est.overhead.min", "global", 8, "minutes", "PRI_session"),
    ("backoff.pct.default", "global", 0.88, "fraction", "PRI_load"),
    ("backoff.pct.deviation", "global", 0.85, "fraction", "PRI_load"),
    ("backoff.sets", "global", 2, "sets", "PRI_load"),
    ("backoff.reps.min", "global", 8, "reps", "PRI_load"),
    ("backoff.reps.max", "global", 10, "reps", "PRI_load"),
    ("deload.load.pct", "global", 0.2, "fraction", "PRI_deload"),
    ("deload.reps.add.min", "global", 3, "reps", "PRI_deload"),
    ("deload.reps.add.max", "global", 5, "reps", "PRI_deload"),
    ("deload.reps.cap", "global", 15, "reps", "PRI_deload"),
    ("plate.step.default", "global", 2.5, "kg", "PRI_load"),
    ("loadcheck.rir_margin", "global", 1, "rir", "PRI_load"),
    ("loadcheck.max_changes", "global", 1, "count", "PRI_load"),
    ("top.reps.min", "global", 4, "reps", "PRI_load"),
    ("top.reps.max", "global", 6, "reps", "PRI_load"),
    ("e1rm.max_reps_rir", "global", 10, "reps", "PRI_progression"),
    ("calibration.rir0.max_per_week", "global", 1, "count", "PRI_progression"),
    ("volume.increase.max_sets", "global", 2, "sets", "PRI_volume"),

    ("rir.multi.min", "global", 1, "rir", "PRI_load"),
    ("rir.multi.max", "global", 2, "rir", "PRI_load"),
    ("rir.iso.min", "global", 0, "rir", "PRI_load"),
    ("rir.iso.max", "global", 1, "rir", "PRI_load"),
    ("inc.top.upper", "global", 2.5, "kg", "PRI_progression"),
    ("inc.top.lower.min", "global", 2.5, "kg", "PRI_progression"),
    ("inc.top.lower.max", "global", 5, "kg", "PRI_progression"),
    ("inc.assisted", "global", 2.5, "kg", "PRI_progression"),
    ("weight.range.min", "global", -100, "kg", "PRI_nutrition"),
    ("weight.range.max", "global", 500, "kg", "PRI_nutrition"),
    ("weight.body.min", "global", 30, "kg", "PRI_nutrition"),
    ("weight.body.max", "global", 200, "kg", "PRI_nutrition"),
    ("weight.body.confirm_delta_kg", "global", 1.5, "kg", "PRI_nutrition"),
    ("weighins.min_for_mean", "global", 4, "count", "PRI_nutrition"),
    ("bodycheck.stale_days", "global", 8, "days", "PRI_nutrition"),
    ("screenshot.conf_min", "global", 0.8, "fraction", "PRI_nutrition"),

    # D185 (research report 2026-12, docs/webapp/research/): evidence bands — protein 1.6-2.2 g/kg (ISSN/Morton),
    # lean surplus +200-500 kcal; deload signal threshold for the weekly sleep drop.
    ("nutrition.protein_g_per_kg.min", "global", 1.6, "g_per_kg", "PRI_nutrition"),
    ("nutrition.protein_g_per_kg.max", "global", 2.2, "g_per_kg", "PRI_nutrition"),
    ("nutrition.surplus_kcal.min", "global", 200, "kcal", "PRI_nutrition"),
    ("nutrition.surplus_kcal.max", "global", 500, "kcal", "PRI_nutrition"),

    ("deload.sleep_drop_min", "global", 30, "minutes", "PRI_deload"),
]


def rule_param_rows():
    ids = set(PRINCIPLE_IDS.values()) | {NUTRITION_ID}
    seen = set()
    rows = []
    for pid, scope, val, unit, pri in RULE_PARAMS:
        assert pri in ids, pri
        assert (pid, scope) not in seen, (pid, scope)
        seen.add((pid, scope))
        rows.append({"Param_ID": pid, "Scope": scope, "Value": val, "Unit": unit, "Principle_ID": pri,
                     "Valid_From": VALID_FROM, "Status": "active", "Rev": 1})
    return rows


def _title(block):
    m = re.search(r"\*\*(.+?)\*\*", block)
    return re.sub(r"[:\s]+$", "", m.group(1)) if m else block.split("\n", 1)[0]


def principles_from_text(text):
    """Principles 1-7 plus the nutrition section, verbatim (LF-normalised, outer whitespace stripped).

    `text` is the frozen v1 source (migration/sources/principles_v1.md): a "## Die Prinzipien" section
    followed by a "## Ernährung" section. A section ends at the next "## " heading or at end of file.
    The v1 text itself is pinned by a sha256 test (tests/test_seed_rules.py), not by this parser."""
    text = text.replace("\r\n", "\n")
    m = re.search(r"^## Die Prinzipien[^\n]*\n(.*?)(?=^## |\Z)", text, re.S | re.M)
    if not m:
        raise ValueError("principles source: section 'Die Prinzipien' not found")
    parts = re.split(r"^(?=\d\. \*\*)", m.group(1), flags=re.M)
    found = {}
    for p in parts:
        mm = re.match(r"(\d)\. \*\*", p)
        if mm:
            found[int(mm.group(1))] = p.strip()
    if sorted(found) != sorted(PRINCIPLE_IDS):
        raise ValueError("principles source: principles found %s, expected %s" % (sorted(found), sorted(PRINCIPLE_IDS)))
    n = re.search(r"^## (Ernährung[^\n]*)\n(.*?)(?=^## |\Z)", text, re.S | re.M)
    if not n:
        raise ValueError("principles source: nutrition section not found")
    rows = []
    for k in sorted(found):
        rows.append({"Principle_ID": PRINCIPLE_IDS[k], "Version": 1, "Title": _title(found[k]), "Text_DE": found[k],
                     "Evidence_Refs": IMPORTED_NOTE, "Valid_From": VALID_FROM, "Status": "current",
                     "Drive_File_ID": "", "Rev": 1})
    rows.append({"Principle_ID": NUTRITION_ID, "Version": 1, "Title": n.group(1).strip(), "Text_DE": n.group(2).strip(),
                 "Evidence_Refs": IMPORTED_NOTE, "Valid_From": VALID_FROM, "Status": "current",
                 "Drive_File_ID": "", "Rev": 1})
    return rows
