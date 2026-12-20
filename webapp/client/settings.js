// @ts-check
/**
 * TcSettings (E-8 part 1, D136/D146): per-device DISPLAY settings (theme, font size, button size) live in localStorage only —
 * no server call, applied immediately via data-* attributes on <html> (CSS custom properties in Index.html, no !important).
 * The Trigger card (Config keys) is rendered by screens.js and saved through api_saveConfig; this module holds the display
 * state + the pure helpers both the card and the tests use. Contract: global TcSettings; pure parts exported for Node tests.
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

  // ---- Trigger card model (Config keys, edited via api_saveConfig; the pure validation mirrors server SettingsCore) ----
  var TRIGGER_UI = [
    { key: 'research_enabled', kind: 'bool', label: 'Recherche (monatlich)' },
    { key: 'research_day', kind: 'int', label: 'Recherche am Monatstag', min: 1, max: 31 },
    { key: 'plan_check_scopes', kind: 'scopes', label: 'Plan-Prüfung (Umfang)', scopes: [{ id: 'consistency', de: 'Konsistenz' }, { id: 'sense', de: 'Sinn' }, { id: 'rule_conformity', de: 'Regelkonformität' }] },
    { key: 'post_review_enabled', kind: 'bool', label: 'Nach-Einheit-Review' },
    { key: 'learning_mode', kind: 'enum', label: 'Kontinuierliches Lernen', values: [{ id: 'off', de: 'Aus' }, { id: 'shadow', de: 'Shadow (ohne Planwirkung)' }, { id: 'active', de: 'Aktiv (nach Freigabe)' }] },
    { key: 'post_review_notify', kind: 'enum', label: 'Review-Benachrichtigung', values: [{ id: 'banner', de: 'Nur App-Banner' }, { id: 'banner+mail', de: 'Banner + E-Mail' }] }, // E-7 D141
    { key: 'loadcheck_llm', kind: 'bool', label: 'Last-Check mit Erklärung (Warum?-Tap)' }, // D154
    { key: 'llm_debug', kind: 'bool', label: 'LLM-Debug: API-Antworten protokollieren + Pop-up' },
    { key: 'review_reminder', kind: 'bool', label: 'Wochenreview-Erinnerung' }
  ];

  /** Server bool cell ('TRUE'/'FALSE') -> client bool. @param {any} v @returns {boolean} */
  function boolOf(v) { return v === true || String(v == null ? '' : v).trim().toUpperCase() === 'TRUE'; }
  /** @param {any} v @returns {string} 'An'/'Aus' */
  function boolDe(v) { return boolOf(v) ? 'An' : 'Aus'; }
  /** @param {any} json @returns {string[]} parsed scope list (invalid -> []) */
  function scopesOf(json) {
    try { var a = JSON.parse(String(json == null ? '' : json)); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
  }

  return {
    LS_DISPLAY: LS_DISPLAY, THEMES: THEMES, SIZES: SIZES, BUTTONS: BUTTONS, THEME_DE: THEME_DE, SIZE_DE: SIZE_DE, BUTTONS_DE: BUTTONS_DE,
    TRIGGER_UI: TRIGGER_UI, defaults: defaults, valid: valid, loadDisplay: loadDisplay, applyDisplay: applyDisplay, applyStored: applyStored,
    boolOf: boolOf, boolDe: boolDe, scopesOf: scopesOf
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcSettings;
