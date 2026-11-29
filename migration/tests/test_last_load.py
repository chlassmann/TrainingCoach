"""E-9 (D137/D138/D142): Python parity of migration/last_load.py with the JS rule webapp/rules/lastLoad.js.

One fixture, two gyms: the JS rule runs via node (skipped when node is missing, like test_crosscheck.py) and the Python
rule must return the same Set_IDs for every case — including the pitfall "Filter blendet geteilte Ressourcen aus"
(free weights stay shared regardless of Load_Share), the different-model exclusion and the historic-row fallback
(no Equipment_ID -> gym-only, no guessing).

Run: python -I -m unittest discover -s migration/tests
"""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
import last_load as ll  # noqa: E402

EX_MACHINE = "EX_latzug"
EX_DB = "EX_db_seitheben"
EXERCISE_MAP = {
    EX_MACHINE: {"Equipment_Type": "machine", "Gym_Bound": True},
    EX_DB: {"Equipment_Type": "dumbbell", "Gym_Bound": False},
}
LINKS_BOTH_SHARED = [
    {"Gym_ID": "GYM_gym100", "Equipment_ID": "EQ_gym80_3001", "Load_Share": "shared"},
    {"Gym_ID": "GYM_elz", "Equipment_ID": "EQ_gym80_3001", "Load_Share": "shared"},
]


def row(**kw):
    base = {"Granularity": "set", "Status": "done", "Role": "work", "Set_No": 1, "New_Device": False}
    base.update(kw)
    return base


ROWS = [
    row(Set_ID="S1", Date="2026-11-20", Gym="GYM_gym100", Exercise_ID=EX_MACHINE, Equipment_ID="EQ_gym80_3001", Weight_Kg="60"),
    row(Set_ID="S2", Date="2026-11-23", Gym="GYM_elz", Exercise_ID=EX_MACHINE, Equipment_ID="EQ_gym80_3001", Weight_Kg="52.5"),
    row(Set_ID="X9", Date="2026-11-24", Gym="GYM_elz", Exercise_ID=EX_MACHINE, Equipment_ID="EQ_technogym_500", Weight_Kg="40"),
    row(Set_ID="D1", Date="2026-11-20", Gym="GYM_gym100", Exercise_ID=EX_DB, Equipment_ID="EQ_db_25", Weight_Kg="10"),
    row(Set_ID="D2", Date="2026-11-23", Gym="GYM_elz", Exercise_ID=EX_DB, Weight_Kg="12"),
    row(Set_ID="H1", Date="2026-11-18", Gym="GYM_gym100", Exercise_ID=EX_MACHINE, Weight_Kg="55"),  # historic, no Equipment_ID
    row(Set_ID="H2", Date="2026-11-19", Gym="GYM_elz", Exercise_ID=EX_MACHINE, Weight_Kg="50"),      # historic, other gym
]

# (name, exercise, gym, equipment_id, device_links, rows, expected (ids, found, crossGym))
CASES = [
    ("both shared -> other gym's set, different model excluded",
     EX_MACHINE, "GYM_gym100", "EQ_gym80_3001", LINKS_BOTH_SHARED, ROWS, (["S2"], True, True)),
    ("one link own -> other gym's set not returned",
     EX_MACHINE, "GYM_gym100", "EQ_gym80_3001",
     [LINKS_BOTH_SHARED[0], {"Gym_ID": "GYM_elz", "Equipment_ID": "EQ_gym80_3001", "Load_Share": "own"}],
     ROWS, (["S1"], True, False)),
    ("current gym own -> gym-only",
     EX_MACHINE, "GYM_gym100", "EQ_gym80_3001",
     [{"Gym_ID": "GYM_gym100", "Equipment_ID": "EQ_gym80_3001", "Load_Share": "own"}, LINKS_BOTH_SHARED[1]],
     ROWS, (["S1"], True, False)),
    ("dumbbell stays shared regardless of Load_Share (pitfall: Filter blendet geteilte Ressourcen aus)",
     EX_DB, "GYM_gym100", "EQ_db_25",
     [{"Gym_ID": "GYM_gym100", "Equipment_ID": "EQ_db_25", "Load_Share": "own"},
      {"Gym_ID": "GYM_elz", "Equipment_ID": "EQ_db_25", "Load_Share": "own"}],
     ROWS, (["D2"], True, True)),
    ("historic rows without Equipment_ID fall back to gym-only (no guessing)",
     EX_MACHINE, "GYM_gym100", "EQ_gym80_3001", LINKS_BOTH_SHARED,
     [r for r in ROWS if r["Set_ID"] in ("H1", "H2", "D1", "D2")], (["H1"], True, False)),
    ("no device given -> unchanged gym-only behaviour",
     EX_MACHINE, "GYM_gym100", None, LINKS_BOTH_SHARED, ROWS, (["S1"], True, False)),
]


def py_last(exercise, gym, equipment_id, device_links, rows):
    out = ll.last_load(rows, exercise, gym, EXERCISE_MAP, equipment_id=equipment_id, device_links=device_links)
    return [r["Set_ID"] for r in out["rows"]], out["found"], out["crossGym"]


class TestLastLoadParity(unittest.TestCase):
    def test_cases(self):
        for name, exercise, gym, eq, links, rows, expected in CASES:
            with self.subTest(name):
                self.assertEqual(py_last(exercise, gym, eq, links, rows), expected, name)

    def test_historic_other_gym_row_is_never_attributed_to_the_device(self):
        rows = [r for r in ROWS if r["Set_ID"] in ("H1", "H2")]
        self.assertEqual(py_last(EX_MACHINE, "GYM_gym100", "EQ_gym80_3001", LINKS_BOTH_SHARED, rows),
                         (["H1"], True, False), "H2 (other gym, no Equipment_ID) must not match the shared device")

    @unittest.skipUnless(shutil.which("node"), "node missing")
    def test_parity_with_js_rule_on_one_fixture(self):
        """Same fixture through webapp/rules/lastLoad.js (node) and last_load.last_load: identical result per case."""
        js_script = (
            "const {lastLoad} = require(process.argv[1]);"
            "const fx = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));"
            "const out = lastLoad({rows: fx.rows, exerciseKey: fx.exerciseKey, gym: fx.gym, exerciseMap: fx.exerciseMap,"
            " equipmentId: fx.equipmentId, deviceLinks: fx.deviceLinks});"
            "console.log(JSON.stringify({ids: out.rows.map(r => r.Set_ID), found: out.found, crossGym: out.crossGym}));"
        )
        for name, exercise, gym, eq, links, rows, _expected in CASES:
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
                json.dump({"rows": rows, "exerciseKey": exercise, "gym": gym, "exerciseMap": EXERCISE_MAP,
                           "equipmentId": eq, "deviceLinks": links}, f)
                fx = f.name
            try:
                p = subprocess.run(["node", "-e", js_script, str(ROOT / "webapp" / "rules" / "lastLoad.js"), fx],
                                   capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(p.returncode, 0, p.stderr)
                js = json.loads(p.stdout.strip())
            finally:
                Path(fx).unlink()
            with self.subTest(name):
                self.assertEqual(py_last(exercise, gym, eq, links, rows), (js["ids"], js["found"], js["crossGym"]),
                                 "JS and Python rule disagree: " + name)


if __name__ == "__main__":
    unittest.main()
