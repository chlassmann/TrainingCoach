// @ts-check
'use strict';

var TcDebug = (function () {
  function prettyBody(/** @type {any} */ body) {
    var raw = String(body == null ? '' : body);
    if (!raw) return '(Leerer Antworttext)';
    try { return JSON.stringify(JSON.parse(raw), null, 2); } catch { return raw; }
  }

  function formatEntry(/** @type {any} */ entry) {
    var e = entry || {};
    var status = Number(e.status) || 0;
    var lines = [
      'Aufgabe: ' + String(e.task || 'unbekannt'),
      'Modell: ' + String(e.model || e.alias || 'unbekannt'),
      'Anbieter: ' + String(e.provider || 'litellm'),
      'HTTP-Status: ' + (status || 'kein HTTP-Status'),
      'Dauer: ' + String(Number(e.latencyMs) || 0) + ' ms',
      'Versuch: ' + String(Number(e.attempt) || 1) + (e.fallback ? ' (Fallback)' : '')
    ];
    if (e.jobId) lines.push('Job-ID: ' + String(e.jobId));
    if (e.opId) lines.push('Op-ID: ' + String(e.opId));
    if (e.error) lines.push('Fehlertyp: ' + String(e.error));
    if (e.errorMessage) lines.push('Fehlermeldung: ' + String(e.errorMessage));
    if (e.bodyTruncated) lines.push('Hinweis: Der Antworttext wurde für das Protokoll gekürzt (' + String(Number(e.bodyChars) || 0) + ' Zeichen ursprünglich).');
    lines.push('', prettyBody(e.body));
    return lines.join('\n');
  }

  function init(/** @type {any} */ ctx) {
    var doc = ctx.doc || /** @type {any} */ (globalThis).document;
    var enabled = false, busy = false, initialized = false, generation = 0, settingsLoaded = false, settingsSeq = 0;
    /** @type {Record<string,boolean>} */
    var seen = {};
    /** @type {any[]} */
    var queue = [];
    /** @type {any} */
    var overlay = null;

    function h(/** @type {string} */ tag, /** @type {Record<string,any>|null} */ attrs, /** @type {Array<any>|string=} */ kids) {
      var el = doc.createElement(tag);
      var a = attrs || {};
      Object.keys(a).forEach(function (k) {
        var v = a[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'style') el.setAttribute('style', v);
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      });
      (typeof kids === 'string' ? [kids] : (kids || [])).forEach(function (/** @type {any} */ c) {
        if (c == null || c === false) return;
        el.appendChild(typeof c === 'string' || typeof c === 'number' ? doc.createTextNode(String(c)) : c);
      });
      return el;
    }

    function hide() {
      if (overlay && doc.body) doc.body.removeChild(overlay);
      overlay = null;
    }

    function showNext() {
      if (overlay || !enabled || !queue.length || !doc.body) return;
      var entries = queue.splice(0, queue.length);
      var closeBtn = h('button', { type: 'button', onclick: close }, 'Schließen');
      var content = entries.map(function (/** @type {any} */ entry, /** @type {number} */ i) {
        return h('section', { style: 'border:1px solid var(--ln);border-radius:var(--tc-radius);padding:var(--tc-card-pad);margin:var(--tc-gap) 0;background:var(--field-bg);' }, [
          entries.length > 1 ? h('h3', { style: 'font-size:var(--tc-font-md);' }, 'Antwort ' + (i + 1) + ' von ' + entries.length) : null,
          h('pre', { style: 'max-height:none;white-space:pre-wrap;overflow-wrap:anywhere;' }, formatEntry(entry))
        ]);
      });
      overlay = h('div', { id: 'tc-llm-debug', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'LLM API-Antwort', style: 'position:fixed;inset:0;z-index:300;background:rgba(16,20,24,.72);display:flex;align-items:center;justify-content:center;padding:var(--tc-page-pad);' }, [
        h('div', { style: 'width:100%;max-width:760px;max-height:90vh;overflow-y:auto;background:var(--card);color:var(--ink);border:2px solid var(--ink);border-radius:var(--tc-radius-lg);padding:var(--tc-card-pad);' }, [
          h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:var(--tc-gap);position:sticky;top:0;background:var(--card);padding-bottom:var(--tc-gap);' }, [
            h('h2', { style: 'margin:0;font-size:var(--tc-font-lg);' }, 'LLM API-Antwort' + (entries.length > 1 ? 'en (' + entries.length + ')' : '')),
            closeBtn
          ]),
          h('p', { style: 'color:var(--mu);font-size:var(--tc-font-sm);' }, 'Tatsächliche Antwort des Anbieters. Debug-Protokollierung ist in den Einstellungen aktiv.'),
          h('div', null, content)
        ])
      ]);
      doc.body.appendChild(overlay);
    }

    function close() {
      hide();
      showNext();
    }

    function setEnabled(/** @type {boolean} */ value) {
      var next = !!value;
      if (next === enabled) {
        if (next && !initialized) poll(true);
        return;
      }
      enabled = next;
      generation++;
      if (!enabled) {
        initialized = false;
        seen = {};
        queue = [];
        hide();
      } else poll(true);
    }

    function poll(/** @type {boolean=} */ baseline) {
      if (!enabled || busy || typeof ctx.call !== 'function') return Promise.resolve();
      var gen = generation;
      busy = true;
      return Promise.resolve(ctx.call('api_llmDebug')).then(function (/** @type {any} */ env) {
        if (gen !== generation) return;
        if (!env || !env.ok || !env.data) return;
        if (env.data.enabled === false) { setEnabled(false); return; }
        var entries = Array.isArray(env.data.entries) ? env.data.entries : [];
        var previous = seen, nextSeen = /** @type {Record<string,boolean>} */ ({});
        /** @type {any[]} */
        var fresh = [];
        entries.forEach(function (/** @type {any} */ entry) {
          var id = String(entry && entry.id || '');
          if (!id) return;
          nextSeen[id] = true;
          if (initialized && !baseline && !previous[id]) fresh.push(entry);
        });
        seen = nextSeen;
        initialized = true;
        if (fresh.length) { queue = queue.concat(fresh); showNext(); }
      }).catch(function () {}).then(function () { busy = false; });
    }

    function refresh() {
      if (typeof ctx.call !== 'function') return Promise.resolve();
      var seq = ++settingsSeq;
      return Promise.resolve(ctx.call('api_getSettings')).then(function (/** @type {any} */ env) {
        if (seq !== settingsSeq || !env || !env.ok || !env.data) return;
        settingsLoaded = true;
        var cfg = env.data.config || {};
        var cur = cfg.llm_debug;
        var value = cur && cur.value;
        setEnabled(value === true || String(value == null ? '' : value).trim().toUpperCase() === 'TRUE');
      }).catch(function () {});
    }

    function afterCall(/** @type {string} */ fn) {
      if (enabled && fn !== 'api_llmDebug' && fn !== 'api_getSettings') poll(false);
    }

    refresh();
    /** @type {any} */
    var timer = null;
    if (typeof setInterval === 'function') {
      // No server calls while the page is hidden (each call keeps the server's Firestore cache busy); a failed settings read is
      // retried with backoff (ticks 1, 2, 4, 8, then every 12 = 60 s) instead of every 5 s forever.
      var tick = 0, retryAt = 1, retryStep = 1;
      timer = setInterval(function () {
        if (doc && doc.hidden) return;
        tick++;
        if (enabled) { poll(false); return; }
        if (settingsLoaded || tick < retryAt) return;
        retryStep = Math.min(retryStep * 2, 12);
        retryAt = tick + retryStep;
        refresh();
      }, 5000);
      if (timer && typeof /** @type {any} */ (timer).unref === 'function') /** @type {any} */ (timer).unref();
    }

    return { refresh: refresh, poll: poll, afterCall: afterCall, setEnabled: setEnabled,
      getState: function () { return { enabled: enabled, initialized: initialized, busy: busy, queued: queue.length, open: !!overlay, settingsLoaded: settingsLoaded }; },
      destroy: function () { if (timer && typeof clearInterval === 'function') clearInterval(timer); generation++; settingsSeq++; enabled = false; queue = []; hide(); } };
  }

  return { init: init, prettyBody: prettyBody, formatEntry: formatEntry };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TcDebug;
