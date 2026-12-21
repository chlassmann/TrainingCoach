"""migration/out is generated and git-ignored: a stale copy makes `npm run check` read old seeds (pitfall 'veraltete migration/out-CSVs').
Regenerates into a tempdir and compares byte-for-byte; fails with the command to rerun. Skipped when migration/out does not exist (fresh checkout)."""
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
try:
    import import_history as ih  # noqa: E402
    import import_plan as ip  # noqa: E402
except ModuleNotFoundError:
    # fixtures/legacy-snapshot/tools/training_tools.py fehlt (lokale Daten, nicht im oeffentlichen Repo)
    ih = None
    ip = None

OUT = ROOT / "migration" / "out"


def stale_files(fresh_dir, out_dir, names):
    return [n for n in names if (out_dir / n).read_bytes().replace(b"\r\n", b"\n") != (fresh_dir / n).read_bytes().replace(b"\r\n", b"\n")]


class TestOutIsFresh(unittest.TestCase):
    def test_import_outputs_are_current(self):
        if ih is None or ip is None:
            self.skipTest("fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
        if not (OUT / "Sets.csv").exists():
            self.skipTest("migration/out missing; run python -I migration/import_history.py and import_plan.py")
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            ih.run(out=tmp)
            ip.run(out=tmp)
            names = sorted(p.name for p in tmp.glob("*.csv"))
            self.assertTrue(names)
            missing = [n for n in names if not (OUT / n).exists()]
            self.assertEqual(missing, [], "migration/out fehlt: python -I migration/import_history.py; python -I migration/import_plan.py")
            self.assertEqual(stale_files(tmp, OUT, names), [],
                             "migration/out veraltet: python -I migration/import_history.py; python -I migration/import_plan.py")

    def test_guard_detects_a_planted_difference(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            (Path(a) / "X.csv").write_text("1\n", encoding="utf-8")
            (Path(b) / "X.csv").write_text("2\n", encoding="utf-8")
            self.assertEqual(stale_files(Path(a), Path(b), ["X.csv"]), ["X.csv"])


if __name__ == "__main__":
    unittest.main()
