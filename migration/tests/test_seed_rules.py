import hashlib, json, re, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# Signed-off Principles v1 text (D41). Changing migration/sources/principles_v1.md is a new version, not an edit.
# Hash of the LF-normalised bytes: git stores LF, Windows checkouts (autocrlf) write CRLF.
PRINCIPLES_V1_SHA256 = "2cf0e046047e82187cc239f7fa220c08796ab9d9f94309a469982661ed713928"
sys.path.insert(0, str(ROOT / "migration"))
try:
    import import_history as ih  # noqa: E402
    tt = ih.tt
except ModuleNotFoundError:
    # fixtures/legacy-snapshot/tools/training_tools.py fehlt (lokale Daten, nicht im oeffentlichen Repo)
    ih = None
    tt = None
import seed_rules as sr  # noqa: E402


def params():
    return {(r["Param_ID"], r["Scope"]): r["Value"] for r in sr.rule_param_rows()}


@unittest.skipUnless(ih is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestRuleParamsSeed(unittest.TestCase):
    def test_matches_python_constants(self):
        p = params()
        self.assertEqual((p[("corridor.target.min", "global")], p[("corridor.target.max", "global")]), tt.TARGET)
        self.assertEqual((p[("corridor.ok.min", "global")], p[("corridor.ok.max", "global")]), tt.ACCEPT)
        self.assertEqual(p[("session.group_cap", "global")], tt.SESSION_CAP)

    def test_bodycheck_rule_diverges_from_python(self):
        """Python bodycheck no longer uses a day count: the weekly package is due every Saturday (BODY_DUE_WEEKDAY, user 11.11.2026).
        The web-app seed still has bodycheck.stale_days = 8 (no code reads it yet). Pinned so a change of either side is noticed."""
        self.assertEqual(params()[("bodycheck.stale_days", "global")], 8)
        self.assertEqual(tt.BODY_DUE_WEEKDAY, 5)

    def test_known_divergence_from_legacy_python(self):
        """The web-app spec (02 TAB-28, SCR mock-up) wants 4 weigh-ins for a mean, legacy bodycheck uses MIN_WEIGHTS = 3.
        Open user decision (MIG-P1 handoff); this test pins both values so a change of either side is noticed."""
        self.assertEqual(params()[("weighins.min_for_mean", "global")], 4)
        self.assertEqual(tt.MIN_WEIGHTS, 3)

    def test_calves_cap_matches_preferences(self):
        text = (ROOT / "fixtures" / "legacy-snapshot" / "data" / "preferences.md").read_text(encoding="utf-8")
        m = re.search(r"Calves: max\. (\d+) direkte", text)
        self.assertIsNotNone(m)
        self.assertEqual(params()[("cap.week.calves", "Calves")], int(m.group(1)))

    def test_time_caps_and_backoff_match_claude_md(self):
        text = (ROOT / "fixtures" / "legacy-snapshot" / "CLAUDE.md").read_text(encoding="utf-8")
        self.assertIn("Mo–Fr 60 Min, Sa/So 75 Min", text)
        p = params()
        self.assertEqual((p[("time.cap.weekday", "global")], p[("time.cap.weekend", "global")]), (60, 75))
        self.assertIn("85–90 %", text)
        self.assertTrue(0.85 <= p[("backoff.pct.default", "global")] <= 0.90)

    def test_loadcheck_params_match_e6_spec(self):
        """E-6 load check (D132): the rule reads its numbers only from RuleParams (spec E-6, webapp/rules/loadCheck.js)."""
        p = params()
        self.assertEqual(p[("loadcheck.rir_margin", "global")], 1)
        self.assertEqual(p[("loadcheck.max_changes", "global")], 1)
        self.assertEqual(p[("inc.assisted", "global")], 2.5)

    def test_keys_unique_and_principle_fk(self):
        rows = sr.rule_param_rows()
        self.assertEqual(len({(r["Param_ID"], r["Scope"]) for r in rows}), len(rows))
        pri = {r["Principle_ID"] for r in sr.principles_from_text((ROOT / "migration" / "sources" / "principles_v1.md").read_text(encoding="utf-8"))}
        self.assertLessEqual({r["Principle_ID"] for r in rows}, pri)

    def test_columns_match_schema(self):
        cols = ih.load_columns()
        self.assertEqual(list(sr.rule_param_rows()[0]), cols["RuleParams"])
        text = (ROOT / "migration" / "sources" / "principles_v1.md").read_text(encoding="utf-8")
        self.assertEqual(list(sr.principles_from_text(text)[0]), cols["Principles"])


class TestNoNumbersElsewhere(unittest.TestCase):
    def test_schema_config_and_musclegroups_have_no_numeric_rule_columns(self):
        # Schema-level half of the MIG-12 acceptance only; scanning Config rows and the rules source is deferred to MIG-22.
        tabs = {t["tab"]: t for t in json.loads((ROOT / "webapp" / "schema" / "tabs.json").read_text(encoding="utf-8"))["tabs"]}
        mg = {c["name"]: c["type"] for c in tabs["MuscleGroups"]["columns"]}
        self.assertEqual({n for n, t in mg.items() if t in ("num", "int")}, {"Display_Order", "Rev"})
        self.assertNotIn("num", {c["type"] for c in tabs["Config"]["columns"]})


class TestPrinciplesImport(unittest.TestCase):
    def setUp(self):
        self.text = (ROOT / "migration" / "sources" / "principles_v1.md").read_text(encoding="utf-8")
        self.rows = sr.principles_from_text(self.text)

    def test_frozen_v1_source_is_signed_off_text(self):
        raw = (ROOT / "migration" / "sources" / "principles_v1.md").read_bytes().replace(b"\r\n", b"\n")
        self.assertEqual(hashlib.sha256(raw).hexdigest(), PRINCIPLES_V1_SHA256)

    def test_eight_rows_verbatim_v1(self):
        norm = self.text.replace("\r\n", "\n")
        self.assertEqual(len(self.rows), 8)
        for r in self.rows:
            self.assertEqual((r["Version"], r["Status"]), (1, "current"))
            self.assertEqual(r["Evidence_Refs"], "[]")
            self.assertTrue(r["Text_DE"].strip())
            self.assertIn(r["Text_DE"], norm)
        self.assertTrue(any(r["Title"].startswith("Ernährung") for r in self.rows))
        by = {r["Principle_ID"]: r["Text_DE"] for r in self.rows}
        self.assertTrue(by["PRI_readiness"].endswith("keine Progression."))
        self.assertEqual(len({(r["Principle_ID"], r["Version"]) for r in self.rows}), 8)

    def test_missing_section_raises(self):
        with self.assertRaises(ValueError):
            sr.principles_from_text("## Rolle\nx\n## Split\n")


@unittest.skipUnless(ih is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestReconcileReport(unittest.TestCase):
    def test_report_is_green_on_real_data(self):
        import tempfile
        import reconcile_report as rr
        out = tempfile.mkdtemp()
        ih.run(out=out)
        self.assertEqual(rr.main(out=out), 0)
        text = (Path(out) / "RECONCILE.md").read_text(encoding="utf-8")
        for h in ("F4 assisted dips", "F6 empty fields", "F7 rows without Gym"):
            self.assertIn(h, text)

    def test_volume_and_session_checks_detect_changes(self):
        import reconcile_report as rr, tempfile, csv
        out = Path(tempfile.mkdtemp())
        ih.run(out=out)
        log = tt.read_log(ROOT / "fixtures" / "legacy-snapshot" / "data" / "training_log.csv")
        with open(ROOT / "fixtures" / "legacy-snapshot" / "data" / "exercise_map.csv", encoding="utf-8", newline="") as f:
            mapping = ih.mapping_from_rows(list(csv.DictReader(f)))
        sets, em, ses = rr.read("Sets", out), rr.read("ExerciseMuscle", out), rr.read("Sessions", out)
        self.assertEqual(rr.volume_check(log, sets, em, mapping)[1], [])
        self.assertEqual(rr.sets_per_session(log, sets, ses)[1], [])
        first_week = sets[0]["Date"]
        dropped = [r for r in sets if r["Date"] != first_week]
        self.assertTrue(rr.volume_check(log, dropped, em, mapping)[1])
        self.assertTrue(rr.sets_per_session(log, dropped, ses)[1])

    def test_weight_reps_check_detects_a_changed_weight(self):
        import reconcile_report as rr
        hdr = tt.COLUMNS
        row = dict.fromkeys(hdr, "")
        row.update({"Datum": "30.10.2026", "Exercise": "Bench", "Sets": "2", "Reps": "8;8", "Weight": "50;50"})
        log = [hdr, [row[c] for c in hdr]]
        good = [{"Granularity": "set", "Date": "2026-10-30", "Exercise_Typed": "Bench", "Weight_Kg": "50", "Reps": "8"}] * 2
        self.assertEqual(rr.weight_reps_check(log, good)[3], [])
        bad = [dict(good[0], Weight_Kg="55")] + good[1:]
        self.assertEqual(len(rr.weight_reps_check(log, bad)[3]), 1)
        extra = good + [dict(good[0], Reps="9")]  # a Sheet-only duplicate row must be detected
        self.assertEqual(len(rr.weight_reps_check(log, extra)[3]), 1)
        stray = good + [dict(good[0], Exercise_Typed="Other")]  # a Sheet-only key must be detected
        self.assertEqual(len(rr.weight_reps_check(log, stray)[3]), 1)


if __name__ == "__main__":
    unittest.main()
