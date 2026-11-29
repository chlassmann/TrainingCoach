"""D114: plan-line Notes are split into a training cue (runner) and an internal note. Run: python -I -m unittest discover -s migration/tests"""
import sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
sys.path.insert(0, str(ROOT / "migration" / "tests"))
import classify_notes as cn  # noqa: E402
from test_import_plan import built, read  # noqa: E402


class TestSplitNote(unittest.TestCase):
    def test_stretch_cue_split_from_superset_organisation(self):
        cue, internal = cn.split_note("Plan: Seated Cable Row (volle Dehnung vorn) | Supersatz mit A2 (gleiche Satzzahl)")
        self.assertEqual(cue, "Volle Dehnung vorn")
        self.assertIn("Supersatz mit A2", internal)
        self.assertNotIn("Dehnung", internal)

    def test_load_numbers_are_never_a_cue(self):
        cue, internal = cn.split_note("Top 62,5 kg, Back-off 52,5–55 kg")
        self.assertEqual(cue, "")
        self.assertEqual(internal, "Top 62,5 kg, Back-off 52,5–55 kg")

    def test_empty(self):
        self.assertEqual(cn.split_note(""), ("", ""))
        self.assertEqual(cn.split_note(None), ("", ""))

    def test_unknown_stays_internal_and_nothing_is_lost(self):
        cue, internal = cn.split_note("Nutzerregel: Seitheben nur mit KH")
        self.assertEqual(cue, "")
        self.assertIn("Seitheben", internal)

    def test_technique_wording_in_the_name_and_tails_are_kept(self):
        """review finding: a bare 'Plan: <name>' was dropped even when the name carried 'hinter dem Körper' or a tail after the comma"""
        self.assertIn("hinter dem Körper", "".join(cn.split_note("Plan: Kurzhantel-Seitheben hinter dem Körper")))
        self.assertIn("Fußstellung hoch", "".join(cn.split_note("Plan: Leg Press, Fußstellung hoch")))
        self.assertIn("Obergriff", "".join(cn.split_note("Plan: Rudern, Obergriff | Dehnung unten")))
        self.assertEqual(cn.split_note("Plan: Barbell Row"), ("", ""))

    def test_pause_cue(self):
        self.assertEqual(cn.split_note("2 s Pause unten")[0], "2 s Pause unten")


class TestImporterSplit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.b = built()
        cls.items = read(cls.b["out"] / "PlanSessions.csv")

    def test_every_line_has_the_cue_column_and_cues_are_not_duplicated_in_notes(self):
        lines = [r for r in self.items if r["Exercise_ID"]]
        self.assertTrue(lines)
        self.assertTrue(any(r["Cue"] for r in lines))
        for r in lines:
            if r["Cue"]:
                self.assertNotIn(r["Cue"].lower(), r["Notes"].lower(), r["Plan_Item_ID"])

    def test_split_loses_nothing_on_the_real_plan(self):
        """every word of the original note is in Cue or internal Notes (the split only moves text; a bare 'Plan: <name>' piece may drop)"""
        import re
        orig = self.b["res"]["NotesOriginal"]
        lines = [r for r in self.items if r["Exercise_ID"]]
        self.assertEqual(set(orig), {r["Plan_Item_ID"] for r in lines})
        for r in lines:
            have = (r["Cue"] + " " + r["Notes"]).lower()
            words = set(re.findall(r"[a-zäöüß0-9]{4,}", re.sub(r"^plan:[^|;(,]*", "", orig[r["Plan_Item_ID"]].lower())))
            missing = {w for w in words if w not in have}
            self.assertFalse(missing, "%s lost %s" % (r["Plan_Item_ID"], sorted(missing)))

    def test_review_list_covers_every_line(self):
        rv = cn.run(out=self.b["out"], write=False, originals=self.b["res"]["NotesOriginal"])
        self.assertEqual([r["Plan_Item_ID"] for r in rv], [r["Plan_Item_ID"] for r in self.items if r["Exercise_ID"]])


if __name__ == "__main__":
    unittest.main()
