// @ts-check
'use strict';
/**
 * Shared dev-panel marker list (WP8 review F4): single source of truth for the strings that must
 * NOT appear in the production build after the dev panel (?page=dev, Testsätze, Replay button) was
 * removed in 22dcf56. Used by a11y_guard_test.js (source check) and client_build_test.js (dist check).
 */
const DEV_PANEL_MARKERS = [
  'devToggle', 'devPanel', 'devCounter', 'devSession', 'devLog',
  'btnOne', 'btnTwenty', 'btnFlush', 'btnReplay', 'btnReset',
  'DEV_COUNTER_KEY', 'DEV_SENT_KEY', 'logDev', 'initDev', 'page=dev'
];
module.exports = { DEV_PANEL_MARKERS };
