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
try:
    import import_history as ih  # noqa: E402
except ModuleNotFoundError:
    # fixtures/legacy-snapshot/tools/training_tools.py fehlt (lokale Daten, nicht im oeffentlichen Repo)
    ih = None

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


@unittest.skipUnless(ih is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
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


@unittest.skipUnless(ih is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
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


def load_share_problems(rows):
    """D142: Load_Share must be own|shared; shared only with an Equipment_ID (never inferred, never set without the confirmation tap)."""
    out = []
    for r in rows:
        ls = (r.get("Load_Share") or "own").strip().lower()
        if ls not in ("own", "shared"):
            out.append("%s/%s: Load_Share=%r" % (r.get("Gym_ID"), r.get("Generic_Name"), ls))
        elif ls == "shared" and not (r.get("Equipment_ID") or "").strip():
            out.append("%s/%s: Load_Share=shared without Equipment_ID" % (r.get("Gym_ID"), r.get("Generic_Name")))
    return out


@unittest.skipUnless(ih is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestLoadShareSeed(unittest.TestCase):
    """E-9 (D142): shared links are a USER decision, never seeded. Seed rows default to own; `shared` requires an Equipment_ID."""

    def test_no_shared_link_is_seeded_and_all_rows_carry_own(self):
        rows = ih.gym_equipment_rows()
        self.assertTrue(rows, "no GymEquipment rows read - guard would be vacuous")
        self.assertEqual(load_share_problems(rows), [])
        self.assertFalse(any(r["Load_Share"] == "shared" for r in rows), "a seeded shared link would pre-empt the user decision (D142)")

    def test_guard_detects_inferred_shared(self):
        bad = [{"Gym_ID": "GYM_x", "Generic_Name": "Butterfly", "Equipment_ID": "", "Load_Share": "shared"},
               {"Gym_ID": "GYM_x", "Generic_Name": "Rack", "Equipment_ID": "EQ_gym80_1", "Load_Share": "gemeinsam"}]
        self.assertEqual(len(load_share_problems(bad)), 2)
        ok = [{"Gym_ID": "GYM_x", "Generic_Name": "Butterfly", "Equipment_ID": "", "Load_Share": "own"}]
        self.assertEqual(load_share_problems(ok), [])



if __name__ == "__main__":
    unittest.main()
