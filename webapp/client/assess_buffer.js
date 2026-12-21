/**
 * WP4 AG-12 edit buffer: pure session state, injected clock, 30 s quiet window and ten flush attempts.
 * Global TcAssessBuffer in the webapp; module.exports for Node tests.
 */
var TcAssessBuffer = (function () {
  'use strict';
  var WINDOW_MS = 30000;
  var MAX_CALLS = 10;
  var MAX_DIFF = 300;

  /** @param {any} value @returns {string} */
  function clean(value) { return String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').trim(); }

  /** @param {any[]} values @returns {string} */
  function bundle(values) {
    var parts = (values || []).map(clean).filter(function (value) { return !!value; });
    if (!parts.length) return '';
    if (parts.length === 1) return parts[0].slice(0, MAX_DIFF);
    var joined = parts.join('; ');
    if (joined.length <= MAX_DIFF) return joined;
    var prefix = parts.length + ' Änderungen: ';
    var selected = [parts[parts.length - 1]];
    var length = prefix.length + selected[0].length;
    if (length > MAX_DIFF) return (prefix + selected[0]).slice(0, MAX_DIFF);
    for (var i = parts.length - 2; i >= 0; i--) {
      var extra = 2 + parts[i].length;
      if (length + extra > MAX_DIFF) continue;
      selected.unshift(parts[i]);
      length += extra;
    }
    return prefix + selected.join('; ');
  }

  /** @param {{now?:()=>number}} [options] @returns {any} */
  function create(options) {
    var opts = options || {};
    var now = typeof opts.now === 'function' ? opts.now : Date.now;
    var sessionId = '';
    /** @type {string[]} */
    var diffs = [];
    var calls = 0;
    var lastAt = 0;

    /** @param {any} next @returns {void} */
    function reset(next) {
      sessionId = String(next || '');
      diffs = [];
      calls = 0;
      lastAt = 0;
    }

    /** @param {any} nextSession @param {any} diff @param {number=} at @returns {any} */
    function add(nextSession, diff, at) {
      var sid = String(nextSession || '');
      var text = clean(diff);
      var time = typeof at === 'number' ? at : now();
      if (!sid || !text) return { accepted: false, reason: 'empty', dueAt: 0, calls: calls, pending: diffs.length };
      if (sid !== sessionId) reset(sid);
      if (calls >= MAX_CALLS) return { accepted: false, reason: 'budget', dueAt: 0, calls: calls, pending: diffs.length };
      diffs.push(text);
      lastAt = time;
      return { accepted: true, reason: '', dueAt: lastAt + WINDOW_MS, calls: calls, pending: diffs.length };
    }

    /** @param {any} nextSession @param {number=} at @returns {any} */
    function flush(nextSession, at) {
      var sid = String(nextSession || '');
      var time = typeof at === 'number' ? at : now();
      if (sid !== sessionId || !diffs.length || time - lastAt < WINDOW_MS) return null;
      if (calls >= MAX_CALLS) { diffs = []; lastAt = 0; return null; }
      calls++;
      var out = { sessionId: sid, diff: bundle(diffs), callNumber: calls };
      diffs = [];
      lastAt = 0;
      return out;
    }

    /** @returns {{sessionId:string,calls:number,pending:number,lastAt:number}} */
    function snapshot() { return { sessionId: sessionId, calls: calls, pending: diffs.length, lastAt: lastAt }; }

    return { add: add, flush: flush, reset: reset, snapshot: snapshot };
  }

  return { create: create, bundle: bundle, WINDOW_MS: WINDOW_MS, MAX_CALLS: MAX_CALLS, MAX_DIFF: MAX_DIFF };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TcAssessBuffer;
