import csv, json, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
import make_equipment_catalog as mec  # noqa: E402

SCHEMA = json.loads((ROOT / "webapp" / "schema" / "tabs.json").read_text(encoding="utf-8"))["tabs"]
SPEC = next(t for t in SCHEMA if t["tab"] == "EquipmentCatalog")
OUT = ROOT / "migration" / "out" / "EquipmentCatalog.csv"


def seed_rows():
    rows = []
    for f in mec.SEED_FILES:
        with (mec.SEED_DIR / f).open(encoding="utf-8", newline="") as fh:
            rows += [r for r in csv.DictReader(fh)]
    return rows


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
        n_plate = sum(1 for s in seeds if s["Loading"].startswith("plate-loaded"))
        self.assertEqual(sum(1 for r in self.rows if r["Loading"] == "plate"), n_plate)
        n_true = sum(1 for s in seeds if s["Unilateral"] == "true")
        self.assertEqual(sum(1 for r in self.rows if r["Unilateral"] == "yes"), n_true)
        self.assertEqual(sum(1 for r in self.rows if r["Unilateral"] == "no"), 0)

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


if __name__ == "__main__":
    unittest.main()
