// @ts-check
'use strict';
/**
 * Issue #124 (2) + (8): central busy tracker for submit-style buttons, and the Anweisung sheets staying reachable
 * (send button sticky, sheet above the tab bar and sized to the visual viewport). Usage: node tests/client_busy_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const TcFlow = require('../client/flow.js');
/** @param {string} f @returns {string} */
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e instanceof Error ? e.stack : e)); } }
/** @param {string} cls @param {Record<string,string>} [attrs] @returns {any} */
function btn(cls, attrs) {
  /** @type {Record<string,string>} */ const a = Object.assign({}, attrs);
  return { className: cls, getAttribute: (/** @type {string} */ k) => (k in a ? a[k] : null), hasAttribute: (/** @type {string} */ k) => k in a, setAttribute: (/** @type {string} */ k, /** @type {string} */ v) => { a[k] = v; }, removeAttribute: (/** @type {string} */ k) => { delete a[k]; } };
}
/** @returns {{timers:Array<{f:Function,ms:number}>, st:Function, fire:(ms:number)=>void}} manual clock */
function clock() {
  /** @type {Array<{f:Function,ms:number}>} */ const timers = [];
  return { timers, st: (/** @type {Function} */ f, /** @type {number} */ ms) => { timers.push({ f, ms }); }, fire(ms) { timers.filter((t) => t.ms === ms).forEach((t) => t.f()); } };
}

test('bug #124-8: pressing a submit-style button shows aria-busy immediately and keeps it while an async call is in flight', () => {
  const c = clock(); const t = TcFlow.createBusyTracker({ setTimeout: c.st });
  const b = btn('ok');
  assert.strictEqual(t.press(b), true);
  assert.strictEqual(b.getAttribute('aria-busy'), 'true');
  const p = new Promise(() => {});
  t.track(p);
  c.fire(350); // minimum display time over, call still pending -> stays busy
  assert.strictEqual(b.getAttribute('aria-busy'), 'true');
  return void p;
});
test('busy button is released after the call finished and the minimum time passed', async () => {
  const c = clock(); const t = TcFlow.createBusyTracker({ setTimeout: c.st });
  const b = btn('ok');
  t.press(b);
  let resolve = () => {}; const p = new Promise((r) => { resolve = () => r(null); });
  t.track(p); c.fire(350);
  resolve(); await p; await Promise.resolve();
  assert.strictEqual(b.getAttribute('aria-busy'), null);
  assert.strictEqual(t.held(), 0);
});
test('without any call the busy state is only a short press flash (released after the minimum time)', () => {
  const c = clock(); const t = TcFlow.createBusyTracker({ setTimeout: c.st });
  const b = btn('primary'); t.press(b);
  assert.strictEqual(b.getAttribute('aria-busy'), 'true');
  c.fire(350);
  assert.strictEqual(b.getAttribute('aria-busy'), null);
});
test('a rejected call still releases the button; safety timer force-releases a hung call', async () => {
  const c = clock(); const t = TcFlow.createBusyTracker({ setTimeout: c.st });
  const b = btn('ok'); t.press(b); c.fire(350);
  const p = Promise.reject(new Error('x')); p.catch(() => {}); t.track(p).catch(() => {});
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(b.getAttribute('aria-busy'), null);
  const b2 = btn('ok'); t.press(b2); t.track(new Promise(() => {})); c.fire(350);
  assert.strictEqual(b2.getAttribute('aria-busy'), 'true');
  c.fire(30000);
  assert.strictEqual(b2.getAttribute('aria-busy'), null);
});
test('review: the safety timer releases only its own button; calls started before the press do not hold it', async () => {
  const c = clock(); const t = TcFlow.createBusyTracker({ setTimeout: c.st });
  t.track(new Promise(() => {})); // app-wide call started before any press
  const a = btn('ok'); t.press(a); c.fire(350);
  assert.strictEqual(a.getAttribute('aria-busy'), null, 'older call does not hold the button');
  const b1 = btn('ok'); t.press(b1); t.track(new Promise(() => {}));
  const b2 = btn('ok'); t.press(b2); t.track(new Promise(() => {}));
  // fire only the first 30 s timer (b1's own): b2 must stay busy
  const maxTimers = c.timers.filter((x) => x.ms === 30000);
  maxTimers[maxTimers.length - 2].f();
  assert.strictEqual(b1.getAttribute('aria-busy'), null);
  assert.strictEqual(b2.getAttribute('aria-busy'), 'true');
});
test('tabs, chips/steppers, disabled and already-busy buttons are not touched', () => {
  const t = TcFlow.createBusyTracker({ setTimeout: clock().st });
  assert.strictEqual(t.press(btn('ok', { role: 'tab' })), false);
  assert.strictEqual(t.press(btn('')), false);
  assert.strictEqual(t.press(btn('ok', { disabled: '' })), false);
  assert.strictEqual(t.press(btn('ok', { 'data-nobusy': '' })), false);
  assert.strictEqual(t.press(btn('', { 'data-busy': '' })), true);
});
test('bug #124-2: Anweisung sheets sit above the tab bar, follow the visual viewport and keep the send row sticky', () => {
  const flow = read('client/flow.js'), runner = read('client/runner.js'), index = read('client/Index.html');
  assert.ok(/\.flownl-sheet\{position:fixed;top:var\(--tc-vvt,0px\);[^']*height:var\(--tc-vvh,100%\)/.test(flow), 'flow sheet follows visualViewport');
  assert.ok(/\.tcr \.sheet\{position:fixed;top:var\(--tc-vvt,0px\);[^}]*height:var\(--tc-vvh,100%\)[^}]*z-index:60\}/.test(runner), 'runner sheet above the tab bar (z 50) and sized to the visual viewport');
  assert.ok(runner.includes('.tcr .sheet .acts{position:sticky;bottom:0'), 'runner send row is sticky');
  assert.ok(/\.flownl-sheet \.acts\{[^}]*position:sticky;bottom:0/.test(flow), 'flow send row is sticky');
  assert.ok(index.includes("visualViewport") && index.includes("'--tc-vvh'"), 'Index.html writes --tc-vvh from visualViewport');
  assert.ok(/button\[aria-busy="true"\]/.test(index) && /button:active/.test(index), 'busy + :active CSS present');
  assert.ok(index.includes('busy.press(b)') && index.includes('busy.track'), 'click delegation and call tracking wired');
});
if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('client_busy: all passed');
