import csv, json, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "migration"))
try:
    import import_history as ih  # noqa: E402
    tt = ih.tt
except ModuleNotFoundError:
    # fixtures/legacy-snapshot/tools/training_tools.py fehlt (lokale Daten, nicht im oeffentlichen Repo)
    ih = None
    tt = None

MAP = [{"keyword": "bench press", "direct": "Chest", "indirect": "Triceps;Front Delts"},
       {"keyword": "dips", "direct": "Chest;Triceps", "indirect": ""},
       {"keyword": "curl", "direct": "Biceps", "indirect": ""}]


def row(**kw):
    d = dict.fromkeys(tt.COLUMNS, "")
    d.update({"Week": "1.0", "Training_Phase": "Block 1", "Datum": "30.10.2026", "Session_Type": "Push",
              "Sets": "3", "Reps": "8;8;8", "Weight": "50", "Intensity": "RIR 1;RIR 1;RIR 2", "RPE": "",
              "Gym": "Sportpark Elz", "Exercise": "Barbell Bench Press"})
    d.update(kw)
    return [d[c] for c in tt.COLUMNS]


def build(rows, body=None):
    return ih.build([tt.COLUMNS] + rows, body or [], MAP)


def sets(res):
    return res["tabs"]["Sets"]


@unittest.skipUnless(ih is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestImport(unittest.TestCase):
    def test_new_format_expands_per_set(self):
        s = sets(build([row()]))
        self.assertEqual(len(s), 3)
        self.assertEqual([r["Set_No"] for r in s], [1, 2, 3])
        self.assertEqual([r["RIR"] for r in s], [1, 1, 2])
        self.assertTrue(all(r["Granularity"] == "set" for r in s))

    def test_old_format_is_legacy_exercise(self):
        s = sets(build([row(Sets="3-4", Reps="10-12", Weight="45.0", Intensity="65.0")]))
        self.assertEqual(len(s), 1)
        self.assertEqual(s[0]["Granularity"], "legacy_exercise")
        self.assertEqual(s[0]["Sets_Raw"], "3-4")
        self.assertEqual(s[0]["Reps_Raw"], "10-12")
        self.assertEqual(s[0]["RIR"], "")

    def test_weight_classes(self):
        P = ih.parse_weight
        self.assertEqual(P("62,5"), (62.5, "ok"))
        self.assertEqual(P("-20"), (-20.0, "negative"))
        self.assertEqual(P("-"), (None, "empty"))
        self.assertEqual(P("Stufe 7")[1], "text")
        self.assertEqual(P("40x2")[1], "multi")
        self.assertEqual(P("62,5;52,5")[1], "multi")

    def test_negative_dips_and_unassisted(self):
        res = build([row(Exercise="Dips", Sets="1", Reps="8", Weight="-20", Intensity="RIR 1")])
        r = sets(res)[0]
        self.assertEqual((r["Weight_Kg"], r["Weight_Parse"]), (-20, "negative"))
        self.assertEqual(r["Import_Flag"], "")
        res = build([row(Sets="1", Reps="8", Weight="-20", Intensity="RIR 1")])
        self.assertIn("weight_negative_unassisted", sets(res)[0]["Import_Flag"])

    def test_text_weight_kept_raw(self):
        r = sets(build([row(Sets="1", Reps="8", Weight="Stufe 7", Intensity="RIR 1")]))[0]
        self.assertEqual((r["Weight_Raw"], r["Weight_Kg"], r["Weight_Parse"]), ("Stufe 7", "", "text"))

    def test_rir_range_and_hard_set(self):
        s = sets(build([row(Sets="3", Reps="8;8;8", Intensity="RIR 1-2;RIR 5;-")]))
        self.assertEqual(s[0]["RIR"], 1.5)
        self.assertEqual([r["Hard_Set"] for r in s], [True, False, True])  # RIR>4 soft; empty = hard

    def test_mangled_rpe_stays_empty(self):
        r = sets(build([row(Sets="1", Reps="8", Intensity="RIR 1", RPE="8\ufffd9")]))[0]
        self.assertEqual(r["RPE"], "")
        self.assertEqual(r["RPE_Raw"], "8\ufffd9")
        self.assertIn("rpe_mangled", r["Import_Flag"])

    def test_gymless_rows_imported_with_empty_gym(self):
        res = build([row(Gym="")])
        self.assertEqual(len(sets(res)), 3)
        self.assertEqual(res["tabs"]["Sessions"][0]["Gym_ID"], "")

    def test_never_drops_rows_on_length_mismatch(self):
        res = build([row(Sets="3", Reps="8;8")])
        s = sets(res)
        self.assertEqual(len(s), 1)
        self.assertEqual(s[0]["Granularity"], "legacy_exercise")
        self.assertIn("list_length_mismatch", s[0]["Import_Flag"])

    def test_week_override(self):
        rows = [row(Datum="27.10.2026", Session_Type="Pull"), row(Datum="28.10.2026", Session_Type="Pull"),
                row(Datum="29.10.2026", Session_Type="Push")]
        res = build(rows)
        ws = {s["Date"] + s["Session_Type"]: s["Week_Start"] for s in res["tabs"]["Sessions"]}
        self.assertEqual(ws["2026-10-27Pull"], "2026-10-30")
        self.assertEqual(ws["2026-10-28Pull"], "2026-10-30")
        self.assertEqual(ws["2026-10-29Push"], "2026-10-23")
        self.assertEqual(len(res["tabs"]["WeekOverride"]), 2)

    def test_readiness_parse(self):
        res = build([row(Readiness="B2!")])
        r = res["tabs"]["Readiness"][0]
        self.assertEqual((r["Sleep"], r["Energy"], r["Flag"], r["Code"]), ("B", "2", True, "B2!"))

    def test_alias_unmapped_and_prefix(self):
        res = build([row(Exercise="A1 Incline DB Curl", Sets="1", Reps="8", Intensity="RIR 1"),
                     row(Exercise="Mystery Machine", Sets="1", Reps="8", Intensity="RIR 1")])
        ex = {e["Name_Canonical"]: e for e in res["tabs"]["Exercises"]}
        self.assertEqual(ex["Incline DB Curl"]["Mapping_Status"], "mapped")
        self.assertEqual(ex["Mystery Machine"]["Mapping_Status"], "unmapped")
        self.assertEqual(len(res["tabs"]["ExerciseAlias"]), 2)
        self.assertEqual(sets(res)[0]["Superset_Group"], "A")
        self.assertEqual(res["reconcile"]["unmapped"], ["Mystery Machine"])

    def test_body_metrics_flat_per_day(self):
        body = [{"Datum": "30.10.2026", "Gewicht_kg": "69,0"}, {"Datum": "31.10.2026", "Gewicht_kg": "69,4"},
                {"Datum": "01.11.2026", "Gewicht_kg": "69.2", "Taille_cm": "80"}, {"Datum": "02.11.2026", "Gewicht_kg": "69.6"},
                {"Datum": "03.11.2026", "Gewicht_kg": "70", "kcal": "3000"}]
        b = build([row()], body)["tabs"]["BodyMetrics"]
        self.assertEqual(len(b), 5)  # one flat row per day; all five dates in one Fri-Thu week
        self.assertEqual([r["Date"] for r in b], ["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"])
        self.assertEqual([r["Weight"] for r in b], [69.0, 69.4, 69.2, 69.6, 70.0])
        self.assertEqual(b[2]["Waist"], 80.0)  # measure lands on its own day row
        self.assertEqual(b[4]["Kcal"], 3000.0)

    def test_body_metrics_per_day_columns(self):
        """D120: one flat row per day, one column per value (no JSON columns), every tabs.json column is present."""
        body = [{"Datum": "06.11.2026", "Gewicht_kg": "67,6", "kcal": "3293", "Protein_g": "197", "Kohlenhydrate_g": "383", "Fett_g": "94", "KFA_pct": "6,7"},
                {"Datum": "13.11.2026", "Gewicht_kg": "69,5", "Brust_cm": "98", "Notiz": "Wochennotiz"},
                {"Datum": "14.11.2026", "Gewicht_kg": "69,85", "KFA_pct": "7,7", "Brust_cm": "99"}]
        b = build([row()], body)["tabs"]["BodyMetrics"]
        self.assertEqual(len(b), 3)  # one row per imported day across two Fri-Thu weeks
        self.assertEqual(set(b[0]), set(ih.load_columns()["BodyMetrics"]))
        by_date = {r["Date"]: r for r in b}
        d0 = by_date["2026-11-06"]
        self.assertEqual(d0["Weight"], 67.6)
        self.assertEqual(d0["Kcal"], 3293.0)
        self.assertEqual(d0["Protein"], 197.0)
        self.assertEqual(d0["Carbs"], 383.0)
        self.assertEqual(d0["Fat"], 94.0)
        self.assertEqual(d0["BodyFat"], 6.7)
        self.assertEqual(by_date["2026-11-13"]["Chest"], 98.0)
        self.assertEqual(by_date["2026-11-13"]["Note"], "Wochennotiz")
        self.assertEqual(by_date["2026-11-14"]["Chest"], 99.0)
        self.assertEqual(by_date["2026-11-14"]["BodyFat"], 7.7)
        self.assertEqual(d0["Muscle_Mass"], "")
        self.assertEqual(d0["Steps"], "")

    def test_idempotent_and_exact_columns(self):
        rows = [row(), row(Exercise="Dips", Sets="1", Reps="8", Weight="-20", Intensity="RIR 1")]
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            ih.write_outputs(build(rows), a)
            ih.write_outputs(build(rows), b)
            cols = ih.load_columns()
            for f in Path(a).iterdir():
                self.assertEqual(f.read_bytes(), (Path(b) / f.name).read_bytes())
                if f.stem in cols:
                    with open(f, encoding="utf-8", newline="") as fh:
                        self.assertEqual(next(csv.reader(fh)), cols[f.stem])

    def test_duplicate_rows_get_distinct_ids(self):
        s = sets(build([row(Sets="1", Reps="8", Intensity="RIR 1"), row(Sets="1", Reps="8", Intensity="RIR 1")]))
        self.assertEqual(len({r["Set_ID"] for r in s}), 2)
        self.assertEqual(len({r["Slot_ID"] for r in s}), 2)

    def test_single_reps_on_multi_set_is_flagged_legacy(self):
        for reps in ("10", "8-10"):
            s = sets(build([row(Sets="3", Reps=reps, Weight="50", Intensity="RIR 1")]))
            self.assertEqual(s[0]["Granularity"], "legacy_exercise")
            self.assertIn("list_length_mismatch:Reps", s[0]["Import_Flag"])

    def test_sets_range_is_plan_range_without_flag(self):
        s = sets(build([row(Sets="3-4", Reps="8-10", Weight="50", Intensity="RIR 1")]))
        self.assertEqual((s[0]["Granularity"], s[0]["Import_Flag"]), ("legacy_exercise", ""))

    def test_per_set_flag_only_on_affected_set(self):
        s = sets(build([row(Sets="3", Reps="8;8;8", Weight="50;50;900", Intensity="RIR 1;RIR 1;RIR 1")]))
        self.assertEqual([("weight_out_of_range" in r["Import_Flag"]) for r in s], [False, False, True])

    def test_ids_stable_when_gym_changes(self):
        a = sets(build([row(Sets="1", Reps="8", Intensity="RIR 1", Gym="gym100")]))[0]
        b = sets(build([row(Sets="1", Reps="8", Intensity="RIR 1", Gym="Elz")]))[0]
        self.assertEqual((a["Op_ID"], a["Slot_ID"], a["Set_ID"]), (b["Op_ID"], b["Slot_ID"], b["Set_ID"]))

    def test_fractional_week_is_not_truncated(self):
        res = build([row(Week="3.5", Sets="1", Reps="8", Intensity="RIR 1")])
        self.assertEqual(res["tabs"]["Sessions"][0]["Block_Week"], "")
        self.assertEqual(sets(res)[0]["Block_Week"], 3.5)

    def test_merge_keeps_aliases_and_points_sets_at_target(self):
        rows = [row(Exercise="Face Pull", Sets="1", Reps="8", Intensity="RIR 1"),
                row(Exercise="Face Pulls", Sets="1", Reps="8", Intensity="RIR 1", Datum="31.10.2026")]
        plain = ih.build([tt.COLUMNS] + rows, [], MAP)
        self.assertEqual(len(plain["tabs"]["Exercises"]), 2)
        res = ih.build([tt.COLUMNS] + rows, [], MAP, merges=[
            {"Source_Exercise_ID": "EX_face_pull", "Target_Exercise_ID": "EX_face_pulls"}])
        self.assertEqual([e["Exercise_ID"] for e in res["tabs"]["Exercises"]], ["EX_face_pulls"])
        self.assertEqual({s["Exercise_ID"] for s in sets(res)}, {"EX_face_pulls"})
        al = {a["Alias_Norm"]: a for a in res["tabs"]["ExerciseAlias"]}
        self.assertEqual({a["Exercise_ID"] for a in al.values()}, {"EX_face_pulls"})
        self.assertEqual(len(al), 2)
        self.assertEqual(al["face pull"]["Source"], "import")
        self.assertTrue(res["reconcile"]["alias_rows_equal_distinct_names"])
        self.assertEqual(res["reconcile"]["merges_applied"]["EX_face_pull"]["target"], "EX_face_pulls")

    def test_merge_chain_resolves_and_bad_merges_raise(self):
        pre = {"a": "EX_a", "b": "EX_b", "c": "EX_c"}
        t, _ = ih.resolve_merges([{"Source_Exercise_ID": "EX_a", "Target_Exercise_ID": "EX_b"},
                                  {"Source_Exercise_ID": "EX_b", "Target_Exercise_ID": "EX_c"}], pre)
        self.assertEqual(t, {"a": "c", "b": "c"})
        for bad in ([("EX_a", "EX_a")], [("EX_a", "EX_zzz")], [("EX_a", "EX_b"), ("EX_b", "EX_a")],
                    [("EX_a", "EX_b"), ("EX_a", "EX_c")]):
            with self.assertRaises(ValueError):
                ih.resolve_merges([{"Source_Exercise_ID": s, "Target_Exercise_ID": x} for s, x in bad], pre)

    def test_real_merges_csv_is_valid_and_never_changes_muscles(self):
        res = ih.run(out=tempfile.mkdtemp())
        rep = res["reconcile"]["merges_applied"]
        self.assertTrue(rep)
        self.assertEqual([k for k, v in rep.items() if not v["muscles_same_as_target"]], [])
        self.assertEqual(res["reconcile"]["volume_parity_natural_weeks"]["mismatches"], [])

    def test_equipment_guess_maschine_is_not_bodyweight(self):
        # pitfall: "Maschine" contains "chin" -> was also matched as chin-up (bodyweight)
        eq, gb, asst, conf, reason = ih.propose_equipment("Hammer Strength MTS Bizepsmaschine")
        self.assertEqual((eq, gb, conf), ("machine", True, "high"))
        self.assertNotIn("pull-up", reason)
        self.assertEqual(ih.propose_equipment("Chest press")[:2], ("machine", True))
        self.assertEqual(ih.propose_equipment("Chin-ups")[0], "bodyweight")

    def test_equipment_override_wins_and_renames(self):
        rows = [row(Exercise="Flat DB Press / Chest Press", Sets="1", Reps="8", Intensity="RIR 1")]
        guess = ih.build([tt.COLUMNS] + rows, [], MAP)["tabs"]["Exercises"][0]
        self.assertEqual((guess["Equipment_Type"], guess["Gym_Bound"]), ("machine", True))
        ov = {guess["Exercise_ID"]: {"Equipment_Type": "dumbbell", "Gym_Bound": "FALSE", "Assisted_OK": "FALSE",
                                      "Name_Canonical": "Flat DB Press", "Reason": "t"}}
        res = ih.build([tt.COLUMNS] + rows, [], MAP, equipment=ov)
        e = res["tabs"]["Exercises"][0]
        self.assertEqual((e["Name_Canonical"], e["Equipment_Type"], e["Gym_Bound"]), ("Flat DB Press", "dumbbell", False))
        self.assertEqual(e["Exercise_ID"], guess["Exercise_ID"])
        self.assertEqual(res["review_equipment"][0]["Confidence"], "confirmed")

    def test_rename_resolves_by_alias_and_overrides_are_validated(self):
        rows = [row(Exercise="Flat DB Press / Chest Press", Sets="1", Reps="8", Intensity="RIR 1"),
                row(Exercise="Leg Press", Sets="1", Reps="8", Intensity="RIR 1")]
        eid = "EX_flat_db_press_chest_press"
        ok = {"Equipment_Type": "dumbbell", "Gym_Bound": "FALSE", "Assisted_OK": "FALSE", "Name_Canonical": "Flat DB Press"}

        def go(**changes):
            ov = dict(ok)
            ov.update(changes)
            return ih.build([tt.COLUMNS] + rows, [], MAP, equipment={eid: ov})

        res = go()
        al = {a["Alias_Norm"]: a for a in res["tabs"]["ExerciseAlias"]}
        self.assertEqual(al["flat db press"]["Exercise_ID"], eid)
        self.assertEqual(al["flat db press"]["Source"], "import")
        self.assertEqual(al["flat db press / chest press"]["Exercise_ID"], eid)
        self.assertTrue(res["reconcile"]["alias_rows_equal_distinct_names"])
        names = {e["Name_Canonical"] for e in res["tabs"]["Exercises"]}
        self.assertTrue({ih.norm_name(n) for n in names} <= set(al))   # every displayed name resolves
        self.assertEqual(go(Equipment_Type=" Machine ")["tabs"]["Exercises"][0]["Equipment_Type"], "machine")  # normalised, not rejected
        for bad in ({"Equipment_Type": "plates"}, {"Equipment_Type": ""},
                    {"Gym_Bound": "ture"}, {"Assisted_OK": ""}, {"Name_Canonical": "Leg Press"}):
            with self.assertRaises(ValueError, msg=str(bad)):
                go(**bad)
        with self.assertRaises(ValueError):   # unknown ID
            ih.build([tt.COLUMNS] + rows, [], MAP, equipment={"EX_nope": dict(ok)})

    def test_override_on_merged_away_id_raises(self):
        rows = [row(Exercise="Face Pull", Sets="1", Reps="8", Intensity="RIR 1"),
                row(Exercise="Face Pulls", Sets="1", Reps="8", Intensity="RIR 1")]
        merge = [{"Source_Exercise_ID": "EX_face_pull", "Target_Exercise_ID": "EX_face_pulls", "Status": "confirmed"}]
        ov = {"EX_face_pull": {"Equipment_Type": "cable", "Gym_Bound": "TRUE", "Assisted_OK": "FALSE", "Name_Canonical": ""}}
        with self.assertRaises(ValueError):
            ih.build([tt.COLUMNS] + rows, [], MAP, merges=merge, equipment=ov)

    def test_merge_status_is_strict_and_rejected_rows_are_still_validated(self):
        rows = [row(Exercise="Face Pull", Sets="1", Reps="8", Intensity="RIR 1"),
                row(Exercise="Face Pulls", Sets="1", Reps="8", Intensity="RIR 1")]
        base = {"Source_Exercise_ID": "EX_face_pull", "Target_Exercise_ID": "EX_face_pulls"}
        for status in ("confirmd", "", "yes"):
            with self.assertRaises(ValueError, msg=status):
                ih.build([tt.COLUMNS] + rows, [], MAP, merges=[dict(base, Status=status)])
        with self.assertRaises(ValueError):   # typo'd ID in a rejected row is caught too
            ih.build([tt.COLUMNS] + rows, [], MAP, merges=[dict(base, Target_Exercise_ID="EX_typo", Status="rejected")])
        res = ih.build([tt.COLUMNS] + rows, [], MAP, merges=[dict(base, Status="rejected")])
        self.assertEqual(len(res["tabs"]["Exercises"]), 2)

    def test_equipment_enum_matches_schema_and_bool_is_strict(self):
        self.assertEqual(set(ih.load_equipment_enum()), {"barbell", "dumbbell", "machine", "cable", "bodyweight", "kettlebell"})
        self.assertIs(ih.strict_bool(" TRUE "), True)
        self.assertIs(ih.strict_bool("nein"), False)
        with self.assertRaises(ValueError):
            ih.strict_bool("ture")

    def test_real_data_reconciles(self):
        res = ih.run(out=tempfile.mkdtemp())
        rc = res["reconcile"]
        self.assertEqual(rc["set_count_check"]["mismatches"], [])
        self.assertEqual(rc["volume_parity_natural_weeks"]["mismatches"], [])
        self.assertTrue(rc["header_ok"])


    def test_gym_seed_matches_decisions_d43_d45_d48(self):
        # Regression: D45 (gym100 has a rack) was fixed in docs on master but the importer seed still said FALSE.
        res = build([tt.COLUMNS])
        gyms = {g["Gym_ID"]: g for g in res["tabs"]["Gyms"]}
        self.assertEqual(gyms["GYM_gym100"]["Has_Rack"], "TRUE")
        self.assertNotIn("Kein Rack", gyms["GYM_gym100"]["Quirks"])
        self.assertEqual(json.loads(gyms["GYM_gym100"]["Brands"]), ["Gym80"])
        self.assertEqual(json.loads(gyms["GYM_sheraton"]["Brands"]), ["Life Fitness"])
        self.assertEqual(json.loads(gyms["GYM_ff"]["Brands"]), ["EGYM", "Hammer Strength", "Glutebuilder", "Technogym"])
        self.assertEqual(gyms["GYM_elz"]["Brands"], "")

    def test_preferences_seed_has_hard_dumbbell_only_rules_in_schema_enums(self):
        """MIG-35: Preferences had no seed, so the planner's superset rules were inactive on the real Sheet. Scope_Type 'family' is NOT in the schema enum: rules scope by exercise id."""
        res = ih.build([tt.COLUMNS], [], MAP, extra_names=["Cable Lateral Raises", "Machine Lateral Raise", "Kurzhantel-Seitheben hinter dem Körper"])
        prefs = res["tabs"]["Preferences"]
        scoped = {r["Scope_Value"] for r in prefs if json.loads(r["Rule_Json"]).get("in_superset") == "dumbbell_only"}
        self.assertEqual(scoped, {"EX_cable_lateral_raises", "EX_machine_lateral_raise"})  # derived from names; the dumbbell variant is not scoped
        schema = json.load(open(ih.SCHEMA_FILE, encoding="utf-8"))
        tabs = schema["tabs"] if isinstance(schema, dict) else schema
        enums = {c["name"]: c.get("enum") for t in tabs if t["tab"] == "Preferences" for c in t["columns"] if c.get("enum")}
        for r in prefs:
            self.assertEqual((r["Priority"], r["Active"], r["Rev"]), ("hard", True, 1))
            for k, allowed in enums.items():
                self.assertIn(r[k], allowed, k)
            self.assertTrue(r["Rule_ID"].startswith("RUL_") and r["Text_DE"] and r["Stated_On"])

    def test_catalogue_has_a_plain_dumbbell_lateral_raise(self):
        """14.11.2026: the catalogue had no plain dumbbell lateral raise, so the planner invented ids (EX_lateral_raise_dumbbell) and planned the machine one solo.
        The seed list migration/plan_exercises.csv must yield a mapped dumbbell Side-Delts exercise that the dumbbell-only rule does not scope."""
        with open(ih.HERE / "plan_exercises.csv", encoding="utf-8-sig", newline="") as f:
            names = [r["Name_Canonical"] for r in csv.DictReader(f) if r["Name_Canonical"].strip()]
        with open(ih.HERE.parent / "fixtures" / "legacy-snapshot" / "data" / "exercise_map.csv", encoding="utf-8", newline="") as f:
            real_map = list(csv.DictReader(f))  # the real keyword map: the stub MAP has no lateral-raise keyword
        res = ih.build([tt.COLUMNS], [], real_map, extra_names=names)
        ex = {r["Exercise_ID"]: r for r in res["tabs"]["Exercises"]}
        self.assertIn("EX_dumbbell_lateral_raise", ex)
        self.assertEqual((ex["EX_dumbbell_lateral_raise"]["Equipment_Type"], ex["EX_dumbbell_lateral_raise"]["Mapping_Status"]), ("dumbbell", "mapped"))
        self.assertIn(("EX_dumbbell_lateral_raise", "Side Delts"), {(r["Exercise_ID"], r["Muscle"]) for r in res["tabs"]["ExerciseMuscle"]})
        self.assertNotIn("EX_dumbbell_lateral_raise", {r["Scope_Value"] for r in res["tabs"]["Preferences"]})

    def test_preference_rules_follow_the_catalogue_not_hard_coded_ids(self):
        """MIG-35 review: hard-coded exercise ids would die silently on a rename/merge. Rules are derived from the built catalogue; none found = loud error."""
        ex = [{"Exercise_ID": "EX_a", "Name_Canonical": "Cable Lateral Raises", "Equipment_Type": "cable"},
              {"Exercise_ID": "EX_b", "Name_Canonical": "Kurzhantel-Seitheben", "Equipment_Type": "dumbbell"},
              {"Exercise_ID": "EX_c", "Name_Canonical": "Seitheben Maschine", "Equipment_Type": "machine"},
              {"Exercise_ID": "EX_d", "Name_Canonical": "Bench Press", "Equipment_Type": "barbell"}]
        ex += [{"Exercise_ID": "EX_e", "Name_Canonical": "Side Raise Cable", "Equipment_Type": "cable"},
               {"Exercise_ID": "EX_f", "Name_Canonical": "Seitenheben am Kabel", "Equipment_Type": "cable"}]
        rows = ih.preference_rows(ex)
        self.assertEqual(sorted(r["Scope_Value"] for r in rows), ["EX_a", "EX_c", "EX_e", "EX_f"])
        self.assertEqual(len({r["Rule_ID"] for r in rows}), 4)
        with self.assertRaises(ValueError):
            ih.preference_rows([ex[1], ex[3]], require=True)

    def test_safety_keywords_use_specific_pain_phrases_instead_of_broad_zieh(self):
        raw = next(r[1] for r in ih.CONFIG_SEED if r[0] == "safety_keywords")
        keywords = json.loads(raw)
        self.assertNotIn("zieh", keywords["stems_boundary"])
        self.assertIn("ziehen im gelenk", keywords["phrases"])
        self.assertIn("ziehender schmerz", keywords["phrases"])

    def test_gym_equipment_seed_is_present_yes_with_unknown_default(self):
        res = build([tt.COLUMNS])
        items = res["tabs"]["GymEquipment"]
        ff = [r for r in items if r["Gym_ID"] == "GYM_ff"]
        self.assertEqual(len(ff), 16)
        self.assertTrue(all(r["Present"] == "yes" and r["Source"] == "user" and r["Equipment_ID"] == "" for r in ff))
        self.assertIn("Butterfly", [r["Generic_Name"] for r in ff])


@unittest.skipUnless(ih is not None, "fixtures/legacy-snapshot fehlt (lokale Daten, nicht im Repo)")
class TestPatternGuard(unittest.TestCase):
    def test_guard_is_loud_for_stale_ids_but_build_works_on_small_fixtures(self):
        """Package A regression: the guard sat inside build() and broke every small-fixture test (28 errors); it now runs on real data only (run())."""
        self.assertEqual(len(build([row()])["tabs"]["Exercises"]), 1)
        with self.assertRaises(ValueError):
            ih.stale_pattern_ids([{"Exercise_ID": "EX_x"}])
        ih.stale_pattern_ids([{"Exercise_ID": e} for e in set(ih.MOVEMENT_PATTERN)])

    @unittest.skipUnless((ROOT / "migration" / "out").exists(), "migration/out missing (local data not generated)")
    def test_upload_files_are_fresh(self):
        """D114/D115: the live-sheet upload files must equal what the generator derives from the seed (stale file = silently wrong live sheet)."""
        import make_upload_files as mu
        for name, fn in mu.FILES.items():
            self.assertEqual((mu.UPLOAD / name).read_text(encoding="utf-8"), fn(), name + " is stale: python -I migration/make_upload_files.py")
        pairs = dict(l.split("	") for l in mu.exercises_movement_pattern().splitlines()[1:])
        self.assertEqual(pairs, ih.MOVEMENT_PATTERN)


if __name__ == "__main__":
    unittest.main()
