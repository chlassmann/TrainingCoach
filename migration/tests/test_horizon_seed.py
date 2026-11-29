import datetime as dt
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import make_horizon_seed as hs  # noqa: E402


def line(stype, ex, sets, date="2026-11-13", gym="G"):
    return {"Session_Type": stype, "Exercise_ID": ex, "Sets": str(sets), "Pos": "1", "Date": date, "Gym_ID": gym, "Horizon_ID": "H"}


EM = [{"Exercise_ID": "A", "Muscle": "Back", "Role": "direct"}, {"Exercise_ID": "A", "Muscle": "Biceps", "Role": "indirect"},
      {"Exercise_ID": "C", "Muscle": "Calves", "Role": "direct"}, {"Exercise_ID": "T", "Muscle": "Triceps", "Role": "direct"}]


class TestHorizonSeed(unittest.TestCase):
    def test_week1_is_template_volume_and_later_weeks_ramp_below_corridor_only(self):
        plan = [line("Pull", "A", 6), line("Push", "T", 4), line("Upper", "T", 4), line("LegsA", "C", 4), line("FullBody", "C", 4)]
        rows = hs.build(plan, EM, dt.date(2026, 11, 13), 3)
        def tot(week, m):
            return sum(r["Target_Sets"] for r in rows if r["Week_Start"] == week and r["Muscle"] == m)
        self.assertEqual(tot("2026-11-13", "Back"), 6)
        self.assertEqual(tot("2026-11-13", "Biceps"), 3)  # indirect 0.5
        self.assertEqual(tot("2026-11-13", "Triceps"), 8)
        self.assertGreater(tot("2026-11-20", "Triceps"), tot("2026-11-13", "Triceps"))  # below 12 -> +1
        self.assertEqual(tot("2026-11-27", "Triceps"), 10)  # +1 per week until the minimum
        self.assertEqual(tot("2026-11-20", "Calves"), tot("2026-11-13", "Calves"))  # capped group never ramps

    def test_newest_template_wins(self):
        plan = [line("Pull", "A", 2, date="2026-11-06"), line("Pull", "A", 6, date="2026-11-13")]
        rows = hs.build(plan, EM, dt.date(2026, 11, 13), 1)
        self.assertEqual([r["Target_Sets"] for r in rows if r["Muscle"] == "Back"], [6])


if __name__ == "__main__":
    unittest.main()
