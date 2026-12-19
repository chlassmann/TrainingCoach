'use strict';

/** @param {any} plan @returns {Record<string,any>} */
function planContent(plan) {
  var source = plan && typeof plan === 'object' && !Array.isArray(plan) ? plan : {};
  /** @type {Record<string,any>} */
  var out = {};
  Object.keys(source).sort().forEach(function (key) {
    if (key.indexOf('learning') === 0 || source[key] === undefined) return;
    out[key] = source[key];
  });
  return JSON.parse(JSON.stringify(out));
}

module.exports = { planContent: planContent };
