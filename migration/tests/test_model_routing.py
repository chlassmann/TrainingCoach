import json, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
import make_model_routing as mr  # noqa: E402


class TestModelRoutingSeed(unittest.TestCase):
    def test_columns_equal_tab22_in_tabs_json(self):
        tabs = json.loads((ROOT / "webapp/schema/tabs.json").read_text(encoding="utf-8"))["tabs"]
        cols = [c["name"] for c in next(t for t in tabs if t["tab"] == "ModelRouting")["columns"]]
        self.assertEqual(mr.COLUMNS, cols)

    def test_no_invented_prices_and_every_alias_confirmed(self):
        rows, pending = mr.split()
        for r in rows:
            self.assertNotEqual(r["Price_In_per_1M"], "", r)  # required num columns are never empty
            self.assertNotEqual(r["Price_Out_per_1M"], "", r)
            if r["Task_Key"] != "AG-06-embed":
                self.assertIn(r["Alias"], mr.CONFIRMED)
        reasons = {p[3] for p in pending}
        self.assertTrue(reasons <= {"model not confirmed on the key", "price tbd in 04"})
        self.assertTrue(any(p[2] == "gpt-5.4" for p in pending))  # unconfirmed fallbacks are listed, not seeded

    def test_every_task_has_a_primary_and_keys_are_unique(self):
        rows, _ = mr.split()
        keys = [(r["Task_Key"], r["Order"]) for r in rows]
        self.assertEqual(len(keys), len(set(keys)))
        for t in {r["Task_Key"] for r in rows if r["Active"] == "TRUE"}:
            self.assertIn((t, 1), keys)

    def test_ag10_nl_input_is_a_copy_of_the_ag01_rows(self):
        # E-2.2 D130/D131: AG-10 = same models as AG-01 (mistral-medium-3, fallback azure_ai/gpt-5.4-mini), 6 s sync
        rows, _ = mr.split()
        ag01 = sorted((r["Order"], r["Model"], r["Timeout_s"], r["Max_Tokens"], r["Temperature"], r["Price_In_per_1M"], r["Price_Out_per_1M"], r["Active"]) for r in rows if r["Task_Key"] == "AG-01" and r["Active"] == "TRUE")
        ag10 = sorted((r["Order"], r["Model"], r["Timeout_s"], r["Max_Tokens"], r["Temperature"], r["Price_In_per_1M"], r["Price_Out_per_1M"], r["Active"]) for r in rows if r["Task_Key"] == "AG-10" and r["Active"] == "TRUE")
        self.assertEqual(ag10, ag01)
        self.assertEqual([r["Model"] for r in rows if r["Task_Key"] == "AG-10"], ["mistral-medium-3", "azure_ai/gpt-5.4-mini"])

    def test_direct_gemini_rows_carry_provider_and_proxy_rows_stay_blank(self):
        design = [("AG-09", 1, "gemini-3.6-flash", 50, 1500, 0, 0.5, 3, True), ("AG-01", 1, "mistral-medium-3", 6, 400, 0.3, 0.4, 2, True)]
        rows, pending = mr.split(design)
        self.assertEqual({r["Task_Key"]: r["Provider"] for r in rows}, {"AG-09": "gemini", "AG-01": ""})
        self.assertEqual(pending, [])
        # unpriced Gemini rows are never seeded (a blank price disables the row in the gateway)
        _, pend = mr.split([("AG-09", 1, "gemini-3.6-flash", 50, 1500, 0, None, None, True)])
        self.assertEqual(len(pend), 1)


if __name__ == "__main__":
    unittest.main()
