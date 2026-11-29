/**
 * One-shot binding for the throwaway migration project (TC-migrateLive-E-2026-11-23): sets the script property
 * TEST_SS_ID to the LIVE sheet, so verifySchema/applySchema/migrateLiveDryRun/migrateLiveApply (kit Code.gs) run
 * against it. Run ONCE in the Apps Script editor (Functions > setSs), then remove this file from the project if you
 * like — the property stays. The project itself is not bound to the sheet (standalone), so getActive() would be null.
 */
var LIVE_SS_ID = '1Z_UiehE7iZf9qBQhsbbU4ANA5IrL1jlnTBPOUzavEfg'; // "Trainingscoach DB (MIG-05 Test)" = Live-Sheet
function setSs() {
  PropertiesService.getScriptProperties().setProperty('TEST_SS_ID', LIVE_SS_ID);
  Logger.log('TEST_SS_ID -> ' + LIVE_SS_ID);
}
