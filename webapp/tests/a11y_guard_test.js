// @ts-check
'use strict';
/**
 * WP8 guard (review findings F4/L6/F5): the bottom tab bar carries real tablist semantics and
 * banners are announced; the developer panel (Testsätze + Replay + ?page=dev) is gone from the
 * production page. Source-based (client/ + server/), runs without a build.
 * Usage: node tests/a11y_guard_test.js (also part of `npm test` via tests/run_all.js)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

/** @param {string} f @returns {string} */
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const index = read('client/Index.html');
const flow = read('client/flow.js');
const api = read('server/Api.gs');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (err) { failed++; console.log('FAIL ' + name + '\n  ' + (err && (/** @type {Error} */ (err)).stack || err)); } }

test('F4: #flow-nav is a tablist; every button is a tab with aria-selected + aria-controls pointing at its tabpanel', () => {
  const nav = /<nav id="flow-nav"[^>]*>([\s\S]*?)<\/nav>/.exec(index);
  assert.ok(nav, 'flow-nav element exists');
  assert.ok(/<nav id="flow-nav"[^>]*role="tablist"/.test(index), 'nav carries role="tablist"');
  /** @type {string[]} */ const ids = [];
  let b; const re = /<button[^>]*data-tab="([^"]+)"[^>]*>/g;
  while ((b = re.exec(nav[1]))) {
    const tag = b[0];
    ids.push(b[1]);
    assert.ok(/role="tab"/.test(tag), b[1] + ': button carries role="tab"');
    assert.ok(/aria-selected="(true|false)"/.test(tag), b[1] + ': button carries aria-selected');
    const controls = /aria-controls="([^"]+)"/.exec(tag);
    assert.ok(controls, b[1] + ': button carries aria-controls');
    assert.strictEqual(controls[1], 'tab-' + b[1], b[1] + ': aria-controls points at its panel section');
    assert.ok(new RegExp('<section id="tab-' + b[1] + '"[^>]*role="tabpanel"').test(index), b[1] + ': panel section carries role="tabpanel"');
  }
  assert.ok(ids.length >= 2, 'at least two tabs found');
  assert.strictEqual((nav[1].match(/aria-selected="true"/g) || []).length, 1, 'exactly one tab is selected initially');
});

test('F4: active-tab styling and flow.js apply() use aria-selected, no aria-current left on the nav buttons', () => {
  assert.ok(/#flow-nav button\[aria-selected="true"\]/.test(index), 'CSS active rule keyed on aria-selected');
  assert.ok(!/#flow-nav button\[aria-current/.test(index), 'no aria-current CSS rule left on #flow-nav');
  assert.ok(flow.includes("b.setAttribute('aria-selected', on ? 'true' : 'false')"), 'apply() sets aria-selected on every nav button');
  assert.ok(!flow.includes("b.setAttribute('aria-current', 'page')"), 'apply() no longer sets aria-current on nav buttons');
});

test('F4: banners are announced (role="alert" at creation); toasts keep role="status"', () => {
  const bn = /function banner\([\s\S]*?\n {2}\}/.exec(index);
  assert.ok(bn, 'banner() found');
  assert.ok(/setAttribute\('role', 'alert'\)/.test(bn[0]), 'banner() sets role="alert" when creating the element');
  assert.ok(/el\.setAttribute\('role', 'status'\)/.test(index), 'toasts keep role="status" (not double-announced)');
});

test('L6/F5: dev panel, replay button and ?page=dev gate are removed from the production page', () => {
  ['devToggle', 'devPanel', 'devCounter', 'devSession', 'devLog', 'btnOne', 'btnTwenty', 'btnFlush', 'btnReplay', 'btnReset',
    'DEV_COUNTER_KEY', 'DEV_SENT_KEY', 'logDev', 'initDev', 'page=dev'].forEach((marker) =>
    assert.ok(!index.includes(marker), 'Index.html still contains ' + marker));
  assert.ok(!api.includes('t.page'), 'Api.gs doGet no longer passes `page` to the template');
  assert.ok(index.includes("<?!= include_('js/debug') ?>"), 'TcDebug module stays included (settings-gated overlay, lazy-loaded in WP10)');
});

if (failed) { console.log(failed + ' a11y guard check(s) failed'); process.exit(1); }
console.log('a11y_guard: all passed');
