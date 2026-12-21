"""MIG-35 importer: Markdown plan tables -> PlanHorizon.csv / PlanSessions.csv, plus the Sheraton GymEquipment seed.
Real files (data/*.md) are the fixtures. Run: python -I -m unittest discover -s migration/tests"""
import csv, re, shutil, sys, tempfile, unittest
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

_CACHE = {}


def built():
    """Run the history import into a temp dir once (aliases/exercises/muscles/gym seed), then the plan import."""
    if ih is None or ip is None:
        raise unittest.SkipTest("fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
    if not _CACHE:
        tmp = tempfile.mkdtemp(prefix="plan_import_")
        ih.run(out=tmp)
        _CACHE["out"] = Path(tmp)
        _CACHE["res"] = ip.run(root=ROOT, out=tmp, seed_dir=tmp)
    return _CACHE


def read(path):
    with open(path, encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


class TestPlanImport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.b = built()
        cls.items = read(cls.b["out"] / "PlanSessions.csv")
        cls.horizon = read(cls.b["out"] / "PlanHorizon.csv")
        cls.ex = {r["Exercise_ID"]: r for r in read(cls.b["out"] / "Exercises.csv")}
        cls.em = {}
        for r in read(cls.b["out"] / "ExerciseMuscle.csv"):
            cls.em.setdefault(r["Exercise_ID"], []).append((r["Muscle"], r["Role"]))
        cls.by_tpl = {}
        for r in cls.items:
            cls.by_tpl.setdefault(r["Plan_Item_ID"].rsplit("_", 1)[0], []).append(r)

    def tpl(self, key):
        return sorted(self.by_tpl[key], key=lambda r: int(r["Pos"]))

    def test_columns_exactly_as_schema(self):
        cols = ih.load_columns()
        with open(self.b["out"] / "PlanSessions.csv", encoding="utf-8") as f:
            self.assertEqual(f.readline().strip().split(","), cols["PlanSessions"])
        with open(self.b["out"] / "PlanHorizon.csv", encoding="utf-8") as f:
            self.assertEqual(f.readline().strip().split(","), cols["PlanHorizon"])

    def test_eight_templates_each_with_header_row(self):
        self.assertEqual(set(self.by_tpl), {"PI_pull_elz", "PI_push_elz", "PI_legsa_elz", "PI_legsa_gym100", "PI_upper_gym100",
                                            "PI_fullbody_ff", "PI_lowera_sheraton", "PI_fullbody2_sheraton"})
        self.assertEqual(len({r["Plan_Item_ID"] for r in self.items}), len(self.items))
        for key, rows in self.by_tpl.items():
            rows = self.tpl(key)
            self.assertEqual(rows[0]["Pos"], "0", key)
            self.assertEqual(rows[0]["Exercise_ID"], "")
            self.assertTrue(rows[0]["Est_Min"].isdigit(), key)
            self.assertEqual([int(r["Pos"]) for r in rows], list(range(len(rows))), key)
            for r in rows:
                self.assertEqual(r["Plan_Kind"], "horizon")
                self.assertEqual(r["Status"], "planned")
                self.assertEqual(r["Horizon_ID"], self.horizon[0]["Horizon_ID"])

    def test_every_exercise_id_exists_and_has_direct_muscle(self):
        for r in self.items:
            if r["Pos"] == "0":
                continue
            self.assertIn(r["Exercise_ID"], self.ex, r["Plan_Item_ID"])
            self.assertTrue(any(role == "direct" for _, role in self.em.get(r["Exercise_ID"], [])), r["Exercise_ID"])
            self.assertTrue(r["Sets"].isdigit() and r["Rep_Min"].isdigit() and r["Rep_Max"].isdigit(), r["Plan_Item_ID"])
            self.assertLessEqual(int(r["Rep_Min"]), int(r["Rep_Max"]))

    def test_est_min_within_time_cap(self):
        for key, rows in self.by_tpl.items():
            est = int(self.tpl(key)[0]["Est_Min"])
            cap = 75 if rows[0]["Date"] in ("2026-11-14", "2026-11-15") else 60
            self.assertLessEqual(est, cap, key)

    def test_supersets_follow_round_rule(self):
        """Groups have >= 2 members, are contiguous, and the member with MORE sets comes first (preferences.md)."""
        for key in self.by_tpl:
            rows = self.tpl(key)[1:]
            groups = {}
            for i, r in enumerate(rows):
                if r["Superset_Group"]:
                    groups.setdefault(r["Superset_Group"], []).append((i, int(r["Sets"])))
            for g, mem in groups.items():
                self.assertGreaterEqual(len(mem), 2, (key, g))
                idx = [i for i, _ in mem]
                self.assertEqual(idx, list(range(idx[0], idx[0] + len(idx))), (key, g, "not contiguous"))
                self.assertEqual(mem[0][1], max(s for _, s in mem), (key, g, "round starter has fewer sets"))

    def test_preferences_applied(self):
        names = lambda key: [self.ex[r["Exercise_ID"]]["Name_Canonical"] for r in self.tpl(key)[1:]]
        # Side raise in a superset only with dumbbells
        for key, rows in self.by_tpl.items():
            for r in rows:
                if r["Superset_Group"] and "cable_lateral" in r["Exercise_ID"]:
                    self.fail("cable side raise in a superset: " + key)
        # Leg Extension / Leg Curl at gym100 not in a superset
        for r in self.tpl("PI_legsa_gym100")[1:]:
            if r["Exercise_ID"] in ("EX_leg_extension", "EX_leg_curl_sitzend"):
                self.assertEqual(r["Superset_Group"], "")
        # Calf Raise with Leg Press when Leg Press is in the session, Hip Thrust solo
        for key in ("PI_legsa_elz", "PI_legsa_gym100"):
            rows = self.tpl(key)[1:]
            calf = next(r for r in rows if "calf" in r["Exercise_ID"])
            lp = next(r for r in rows if r["Exercise_ID"] == "EX_leg_press")
            self.assertTrue(calf["Superset_Group"] and calf["Superset_Group"] == lp["Superset_Group"], key)
            ht = next(r for r in rows if "hip_thrust" in r["Exercise_ID"])
            self.assertEqual(ht["Superset_Group"], "", key)
        # Upper pairs B1+C1 (Pulldown + side raise) and B2+C2 (Fly + Reverse Pec Deck)
        up = self.tpl("PI_upper_gym100")[1:]
        grp = {}
        for r in up:
            grp.setdefault(r["Superset_Group"], []).append(r["Exercise_ID"])
        pairs = [tuple(v) for v in grp.values() if len(v) == 2]
        self.assertTrue(any("lat_pulldown" in a and "seitheben" in b for a, b in pairs), pairs)
        self.assertTrue(any("fly" in a and ("reverse_pec_deck" in b or "face_pull" in b) for a, b in pairs), pairs)

    def test_calves_cap_week_8(self):
        """Sa 3 (Push) + So 3 (Legs A) + Mi 2 (Full Body / Lower B) = 8 (preferences.md 05.11.2026)."""
        def calves(key):
            return sum(int(r["Sets"]) for r in self.tpl(key)[1:] if "calf" in r["Exercise_ID"])
        self.assertEqual((calves("PI_push_elz"), calves("PI_legsa_elz"), calves("PI_legsa_gym100")), (3, 3, 3))
        self.assertEqual((calves("PI_fullbody_ff"), calves("PI_fullbody2_sheraton")), (2, 2))

    def test_topset_structure_parsed(self):
        bench = next(r for r in self.tpl("PI_push_elz") if r["Exercise_ID"] == "EX_barbell_bench_press")
        self.assertEqual((bench["Sets"], bench["Structure"], bench["Rep_Min"], bench["Rep_Max"]), ("3", "topset_backoff", "4", "6"))
        self.assertIn("8-10", bench["Notes"])
        ohp = next(r for r in self.tpl("PI_push_elz") if r["Exercise_ID"] == "EX_barbell_overhead_press")
        self.assertEqual(ohp["Sets"], "3")  # Sa 24.10. line: OHP 3 sets (table still says 2)

    def test_rest_and_rir_parsing(self):
        self.assertEqual(ip.parse_rest("2 Min/Runde"), 120)
        self.assertEqual(ip.parse_rest("60–120 s"), 90)
        self.assertEqual(ip.parse_rest("90 s/Runde"), 90)
        self.assertEqual(ip.parse_rest("2–3 Min"), 150)
        self.assertEqual(ip.parse_rir("0–1"), "0-1")
        self.assertEqual(ip.parse_reps("4–6 / 8–10"), (4, 6))
        self.assertEqual(ip.parse_reps("10–15/Bein"), (10, 15))

    def test_sheraton_templates_use_sheraton_and_new_exercises(self):
        for key in ("PI_lowera_sheraton", "PI_fullbody2_sheraton"):
            rows = self.tpl(key)
            self.assertTrue(all("Gym_ID" not in r or r.get("Gym_ID", "") == "" for r in rows))
        lower_a = self.tpl("PI_lowera_sheraton")
        self.assertEqual(lower_a[0]["Session_Type"], "LegsA")
        self.assertEqual(lower_a[0]["Date"], "2026-11-10")
        self.assertEqual(self.tpl("PI_fullbody2_sheraton")[0]["Session_Type"], "Other")  # short unit, not a Full Body base plan
        # no barbell / hip thrust / leg curl machine at the Sheraton; Nordic Curl and Slider do not work there either (user 10.11.2026)
        for r in lower_a[1:] + self.tpl("PI_fullbody2_sheraton")[1:]:
            self.assertNotRegex(r["Exercise_ID"], r"barbell|hip_thrust|leg_curl_sitzend|hack|nordic|slider|sissy")
        # new plan-only exercises map to the right muscles
        mus = lambda sub: next(self.em[e] for e in self.em if sub in e)
        self.assertIn(("Hamstrings", "direct"), mus("nordic"))
        self.assertNotIn(("Biceps", "direct"), mus("nordic"))
        self.assertIn(("Quads", "direct"), mus("sissy"))
        self.assertIn(("Hamstrings", "direct"), mus("slider"))
        self.assertIn(("Glutes", "direct"), mus("glute_bridge"))

    def test_sheraton_full_body_part2_matches_the_confirmed_equipment(self):
        """Mi 11.11.: cable leg curl replaces the slider, leg press is on the Life Fitness list, shoulder press replaces the KH side raise."""
        ids = [r["Exercise_ID"] for r in self.tpl("PI_fullbody2_sheraton")[1:]]
        for want in ("EX_cable_leg_curl", "EX_leg_press", "EX_reverse_pec_deck", "EX_overhead_cable_triceps_extension"):
            self.assertIn(want, ids)
        self.assertTrue(any("schulterdr" in i for i in ids), ids)
        self.assertFalse(any("seitheben" in i or "lateral" in i for i in ids), ids)

    def test_templates_do_not_depend_on_next_session_plan(self):
        """next_session_plan.md is overwritten after every log (daily-plan step 9). Importer sources there broke the import once (10.11.2026, after the Di log)."""
        # None = template embedded in import_plan.py (Elz Legs A exists only as prose); every file source must be plan_horizon.md
        self.assertLessEqual({s["file"] for s in ip.SOURCES}, {ip.PLAN_MD, None})
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as out:
            (Path(root) / ip.PLAN_MD).parent.mkdir(parents=True)
            shutil.copy(ROOT / ip.PLAN_MD, Path(root) / ip.PLAN_MD)
            res = ip.run(root=root, out=out, seed_dir=self.b["out"])
            self.assertEqual(len(res["PlanSessions"]), len(self.items))

    def test_horizon_row(self):
        self.assertEqual(len(self.horizon), 1)
        h = self.horizon[0]
        self.assertEqual((h["Status"], h["Generated_By"], h["Rev"]), ("accepted", "user", "1"))
        self.assertLessEqual(h["From_Date"], h["To_Date"])

    def test_fails_loudly_on_unmapped_names(self):
        md = "### Fr 23.10. Pull (voll) — geschätzt ~50 Min\n| Übung | Sätze | Wdh. | RIR | Pause | Hinweis |\n|---|---|---|---|---|---|\n" \
             "| Zauberübung XY | 3 | 8–12 | 1 | 90 s | |\n| Nordic Fantasie | 2 | 8–12 | 1 | 90 s | |\n"
        alias = {"lat pulldown": "EX_lat_pulldown"}
        with self.assertRaises(ip.UnmappedError) as cm:
            ip.parse_table_rows(ip.table_after(md, r"^### Fr 23\.10\. Pull"), alias, ip.NAME_MAP)
        self.assertEqual(cm.exception.names, ["Nordic Fantasie", "Zauberübung XY"])

    def test_real_files_have_no_unmapped_names(self):
        self.assertEqual(self.b["res"]["unmapped"], [])


@unittest.skipUnless(ih is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestSheratonEquipmentSeed(unittest.TestCase):
    """Pitfall 'Doku-Fix ohne Quelle': Sheraton facts in preferences.md must exist as GymEquipment seed rows."""

    def rows(self):
        return [r for r in ih.gym_equipment_rows() if r["Gym_ID"] == "GYM_sheraton"]

    def test_sheraton_absent_facts_match_preferences(self):
        text = (ROOT / "fixtures" / "legacy-snapshot" / "data" / "preferences.md").read_text(encoding="utf-8")
        self.assertRegex(text, r"Sheraton Frankfurt \(Hotel\): keine Langhanteln, keine Beinbeugermaschine, keine Beinstrecker-Maschine, kein Hip-Thrust-Ger")
        absent = {r["Generic_Name"] for r in self.rows() if r["Present"] == "no"}
        self.assertEqual(absent, {"Barbell", "Leg Curl", "Leg Extension", "Hip Thrust", "EX_nordic_curl_assistiert", "EX_hamstring_slider_handtuch"})
        # Leg Extension: not on the 10.11. list, absence confirmed by the user 10.11.2026 ("nein") -> blocks
        by = {r["Generic_Name"]: r for r in self.rows()}
        self.assertEqual(by["Leg Extension"]["Present"], "no")
        self.assertEqual(by["Leg Extension"]["Source"], "user")
        # Nordic Curl / Hamstring Slider do not work at the Sheraton (user 10.11.2026): bodyweight exercises can only be blocked by Exercise_ID
        for eid in ("EX_nordic_curl_assistiert", "EX_hamstring_slider_handtuch"):
            self.assertEqual((by[eid]["Present"], by[eid]["Source"]), ("no", "user"), eid)

    def test_sheraton_present_and_unknown(self):
        by = {r["Generic_Name"]: r for r in self.rows()}
        # Life Fitness list, confirmed by the user 10.11.2026 (Kurzhanteln bis 25 kg)
        for n in ("Ruderzugmaschine", "Brustpresse", "Latzug", "Beinpresse", "Butterfly / Butterfly reverse",
                  "Kabelzug (Dual Cable)", "Kettlebell", "BOSU", "Kurzhanteln bis 25 kg"):
            self.assertEqual(by[n]["Present"], "yes", n)
        self.assertNotIn("Schwere Kurzhanteln", by)
        self.assertEqual(by["Kabelzug (Dual Cable)"]["Source"], "user")
        # one row per machine (finding 7): the old log-sourced twins (Seated-Row-Maschine, Reverse Pec Deck, Kabelzug) are folded into the Life Fitness rows
        for twin in ("Seated-Row-Maschine", "Reverse Pec Deck", "Kabelzug", "Dual Cable", "Chest Press", "Pulldown", "Leg Press"):
            self.assertNotIn(twin, by, twin)
        self.assertTrue(all(r["Source"] in ("user", "log") for r in self.rows()))
        # D170: the six Life Fitness machines of the Sheraton carry their Equipment_ID (catalog_lifefitness.csv), everything else stays generic
        linked = {r["Generic_Name"]: r["Equipment_ID"] for r in self.rows() if r["Equipment_ID"]}
        self.assertEqual(set(linked), {"Ruderzugmaschine", "Brustpresse", "Latzug", "Beinpresse", "Butterfly / Butterfly reverse", "Kabelzug (Dual Cable)"})
        self.assertTrue(all(v.startswith("EQ_life_fitness_") for v in linked.values()), linked)
        cat_file = ROOT / "migration" / "out" / "EquipmentCatalog.csv"
        cat_ids = set()
        if cat_file.exists():
            with cat_file.open(encoding="utf-8", newline="") as fh:
                cat_ids = {r["Equipment_ID"] for r in csv.DictReader(fh)}
        if cat_ids:
            self.assertTrue(set(linked.values()) <= cat_ids, "every linked Equipment_ID must exist in the EquipmentCatalog")
        ids = [r["Gym_Item_ID"] for r in ih.gym_equipment_rows()]
        self.assertEqual(len(ids), len(set(ids)))

    def test_sheraton_rows_in_build_output(self):
        res = ih.build([ih.tt.COLUMNS], [], [])
        self.assertEqual(len([r for r in res["tabs"]["GymEquipment"] if r["Gym_ID"] == "GYM_sheraton"]), len(self.rows()))


if __name__ == "__main__":
    unittest.main()
