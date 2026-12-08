/**
 * One-shot binding for the throwaway migration project (TC-migrateLive-E-2026-11-23): sets the script property
 * TEST_SS_ID to the LIVE sheet, so verifySchema/applySchema/migrateLiveDryRun/migrateLiveApply (kit Code.gs) run
 * against it. The sheet id stays OUT of the repo: set the script property LIVE_SS_ID (from the sheet URL) in the
 * project settings first, then run setSs ONCE in the Apps Script editor (Functions > setSs), then remove this file
 * from the project if you like — the property stays. The project itself is not bound to the sheet (standalone), so
 * getActive() would be null.
 */
function setSs() {
  var id = PropertiesService.getScriptProperties().getProperty('LIVE_SS_ID');
  if (!id) throw new Error('No sheet id: set the script property LIVE_SS_ID to the live sheet id (from the sheet URL), then run setSs again.');
  PropertiesService.getScriptProperties().setProperty('TEST_SS_ID', id);
  Logger.log('TEST_SS_ID -> ' + id);
}
