/**
 * Issue #141 (2): resume after the mobile page was in the background. Locking the screen or switching apps suspends the
 * page; google.script.run then fails ("Keine Verbindung") although the server finished or keeps running the work.
 * A retry-safe call that failed while the page was hidden (or was hidden at any time during the call) is sent once more
 * as soon as the page is visible again (only if it looks like a lost connection, not a server error); everything else fails as before. Global TcResume; module.exports for Node tests.
 */
var TcResume = (function () {
  'use strict';
  // Reads and calls the server deduplicates: api_planDay (review/revision cached per opId), api_enqueueJob (opId-idempotent,
  // D155), api_processJobs (claims under lock). Writes without an opId stay single-shot. Known cost: if the first request is
  // still running on the server, the retry runs in parallel (e.g. a second AG-03 call); results stay correct via the dedup.
  var SAFE = ['api_planDay', 'api_enqueueJob', 'api_processJobs', 'api_bodyState', 'api_weekVolume', 'api_weekPlan', 'api_weekHistory',
    'api_formCatalog', 'api_exerciseOptions', 'api_deviceContext', 'api_catalogSearch', 'api_healthFlags', 'api_modelMeta'];

  /** @param {string} fn @returns {boolean} */
  function retrySafe(fn) {
    var f = String(fn || '');
    return SAFE.indexOf(f) >= 0 || /^api_(get|list)[A-Z]/.test(f);
  }

  /**
   * Only a lost connection is worth a retry: the failure handler of Index.html turns "no server message" into
   * "Keine Verbindung"; browser transport errors (NetworkError, Failed to fetch, Load failed) count too. A real server error (timeout, AG-03 failure) carries its message and must not run (and bill) twice.
   * @param {any} err @returns {boolean}
   */
  function lostConnection(err) {
    var m = err && err.message != null ? String(err.message) : '';
    return m === '' || m === 'Keine Verbindung' || /network|failed to fetch|load failed|offline|connection/i.test(m);
  }

  /**
   * @param {{doc?:any}} o
   * @returns {{wrap:(fn:string, invoke:() => Promise<any>) => Promise<any>}}
   */
  function create(o) {
    var doc = o && o.doc;
    var live = !!(doc && typeof doc.addEventListener === 'function');
    var hideEpoch = 0;
    /** @type {Array<() => void>} */ var waiting = [];
    var wake = function () { var w = waiting; waiting = []; w.forEach(function (f) { f(); }); };
    if (live) {
      doc.addEventListener('visibilitychange', function () { if (doc.hidden) hideEpoch++; else wake(); });
      // iOS bfcache/freeze can suspend the page without a visibilitychange: count those as backgrounding too
      doc.addEventListener('freeze', function () { hideEpoch++; });
      var w0 = /** @type {any} */ (globalThis).window || null;
      if (w0 && typeof w0.addEventListener === 'function') {
        w0.addEventListener('pagehide', function () { hideEpoch++; });
        w0.addEventListener('pageshow', function () { if (!doc.hidden) wake(); });
      }
    }
    /** @returns {Promise<void>} */
    function visible() { return !doc.hidden ? Promise.resolve() : new Promise(function (r) { waiting.push(r); }); }

    /** @param {string} fn @param {() => Promise<any>} invoke @returns {Promise<any>} */
    function wrap(fn, invoke) {
      if (!live || !retrySafe(fn)) return invoke();
      var epoch = hideEpoch;
      var wasHidden = !!doc.hidden;
      return invoke().catch(function (err) {
        if (!lostConnection(err)) throw err; // a server answer (timeout, AG-03 failure): never run twice
        if (!wasHidden && !doc.hidden && epoch === hideEpoch) throw err; // failed in the foreground: a real error
        return visible().then(function () { return invoke(); }); // one retry; a second failure is surfaced
      });
    }
    return { wrap: wrap };
  }

  return { create: create, retrySafe: retrySafe, lostConnection: lostConnection, SAFE: SAFE };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TcResume;
