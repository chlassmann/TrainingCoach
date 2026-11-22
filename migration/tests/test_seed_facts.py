"""Seed guards (pitfalls 22, 26). Run: python -I -m unittest discover -s migration/tests

22 'Doku-Fix ohne Quelle': a fact documented in data/preferences.md must also be in the seed that generates it. Narrow and list-driven
(FACTS); the Sheraton/D43-D48 details stay in test_import_plan.py / test_import.py.
26 'Tabellenzeile != Wirkung / Abwesenheit nur gefolgert': a GymEquipment row with Present=no needs a user confirmation marker.
"""
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
import import_history as ih  # noqa: E402

PRESENT_VALUES = {"yes", "no", "unknown"}
DATE_RE = re.compile(r"\d{2}\.\d{2}\.\d{4}")


def absence_problems(rows):
    """Present=no only with Source=user and a dated user statement in Notes ('Nutzer ... TT.MM.JJJJ'); Present must be yes/no/unknown."""
    out = []
    for r in rows:
        key = f"{r['Gym_ID']}/{r['Generic_Name']}"
        if r["Present"] not in PRESENT_VALUES:
            out.append(f"{key}: Present={r['Present']!r}")
        if r["Present"] == "no" and not (r["Source"] == "user" and "Nutzer" in r["Notes"] and DATE_RE.search(r["Notes"])):
            out.append(f"{key}: Present=no without a dated user confirmation (Source=user, 'Nutzer', date)")
    return out


class TestAbsenceNeedsConfirmation(unittest.TestCase):
    def test_every_absent_row_is_user_confirmed(self):
        rows = ih.gym_equipment_rows()
        self.assertTrue(any(r["Present"] == "no" for r in rows), "no absence rows read - guard would be vacuous")
        self.assertEqual(absence_problems(rows), [])

    def test_guard_detects_inferred_absence(self):
        bad = [{"Gym_ID": "GYM_x", "Generic_Name": "Leg Extension", "Present": "no", "Notes": "nicht auf der Liste", "Source": "log"},
               {"Gym_ID": "GYM_x", "Generic_Name": "Hip Thrust", "Present": "nein", "Notes": "", "Source": "user"}]
        self.assertEqual(len(absence_problems(bad)), 2)  # inferred 'no' + invalid Present value
        ok = [{"Gym_ID": "GYM_x", "Generic_Name": "Leg Extension", "Present": "no", "Notes": "Nutzer 10.11.2026: nein", "Source": "user"}]
        self.assertEqual(absence_problems(ok), [])


FACTS = [
    # (doc, phrase that documents the fact, description, check(seed_result) -> bool)
    ("fixtures/legacy-snapshot/data/preferences.md", "gym100 Limburg: Rack vorhanden", "Gyms.Has_Rack gym100 = TRUE",
     lambda tabs: {g["Gym_ID"]: g for g in tabs["Gyms"]}["GYM_gym100"]["Has_Rack"] == "TRUE"),
    ("fixtures/legacy-snapshot/data/preferences.md", "keine Langhanteln", "GymEquipment Sheraton Barbell = no",
     lambda tabs: any(r["Gym_ID"] == "GYM_sheraton" and r["Generic_Name"] == "Barbell" and r["Present"] == "no" for r in ih.gym_equipment_rows())),
]


def fact_problems(facts, tabs, loader):
    out = []
    for doc, phrase, desc, check in facts:
        if phrase not in loader(doc):
            out.append(f"{doc}: documented phrase '{phrase}' is gone - update FACTS together with the doc")
        elif not check(tabs):
            out.append(f"seed contradicts {doc} ('{phrase}'): {desc}")
    return out


class TestDocumentedFactsAreSeeded(unittest.TestCase):
    def loader(self, doc):
        return (ROOT / doc).read_text(encoding="utf-8")

    def test_documented_facts_match_the_seed(self):
        import test_import as ti  # reuse its in-memory build (no CSV needed)
        tabs = ti.build([ih.tt.COLUMNS])["tabs"]
        self.assertEqual(fact_problems(FACTS, tabs, self.loader), [])

    def test_guard_detects_doc_seed_drift(self):
        planted = [("fixtures/legacy-snapshot/data/preferences.md", "gym100 Limburg: Rack vorhanden", "rack", lambda tabs: False)]
        self.assertTrue(fact_problems(planted, {}, self.loader))
        gone = [("fixtures/legacy-snapshot/data/preferences.md", "dieser Satz steht nicht in der Doku", "x", lambda tabs: True)]
        self.assertTrue(fact_problems(gone, {}, self.loader))


if __name__ == "__main__":
    unittest.main()
