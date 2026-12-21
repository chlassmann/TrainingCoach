import json, shutil, subprocess, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
import crosscheck_volume as cc  # noqa: E402


class TestComparator(unittest.TestCase):
    def test_extract_from_raw_execution_log(self):
        text = 'Info  10:01:02  Execution started\n10:01:03 Info {"kind":"volume_crosscheck","weeks":{"2026-11-06":{"Chest":4}},"x":{"a":1}}\nExecution completed'
        self.assertEqual(cc.extract_json(text)["weeks"], {"2026-11-06": {"Chest": 4}})
        with self.assertRaises(ValueError):
            cc.extract_json("no json here {not json}")

    def test_compare_pass_fail_missing_and_zero(self):
        orc = {"weeks": {"w1": {"Chest": 4, "Back": 0}, "w2": {"Chest": 2}, "w3": {"Chest": 1}}}
        sh = {"weeks": {"w1": {"Chest": 4.0000001}, "w2": {"Chest": 3, "Biceps": 1}, "w4": {}}}
        r = cc.compare(sh, orc)
        self.assertEqual(r["w1"], [])
        self.assertEqual(r["w2"], ["Biceps sheet=1 oracle=0", "Chest sheet=3 oracle=2"])
        self.assertEqual(r["w3"], ["week missing in sheet result"])
        self.assertEqual(r["w4"], ["week missing in oracle"])
        lines, ok = cc.report(r)
        self.assertFalse(ok)
        self.assertEqual(lines[0], "1/4 weeks PASS")
        self.assertLessEqual(len(lines), 20)

    def test_report_truncates_to_20_lines(self):
        r = {"w%02d" % i: ["Chest sheet=1 oracle=0"] for i in range(40)}
        self.assertEqual(len(cc.report(r)[0]), 20)


@unittest.skipUnless(cc.tt is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestOracleAndEndToEnd(unittest.TestCase):
    def test_oracle_shape_and_known_week(self):
        o = cc.oracle()
        self.assertTrue(o["weeks"])
        for w, v in o["weeks"].items():
            self.assertEqual(cc.tt.week_start(cc.tt.parse_date(w[8:] + "." + w[5:7] + "." + w[:4])).isoformat(), w)  # Fridays
            self.assertTrue(all(x > 0 for x in v.values()))

    @unittest.skipUnless(shutil.which("node") and (ROOT / "migration" / "out" / "Sets.csv").exists(), "node or migration/out missing")
    def test_js_adapter_on_imported_csvs_equals_oracle_for_all_weeks(self):
        p = subprocess.run(["node", str(ROOT / "webapp" / "tests" / "crosscheck_csv.js")], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(p.returncode, 0, p.stderr)
        res = cc.compare(json.loads(p.stdout), cc.oracle())
        bad = {w: d for w, d in res.items() if d}
        self.assertEqual(bad, {})

    def test_report_fails_on_empty_and_on_wrong_kind(self):
        self.assertFalse(cc.report({}, {"kind": "volume_crosscheck"})[1])  # 0/0 weeks must not pass
        ok_res = {"2026-11-06": []}
        self.assertTrue(cc.report(ok_res, {"kind": "volume_crosscheck"})[1])
        self.assertFalse(cc.report(ok_res, {"weeks": {}})[1])  # oracle JSON pasted instead of the Sheet log


if __name__ == "__main__":
    unittest.main()
