# E-9 user checks: shared devices across gyms (D137/D138/D142), E-9-shared-devices spec — CORE + SERVER + PYTHON + TABS slice

Nothing here was run in live Apps Script or against the live Sheet. The rule runs in Node (`tests/last_load_test.js`), the server endpoints run in a vm against in-memory sheets (`tests/api_devices_test.js`) — that does not prove real Sheets behaviour or lock contention. The gym/device picker UI and the runner hint ("Zuletzt (gym80 3001, auch Elz): 52.5 kg") are **Wave 2** (after the e6-runner merge) and are NOT in this step; until then the endpoints are exercised directly from the Apps Script editor (`google.script.run` needs the web app, so use the editor's run button with fixed args or a temporary wrapper).

Built in this step: `tabs.json` columns `GymEquipment.Load_Share` enum(own|shared) + `Sets.Equipment_ID` (nullable); rule `webapp/rules/lastLoad.js` device lookup; `webapp/server/Api_devices.gs` (`api_linkDevice`, `api_setLoadShare`) + `devices_core.js` (ships as `DevicesCore.gs`); Python parity `migration/last_load.py` (`last --device`); seeds default `Load_Share=own` (no shared link seeded — user decision pending).

## 0. Deploy + Live-Sheet header extension (manual — the importer never updates the live Sheet)

Pitfall "Live-Sheet-Import aktualisiert nie": new columns reach the live Sheet only by hand. All reads/writes are **name-based**, so append the new headers at the END of the existing header rows (do NOT insert mid-table — that would shift existing columns):

1. Upload **all** `webapp/dist/*.gs` together (new files: `DevicesCore.gs`, `Api_devices.gs`; dist rebuilt via `npm run build`). Partial upload breaks the bundle (pitfall "Apps-Script-Bundle nur teilweise hochgeladen").
2. Live Sheet, tab **Sets**: cell `AN1` = `Equipment_ID`. (Sets currently has 39 columns A–AM; `AN` = column 40. No validation; existing rows stay empty — historic rows are never backfilled.)
3. Live Sheet, tab **GymEquipment**: **insert a column at position I** (before `Rev`, which moves to J — this matches the tabs.json header order exactly, otherwise `verifySchema` keeps reporting `header_mismatch`): right-click column header I -> insert column left, `I1` = `Load_Share`. Data -> validation on `I2:I1000`: list `own,shared`. Then set `own` in `I2:I<last row>` for all existing link rows (empty would behave as `own` in code, but the column is required — fill it).
4. Note: `Load_Share` must sit at column I (before `Rev` in J) to match `tabs.json` — `verifySchema` compares header order; all runtime reads/writes are header-name-based, so moving `Rev` one column right is safe. Sanity: `toRow` maps by header name, so the new columns work immediately; `adminImportCsv_` skips existing keys and will not touch them. Verify with one `api_linkDevice` call (below) that the new row has `Load_Share=own` in column I and the ChangeLog row appears.

## 1. Server endpoints (Apps Script editor, functions take args -> run via a temporary `..._`-suffixed wrapper or the web app once screens exist)

Example ids from the seeded catalogue (see `migration/out/EquipmentCatalog.csv`): `EQ_gym80_sygnum_weight_stack_3001_beinstrecker_leg_extension`; gyms `GYM_elz` (Sportpark Elz), `GYM_ff` (Fitness First Frankfurt), `GYM_gym100`.

5. **Link a device**: `api_linkDevice('GYM_elz', 'EQ_gym80_sygnum_weight_stack_3001_beinstrecker_leg_extension', 'yes')` -> GymEquipment gains row `GI_elz_eq_gym80_sygnum_weight_stack_3001_beinstrecker_leg_extension` with `Present=yes`, `Load_Share=own` (column I), `Source=user`, `Rev=1`; one ChangeLog row `CHG_link_GYM_elz_EQ_..._yes`, Entity `gym`, Entity_ID `GYM_elz/EQ_...`.
6. **Idempotent**: call the same again -> response `duplicate:true`, still exactly one link row and one ChangeLog row.
7. **Link the same device in a second gym**: `api_linkDevice('GYM_ff', 'EQ_..._3001_...', 'yes')` -> second link row `GI_ff_eq_...`, still `Load_Share=own`.
8. **Confirm sharing (D142)**: `api_setLoadShare('GYM_elz', 'EQ_..._3001_...', 'shared')` -> link row `Load_Share=shared`, Rev+1, ChangeLog `CHG_share_..._shared`. Switch back: `api_setLoadShare('GYM_elz', 'EQ_...', 'own')` -> `own` again (own ChangeLog id).
9. **Generic items are rejected**: `api_setLoadShare('GYM_ff', '', 'shared')` -> err VALIDATION ("Equipment_ID fehlt — Geräte ohne Equipment_ID ..."); the generic Butterfly row (`GI_ff_butterfly`) keeps `Load_Share=own`.
10. **Validation**: unknown gym / unknown `Equipment_ID` / `Present=vielleicht` / id starting with `-` -> VALIDATION, nothing written.
11. **Crash replay**: kill between ChangeLog and GymEquipment write (hard to time; alternatively delete the GymEquipment row manually and re-run the same call) -> the stored `After_Json` is re-applied, no second ChangeLog row.

## 2. Rule + Python parity (PC)

12. With both gyms linked `shared` (steps 5–8), PC side: `python -I migration/last_load.py last <Exercise_ID> --gym GYM_elz --device EQ_..._3001_...` shows the newest set across both gyms (in the harness fixture: the other gym's set, marked `[geteilt]`); without `--device` it shows the gym-only last set. Free-weight exercises (KH/LH) stay cross-gym without `--device`.
13. After a real shared session exists (runner writes `Sets.Equipment_ID` — Wave 2), the app's `lastLoad` and the PC command must agree; harness parity is proven in `migration/tests/test_last_load.py` (runs the JS rule via node on the same fixture).

## 3. Open points (not in this step)

- `webapp/client/runner.js` hint text and `webapp/client/screens.js`/`picker.js` gym/device picker + confirmation UI: **Wave 2** (after e6-runner merges).
- Matrix-device per-gym assignment: pending user decision — no Matrix link is seeded or inferred.
- `Gyms.Known_Devices` stays the derived cache for the new-device test (different fact, TAB-04/33 note in 02).
