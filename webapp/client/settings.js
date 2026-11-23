// @ts-check
/**
 * TcSettings (E-8 part 1 display slice, D136; full E-8 card incl. Trigger lives on claude/e-wave1-83082f):
 * per-device DISPLAY settings (theme, font size, button size) live in localStorage only —
 * no server call, applied immediately via data-* attributes on <html> (CSS custom properties in Index.html, no !important).
 * Contract: global TcSettings; pure parts exported for Node tests.
 */
var TcSettings = (function () {
  'use strict';
  var LS_DISPLAY = 'tc.display.v1';
  var THEMES = ['system', 'light', 'dark'];
  var SIZES = ['s', 'm', 'l', 'xl'];
  var BUTTONS = ['normal', 'big'];
  var THEME_DE = { system: 'System', light: 'Hell', dark: 'Dunkel' };
  var SIZE_DE = { s: 'S', m: 'M', l: 'L', xl: 'XL' };
  var BUTTONS_DE = { normal: 'Normal', big: 'Groß' };

  /** @returns {{theme:string, size:string, buttons:string}} */
  function defaults() { return { theme: 'system', size: 'm', buttons: 'normal' }; }

  /** @param {any} d @returns {boolean} */
  function valid(d) { return !!d && THEMES.indexOf(d.theme) >= 0 && SIZES.indexOf(d.size) >= 0 && BUTTONS.indexOf(d.buttons) >= 0; }

  /** Read the stored display settings (corrupt cache -> defaults). @param {(k:string)=>string|null} lsGet @returns {{theme:string, size:string, buttons:string}} */
  function loadDisplay(lsGet) {
    var d = defaults();
    try {
      var s = lsGet(LS_DISPLAY);
      if (s) { var x = JSON.parse(s); if (valid(x)) d = { theme: x.theme, size: x.size, buttons: x.buttons }; }
    } catch { /* corrupt cache -> defaults */ }
    return d;
  }

  /**
   * Apply + persist display settings at once. Sets data-theme/data-size/data-buttons on <html>. Returns false on invalid input.
   * @param {{lsSet:(k:string,v:string)=>boolean}} ctx @param {{theme:string, size:string, buttons:string}} d @returns {boolean}
   */
  function applyDisplay(ctx, d) {
    if (!valid(d)) return false;
    try { ctx.lsSet(LS_DISPLAY, JSON.stringify(d)); } catch { /* storage denied: apply for this page only */ }
    var doc = /** @type {any} */ (globalThis).document;
    var root = doc && doc.documentElement;
    if (root && root.dataset) { root.dataset.theme = d.theme; root.dataset.size = d.size; root.dataset.buttons = d.buttons; }
    return true;
  }

  /** Apply the stored display at app start (before first paint, no flash). @param {(k:string)=>string|null} lsGet @returns {boolean} */
  function applyStored(lsGet) {
    var d = loadDisplay(lsGet);
    var doc = /** @type {any} */ (globalThis).document;
    var root = doc && doc.documentElement;
    if (root && root.dataset) { root.dataset.theme = d.theme; root.dataset.size = d.size; root.dataset.buttons = d.buttons; }
    return true;
  }

  return {
    LS_DISPLAY: LS_DISPLAY, THEMES: THEMES, SIZES: SIZES, BUTTONS: BUTTONS, THEME_DE: THEME_DE, SIZE_DE: SIZE_DE, BUTTONS_DE: BUTTONS_DE,
    defaults: defaults, valid: valid, loadDisplay: loadDisplay, applyDisplay: applyDisplay, applyStored: applyStored
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcSettings;
