// @ts-check
/**
 * TcChart (P12/P13, D89): one dependency-free SVG line chart for the whole app (Körper "Verlauf", e1RM trend, history).
 * `model(opts)` is pure (Node-tested): it drops empty values, anchors the period at the LATEST data point (not at today, so a
 * pause in logging does not empty the chart), scales actual and optional target series and returns coordinates; `render(doc, opts)` draws
 * that model with createElementNS (no innerHTML, all text via textContent). Empty state: `model.empty` is true and `render` returns null
 * (the caller shows its own note). Contract: define the global TcChart.
 */
var TcChart = (function () {
  'use strict';
  var DAY_MS = 86400000;
  var NS = 'http://www.w3.org/2000/svg';

  /** @typedef {{x:string, y:number|null}} Pt */
  /** @typedef {{points:Pt[], target?:Pt[]|number, periodDays?:number|null, width?:number, height?:number, unit?:string, label?:string, decimals?:number}} Opts */

  /** @param {any} v @returns {number|null} */
  function num(v) { if (v === null || v === undefined || v === '') return null; var n = Number(v); return Number.isFinite(n) ? n : null; }
  /** @param {any} iso @returns {number} UTC ms of a YYYY-MM-DD date, NaN when invalid */
  function dayMs(iso) { return /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? Date.parse(iso + 'T00:00:00Z') : NaN; }
  /** @param {number} n @param {number} d @returns {string} German decimal comma */
  function fmt(n, d) { return n.toFixed(d).replace('.', ','); }
  /** @param {string} iso @returns {string} TT.MM. */
  function shortDate(iso) { var m = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso); return m ? m[2] + '.' + m[1] + '.' : iso; }

  /**
   * Pure chart model.
   * @param {Opts} o
   * @returns {{empty:boolean, width:number, height:number, dots:{cx:number,cy:number,x:string,y:number}[], path:string, targetPath:string, yTicks:{y:number,label:string}[], xLabels:{cx:number,label:string}[], latest:Pt|null, from:string, to:string}}
   */
  function model(o) {
    var W = o.width || 320, H = o.height || 160, padL = 40, padR = 10, padT = 10, padB = 24, dec = o.decimals == null ? 1 : o.decimals;
    /** @type {{t:number,x:string,y:number}[]} */
    var all = [];
    (o.points || []).forEach(function (p) { var y = num(p && p.y), t = dayMs(p && p.x); if (y !== null && !isNaN(t)) all.push({ t: t, x: p.x, y: y }); });
    all.sort(function (a, b) { return a.t - b.t; });
    if (!all.length) return { empty: true, width: W, height: H, dots: [], path: '', targetPath: '', yTicks: [], xLabels: [], latest: null, from: '', to: '' };
    var last = all[all.length - 1];
    var from = o.periodDays ? last.t - o.periodDays * DAY_MS : all[0].t; // period is anchored at the latest data point
    var pts = all.filter(function (p) { return p.t >= from; });
    var tgtSeries = Array.isArray(o.target) ? o.target.map(function (p) { return { t: dayMs(p.x), y: num(p.y) }; }).filter(function (p) { return !isNaN(p.t) && p.y !== null && p.t >= pts[0].t && p.t <= last.t; }) : [];
    var tgtConst = typeof o.target === 'number' && Number.isFinite(o.target) ? o.target : null;
    var ys = pts.map(function (p) { return p.y; }).concat(tgtSeries.map(function (p) { return /** @type {number} */ (p.y); }), tgtConst !== null ? [tgtConst] : []);
    var lo = Math.min.apply(null, ys), hi = Math.max.apply(null, ys);
    if (hi === lo) { lo -= 1; hi += 1; } else { var pad = (hi - lo) * 0.1; lo -= pad; hi += pad; }
    var t0 = pts[0].t, span = last.t - t0;
    /** @param {number} t */ var sx = function (t) { return padL + (span === 0 ? (W - padL - padR) / 2 : ((t - t0) / span) * (W - padL - padR)); };
    /** @param {number} y */ var sy = function (y) { return padT + (1 - (y - lo) / (hi - lo)) * (H - padT - padB); };
    var r1 = function (/** @type {number} */ n) { return Math.round(n * 10) / 10; };
    var dots = pts.map(function (p) { return { cx: r1(sx(p.t)), cy: r1(sy(p.y)), x: p.x, y: p.y }; });
    var path = dots.map(function (d, i) { return (i ? 'L' : 'M') + d.cx + ' ' + d.cy; }).join(' ');
    var targetPath = '';
    if (tgtConst !== null) targetPath = 'M' + r1(padL) + ' ' + r1(sy(tgtConst)) + ' L' + r1(W - padR) + ' ' + r1(sy(tgtConst));
    else if (tgtSeries.length) targetPath = tgtSeries.map(function (p, i) { return (i ? 'L' : 'M') + r1(sx(p.t)) + ' ' + r1(sy(/** @type {number} */ (p.y))); }).join(' ');
    var yTicks = [0, 1, 2].map(function (i) { var v = lo + ((hi - lo) * i) / 2; return { y: r1(sy(v)), label: fmt(v, dec) }; });
    var xs = dots.length > 1 ? [dots[0], dots[dots.length - 1]] : [dots[0]];
    var xLabels = xs.map(function (d) { return { cx: d.cx, label: shortDate(d.x) }; });
    return { empty: false, width: W, height: H, dots: dots, path: path, targetPath: targetPath, yTicks: yTicks, xLabels: xLabels, latest: { x: last.x, y: last.y }, from: pts[0].x, to: last.x };
  }

  /** @param {any} doc @param {string} tag @param {Record<string,string|number>} attrs @returns {any} */
  function el(doc, tag, attrs) {
    var e = doc.createElementNS(NS, tag);
    Object.keys(attrs).forEach(function (k) { e.setAttribute(k, String(attrs[k])); });
    return e;
  }

  /**
   * Draws the chart; null for the empty state or when the DOM has no createElementNS. Colours come from CSS variables with neutral fallbacks.
   * @param {any} doc @param {Opts} o @returns {any|null}
   */
  function render(doc, o) {
    var m = model(o);
    if (m.empty || !doc || typeof doc.createElementNS !== 'function') return null;
    var dec = o.decimals == null ? 1 : o.decimals;
    var svg = el(doc, 'svg', { viewBox: '0 0 ' + m.width + ' ' + m.height, width: '100%', role: 'img', 'aria-label': (o.label || 'Verlauf') + ', letzter Wert ' + fmt(/** @type {number} */ (/** @type {Pt} */ (m.latest).y), dec) + (o.unit ? ' ' + o.unit : '') });
    m.yTicks.forEach(function (t) {
      svg.appendChild(el(doc, 'line', { x1: 40, x2: m.width - 10, y1: t.y, y2: t.y, stroke: 'var(--tc-grid)', 'stroke-width': 1 }));
      var tx = el(doc, 'text', { x: 36, y: t.y + 4, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--tc-muted)' }); tx.textContent = t.label; svg.appendChild(tx);
    });
    m.xLabels.forEach(function (l, i) {
      var tx = el(doc, 'text', { x: l.cx, y: m.height - 6, 'text-anchor': i === 0 ? 'start' : 'end', 'font-size': 11, fill: 'var(--tc-muted)' }); tx.textContent = l.label; svg.appendChild(tx);
    });
    if (m.targetPath) svg.appendChild(el(doc, 'path', { d: m.targetPath, fill: 'none', stroke: 'var(--tc-target)', 'stroke-width': 1.5, 'stroke-dasharray': '5 4' }));
    if (m.dots.length > 1) svg.appendChild(el(doc, 'path', { d: m.path, fill: 'none', stroke: 'var(--tc-accent)', 'stroke-width': 2 }));
    m.dots.forEach(function (d) { svg.appendChild(el(doc, 'circle', { cx: d.cx, cy: d.cy, r: 3, fill: 'var(--tc-accent)' })); });
    return svg;
  }

  return { model: model, render: render, fmt: fmt };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcChart;