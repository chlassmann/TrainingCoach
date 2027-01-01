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
assert.ok(/#flow-nav\s*\{[^}]*display:\s*none/.test(html) && /body\.menu-open #flow-nav\s*\{\s*display:\s*grid;\s*\}/.test(html), 'burger menu stays closed by default and opens via body.menu-open');
assert.ok(!/body\.running #flow-nav/.test(html), 'burger menu must stay reachable while running');
assert.ok(screens.includes('Für die Visualisierung sind noch keine auswertbaren Satzdaten verfügbar.'), 'trend empty-state note missing in screens.js');
// P-scroll: the Wochenplan popup and every bottom sheet must scroll on overflow (overlay fallback + capped inner sheet)
assert.ok(/position:fixed;inset:0;[^']*overflow-y:auto/.test(screens), 'Wochenplan overlay must scroll on overflow (overflow-y:auto on the fixed overlay)');
assert.ok(/max-height:92%;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain/.test(screens), 'Wochenplan sheet must cap + scroll (max-height + overflow-y:auto + touch/overscroll)');
assert.ok(/position:sticky;top:-14px/.test(screens), 'Wochenplan header (Schließen) must stay sticky while scrolling');
const runnerSrc = fs.readFileSync(path.join(__dirname, '..', 'client', 'runner.js'), 'utf8');
assert.ok(/\.tcr \.sheet\{overflow-y:auto\}/.test(runnerSrc) && /max-height:92%;overflow-y:auto;-webkit-overflow-scrolling:touch/.test(runnerSrc), 'runner sheets must scroll on overflow');



// E-8 part 1 (D146): display settings via CSS custom properties on <html data-*> - theme, font size, button size
assert.ok(fs.existsSync(path.join(__dirname, '..', 'client', 'settings.js')), 'client/settings.js (TcSettings) missing');
assert.ok(html.includes("include_('js/settings')"), 'Index.html must include js/settings before screens');
assert.ok(html.includes("include_('js/exmap')"), 'Index.html must include the D171 mapping sheet (js/exmap) before runner/screens use it');
assert.ok(/html\[data-theme="dark"\]/.test(html), 'dark palette block missing');
assert.ok(/html\[data-size="s"\]/.test(html) && /html\[data-size="xl"\]/.test(html), 'font-size scale (data-size s..xl) missing');
assert.ok(/html\[data-buttons="big"\]/.test(html), 'button-size rule (data-buttons) missing');
for (const line of html.split(/\r?\n/)) {
  if (/data-theme|data-size|data-buttons/.test(line)) assert.ok(!/!important/.test(line), 'no !important in the display rules (E-8 guardrail): ' + line.trim());
}
assert.ok(/body\.running #status \{ display: none; \}/.test(html), 'status header stays hidden while running (D17)');

// the theme must be the single source of truth: client modules must not hardcode the light palette inline
// (that is what made text unreadable in dark mode and blocked the font/button switches), runner must not inject its own :root
for (const f of ['screens.js', 'runner.js', 'picker.js', 'flow.js', 'safety.js', 'shot.js', 'exmap.js']) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'client', f), 'utf8');
  for (const line of src.split(/\r?\n/)) {
    assert.ok(!/background:#fff\b|background:#FFFFFF\b|color:#101418|color:#47515A|:root\{/.test(line), f + ': hardcoded palette/own :root would override the theme vars: ' + line.trim());
  }
}
for (const f of ['screens.js', 'runner.js', 'picker.js', 'exmap.js']) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'client', f), 'utf8');
  assert.ok(!/min-height:48px;min-width:48px;font-size:17px/.test(src), f + ': buttons must read --tc-btn-min/--tc-font, not fixed px');
}

console.log('ui_scaling_guard_test: ok');
