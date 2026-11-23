// @ts-check
'use strict';
/**
 * Guard for the display bits cherry-picked from the Copilot side track (D126) and against its regressions:
 * the Einstellungen version/hash value uses the scoped .tc-version-value class (no destructive word-break:break-all),
 * the Trend view has an empty-state note, and the runner keeps owning the screen (bottom nav hidden while running).
 * No global !important display overrides may come back. Usage: node tests/ui_scaling_guard_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'client', 'Index.html'), 'utf8');
const screens = fs.readFileSync(path.join(__dirname, '..', 'client', 'screens.js'), 'utf8');

assert.ok(html.includes('.tc-version-value'), 'scoped .tc-version-value rule missing in Index.html');
const rule = html.split('\n').find((l) => l.includes('.tc-version-value'));
assert.ok(rule && !/!important/.test(rule), 'tc-version-value rule must not use !important: ' + rule);
assert.ok(screens.includes("class: 'tc-version-value'"), 'Einstellungen rows must use the scoped class');
assert.ok(!screens.includes('text-align:right;word-break:break-all'), 'destructive word-break:break-all back in an inline style');
assert.ok(/body\.running #flow-nav \{ display: none; \}/.test(html), 'runner must own the screen: bottom nav stays hidden while running');
assert.ok(screens.includes('Für die Visualisierung sind noch keine auswertbaren Satzdaten verfügbar.'), 'trend empty-state note missing in screens.js');

console.log('ui_scaling_guard_test: ok');
