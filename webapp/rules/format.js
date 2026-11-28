// @ts-check
'use strict';
/**
 * Shared display formatting (Befund D2): German decimal comma, at most 2 decimals — the ONE fmtNum for client and
 * server (runner.js weights, screens.js volumes/means). Pure: no clock, no I/O.
 */

/** @param {number} n @returns {string} e.g. 82.4 -> "82,4", 68 -> "68", 68.256 -> "68,26" */
function fmtNum(n) {
  return String(Math.round(n * 100) / 100).replace('.', ',');
}

if (typeof module !== 'undefined') module.exports = { fmtNum };
