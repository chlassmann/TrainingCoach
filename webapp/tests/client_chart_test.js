// @ts-check
'use strict';
/** P12/P13 TcChart: pure model (empty state, period anchored at the latest point, target series/constant, scaling, German labels) and the SVG render. Usage: node tests/client_chart.js */
const assert = require('assert');
const C = require('../client/chart.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); } }

const pts = [{ x: '2026-09-04', y: 84 }, { x: '2026-10-02', y: 83 }, { x: '2026-10-30', y: 82 }, { x: '2026-11-06', y: 81.5 }];

test('empty state: no points, only nulls/junk -> empty model, render returns null', () => {
  for (const points of [[], [{ x: '2026-11-06', y: null }], [{ x: 'bad', y: 3 }], [{ x: '2026-11-06', y: NaN }]]) {
    const m = C.model({ points: /** @type {any} */ (points) });
    assert.strictEqual(m.empty, true); assert.strictEqual(m.path, ''); assert.strictEqual(m.latest, null);
    assert.strictEqual(C.render({ createElementNS() { throw new Error('must not draw'); } }, { points: /** @type {any} */ (points) }), null);
  }
});
test('period is anchored at the latest data point, not at today', () => {
  const m = C.model({ points: pts, periodDays: 35 });
  assert.deepStrictEqual(m.dots.map((d) => d.x), ['2026-10-02', '2026-10-30', '2026-11-06']);
  assert.strictEqual(m.from, '2026-10-02'); assert.strictEqual(m.to, '2026-11-06');
  assert.strictEqual(C.model({ points: pts }).dots.length, 4); // no period = all
  assert.strictEqual(C.model({ points: pts, periodDays: 7 }).dots.length, 2);
});
test('values scale inside the plot area, later = right, higher = up; unsorted input is sorted', () => {
  const m = C.model({ points: [pts[3], pts[0], pts[2], pts[1]], width: 320, height: 160 });
  const xs = m.dots.map((d) => d.cx), ys = m.dots.map((d) => d.cy);
  assert.deepStrictEqual(xs, [...xs].sort((a, b) => a - b));
  assert.ok(ys[0] < ys[3], 'highest value (84) is drawn above the lowest (81.5)');
  for (const d of m.dots) assert.ok(d.cx >= 40 && d.cx <= 310 && d.cy >= 10 && d.cy <= 136, JSON.stringify(d));
  assert.ok(m.path.startsWith('M') && m.path.includes('L'));
});
test('one point and flat series do not divide by zero', () => {
  const one = C.model({ points: [pts[0]] });
  assert.strictEqual(one.dots.length, 1); assert.ok(Number.isFinite(one.dots[0].cx) && Number.isFinite(one.dots[0].cy)); assert.strictEqual(one.xLabels.length, 1);
  const flat = C.model({ points: [{ x: '2026-10-30', y: 5 }, { x: '2026-11-06', y: 5 }] });
  assert.ok(flat.dots.every((d) => Number.isFinite(d.cy)));
});
test('target: constant line and dated series (series is cut to the shown period) join the y scale', () => {
  const a = C.model({ points: pts, target: 75 });
  assert.ok(a.targetPath.startsWith('M40') && a.targetPath.includes('L310'), a.targetPath);
  assert.ok(Math.max(...a.dots.map((d) => d.cy)) < Math.max(...a.yTicks.map((t) => t.y)) + 1);
  const b = C.model({ points: pts, periodDays: 28, target: [{ x: '2026-09-04', y: 80 }, { x: '2026-10-30', y: 80.5 }, { x: '2026-12-01', y: 99 }] });
  assert.strictEqual((b.targetPath.match(/L/g) || []).length, 0, 'only the one target point inside the period (+ not the future one)');
  assert.strictEqual(C.model({ points: pts }).targetPath, '');
});
test('labels use German decimal comma and TT.MM.', () => {
  const m = C.model({ points: pts, decimals: 1 });
  assert.ok(m.yTicks.every((t) => /^\d+,\d$/.test(t.label)), JSON.stringify(m.yTicks));
  assert.deepStrictEqual(m.xLabels.map((l) => l.label), ['04.09.', '06.11.']);
});
test('render draws svg with aria-label, circles, text via textContent only', () => {
  /** @param {string} tag */ const mk = (tag) => ({ tag, attrs: /** @type {Record<string,string>} */ ({}), kids: /** @type {any[]} */ ([]), textContent: '', setAttribute(/** @type {string} */ k, /** @type {string} */ v) { this.attrs[k] = v; }, appendChild(/** @type {any} */ c) { this.kids.push(c); return c; } });
  const svg = C.render({ createElementNS: (/** @type {string} */ _ns, /** @type {string} */ t) => mk(t) }, { points: pts, unit: 'kg', label: 'Körpergewicht', target: 80 });
  assert.ok(svg && svg.tag === 'svg'); assert.ok(svg.attrs['aria-label'].includes('Körpergewicht') && svg.attrs['aria-label'].includes('81,5 kg'), svg.attrs['aria-label']);
  const tags = svg.kids.map((/** @type {any} */ k) => k.tag);
  assert.strictEqual(tags.filter((/** @type {string} */ t) => t === 'circle').length, 4);
  assert.ok(tags.includes('path') && tags.includes('text'));
  assert.strictEqual(C.render(null, { points: pts }), null);
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('client_chart: all passed');
