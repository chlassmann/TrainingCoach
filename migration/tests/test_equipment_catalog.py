import csv, json, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
import make_equipment_catalog as mec  # noqa: E402

SCHEMA = json.loads((ROOT / "webapp" / "schema" / "tabs.json").read_text(encoding="utf-8"))["tabs"]
SPEC = next(t for t in SCHEMA if t["tab"] == "EquipmentCatalog")
OUT = ROOT / "migration" / "out" / "EquipmentCatalog.csv"
# D196/H1: mec.main() liest docs/webapp/equipment, TestMuscleMapping zusaetzlich fixtures/legacy-snapshot
# (beides lokale Daten, nicht im oeffentlichen Repo) — ohne sie sichtbar ueberspringen.
HAVE_SEEDS = (ROOT / "docs" / "webapp" / "equipment").is_dir() and (ROOT / "fixtures" / "legacy-snapshot" / "data" / "exercise_map.csv").exists()


def seed_rows():
    rows = []
    for f in mec.SEED_FILES:
        with (mec.SEED_DIR / f).open(encoding="utf-8", newline="") as fh:
            rows += [r for r in csv.DictReader(fh)]
    return rows


@unittest.skipUnless(HAVE_SEEDS, "docs/webapp/equipment bzw. fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestEquipmentCatalog(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        mec.main()  # regenerate so the test checks what the generator writes now
        with OUT.open(encoding="utf-8", newline="") as fh:
            cls.header = next(csv.reader(fh))
            fh.seek(0)
            cls.rows = list(csv.DictReader(fh))

    def test_row_count_matches_seeds(self):
        self.assertEqual(len(self.rows), len(seed_rows()))

    def test_golden_id_and_value_mappings(self):
        by_id = {r["Equipment_ID"]: r for r in self.rows}
        g = by_id["EQ_gym80_sygnum_weight_stack_3001_beinstrecker_leg_extension"]  # ID must never change once imported
        self.assertEqual((g["Equipment_Type"], g["Loading"], g["Unilateral"], g["Muscles_Verified"]),
                         ("machine", "selectorised", "unknown", "FALSE"))
        self.assertEqual((g["Primary_Muscles"], g["Movement"]), ("quads", "leg extension"))
        seeds = seed_rows()
        n_plate = sum(1 for s in seeds if s["Loading"] == "plate" or s["Loading"].startswith("plate-loaded"))
        self.assertEqual(sum(1 for r in self.rows if r["Loading"] == "plate"), n_plate)
        n_true = sum(1 for s in seeds if s["Unilateral"] in ("true", "yes"))
        self.assertEqual(sum(1 for r in self.rows if r["Unilateral"] == "yes"), n_true)
        n_no = sum(1 for s in seeds if s["Unilateral"] in ("false", "no"))
        self.assertEqual(sum(1 for r in self.rows if r["Unilateral"] == "no"), n_no)

    def test_unique_ids(self):
        ids = [r["Equipment_ID"] for r in self.rows]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(all(i.startswith("EQ_") for i in ids))

    def test_header_matches_spec(self):
        self.assertEqual(self.header, [c["name"] for c in SPEC["columns"]])

    def test_enums_valid(self):
        enums = {c["name"]: set(c["enum"]) for c in SPEC["columns"] if c.get("type") == "enum"}
        for col, allowed in enums.items():
            bad = {r[col] for r in self.rows} - allowed
            self.assertEqual(bad, set(), col)

    def test_unverified_marker_stripped_and_flag_set(self):
        for r in self.rows:
            self.assertNotIn("unverified", r["Primary_Muscles"])
            self.assertNotIn("unverified", r["Movement"])
            self.assertIn(r["Muscles_Verified"], {"TRUE", "FALSE"})
        seeds = seed_rows()
        marked = sum(1 for s in seeds if "(unverified)" in s["Primary_Muscles"] or "(unverified)" in s["Movement"])
        self.assertEqual(sum(1 for r in self.rows if r["Muscles_Verified"] == "FALSE"), marked)

    def test_bool_and_rev_defaults(self):
        self.assertTrue(all(r["Active"] == "TRUE" for r in self.rows))
        self.assertTrue(all(r["Rev"] == "1" for r in self.rows))
        self.assertEqual({r["Seed_Source"] for r in self.rows}, set(mec.SEED_FILES))



# Canonical TAB-07 muscle groups (MuscleGroups.Muscle / ExerciseMuscle.Muscle), CamelCase.
# Source of truth: fixtures/legacy-snapshot/data/muscle_map.md group table + exercise_map.csv (Abs row, "nicht im Korridor").
CANONICAL_MUSCLES = {
    "Abductors", "Abs", "Adductors", "Back", "Biceps", "Calves", "Chest", "Front Delts", "Glutes",
    "Hamstrings", "Quads", "Rear Delts", "Side Delts", "Triceps",
}
# catalog vocabulary token (lowercase) -> canonical TAB-07 group it evidences
TOKEN_TO_GROUP = {
    "chest": "Chest", "upper chest": "Chest", "lower chest": "Chest",
    "back": "Back", "lats": "Back", "upper back": "Back",
    "side delts": "Side Delts", "rear delts": "Rear Delts", "front delts": "Front Delts",
    "delts": "Side Delts", "shoulders": "Front Delts",
    "biceps": "Biceps", "arms": "Biceps", "forearms": "Biceps",
    "triceps": "Triceps",
    "abs": "Abs", "obliques": "Abs",
    "quads": "Quads", "legs": "Quads",
    "hamstrings": "Hamstrings",
    "glutes": "Glutes", "hips": "Glutes",
    "calves": "Calves", "tibialis anterior": "Calves",
    "adductors": "Adductors", "hip abductors": "Abductors",
    "lower back": "Back",
    "general": None, "bench support": "Chest", "unknown": None,
}


@unittest.skipUnless(HAVE_SEEDS, "docs/webapp/equipment bzw. fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestMuscleMapping(unittest.TestCase):
    """Muscle mapping check (user request 23.11.2026): catalog tokens resolve to TAB-07 groups, TAB-07 fully covered,
    ExerciseMuscle uses only canonical groups."""

    @classmethod
    def setUpClass(cls):
        mec.main()
        with OUT.open(encoding="utf-8", newline="") as fh:
            cls.rows = list(csv.DictReader(fh))
        ex_map = ROOT / "fixtures" / "legacy-snapshot" / "data" / "exercise_map.csv"
        with ex_map.open(encoding="utf-8", newline="") as fh:
            cls.exercise_muscles = list(csv.DictReader(fh))  # columns: keyword,direct,indirect,note

    def test_catalog_muscle_tokens_are_known_and_balanced(self):
        for r in self.rows:
            for tok in r["Primary_Muscles"].split(","):
                t = tok.strip().lower()
                self.assertIn(t, mec.KNOWN_MUSCLES, f"{r['Equipment_ID']}: unknown token {t!r}")
                self.assertEqual(t.count("("), t.count(")"), f"{r['Equipment_ID']}: unbalanced parens {t!r}")

    def test_every_canonical_group_is_covered_by_catalog(self):
        covered = set()
        for r in self.rows:
            for tok in r["Primary_Muscles"].split(","):
                g = TOKEN_TO_GROUP.get(tok.strip().lower())
                if g:
                    covered.add(g)
        missing = CANONICAL_MUSCLES - covered
        self.assertEqual(missing, set(), f"TAB-07 groups without any catalog evidence: {missing}")

    def test_exercise_muscle_uses_only_canonical_groups(self):
        used = set()
        for r in self.exercise_muscles:
            for col in ("direct", "indirect"):
                for m in (r.get(col) or "").replace(";", ",").split(","):
                    m = m.strip()
                    if m:
                        used.add(m)
        self.assertEqual(used - CANONICAL_MUSCLES, set(), f"non-canonical muscles in exercise_map: {used - CANONICAL_MUSCLES}")

    def test_matrix_seed_present(self):
        manufacturers = {r["Manufacturer"] for r in self.rows}
        self.assertEqual(manufacturers, {"gym80", "Technogym", "Matrix", "Life Fitness", "generic"})


if __name__ == "__main__":
    unittest.main()
