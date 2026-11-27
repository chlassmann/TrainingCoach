// @ts-check
'use strict';
/**
 * E-8 Darstellung (D136) contrast guard (spec E-8 test plan item 5): the dark palette in client/Index.html must reach WCAG contrast
 * >= 4.5:1 for every text/background pair a user can read (ADS-like threshold). The script parses the CSS custom properties of
 * :root (light) and html[data-theme="dark"] (plus the prefers-color-scheme "system" copy) and computes the ratios — no eyeballing.
 * Usage: node tests/contrast_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'client', 'Index.html'), 'utf8');

/** @param {string} css @param {RegExp} re @returns {Record<string,string>} */
function varsOf(css, re) {
  const m = css.match(re);
  assert.ok(m, 'CSS block not found: ' + re);
  /** @type {Record<string,string>} */ const out = {};
  for (const mm of m[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out[mm[1].toLowerCase()] = mm[2].trim();
  return out;
}

const light = varsOf(html, /:root\s*\{([^}]*)\}/);
const dark = varsOf(html, /html\[data-theme="dark"\]\s*\{([^}]*)\}/);
const media = html.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*html\[data-theme="system"\]\s*\{([^}]*)\}\s*\}/);
assert.ok(media, 'system theme must follow the OS dark mode via a prefers-color-scheme media block');
const systemDark = varsOf(html, /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*html\[data-theme="system"\]\s*\{([^}]*)\}\s*\}/);

/** @param {string} hex @returns {number[]} */
function rgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, 'not a 6-digit hex color: ' + hex);
  const n = parseInt(/** @type {RegExpMatchArray} */ (m)[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** WCAG relative luminance. @param {string} hex @returns {number} */
function lum(hex) {
  const c = rgb(hex).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
/** @param {string} a @param {string} b @returns {number} */
function contrast(a, b) {
  const l1 = lum(a), l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// the pairs a user actually reads: body/muted text on card and page bg, primary button (plate bg, plate-ink text),
// selected/pressed controls (ink bg, bg text), banner (ink on banner-bg), status chip (amber on amber-bg)
const PAIRS = [
  ['--ink', '--card'], ['--mu', '--card'], ['--ink', '--bg'], ['--mu', '--bg'],
  ['--plate-ink', '--plate'], ['--bg', '--ink'], ['--ink', '--banner-bg'], ['--amber', '--amber-bg'], ['--red', '--banner-bg'],
  ['--ok', '--card'], ['--warn', '--card'], ['--bad', '--card'], ['--info', '--card'], ['--info', '--info-bg'], ['--warn', '--amber-bg'], ['--ok', '--card2'], ['--ink', '--card2']
];

// CSS cascading: a theme block only overrides some vars, the rest come from :root — model that with a fallback to the light palette
/** @type {Array<[string, Record<string,string>]>} */ const palettes = [['light', light], ['dark', Object.assign({}, light, dark)], ['system-dark', Object.assign({}, light, systemDark)]];
for (const [paletteName, palette] of palettes) {
  for (const [fg, bg] of PAIRS) {
    assert.ok(palette[fg] && palette[bg], paletteName + ': missing var ' + fg + ' or ' + bg);
    const r = contrast(palette[fg], palette[bg]);
    assert.ok(r >= 4.5, paletteName + ': contrast ' + fg + ' on ' + bg + ' = ' + r.toFixed(2) + ':1 < 4.5:1 (' + palette[fg] + ' on ' + palette[bg] + ')');
  }
}

// the system-dark copy must declare the same palette vars as the explicit dark theme (no drift)
for (const k of Object.keys(dark)) assert.ok(k in systemDark, 'system-dark block misses ' + k);

// the new display rules must not use !important (E-8 guardrail: no blanket overrides)
for (const line of html.split('\n')) {
  if (/data-theme|data-size|data-buttons/.test(line)) assert.ok(!/!important/.test(line), 'no !important in display rules: ' + line.trim());
}

console.log('contrast_test: ok (light ' + contrast(light['--ink'], light['--card']).toFixed(1) + ':1, dark ' + contrast(dark['--ink'], dark['--card']).toFixed(1) + ':1 on ink/card, all pairs >= 4.5:1)');
