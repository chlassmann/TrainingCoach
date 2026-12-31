// @ts-check
'use strict';
/**
 * Nav consistency guard — one source of truth for the bottom tab bar.
 * Incident (user report 30.11.2026): E-10 wired the Ausblick tab only into screens.js TABS, but the
 * visible bar is owned by TcFlow (its own TABS copy, static nav buttons and CSS columns in Index.html) —
 * the tab existed in code and was unreachable in the running app. This guard pins every copy to
 * TcFlow.TABS, so the next structural drift fails `npm test` instead of shipping:
 * flow.js TABS == screens.js TABS (ids, labels, order) == Index.html nav buttons == panel sections
 * (tab-<id>, same order, matching aria-labels), LAYOUT keys cover exactly the tabs, every non-heute
 * tab has its slot-<id>, and the #flow-nav grid column count equals the tab count.
 * Usage: node tests/nav_consistency_guard_test.js (also part of `npm test`)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

/** @param {string} f @returns {string} */
const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'client', f), 'utf8');

/** @param {string} src @param {string} file @returns {string[][]} [id, label] pairs of the `var TABS` literal */
function tabsOf(src, file) {
  const m = /var TABS = \[([\s\S]*?)\];/.exec(src);
  assert.ok(m, file + ': var TABS literal found');
  /** @type {string[][]} */ const entries = [];
  let e; const re = /\['([^']+)',\s*'([^']+)'\]/g;
  while ((e = re.exec(m[1]))) entries.push([e[1], e[2]]);
  assert.ok(entries.length, file + ': TABS has entries');
  return entries;
}

const flow = read('flow.js');
const screens = read('screens.js');
const index = read('Index.html');
const apiCore = read('../server/api_core.js');
const flowTabs = tabsOf(flow, 'flow.js');
const ids = flowTabs.map((t) => t[0]);

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (err) { failed++; console.log('FAIL ' + name + '\n  ' + (err && (/** @type {Error} */ (err)).stack || err)); } }

test('TABS: screens.js is identical to flow.js (ids, labels, order) — TcFlow owns the visible bar', () => {
  assert.deepStrictEqual(tabsOf(screens, 'screens.js'), flowTabs);
});

test('Index.html: nav buttons (data-tab + label) follow TcFlow.TABS exactly, in order', () => {
  const nav = /<div id="flow-nav"[\s\S]*?<\/div>/.exec(index);
  assert.ok(nav, 'flow-nav element exists');
  /** @type {string[][]} */ const buttons = [];
  let b; const re = /<button[^>]*data-tab="([^"]+)"[^>]*>([^<]*)<\/button>/g;
  while ((b = re.exec(nav[0]))) buttons.push([b[1], b[2]]);
  assert.deepStrictEqual(buttons, flowTabs, 'nav buttons == TABS (id, label, order)');
});

test('Index.html: panel sections tab-<id> exist in TABS order, each labelled by its tab via aria-labelledby; every non-heute tab has its slot', () => {
  /** @type {string[]} */ const panels = [];
  let p; const re = /<section id="tab-([a-z]+)"[^>]*aria-labelledby="tab-btn-([a-z]+)"/g;
  while ((p = re.exec(index))) { assert.strictEqual(p[1], p[2], 'tab-' + p[1] + ' labelled by tab-btn-' + p[2]); panels.push(p[1]); }
  assert.deepStrictEqual(panels, ids, 'panel sections in nav order, each aria-labelledby pointing at its own tab button');
  ids.forEach((id) => assert.ok(index.includes('id="tab-btn-' + id + '"'), 'tab-btn-' + id + ' exists (aria-labelledby target)'));
  ids.filter((id) => id !== 'heute').forEach((id) => assert.ok(index.includes('id="slot-' + id + '"'), 'slot-' + id + ' exists (apply() moves screens-root into it)'));
});

test('flow.js: LAYOUT keys cover exactly the tabs (no dead tab, no missing mount)', () => {
  const lm = /var LAYOUT = \{([\s\S]*?)\};/.exec(flow);
  assert.ok(lm, 'LAYOUT literal found');
  /** @type {string[]} */ const keys = [];
  let k; const re = /^\s{4}([a-z]+):/gm;
  while ((k = re.exec(lm[1]))) keys.push(k[1]);
  assert.deepStrictEqual(keys, ids);
});

test('Index.html: #flow-nav is the burger panel — one column, opened by #flow-menu-btn (aria-controls/aria-expanded)', () => {
  assert.ok(/#flow-nav\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(index), 'one menu entry per row');
  assert.ok(/body\.menu-open #flow-nav\s*\{[^}]*display:\s*grid/.test(index), 'menu-open shows the panel');
  assert.ok(/<button[^>]*id="flow-menu-btn"[^>]*aria-expanded="false"[^>]*aria-controls="flow-nav"/.test(index), 'burger button is a disclosure for #flow-nav');
});

test('server: DEEP_TABS (?tab= deep-link whitelist, ApiCore.deepLink) covers exactly the tabs — a missing tab silently drops its links', () => {
  const m = /var DEEP_TABS = \[([^\]]*)\]/.exec(apiCore);
  assert.ok(m, 'DEEP_TABS literal found in server/api_core.js');
  const deep = m[1].split(',').map((s) => s.trim().replace(/'/g, ''));
  assert.deepStrictEqual(deep, ids, 'DEEP_TABS == TABS ids');
});

if (failed) { console.log(failed + ' guard check(s) failed'); process.exit(1); }
console.log('nav_consistency_guard: all passed');
