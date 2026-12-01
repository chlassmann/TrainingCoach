"""Merge docs/webapp/equipment/catalog_*.csv into migration/out/EquipmentCatalog.csv (TAB-32).

Run: python -I migration/make_equipment_catalog.py
Stdlib only. Fails loudly (no output file written) on any unknown enum value or ID collision.
"""
import csv
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEED_DIR = ROOT / "docs" / "webapp" / "equipment"
SEED_FILES = ["catalog_gym80.csv", "catalog_technogym.csv", "catalog_matrix.csv", "catalog_lifefitness.csv", "catalog_generic.csv"]
OUT_FILE = ROOT / "migration" / "out" / "EquipmentCatalog.csv"
SCHEMA_FILE = ROOT / "webapp" / "schema" / "tabs.json"

SEED_HEADER = ["Manufacturer", "Product_Line", "Model", "Category", "Primary_Muscles", "Movement",
               "Loading", "Unilateral", "Source_URL"]

# Seed spellings that differ from the tabs.json enums. Explicit full-value map, no pattern guessing.
# 'plate-loaded' is the seed's name for plate loading (enum: plate).
# 'unknown (digital resistance line; unverified)' maps to 'unknown', as README.md states loading is unknown
# for that line; the digital hint is dropped (decision pending, see report).
LOADING_MAP = {
    "selectorised": "selectorised",
    "plate": "plate",
    "plate-loaded": "plate",
    "plate-loaded (unverified on product page)": "plate",
    "digital": "digital",
    "free": "free",
    "unknown": "unknown",
    "unknown (digital resistance line; unverified)": "unknown",
}
UNILATERAL_MAP = {"yes": "yes", "no": "no", "unknown": "unknown", "true": "yes", "false": "no"}

# Malformed seed tokens (unbalanced parens) -> clean token. Explicit map, no pattern guessing.
MUSCLE_FIX = {
    "general (chest": "general",
    "bench support (chest": "bench support",
    "shoulders)": "shoulders",
    "arms)": "arms",
}

# Known Primary_Muscles vocabulary (lowercase, descriptive free text). Canonical TAB-07 groups in CamelCase live in
# ExerciseMuscle (see test_muscle_mapping); this catalog vocabulary maps onto them (coverage test in test_equipment_catalog.py).
KNOWN_MUSCLES = {
    "chest", "upper chest", "lower chest", "back", "lats", "upper back", "delts", "shoulders", "side delts", "rear delts",
    "front delts", "triceps", "biceps", "arms", "forearms", "abs", "obliques", "quads", "hamstrings", "glutes", "calves",
    "adductors", "hip abductors", "legs", "hips", "lower back", "general", "bench support", "tibialis anterior", "unknown",
}


def norm_muscles(raw, errors, where):
    """Split a Primary_Muscles cell into normalised tokens; unknown tokens or unbalanced parens are errors (fail loudly)."""
    tokens = []
    for tok in raw.split(","):
        t = tok.strip().lower()
        t = MUSCLE_FIX.get(t, t)
        if t.count("(") != t.count(")"):
            errors.append(f"{where}: unbalanced parens in muscle token {tok!r}")
            continue
        if t not in KNOWN_MUSCLES:
            errors.append(f"{where}: unknown Primary_Muscles token {tok!r} (add to KNOWN_MUSCLES or fix the seed)")
            continue
        tokens.append(t)
    return tokens

UNVERIFIED_SUFFIX = re.compile(r"\s*\(unverified\)$")


def load_spec():
    tabs = json.loads(SCHEMA_FILE.read_text(encoding="utf-8"))["tabs"]
    spec = next(t for t in tabs if t["tab"] == "EquipmentCatalog")
    return spec


def slug(text):
    t = text.replace("ß", "ss").replace("ä", "ae").replace("ö", "oe").replace("ü", "ue")
    t = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z0-9]+", "_", t).strip("_")


def strip_unverified(value, column, errors, where):
    """Remove a trailing ' (unverified)' marker; return (clean_value, had_marker)."""
    had = bool(UNVERIFIED_SUFFIX.search(value))
    clean = UNVERIFIED_SUFFIX.sub("", value)
    if "unverified" in clean:
        errors.append(f"{where}: unexpected 'unverified' marker in {column}: {value!r}")
    return clean, had


def build_rows(spec):
    columns = [c["name"] for c in spec["columns"]]
    enums = {c["name"]: c["enum"] for c in spec["columns"] if c.get("type") == "enum"}
    errors, out, seen = [], [], {}
    for fname in SEED_FILES:
        path = SEED_DIR / fname
        with path.open(encoding="utf-8", newline="") as fh:
            reader = csv.reader(fh)
            header = next(reader)
            if header != SEED_HEADER:
                raise SystemExit(f"{fname}: header differs from seed spec: {header}")
            for lineno, rec in enumerate(reader, start=2):
                if not rec or all(not f.strip() for f in rec):
                    continue
                if len(rec) != len(SEED_HEADER):
                    errors.append(f"{fname} line {lineno}: {len(rec)} fields, expected {len(SEED_HEADER)}")
                    continue
                s = dict(zip(SEED_HEADER, rec))
                where = f"{fname} line {lineno}"
                if not s["Model"].strip():
                    errors.append(f"{where}: empty Model")
                    continue

                equipment_type = s["Category"]
                if equipment_type not in enums["Equipment_Type"]:
                    errors.append(f"{where}: Category {equipment_type!r} not in Equipment_Type enum")
                    continue
                loading = LOADING_MAP.get(s["Loading"])
                if loading is None or loading not in enums["Loading"]:
                    errors.append(f"{where}: Loading {s['Loading']!r} has no mapping to Loading enum")
                    continue
                unilateral = UNILATERAL_MAP.get(s["Unilateral"])
                if unilateral is None:
                    errors.append(f"{where}: Unilateral {s['Unilateral']!r} has no mapping to Unilateral enum")
                    continue

                muscles, m_marker = strip_unverified(s["Primary_Muscles"], "Primary_Muscles", errors, where)
                muscle_tokens = norm_muscles(muscles, errors, where)  # normalized tokens are stored (malformed seeds are fixed, not passed through)
                muscles = ", ".join(muscle_tokens)
                movement, mv_marker = strip_unverified(s["Movement"], "Movement", errors, where)

                eq_id = "EQ_" + slug("-".join([s["Manufacturer"], s["Product_Line"], s["Model"]]))
                if eq_id == "EQ_":
                    errors.append(f"{where}: empty ID slug")
                    continue
                if eq_id in seen:
                    errors.append(f"{where}: Equipment_ID {eq_id} already used at {seen[eq_id]}")
                    continue
                seen[eq_id] = where

                row = {
                    "Equipment_ID": eq_id,
                    "Manufacturer": s["Manufacturer"],
                    "Product_Line": s["Product_Line"],
                    "Model": s["Model"],
                    "Equipment_Type": equipment_type,
                    "Loading": loading,
                    "Unilateral": unilateral,
                    "Primary_Muscles": muscles,
                    "Movement": movement,
                    "Muscles_Verified": "TRUE" if not (m_marker or mv_marker) else "FALSE",
                    "Source_URL": s["Source_URL"],
                    "Seed_Source": fname,
                    "Active": "TRUE",
                    "Rev": "1",
                }
                if set(row) != set(columns):
                    raise SystemExit("row keys differ from tabs.json columns")
                out.append([row[c] for c in columns])
    if errors:
        raise SystemExit("EquipmentCatalog seed errors (no file written):\n  " + "\n  ".join(errors))
    return columns, out


def main():
    spec = load_spec()
    columns, rows = build_rows(spec)
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    with OUT_FILE.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh, lineterminator="\n")
        w.writerow(columns)
        w.writerows(rows)
    print(f"wrote {len(rows)} rows to {OUT_FILE}")


if __name__ == "__main__":
    sys.exit(main())
