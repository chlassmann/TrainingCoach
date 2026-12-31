var TcHealthSync = (function () {
  'use strict';
  var FIELDS = [
    { key: 'weight', label: 'Gewicht', unit: 'kg', range: [30, 200] },
    { key: 'bodyFat', label: 'Körperfett', unit: '%', range: [2, 60] },
    { key: 'muscleMass', label: 'Muskelmasse', unit: 'kg', range: [5, 120] },
    { key: 'kcal', label: 'Energie', unit: 'kcal', range: [500, 8000] },
    { key: 'protein', label: 'Protein', unit: 'g', range: [10, 500] },
    { key: 'carbs', label: 'Kohlenhydrate', unit: 'g', range: [0, 1000] },
    { key: 'fat', label: 'Fett', unit: 'g', range: [0, 500] },
    { key: 'steps', label: 'Schritte', unit: '', range: [0, 100000] },
    { key: 'waist', label: 'Taille', unit: 'cm', range: [40, 200] },
    { key: 'chest', label: 'Brust', unit: 'cm', range: [60, 200] },
    { key: 'arm', label: 'Oberarm', unit: 'cm', range: [15, 80] },
    { key: 'thigh', label: 'Oberschenkel', unit: 'cm', range: [25, 120] },
    { key: 'sleep', label: 'Schlaf', unit: 'min', range: [0, 1440] },
    { key: 'sleepQuality', label: 'Schlafqualität', unit: '%', range: [0, 100] }
  ];

  /** @param {string} iso @returns {string} */
  function weekStartOf(iso) {
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/volumeWeek.js');
    return R.weekOf(iso);
  }

  /** @param {any} value @returns {number|null} */
  function parseNumber(value) {
    var text = String(value == null ? '' : value).trim().replace(',', '.');
    if (!text) return null;
    if (!/^-?\d+(\.\d+)?$/.test(text)) return NaN;
    return Number(text);
  }

  /** @param {any[]} flags @returns {number} */
  function countOf(flags) {
    /** @type {Record<string,boolean>} */
    var days = {};
    (Array.isArray(flags) ? flags : []).forEach(function (flag) { if (flag && flag.date) days[String(flag.date)] = true; });
    return Object.keys(days).length;
  }

  /** @param {any} flag @returns {Record<string,string>} */
  function draftOf(flag) {
    /** @type {Record<string,string>} */
    var draft = {};
    FIELDS.forEach(function (field) {
      var value = flag && flag.values ? flag.values[field.key] : null;
      draft[field.key] = typeof value === 'number' && isFinite(value) ? String(value).replace('.', ',') : '';
    });
    return draft;
  }

  /** @param {any} flag @param {Record<string,string>} draft @param {Record<string,boolean>} touched @param {string} mode @param {boolean} confirm @returns {{ok:true, payload:any}|{ok:false, msg:string}} */
  function buildPayload(flag, draft, touched, mode, confirm) {
    var bad = function (/** @type {string} */ msg) { return /** @type {{ok:false,msg:string}} */ ({ ok: false, msg: msg }); };
    if (!flag || !flag.id || !flag.date) return bad('Der Prüf-Eintrag wurde nicht gefunden.');
    /** @type {Record<string,number|null>} */
    var values = {};
    if (mode === 'accept') {
      Object.keys(flag.values || {}).forEach(function (key) { values[key] = flag.values[key]; });
    } else if (mode === 'correct') {
      for (var i = 0; i < FIELDS.length; i++) {
        var field = FIELDS[i];
        var original = flag.values && Object.prototype.hasOwnProperty.call(flag.values, field.key);
        if (!original && !touched[field.key]) continue;
        var parsed = parseNumber(draft[field.key]);
        if (typeof parsed === 'number' && Number.isNaN(parsed)) return bad(field.label + ' ist keine gültige Zahl.');
        if (parsed !== null && (parsed < field.range[0] || parsed > field.range[1])) return bad(field.label + ' muss zwischen ' + field.range[0] + ' und ' + field.range[1] + ' ' + field.unit + ' liegen.');
        values[field.key] = parsed;
      }
    } else return bad('Unbekannte Entscheidung.');
    if (!Object.keys(values).length || !Object.keys(values).some(function (key) { return values[key] !== null; })) return bad('Bitte mindestens einen Wert eintragen oder den Tag verwerfen.');
    /** @type {any} */
    var payload = { weekStart: weekStartOf(flag.date), days: {}, source: 'healthsync', healthFlagId: flag.id, healthFlagMode: mode };
    payload.days[flag.date] = values;
    if (confirm || mode === 'accept') payload.confirm = true;
    return { ok: true, payload: payload };
  }

  /** @param {string} today @param {number} count @returns {string[]} */
  function lastDays(today, count) {
    var out = [];
    var start = Date.parse(today + 'T00:00:00Z');
    for (var i = count - 1; i >= 0; i--) out.push(new Date(start - i * 86400000).toISOString().slice(0, 10));
    return out;
  }

  /** @param {any} sync @returns {string} */
  function syncText(sync) {
    if (!sync) return '';
    if (sync.status === 'queued' || sync.status === 'running') return 'Sync läuft …';
    if (sync.status === 'done' && sync.result) {
      var result = sync.result;
      return 'fertig: ' + (Number(result.days) || 0) + ' Tage, ' + (Number(result.held) || 0) + ' zu prüfen' + (Number(result.errors) ? ', ' + Number(result.errors) + ' Fehler' : '') + (Number(result.deferred) ? ', ' + Number(result.deferred) + ' zurückgestellt' : '');
    }
    if (sync.status === 'failed' || sync.status === 'cancelled') return 'Sync fehlgeschlagen. Bitte später erneut versuchen.';
    return '';
  }

  /** @param {any} d @returns {any} */
  function createController(d) {
    /** @type {any[]} */
    var flags = [];
    var editingId = '';
    /** @type {Record<string,string>} */
    var draft = {};
    /** @type {Record<string,boolean>} */
    var touched = {};
    /** @type {Record<string,{flagId:string,kind:string}>} */
    var tracked = {};
    var busyId = '';
    var message = '';
    var needConfirm = false;
    /** @type {any} */
    var sync = null;
    /** @type {any} result of the last driveSync import, shown until a newer server job exists */
    var localSync = null;
    var syncBusy = false;

    function changed() { if (typeof d.onChange === 'function') d.onChange(); }
    /** @param {string} id @returns {any} */
    function flagOf(id) { return flags.filter(function (flag) { return flag && flag.id === id; })[0] || null; }
    /** @param {any} data */
    function setData(data) {
      flags = Array.isArray(data) ? data.slice() : data && Array.isArray(data.flags) ? data.flags.slice() : [];
      if (data && !Array.isArray(data) && Object.prototype.hasOwnProperty.call(data, 'sync')) {
        // A Drive import (driveSync) writes no Jobs row: keep its result until the server reports a newer job.
        var server = data.sync;
        var keepLocal = !!(localSync && (!server || !server.finishedAt || String(server.finishedAt) < localSync.finishedAt));
        sync = keepLocal ? localSync : server;
        if (!keepLocal) localSync = null;
      }
      if (editingId && !flagOf(editingId) && !busyId) editingId = '';
      changed();
    }
    function reload() {
      return Promise.resolve(d.call('api_healthFlags')).then(function (env) {
        if (env && env.ok && env.data) setData(env.data);
        else message = env && env.err && env.err.msg ? String(env.err.msg) : 'Health-Sync-Status konnte nicht geladen werden.';
        changed();
        return env;
      }, function () {
        message = 'Keine Verbindung: Health-Sync-Status wird später aktualisiert.';
        changed();
        return null;
      });
    }
    /** @param {any} flag @param {string} kind @param {any} payload @param {string} type @returns {any} */
    function enqueue(flag, kind, payload, type) {
      if (busyId) { message = 'Bitte warte, bis die aktuelle Entscheidung gesendet wurde.'; changed(); return null; }
      var op = d.enqueue(type, payload);
      var opId = op && op.opId ? String(op.opId) : '';
      if (!opId) { message = 'Die Entscheidung konnte nicht in die Warteschlange gelegt werden.'; changed(); return null; }
      tracked[opId] = { flagId: flag.id, kind: kind };
      busyId = flag.id;
      needConfirm = false;
      message = 'Entscheidung in der Warteschlange, noch nicht vom Server bestätigt.';
      changed();
      if (typeof d.kick === 'function') {
        try {
          var kicked = d.kick(true);
          if (kicked && typeof kicked.then === 'function') kicked.then(function () { poll(); }, function () {});
        } catch { return op; }
      }
      return op;
    }
    /** @param {any} id @returns {any} */
    function accept(id) {
      var flag = flagOf(String(id));
      if (!flag) return null;
      var built = buildPayload(flag, draftOf(flag), {}, 'accept', true);
      if (!built.ok) { message = built.msg; changed(); return null; }
      return enqueue(flag, 'accept', built.payload, 'body_week');
    }
    /** @param {any} id @returns {boolean} */
    function correct(id) {
      var flag = flagOf(String(id));
      if (!flag || busyId) return false;
      editingId = flag.id;
      draft = draftOf(flag);
      touched = {};
      needConfirm = false;
      message = 'Korrigiere die Werte für ' + flag.date + ' und speichere die Korrektur.';
      changed();
      return true;
    }
    /** @param {string} key @param {any} value */
    function setField(key, value) {
      if (!editingId || !FIELDS.some(function (field) { return field.key === key; })) return;
      draft[key] = String(value == null ? '' : value);
      touched[key] = true;
      needConfirm = false;
      message = '';
      changed();
    }
    /** @param {boolean} confirm @returns {any} */
    function saveCorrect(confirm) {
      var flag = flagOf(editingId);
      if (!flag) return null;
      var built = buildPayload(flag, draft, touched, 'correct', confirm === true);
      if (!built.ok) { message = built.msg; changed(); return null; }
      return enqueue(flag, 'correct', built.payload, 'body_week');
    }
    /** @param {any} id @returns {any} */
    function discard(id) {
      var flag = flagOf(String(id));
      if (!flag) return null;
      return enqueue(flag, 'discard', { flagId: flag.id }, 'health_flag_discard');
    }
    function cancelCorrect() {
      editingId = '';
      draft = {};
      touched = {};
      needConfirm = false;
      message = '';
      changed();
    }
    /** @returns {boolean} true when at least one op was acknowledged */
    function poll() {
      var rejected = typeof d.rejected === 'function' ? d.rejected() : [];
      var ids = Object.keys(tracked);
      for (var i = 0; i < ids.length; i++) {
        var opId = ids[i];
        var entry = rejected.filter(function (/** @type {any} */ item) { return item && item.op && String(item.op.opId) === opId; })[0];
        if (!entry) continue;
        var current = tracked[opId];
        delete tracked[opId];
        busyId = '';
        message = entry.err && entry.err.msg ? String(entry.err.msg) : 'Der Server hat die Entscheidung abgelehnt.';
        needConfirm = current.kind === 'correct' && !!(entry.err && entry.err.confirmable);
        changed();
      }
      if (typeof d.pendingIds !== 'function') return false;
      var pending = d.pendingIds().map(function (/** @type {any} */ id) { return String(id); });
      var acked = false;
      Object.keys(tracked).forEach(function (opId) {
        if (pending.indexOf(opId) >= 0) return;
        var current = tracked[opId];
        delete tracked[opId];
        busyId = '';
        needConfirm = false;
        acked = true;
        if (current.kind === 'discard') message = 'Tag endgültig verworfen.';
        else message = 'Tageswerte gespeichert und Prüf-Eintrag erledigt.';
        if (editingId === current.flagId) { editingId = ''; draft = {}; touched = {}; }
      });
      if (acked) changed();
      return acked;
    }
    /**
     * Node/Firestore host: a server job has no Google Drive (the user's Drive token lives in the browser), so the import runs
     * through the host's Drive route right away (d.driveSync, provided by workspace_client.mjs). Apps Script keeps the job path.
     * @param {string[]} days @returns {Promise<any>}
     */
    function startDriveSync(days) {
      syncBusy = true;
      message = '';
      sync = { status: 'running' };
      changed();
      return Promise.resolve(d.driveSync(days)).then(function (/** @type {any} */ res) {
        syncBusy = false;
        if (!res || !res.ok) {
          sync = localSync;
          message = res && res.error ? String(res.error) : 'Sync fehlgeschlagen. Bitte später erneut versuchen.';
          changed();
          return res;
        }
        localSync = { status: 'done', result: res.result || {}, finishedAt: String(res.finishedAt || new Date().toISOString()) };
        sync = localSync;
        message = '';
        changed();
        return Promise.resolve(reload()).then(function () { return res; }, function () { return res; });
      }, function () {
        syncBusy = false;
        sync = localSync;
        message = 'Keine Verbindung: Sync konnte nicht gestartet werden.';
        changed();
        return null;
      });
    }
    function startSync() {
      if (syncBusy || sync && (sync.status === 'queued' || sync.status === 'running')) return Promise.resolve(null);
      if (typeof d.today !== 'function') { message = 'Das lokale Datum ist nicht verfügbar.'; changed(); return Promise.resolve(null); }
      var today = d.today();
      if (typeof d.driveSync === 'function') return startDriveSync(lastDays(today, 3));
      var opId = typeof d.opId === 'function' ? d.opId() : 'OP_hs-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      syncBusy = true;
      message = 'Sync wird gestartet …';
      changed();
      return Promise.resolve(d.call('api_enqueueJob', 'health_sync', { days: lastDays(today, 3) }, opId)).then(function (env) {
        syncBusy = false;
        if (!env || !env.ok || !env.data || !env.data.jobId) {
          message = env && env.err && env.err.msg ? String(env.err.msg) : 'Sync konnte nicht gestartet werden.';
          changed();
          return env;
        }
        sync = { jobId: String(env.data.jobId), status: String(env.data.status || 'queued'), result: null, error: '' };
        message = 'Sync läuft …';
        changed();
        try {
          var processing = d.call('api_processJobs');
          if (processing && typeof processing.catch === 'function') processing.catch(function () { return null; });
        } catch { return env; }
        return env;
      }, function () {
        syncBusy = false;
        message = 'Keine Verbindung: Sync konnte nicht gestartet werden.';
        changed();
        return null;
      });
    }
    function view() {
      return { flags: flags, count: countOf(flags), editingId: editingId, draft: draft, touched: touched,
        busyId: busyId, message: message, needConfirm: needConfirm, trackedCount: Object.keys(tracked).length,
        sync: sync, syncBusy: syncBusy, syncText: syncText(sync) };
    }
    return { setData: setData, reload: reload, accept: accept, correct: correct, setField: setField,
      saveCorrect: saveCorrect, discard: discard, cancelCorrect: cancelCorrect, poll: poll, startSync: startSync, view: view };
  }

  /** @param {any} doc @param {string} tag @param {string=} text @param {Record<string,string>=} attrs @returns {any} */
  function element(doc, tag, text, attrs) {
    var node = doc.createElement(tag);
    if (text) node.textContent = text;
    var attributes = attrs || {};
    Object.keys(attributes).forEach(function (key) { node.setAttribute(key, String(attributes[key])); });
    return node;
  }

  /** @param {string} iso @returns {string} */
  function dateDe(iso) { return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4); }
  /** @param {any} value @returns {string} */
  function valueDe(value) { return typeof value === 'number' ? String(value).replace('.', ',') : String(value == null ? '' : value); }

  /**
   * Decides whether a 5 s tick should call the server: every tick while a sync runs or a decision is in flight,
   * every 6th tick (30 s) while flags are open, never when idle.
   * @param {any} view @param {number} tick @returns {boolean}
   */
  function shouldRefresh(view, tick) {
    if (!view) return false;
    var s = view.sync;
    if (s && (s.status === 'queued' || s.status === 'running')) return true;
    if (view.trackedCount > 0) return true;
    if (s && s.status === 'done' && !s.result) return true;
    return !!(view.flags && view.flags.length) && tick % 6 === 0;
  }

  /** @param {any} ctx @returns {any} */
  function init(ctx) {
    var doc = ctx.doc || globalThis.document;
    if (!doc || !ctx.root) return null;
    var section = element(doc, 'section', '', { class: 'shot', id: 'health-sync', 'aria-label': 'Health Sync prüfen' });
    var heading = element(doc, 'h2', 'Health Sync');
    var syncLine = element(doc, 'div', '', { class: 'shot-sub', id: 'health-sync-job', role: 'status' });
    var syncButton = element(doc, 'button', 'Jetzt synchronisieren', { type: 'button', class: 'primary', id: 'health-sync-start' });
    var status = element(doc, 'div', '', { role: 'status', id: 'health-sync-status' });
    var list = element(doc, 'div', '', { id: 'health-sync-flags' });
    section.append(heading, syncLine, syncButton, status, list);
    syncButton.addEventListener('click', function () { controller.startSync(); });
    if (ctx.root.firstChild && ctx.root.insertBefore) ctx.root.insertBefore(section, ctx.root.firstChild);
    else ctx.root.appendChild(section);
    var confirmDiscardId = '';
    var controller = createController({
      call: ctx.call,
      driveSync: typeof ctx.driveHealthSync === 'function' ? ctx.driveHealthSync
        : typeof (/** @type {any} */ (globalThis)).TcHealthSyncViaDrive === 'function' ? (/** @type {any} */ (globalThis)).TcHealthSyncViaDrive : undefined,
      today: typeof ctx.isoToday === 'function' ? ctx.isoToday : undefined,
      opId: function () { return 'OP_hs-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); },
      enqueue: function (/** @type {string} */ type, /** @type {any} */ payload) { return ctx.queue.enqueue(type, payload); },
      kick: ctx.kick,
      pendingIds: function () { return ctx.queue.peek ? ctx.queue.peek().map(function (/** @type {any} */ op) { return op.opId; }) : []; },
      rejected: function () { return ctx.queue.rejected ? ctx.queue.rejected() : []; },
      onChange: function () { render(); }
    });

    function render() {
      var active = doc.activeElement;
      var activeId = active && active.id ? String(active.id) : '';
      var selectionStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
      var selectionEnd = active && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
      var view = controller.view();
      heading.textContent = view.count ? view.count + ' ' + (view.count === 1 ? 'Tag' : 'Tage') + ' prüfen' : 'Health Sync';
      status.textContent = view.message || '';
      status.style.display = view.message ? '' : 'none';
      syncLine.textContent = view.syncText;
      syncLine.style.display = view.syncText ? '' : 'none';
      syncButton.disabled = view.syncBusy || !!(view.sync && (view.sync.status === 'queued' || view.sync.status === 'running'));
      syncButton.textContent = syncButton.disabled ? 'Sync läuft …' : 'Jetzt synchronisieren';
      list.textContent = '';
      section.style.display = '';
      if (ctx.navButton) {
        ctx.navButton.textContent = view.count ? 'Körper (' + view.count + ')' : 'Körper';
        ctx.navButton.setAttribute('aria-label', view.count ? 'Körper, ' + view.count + ' ' + (view.count === 1 ? 'Tag' : 'Tage') + ' prüfen' : 'Körper');
      }
      view.flags.forEach(function (/** @type {any} */ flag) {
        var card = element(doc, 'div', '', { class: 'shot-item flag', id: 'health-flag-' + flag.id });
        card.appendChild(element(doc, 'h3', dateDe(flag.date)));
        if (flag.hint) card.appendChild(element(doc, 'p', flag.hint, { class: 'shot-sub' }));
        var values = element(doc, 'div', '', { class: 'shot-sub' });
        FIELDS.forEach(function (field) {
          if (!flag.values || !Object.prototype.hasOwnProperty.call(flag.values, field.key)) return;
          values.appendChild(element(doc, 'div', field.label + ': ' + valueDe(flag.values[field.key]) + (field.unit ? ' ' + field.unit : '')));
        });
        card.appendChild(values);
        if (view.editingId === flag.id) {
          var grid = element(doc, 'div', '', { class: 'shot-grid' });
          FIELDS.forEach(function (field) {
            var id = 'health-edit-' + field.key;
            var label = element(doc, 'label', field.label + (field.unit ? ' (' + field.unit + ')' : ''), { for: id });
            var input = element(doc, 'input', '', { id: id, inputmode: 'decimal', autocomplete: 'off', value: view.draft[field.key] || '' });
            input.value = view.draft[field.key] || '';
            input.addEventListener('input', function () { controller.setField(field.key, input.value); });
            var wrap = element(doc, 'div');
            wrap.append(label, input);
            grid.appendChild(wrap);
          });
          card.appendChild(grid);
          var save = element(doc, 'button', 'Korrektur speichern', { type: 'button', class: 'primary', id: 'health-save-correct' });
          save.disabled = !!view.busyId;
          save.addEventListener('click', function () { controller.saveCorrect(false); });
          var cancel = element(doc, 'button', 'Abbrechen', { type: 'button', id: 'health-cancel-correct' });
          cancel.addEventListener('click', function () { controller.cancelCorrect(); });
          card.append(save, cancel);
          if (view.needConfirm) {
            var confirm = element(doc, 'button', 'Werte trotzdem übernehmen', { type: 'button', class: 'primary', id: 'health-confirm-correct' });
            confirm.addEventListener('click', function () { controller.saveCorrect(true); });
            card.appendChild(confirm);
          }
        } else {
          var actions = element(doc, 'div');
          var accept = element(doc, 'button', 'Übernehmen', { type: 'button', class: 'primary' });
          accept.disabled = !!view.busyId;
          accept.addEventListener('click', function () { controller.accept(flag.id); });
          var correct = element(doc, 'button', 'Korrigieren', { type: 'button' });
          correct.disabled = !!view.busyId;
          correct.addEventListener('click', function () { confirmDiscardId = ''; controller.correct(flag.id); });
          var discard = element(doc, 'button', confirmDiscardId === flag.id ? 'Endgültig verwerfen' : 'Verwerfen', { type: 'button' });
          discard.disabled = !!view.busyId;
          discard.addEventListener('click', function () {
            if (confirmDiscardId !== flag.id) { confirmDiscardId = flag.id; render(); return; }
            confirmDiscardId = '';
            controller.discard(flag.id);
          });
          actions.append(accept, correct, discard);
          if (confirmDiscardId === flag.id) {
            var cancelDiscard = element(doc, 'button', 'Doch nicht verwerfen', { type: 'button' });
            cancelDiscard.addEventListener('click', function () { confirmDiscardId = ''; render(); });
            actions.appendChild(cancelDiscard);
          }
          card.appendChild(actions);
        }
        list.appendChild(card);
      });
      if (activeId) {
        var next = doc.getElementById(activeId);
        if (next && typeof next.focus === 'function') {
          next.focus();
          if (selectionStart !== null && selectionEnd !== null && typeof next.setSelectionRange === 'function') next.setSelectionRange(selectionStart, selectionEnd);
        }
      }
    }
    function refresh() { return controller.reload(); }
    render();
    refresh();
    var tick = 0;
    var timer = typeof setInterval === 'function' ? setInterval(function () {
      if (doc.hidden) return; // no server calls while the app is in the background
      tick++;
      controller.poll();
      if (shouldRefresh(controller.view(), tick)) refresh();
    }, 5000) : null;
    return { controller: controller, refresh: refresh, render: render, stop: function () { if (timer && typeof clearInterval === 'function') clearInterval(timer); } };
  }

  return { init: init, createController: createController, shouldRefresh: shouldRefresh, FIELDS: FIELDS, countOf: countOf,
    draftOf: draftOf, buildPayload: buildPayload, parseNumber: parseNumber, weekStartOf: weekStartOf,
    lastDays: lastDays, syncText: syncText };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TcHealthSync;
