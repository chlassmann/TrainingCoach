# Proposal: exercise groups of equivalent movement (2026-12-25)

Status: PROPOSAL only, no code or sheet change. Branch `feat/p7-2-exercise-skip`. Requested by the owner: group exercises that cover the same
muscle movement (all overhead presses; all vertical pulls) so they can be substituted for each other.
Basis: catalogue snapshot `webapp/catalog_data.gs` (114 exercises, `CATALOG_REVIEW_DATA`). The live sheet may have drifted; the snapshot has no `Is_Anchor` column.

## 1. What exists today

- `Exercises` (TAB-05, `webapp/schema/tabs.json`) has **no group or family column**. Closest fields: `Movement_Pattern` (enum, optional, 29 values, D115),
  `Equipment_Type`, and the muscle links in `ExerciseMuscle` (`direct`/`indirect`; muscle names from `MuscleGroups`, `Core` flag).
- `Movement_Pattern` is a **tag, not a grouping**: one value per exercise, mixes coarse patterns (`vertical_push`, `squat`, `hinge`) with muscle-specific
  ones (`brachialis`, `calf`, `triceps_pushdown`). `validatePlan` warns only about `vertical_pull`, `horizontal_pull`, `triceps_overhead` (`WARNED_PATTERNS`, plan_core.js:40).
- Snapshot distribution: untagged 39, `isolated` 14, `horizontal_push` 11, `horizontal_pull` 11, `vertical_push` 8, `vertical_pull` 6, `triceps_overhead` 4,
  `hinge` 4, `brachialis` 3, `triceps_pushdown` 3, `squat` 3, `biceps_lengthened` 2, `lunge` 2, `calf` 2, `biceps_shortened` 1, `carry` 1.
  Finding: **`isolated` is not in the enum** (`tabs.json`, 02-data-model.md) and would raise `schema_enum_violation` in the schema check; 14 exercises carry it.
- Substitution today (`PlanCore.planDay`, plan_core.js ~690-720 and ~835-860): an alternative must have the **identical sorted set of direct muscles**
  (`groupSet`), be usable at the gym, and (variety step) be non-anchor. Ranking: same equipment type, same unilateral flag, indirect-muscle parity, then id.
  Consequence: `Chest` is one pool for bench press, dumbbell fly and push-up (compound and isolation mixed); `Back` pools rows with good morning and farmer's walk;
  `Quads, Glutes` mixes back squat with step-up and walking lunge, while equal movements get split by differing muscle sets (e.g. front squat `Quads` vs back squat `Quads, Glutes`).
- Catalogue duplicates inflate the picture (see open questions): barbell rows x2, leg curl x3 + 2, leg extension x2, walking lunge x2, cable lateral raise x2, KH shoulder press x2.

## 2. Research (3-5 sources)

| Source | Taken from it |
|---|---|
| [Power Athlete: guide to substitutions](https://powerathletehq.com/a-mindset-of-movement-the-power-athlete-guide-to-substitutions-and-swaps/) (fetched) | A swap keeps (1) movement pattern (squat, step, lunge, vertical/horizontal push, vertical/horizontal pull), (2) training stimulus, (3) posture/ROM, (4) loadability. Leg extension is a poor stand-in for a squat (search snippet). |
| [Human Kinetics: pairing biomechanically similar exercises](https://us.humankinetics.com/blogs/excerpt/pairing-biomechanically-similar-exercises) (snippet only) | Group by primary muscles plus joint action; e.g. pushdown and overhead extension share elbow extension but are different movements. UNVERIFIED beyond the snippet. |
| [ACE: fundamental movement patterns in program design](https://www.acefitness.org/education-and-resources/professional/expert-articles/7887/the-importance-of-fundamental-movement-patterns-in-exercise-program-design/) (snippet only) | Pattern list: squat, hinge, lunge, push, pull, carry (+ rotation). Coarse level only. |
| [Jefit: movement patterns that build strength](https://www.jefit.com/blog/the-movement-patterns-that-build-strength) (snippet only) | Horizontal vs vertical split for push and pull (bench/push-up vs overhead press; row vs pull-up/pulldown). |
| [Fitbod: what exercise swaps reveal](https://fitbod.me/blog/what-fitbod-exercise-swaps-reveal-about-experienced-lifters/) (page returned 403, snippet only) | Claimed: most user swaps keep the muscle and change only equipment (barbell/dumbbell/machine/cable). UNVERIFIED (figure not read). |

No published standard "exercise family" taxonomy found; the two-level structure below (coarse pattern, then substitution group) is my synthesis. Equipment stays a ranking/filter, not part of the group.

## 3. Proposed groups

Granularity rule: same movement + same primary muscle emphasis; never compound with isolation. Ids shown **without the `EX_` prefix**. 25 groups, 100 of 114 exercises assigned.

| Group_ID | DE name | Definition | Primary muscles | Members |
|---|---|---|---|---|
| overhead_press | Schulterdrücken | Vertical press overhead | Front/Side Delts, Triceps | barbell_overhead_press, machine_overhead_press, schulterdr_cken_kh, schulterdr_cken_kh_2, arnold_press, pike_push_up (regression, borderline) |
| horizontal_press | Flachdrücken | Horizontal press, flat/neutral bench or floor | Chest, Triceps | barbell_bench_press, chest_press, dumbbell_bench_press, flat_db_press_chest_press, negative_bench_press_machine, push_up, triangle_push_ups (triceps-biased) |
| incline_press | Schrägdrücken | Press on incline, upper chest emphasis | Chest (upper), Front Delts | incline_barbell_press, incline_dumbbell_press, unilateral_incline_press, landmine_press (borderline) |
| dip | Dips | Bodyweight dip, chest/triceps | Chest, Triceps | dips, tricep_dips |
| chest_fly | Fliegende | Adduction-fly isolation | Chest | cable_crossover, dumbbell_fly, pec_deck, pectoral_fly_maschine_life_fitness, cable_chest_flies, cable_fly_low_to_high |
| lateral_raise | Seitheben | Shoulder abduction isolation | Side Delts | cable_lateral_raise, cable_lateral_raises, dumbbell_lateral_raise, dumbbell_lateral_raise_behind_back, machine_lateral_raise |
| rear_delt_fly | Reverse Fly / Face Pull | Horizontal abduction, rear delt isolation | Rear Delts | cable_reverse_fly, reverse_dumbbell_fly, reverse_pec_deck, face_pulls (borderline) |
| vertical_pull | Latzug / Klimmzug | Vertical pull to chest (incl. assisted pull-ups via `Assisted_OK`) | Back (lats), Biceps | lat_covers, lat_pulldown, pull_up, unilateral_cable_lat_pulldowns, unilateral_lat_pulldown_maschine_gewicht_gesamt, weighted_pull_ups_or_lat_pulldowns |
| row | Rudern | Horizontal pull, scapular retraction | Back, Biceps, Rear Delts | barbell_rows, bent_over_barbell_row, close_grip_dumbbell_rows, machine_rows_chest_supported_or_seated, one_arm_dumbbell_row, seated_cable_row, t_bar_rows |
| curl_standard | Bizepscurl | Supinated curl, mid/shortened range | Biceps | barbell_curls, dumbbell_curl, preacher_curl, hammer_strength_mts_bizepsmaschine |
| curl_lengthened | Bizepscurl gedehnt | Curl with arm behind the body (stretch) | Biceps | bayesian_cable_curl, incline_db_curl |
| curl_neutral | Hammer-/Reverse-Curl | Neutral/pronated grip | Brachialis, Brachioradialis | barbell_reverse_curls, hammer_cable_curls, hammer_curls_dumbbell |
| triceps_pushdown | Trizepsdrücken | Elbow extension, arm at the side | Triceps | cable_triceps_pushdowns, reverse_triceps_pushdown_kabel_untergriff, unilateral_reverse_cable_pushdowns |
| triceps_overhead | Trizeps über Kopf | Elbow extension, arm overhead | Triceps (long head) | overhead_cable_triceps_extension, overhead_dumbbell_triceps_extension, overhead_triceps_extension_einarmig_kh, overhead_triceps_extension_kh |
| squat_free | Kniebeuge | Free-weight bilateral squat | Quads, Glutes | back_squat, front_squat, goblet_squat |
| squat_machine | Beinpresse / Hack Squat | Machine knee-dominant press | Quads, Glutes | leg_press, hack_squat_maschine_tief |
| lunge_split_squat | Ausfallschritt / Split Squat | Unilateral knee-dominant | Quads, Glutes | walking_lunge, walking_lunges, step_up, bulgarian_split_squat, bulgarian_split_squat_kh, split_squat_maschine_tief |
| deadlift | Kreuzheben | Floor pull, whole posterior chain | Back, Glutes, Hamstrings | deadlift, sumo_deadlift |
| rdl_hinge | Rumänisches Kreuzheben | Stiff-leg hip hinge | Hamstrings, Glutes | romanian_deadlift, romanian_deadlift_einbeinig_leichte_kh, db_kb_romanian_deadlift_tempo_ab_satz_2, good_morning (borderline: back-biased) |
| hip_thrust | Hip Thrust / Brücke | Hip extension, glute bridge | Glutes | barbell_hip_thrust, hip_thrust_lh_maschine, glute_bridge_einbeinig, glute_builder |
| knee_extension | Beinstrecker | Knee extension isolation | Quads | beinstrecker, leg_extension |
| leg_curl | Beinbeuger | Knee flexion isolation | Hamstrings | leg_curl, leg_curls, leg_curl_liegend_ersatz_f_r_sitzend, unilateral_seated_leg_curls, nordic_curl_assistiert (borderline) |
| calf_raise | Wadenheben | Plantar flexion | Calves | seated_calf_raise, standing_calf_raise, calf_raise_an_der_beinpresse, calf_raise_einseitig_2_s_pause_unten_zusatzgewicht, calf_raise_maschine |
| crunch | Crunch | Spinal flexion | Abs | crunch, crunch_machine |
| leg_raise | Beinheben | Hip flexion with pelvic tilt | Abs | hanging_leg_raise, unilateral_seated_leg_raises |

**Unassigned (14, no real substitute in the catalogue; group of one would be useless):** abductors_machine, adductors_machine (hip ab-/adduction, different movements),
hyperextension, kneeling_glute_isolator, one_handed_kettlebell_swings, front_raise, shrugs, skull_crusher (could join `triceps_overhead` if the owner accepts a lying long-head variant),
plank, side_plank, russian_twist, pallof_press (four different core functions: anti-extension, anti-lateral-flexion, rotation, anti-rotation), farmer_s_walk, dumbbell_pullover (tagged `horizontal_pull`, but a lat straight-arm move, not a row).

Splits and merges: flat vs incline press split (upper-chest emphasis; merge if the owner wants a bigger pool). Dips split from presses (`dips` is tagged `vertical_push`, but chest/triceps, not a delt press: **Movement_Pattern looks wrong for dips**).
Three curl groups follow the D115 tags (lengthened, shortened, brachialis); merge into one `biceps_curl` for a larger rotation pool. Free squat vs machine squat split (Power Athlete: stimulus/posture differs); merge if wanted.
Calf raise kept as one group because `MuscleGroups` has only `Calves` (seated/soleus vs standing/gastrocnemius is a possible later split). Deadlift vs RDL split (glute/back vs hamstring emphasis).
Cable face pulls joined rear delts although the pattern is untagged in D115 (ambiguous). Compound and isolation are never in one group.

## 4. Where it lives: recommendation

**Add `Exercises.Group_ID` (text slug, optional) and a small `ExerciseGroups` tab (`Group_ID`, `Name_DE`, `Primary_Muscles`, `Rev`).** Keep `Movement_Pattern` unchanged as the coarse tag behind the week validator.
Reason: `Movement_Pattern` has one value per exercise at a different level (29 values, three of them drive warnings) and refining it would change `validatePlan` behaviour and D115.
Group_ID is the substitute-level key. Without a lookup tab, German names would be hard-coded in the client; the tab is also where the owner can rename or merge groups without touching ids.
Cheaper fallback: only the `Group_ID` column, German names in a client constant.

- Schema/kit: new column in `tabs.json` and 02-data-model.md, new tab entry, `migrateLive.js` adds column/tab, kit rebuild via `build_kit.js`; `Group_ID` is deliberately not an enum (a free slug validated against `ExerciseGroups`, so a group can be added without a code release).
- Owner manual work: paste one TSV column (`exercise_id` to `group_id`) as in `docs/webapp/handoff/upload/exercises_movement_pattern.tsv`, plus the group tab rows. I would generate both files; the owner reviews the borderline members first.
- plan_core: the swap/variety candidate filter replaces `groupSet(c) === groupSet(cand)` with `Group_ID` equality; empty `Group_ID` falls back to the direct-muscle rule, so nothing breaks while the column fills. Existing ranking and `WARNED_PATTERNS` checks stay.
- Rotation follow-up (non-anchor accessories rotate across weeks): the pool is the group members at this gym, minus those used in the last N weeks; groups of 2 (dip, squat_machine, deadlift, crunch, leg_raise, knee_extension) rotate poorly and may need merging.
- Skip-exercise (P7-2) replacement suggestions: same group first, then the existing direct-muscle rule, then other muscles; the label can show the group name.

## 5. Open questions for the owner

1. Is `catalog_data.gs` current, and which exercises are anchors in the live sheet? Anchors should probably be exempt from rotation but may still be skip-replaced.
2. Merge or split: flat+incline press, the three curl groups, free+machine squat, deadlift+RDL? A bigger group rotates more but substitutes less faithfully.
3. Duplicates to merge first (barbell_rows/bent_over_barbell_row, leg_curl/leg_curls, beinstrecker/leg_extension, walking_lunge/walking_lunges, cable_lateral_raise(s), schulterdr_cken_kh(_2), pec_deck/pectoral_fly)?
4. The `isolated` Movement_Pattern (14 rows) is outside the enum: clear it, or add it?
5. Should assisted pull-ups be their own catalogue exercise (the group is ready for it) rather than the `Assisted_OK` flag on `pull_up`?
6. Borderline members (pike_push_up, landmine_press, face_pulls, good_morning, nordic_curl, triangle_push_ups): in or out?
