// @ts-check
/**
 * TcParams (31.12.2026): frontend editors for the Sheet-maintained parameters, one page each (burger menu):
 *  - renderParam  "Rechenparameter" (RuleParams, TAB-28): list, edit in place, add (api_listRuleParams / api_saveRuleParam)
 *  - renderPrinz  "Prinzipien" (TAB-20): an edit creates a NEW version, history visible (api_listPrinciples / api_savePrinciple)
 *  - renderKonfig "Konfiguration" (TAB-01): ALL Config keys by Type, technical keys under "Erweitert" (api_listConfig / api_saveConfigEntry)
 * Every write is one online call with a fresh opId + baseRev (server: script lock, ChangeLog first, STALE_REV). The server validates
 * and clamps; the client only mirrors the cheap checks. Drafts live in module state (pitfall "Eingabe geht beim Neuzeichnen verloren").
 * Global TcParams; pure helpers exported for Node tests.
 */
var TcParams = (function () {
  'use strict';
  var BTN = 'min-height:var(--tc-btn-min);min-width:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad);margin:1pt;border-radius:var(--tc-radius);border:1px solid var(--ln);background:var(--card);color:var(--ink);';
  var BTN_ON = 'min-height:var(--tc-btn-min);min-width:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad);margin:1pt;border-radius:var(--tc-radius);border:2px solid var(--ink);background:var(--ink);color:var(--bg);font-weight:700;';
  var MUTED = 'color:var(--mu);font-size:var(--tc-font-sm);';
  var FLD = 'width:100%;min-height:var(--tc-ctl-h);box-sizing:border-box;font-size:var(--tc-font);padding:var(--tc-btn-pad);';
  var BOX = 'border:1px solid var(--ln);border-radius:var(--tc-radius);padding:var(--tc-card-pad);margin:var(--tc-gap) 0;';
  var STATUS_DE = { active: 'aktiv', superseded: 'ersetzt', current: 'gültig' };
  var TYPE_DE = { int: 'Ganzzahl', num: 'Zahl', text: 'Text', bool: 'Ja/Nein', json: 'JSON' };

  /** @type {{param:any, prinz:any, konfig:any}} */
  var S = { param: fresh(), prinz: fresh(), konfig: fresh() };
  function fresh() { return { items: null, loading: false, tried: false, err: '', msg: '', draft: null, busy: false, extra: null, known: null, missing: null, open: {} }; }

  /** @param {string} p @returns {string} */
  function newOpId(p) { return 'OP_' + p + '-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); }

  /** @param {any} v @returns {number} server Rev cell -> number (0 when unset) */
  function revOf(v) { var n = Number(v); return isFinite(n) && n > 0 ? Math.floor(n) : 0; }

  /** Evidence refs: one per line in the textarea <-> array. @param {string} text @returns {string[]} */
  function linesToList(text) { return String(text || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean); }
  /** @param {any} v JSON array text or array @returns {string} */
  function listToLines(v) {
    var a = v;
    if (typeof v === 'string') { try { a = JSON.parse(v); } catch { return v; } }
    return Array.isArray(a) ? a.map(String).join('\n') : '';
  }

  /** Group the Config catalog: trigger keys live on "Trigger"; addtype_* are main; everything else technical = "Erweitert". @param {any[]} items @returns {{main:any[], advanced:any[]}} */
  function groupConfig(items) {
    /** @type {any[]} */ var main = [];
    /** @type {any[]} */ var advanced = [];
    (items || []).forEach(function (/** @type {any} */ it) {
      if (!it.advanced) return; // trigger keys: edited on the Trigger page
      if (/^addtype_/.test(String(it.key))) main.push(it); else advanced.push(it);
    });
    return { main: main, advanced: advanced };
  }

  /** Human bounds hint for a Config item. @param {any} it @returns {string} */
  function boundsHint(it) {
    var u = it.unit ? ' ' + it.unit : '';
    if (it.min != null && it.max != null) return 'Erlaubt: ' + it.min + ' bis ' + it.max + u + (it.zeroOff ? ' (0 = aus)' : '');
    return '';
  }

  /** @param {string} tag @param {Record<string,any>|null} attrs @param {any=} kids */
  function h(tag, attrs, kids) {
    var doc = /** @type {any} */ (globalThis).document;
    var el = doc.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v == null || v === false) return;
      if (k === 'style') el.setAttribute('style', String(v));
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'disabled') el.disabled = true;
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (Array.isArray(kids) ? kids : kids == null ? [] : [kids]).forEach(function (/** @type {any} */ c) {
      if (c == null || c === false) return;
      el.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    });
    return el;
  }
  /** @param {string} label @param {any} input @returns {any} */
  function field(label, input) { return h('label', { style: 'display:block;margin:0 0 var(--tc-gap);' }, [h('span', { style: MUTED + 'display:block;margin:0 0 4px;' }, label), input]); }
  /** @param {string} id @param {string} label @param {string} val @param {(v:string)=>void} on @param {Record<string,any>=} extra */
  function textIn(id, label, val, on, extra) { return h('input', Object.assign({ id: id, type: 'text', style: FLD, 'aria-label': label, value: val, oninput: function (/** @type {any} */ ev) { on(String(ev.target.value)); } }, extra || {})); }
  /** @param {string} msg @param {string=} color */
  function note(msg, color) { return h('div', { style: (color ? 'color:' + color + ';' : MUTED) + 'margin:6px 0;', role: color === 'var(--bad)' ? 'alert' : null }, msg); }

  /**
   * Generic loader. @param {any} ctx @param {any} s @param {string} fn @param {(d:any)=>void} take @param {() => void} rerender @param {string} failMsg
   * @returns {Promise<void>}
   */
  function load(ctx, s, fn, take, rerender, failMsg) {
    s.loading = true; s.err = '';
    return Promise.resolve(ctx.call(fn)).then(function (/** @type {any} */ env) {
      s.loading = false;
      if (env && env.ok && env.data) take(env.data); else s.err = (env && env.err && env.err.msg) || failMsg;
    }, function () { s.loading = false; s.err = 'Keine Verbindung: ' + failMsg; }).then(function () { rerender(); });
  }

  /**
   * Generic save. @param {any} ctx @param {any} s @param {string} fn @param {any[]} args @param {(d:any)=>string} okMsg @param {() => void} reload @param {() => void} rerender
   * @returns {Promise<void>}
   */
  function save(ctx, s, fn, args, okMsg, reload, rerender) {
    s.busy = true; s.err = ''; s.msg = ''; rerender();
    /** @type {any} */ var after = null; // busy stays on until the reload answered: a second save must not run with the old rev
    return Promise.resolve(ctx.call.apply(ctx, [fn].concat(args))).then(function (/** @type {any} */ env) {
      if (env && env.ok && env.data) { s.msg = okMsg(env.data); s.draft = null; after = reload(); }
      else if (env && env.err && env.err.code === 'STALE_REV') { s.draft = null; after = reload(); s.err = 'Der Eintrag wurde inzwischen geändert (anderes Gerät oder Coach) — neu geladen. Bitte erneut bearbeiten.'; }
      else if (env && env.err && env.err.code === 'LOCK_BUSY') s.err = 'Der Server ist gerade beschäftigt. Bitte gleich nochmal speichern.';
      else s.err = (env && env.err && env.err.msg) || 'Speichern fehlgeschlagen.';
    }, function () { s.err = 'Keine Verbindung: nicht gespeichert.'; }).then(function () { return after; }).then(function () { s.busy = false; rerender(); });
  }

  /** @param {any} s @param {any[]} kids */
  function status(s, kids) {
    if (s.loading && s.items == null) kids.push(note('Lade …'));
    if (s.err) kids.push(note(s.err, 'var(--bad)'));
    if (s.msg && !s.err) kids.push(note(s.msg, 'var(--ok)'));
  }
  /** Kick the first load once. @param {any} s @param {() => void} go */
  function firstLoad(s, go) { if (s.items == null && !s.loading && !s.tried) { s.tried = true; s.loading = true; Promise.resolve().then(go); } }

  // ---------------------------------------------------------------- RuleParams
  /** @param {any} ctx @param {() => void} rerender @returns {Promise<void>} */
  function loadParam(ctx, rerender) {
    var s = S.param;
    return load(ctx, s, 'api_listRuleParams', function (d) { s.items = d.items || []; s.extra = d.principleIds || []; s.known = d.knownParams || {}; s.missing = d.missingParams || []; }, rerender, 'Rechenparameter konnten nicht geladen werden.');
  }
  /** @param {any} ctx @param {() => void} rerender @param {any[]} kids */
  function paramInto(ctx, rerender, kids) {
    var s = S.param;
    firstLoad(s, function () { loadParam(ctx, rerender); });
    status(s, kids);
    var d = s.draft;
    var items = s.items || [];
    var known = s.known || {};
    var missing = s.missing || [];
    items.filter(function (/** @type {any} */ r) { return r.Status !== 'superseded' || s.open.all; }).forEach(function (/** @type {any} */ r) {
      var act = r.Status !== 'superseded';
      var meta = known[r.Param_ID] || null;
      var valText = String(r.Value == null ? '' : r.Value).replace('.', ',');
      kids.push(h('div', { 'data-param': r.Param_ID, style: 'border-bottom:1px solid var(--ln);padding:8px 0;' + (act ? '' : 'opacity:.7;') }, [
        h('div', { style: 'font-weight:600;' }, (meta && meta.label ? meta.label + ': ' : r.Param_ID + (r.Scope && r.Scope !== 'global' ? ' (' + r.Scope + ')' : '') + ': ') + valText + (r.Unit ? ' ' + r.Unit : '')),
        meta && meta.description ? h('div', { style: MUTED }, meta.description) : null,
        h('div', { style: MUTED }, (meta && meta.label ? r.Param_ID + (r.Scope && r.Scope !== 'global' ? ' (' + r.Scope + ')' : '') + ' · ' : '') + 'Status: ' + (STATUS_DE[/** @type {'active'} */ (r.Status)] || r.Status) + (r.Principle_ID ? ' · Prinzip ' + r.Principle_ID : '') + (r.Valid_From ? ' · gültig ab ' + r.Valid_From : '')),
        act ? h('button', { type: 'button', style: BTN, 'aria-label': 'Parameter bearbeiten: ' + r.Param_ID, disabled: s.busy,
          onclick: function () { s.draft = { create: false, paramId: r.Param_ID, scope: r.Scope || 'global', value: String(r.Value == null ? '' : r.Value).replace('.', ','), unit: String(r.Unit || ''), principleId: String(r.Principle_ID || ''), validFrom: String(r.Valid_From || ''), status: r.Status || 'active', baseRev: revOf(r.rev) }; s.err = ''; s.msg = ''; rerender(); } }, 'Bearbeiten') : null
      ]));
    });
    if (s.items && !items.length) kids.push(note('Noch keine Rechenparameter.'));
    if (missing.length && !d) {
      var missBox = h('details', { class: 'tc-fold', 'data-fold': 'Weitere Rechenparameter', open: s.open.missing ? true : null, style: BOX, ontoggle: function (/** @type {any} */ ev) { s.open.missing = !!(ev && ev.target && ev.target.open); } }, []);
      missBox.appendChild(h('summary', { style: 'cursor:pointer;font-weight:700;min-height:var(--tc-btn-sm);display:flex;align-items:center;' }, 'Weitere Rechenparameter (noch nicht angelegt, ' + missing.length + ')'));
      missing.forEach(function (/** @type {any} */ m) {
        var defText = m.defaultValue == null ? '' : String(m.defaultValue).replace('.', ',');
        missBox.appendChild(h('div', { 'data-missing-param': m.paramId, style: 'border-top:1px solid var(--ln);padding:8px 0;' }, [
          h('div', { style: 'font-weight:600;' }, String(m.label || m.paramId)),
          h('div', { style: MUTED }, m.paramId + (m.unit ? ' · ' + m.unit : '') + (defText ? ' · Vorschlag: ' + defText : '')),
          m.description ? h('div', { style: MUTED }, String(m.description)) : null,
          h('button', { type: 'button', style: BTN, 'aria-label': 'Parameter anlegen: ' + m.paramId, disabled: s.busy,
            onclick: function () { s.draft = { create: true, paramId: m.paramId, scope: m.scope || 'global', value: defText, unit: String(m.unit || ''), principleId: '', validFrom: '', status: 'active', baseRev: 0 }; s.err = ''; s.msg = ''; rerender(); } }, 'Anlegen')
        ]));
      });
      kids.push(missBox);
    }
    if (d) {
      kids.push(h('div', { id: 'param-form', style: BOX }, [
        h('strong', null, d.create ? 'Neuer Rechenparameter' : 'Parameter bearbeiten (' + d.paramId + ')'),
        d.create ? field('Name (Param_ID)', textIn('param-id', 'Name des Parameters', d.paramId, function (v) { d.paramId = v; })) : null,
        d.create ? field('Geltungsbereich (z. B. global)', textIn('param-scope', 'Geltungsbereich', d.scope, function (v) { d.scope = v; })) : null,
        field('Wert (Zahl)', textIn('param-value', 'Wert', d.value, function (v) { d.value = v; }, { inputmode: 'decimal' })),
        field('Einheit', textIn('param-unit', 'Einheit', d.unit, function (v) { d.unit = v; })),
        field('Prinzip (optional)', textIn('param-principle', 'Prinzip', d.principleId, function (v) { d.principleId = v; }, { list: 'param-principle-list' })),
        h('datalist', { id: 'param-principle-list' }, (s.extra || []).map(function (/** @type {string} */ p) { return h('option', { value: p }); })),
        field('Gültig ab (JJJJ-MM-TT, leer = heute)', textIn('param-from', 'Gültig ab', d.validFrom, function (v) { d.validFrom = v; })),
        h('div', { style: 'display:flex;gap:var(--tc-gap);flex-wrap:wrap;' }, [
          h('button', { type: 'button', id: 'btn-param-save', style: BTN_ON, disabled: s.busy, onclick: function () {
            save(ctx, s, 'api_saveRuleParam', [newOpId('par'), { paramId: d.paramId, scope: d.scope, value: d.value, unit: d.unit, principleId: d.principleId, validFrom: d.validFrom, status: d.status, create: d.create }, d.baseRev],
              function (r) { return 'Gespeichert: ' + r.paramId + ' = ' + r.value + '.'; }, function () { loadParam(ctx, rerender); }, rerender); } }, 'Speichern'),
          h('button', { type: 'button', style: BTN, onclick: function () { s.draft = null; s.err = ''; rerender(); } }, 'Abbrechen')
        ])
      ]));
    } else {
      kids.push(h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;' }, [
        h('button', { type: 'button', id: 'btn-param-new', style: BTN_ON, onclick: function () { s.draft = { create: true, paramId: '', scope: 'global', value: '', unit: '', principleId: '', validFrom: '', status: 'active', baseRev: 0 }; s.err = ''; s.msg = ''; rerender(); } }, 'Neuer Parameter'),
        h('button', { type: 'button', style: BTN, 'aria-pressed': s.open.all ? 'true' : null, onclick: function () { s.open.all = !s.open.all; rerender(); } }, s.open.all ? 'Ersetzte ausblenden' : 'Ersetzte anzeigen'),
        h('button', { type: 'button', style: BTN, onclick: function () { loadParam(ctx, rerender); } }, 'Aktualisieren')
      ]));
    }
    kids.push(note('Diese Werte steuern die Planung (Zielkorridore, Obergrenzen). Eine Änderung gilt sofort für neue Pläne und wird im Änderungsprotokoll festgehalten.'));
  }

  // ---------------------------------------------------------------- Principles
  /** @param {any} ctx @param {() => void} rerender @returns {Promise<void>} */
  function loadPrinz(ctx, rerender) {
    var s = S.prinz;
    return load(ctx, s, 'api_listPrinciples', function (d) { s.items = d.items || []; }, rerender, 'Prinzipien konnten nicht geladen werden.');
  }
  /** @param {any} ctx @param {() => void} rerender @param {any[]} kids */
  function prinzInto(ctx, rerender, kids) {
    var s = S.prinz;
    firstLoad(s, function () { loadPrinz(ctx, rerender); });
    status(s, kids);
    var items = s.items || [];
    /** @type {Record<string, any[]>} */ var by = {};
    items.forEach(function (/** @type {any} */ r) { (by[r.Principle_ID] = by[r.Principle_ID] || []).push(r); });
    Object.keys(by).forEach(function (id) {
      var vers = by[id].slice().sort(function (/** @type {any} */ a, /** @type {any} */ b) { return Number(b.Version) - Number(a.Version); });
      var cur = vers.filter(function (/** @type {any} */ r) { return r.Status === 'current'; })[0] || vers[0];
      var hist = vers.filter(function (/** @type {any} */ r) { return r !== cur; });
      kids.push(h('div', { 'data-principle': id, style: 'border-bottom:1px solid var(--ln);padding:8px 0;' }, [
        h('div', { style: 'font-weight:600;' }, id + ' · ' + String(cur.Title || '') + ' (Version ' + cur.Version + ')'),
        h('div', { style: 'white-space:pre-wrap;margin:4px 0;' }, String(cur.Text_DE || '')),
        h('div', { style: MUTED }, 'Status: ' + (STATUS_DE[/** @type {'current'} */ (cur.Status)] || cur.Status) + (cur.Valid_From ? ' · gültig ab ' + cur.Valid_From : '')),
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' }, [
          h('button', { type: 'button', style: BTN, 'aria-label': 'Prinzip bearbeiten (neue Version): ' + id, disabled: s.busy,
            onclick: function () { s.draft = { create: false, principleId: id, title: String(cur.Title || ''), text: String(cur.Text_DE || ''), evidence: listToLines(cur.Evidence_Refs), driveFileId: String(cur.Drive_File_ID || ''), baseRev: revOf(cur.rev) }; s.err = ''; s.msg = ''; rerender(); } }, 'Neue Version anlegen'),
          hist.length ? h('button', { type: 'button', style: BTN, 'aria-pressed': s.open[id] ? 'true' : null, onclick: function () { s.open[id] = !s.open[id]; rerender(); } }, (s.open[id] ? 'Verlauf ausblenden' : 'Verlauf (' + hist.length + ')')) : null
        ]),
        s.open[id] ? h('div', { 'data-history': id, style: 'margin-top:6px;' }, hist.map(function (/** @type {any} */ r) {
          return h('div', { style: 'opacity:.75;border-top:1px dashed var(--ln);padding:6px 0;' }, [h('strong', null, 'Version ' + r.Version + ' · ' + (STATUS_DE[/** @type {'current'} */ (r.Status)] || r.Status)), h('div', { style: MUTED }, String(r.Title || '')), h('div', { style: 'white-space:pre-wrap;' }, String(r.Text_DE || ''))]);
        })) : null
      ]));
    });
    if (s.items && !items.length) kids.push(note('Noch keine Prinzipien.'));
    var d = s.draft;
    if (d) {
      kids.push(h('div', { id: 'prinz-form', style: BOX }, [
        h('strong', null, d.create ? 'Neues Prinzip' : 'Neue Version von ' + d.principleId),
        d.create ? field('Kennung (Principle_ID)', textIn('prinz-id', 'Kennung des Prinzips', d.principleId, function (v) { d.principleId = v; })) : null,
        field('Titel', textIn('prinz-title', 'Titel', d.title, function (v) { d.title = v; })),
        field('Text', h('textarea', { id: 'prinz-text', rows: '5', style: FLD, 'aria-label': 'Text des Prinzips', value: d.text, oninput: function (/** @type {any} */ ev) { d.text = String(ev.target.value); } })),
        field('Belege (eine Quelle pro Zeile)', h('textarea', { id: 'prinz-evidence', rows: '3', style: FLD, 'aria-label': 'Belege', value: d.evidence, oninput: function (/** @type {any} */ ev) { d.evidence = String(ev.target.value); } })),
        field('Drive-Datei-ID (optional)', textIn('prinz-drive', 'Drive-Datei-ID', d.driveFileId, function (v) { d.driveFileId = v; })),
        d.create ? null : note('Speichern legt eine neue Version an; die bisherige bleibt im Verlauf als „ersetzt“.'),
        h('div', { style: 'display:flex;gap:var(--tc-gap);flex-wrap:wrap;' }, [
          h('button', { type: 'button', id: 'btn-prinz-save', style: BTN_ON, disabled: s.busy, onclick: function () {
            save(ctx, s, 'api_savePrinciple', [newOpId('prz'), { principleId: d.principleId, title: d.title, text: d.text, evidenceRefs: linesToList(d.evidence), driveFileId: d.driveFileId, create: d.create }, d.baseRev],
              function (r) { return 'Gespeichert: ' + r.principleId + ', Version ' + r.version + '.'; }, function () { loadPrinz(ctx, rerender); }, rerender); } }, 'Speichern'),
          h('button', { type: 'button', style: BTN, onclick: function () { s.draft = null; s.err = ''; rerender(); } }, 'Abbrechen')
        ])
      ]));
    } else {
      kids.push(h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;' }, [
        h('button', { type: 'button', id: 'btn-prinz-new', style: BTN_ON, onclick: function () { s.draft = { create: true, principleId: '', title: '', text: '', evidence: '', driveFileId: '', baseRev: 0 }; s.err = ''; s.msg = ''; rerender(); } }, 'Neues Prinzip'),
        h('button', { type: 'button', style: BTN, onclick: function () { loadPrinz(ctx, rerender); } }, 'Aktualisieren')
      ]));
    }
  }

  // ---------------------------------------------------------------- Config
  /** @param {any} ctx @param {() => void} rerender @returns {Promise<void>} */
  function loadKonfig(ctx, rerender) {
    var s = S.konfig;
    return load(ctx, s, 'api_listConfig', function (d) { s.items = d.items || []; s.extra = d.types || ['int', 'num', 'text', 'bool', 'json']; }, rerender, 'Konfiguration konnte nicht geladen werden.');
  }
  /** @param {any} ctx @param {() => void} rerender @param {any} it */
  function konfigRow(ctx, rerender, it) {
    var s = S.konfig;
    if (!s.drafts) s.drafts = {};
    var key = String(it.key);
    var cur = key in s.drafts ? s.drafts[key] : String(it.value == null ? '' : it.value);
    var hint = boundsHint(it);
    var doSave = function (/** @type {string} */ v) {
      save(ctx, s, 'api_saveConfigEntry', [newOpId('cfg'), key, v, revOf(it.rev), it.type], function (r) { delete s.drafts[key]; return 'Gespeichert: ' + key + ' = ' + r.value + (r.clamped ? ' (auf den erlaubten Bereich begrenzt)' : '') + '.'; }, function () { loadKonfig(ctx, rerender); }, rerender);
    };
    var control;
    if (it.type === 'bool') {
      var on = String(cur).toUpperCase() === 'TRUE';
      control = h('button', { type: 'button', style: BTN, 'aria-pressed': on ? 'true' : null, 'aria-label': (it.label || key) + ' umschalten', disabled: s.busy, onclick: function () { doSave(on ? 'FALSE' : 'TRUE'); } }, on ? 'Ja' : 'Nein');
    } else {
      control = h('div', { style: 'display:flex;flex-wrap:wrap;gap:var(--tc-gap);align-items:center;' }, [
        it.type === 'json' || it.type === 'text' && cur.length > 60
          ? h('textarea', { rows: '3', style: FLD + 'flex:1 1 10em;width:auto;' + (it.type === 'json' ? 'font-family:monospace;' : ''), 'aria-label': it.label || key, 'data-cfg': key, value: cur, oninput: function (/** @type {any} */ ev) { s.drafts[key] = String(ev.target.value); } })
          : h('input', { type: 'text', inputmode: it.type === 'int' || it.type === 'num' ? 'decimal' : 'text', style: FLD + 'flex:1 1 10em;width:auto;', 'aria-label': it.label || key, 'data-cfg': key, value: cur, oninput: function (/** @type {any} */ ev) { s.drafts[key] = String(ev.target.value); } }),
        h('button', { type: 'button', 'aria-label': (it.label || key) + ' speichern', disabled: s.busy, style: BTN + 'flex:0 0 auto;white-space:nowrap;', onclick: function () { if (key in s.drafts) doSave(s.drafts[key]); } }, 'Speichern')
      ]);
    }
    return h('div', { 'data-key': key, style: 'border-bottom:1px solid var(--ln);padding:8px 0;' }, [
      h('div', { style: 'font-weight:600;' }, String(it.label || key)),
      h('div', { style: MUTED }, key + ' · ' + (TYPE_DE[/** @type {'int'} */ (it.type)] || it.type) + (it.inSheet ? '' : ' · noch nicht in der Tabelle (Standard)') + (hint ? ' · ' + hint : '') + (it.description ? ' · ' + it.description : '')),
      control
    ]);
  }
  /** @param {any} ctx @param {() => void} rerender @param {any[]} kids */
  function konfigInto(ctx, rerender, kids) {
    var s = S.konfig;
    firstLoad(s, function () { loadKonfig(ctx, rerender); });
    status(s, kids);
    var g = groupConfig(s.items || []);
    kids.push(h('div', { style: 'font-weight:700;margin-top:6px;' }, 'Trainingsarten (addtype_*)'));
    if (s.items && !g.main.length) kids.push(note('Keine Einträge.'));
    g.main.forEach(function (/** @type {any} */ it) { kids.push(konfigRow(ctx, rerender, it)); });
    var adv = h('details', { class: 'tc-fold', 'data-fold': 'Erweitert', open: s.open.adv ? true : null, style: BOX, ontoggle: function (/** @type {any} */ ev) { s.open.adv = !!(ev && ev.target && ev.target.open); } }, []);
    adv.appendChild(h('summary', { style: 'cursor:pointer;font-weight:700;min-height:var(--tc-btn-sm);display:flex;align-items:center;' }, 'Erweitert (technische Schlüssel, ' + g.advanced.length + ')'));
    g.advanced.forEach(function (/** @type {any} */ it) { adv.appendChild(konfigRow(ctx, rerender, it)); });
    var d = s.draft;
    if (d) {
      adv.appendChild(h('div', { id: 'konfig-form', style: BOX }, [
        h('strong', null, 'Neuer Schlüssel'),
        field('Schlüssel (a–z, 0–9, _ und .)', textIn('konfig-key', 'Neuer Schlüssel', d.key, function (v) { d.key = v; })),
        field('Typ', h('select', { id: 'konfig-type', style: FLD, 'aria-label': 'Typ', onchange: function (/** @type {any} */ ev) { d.type = String(ev.target.value); } },
          (s.extra || ['int', 'num', 'text', 'bool', 'json']).map(function (/** @type {string} */ t) { return h('option', { value: t, selected: t === d.type ? true : null }, TYPE_DE[/** @type {'int'} */ (t)] || t); }))),
        field('Wert', textIn('konfig-value', 'Wert', d.value, function (v) { d.value = v; })),
        h('div', { style: 'display:flex;gap:var(--tc-gap);flex-wrap:wrap;' }, [
          h('button', { type: 'button', id: 'btn-konfig-save', style: BTN_ON, disabled: s.busy, onclick: function () {
            save(ctx, s, 'api_saveConfigEntry', [newOpId('cfg'), d.key, d.value, 0, d.type], function (r) { return 'Gespeichert: ' + r.key + ' = ' + r.value + '.'; }, function () { loadKonfig(ctx, rerender); }, rerender); } }, 'Speichern'),
          h('button', { type: 'button', style: BTN, onclick: function () { s.draft = null; s.err = ''; rerender(); } }, 'Abbrechen')
        ])
      ]));
    } else {
      adv.appendChild(h('button', { type: 'button', id: 'btn-konfig-new', style: BTN, onclick: function () { s.draft = { key: '', type: 'text', value: '' }; s.open.adv = true; s.err = ''; s.msg = ''; rerender(); } }, 'Neuen Schlüssel anlegen'));
    }
    kids.push(adv);
    kids.push(note('Zahlen werden beim Speichern auf den erlaubten Bereich begrenzt. Trigger-Einstellungen findest du auf der Seite „Trigger“, die KI-Modelle unter „KI-Anbieter“.'));
  }

  /** Draw one page into `box`. @param {'param'|'prinz'|'konfig'} which @param {any} ctx @param {any} box @param {() => void} rerender */
  function renderInto(which, ctx, box, rerender) {
    /** @type {any[]} */ var kids = [];
    if (which === 'param') paramInto(ctx, rerender, kids);
    else if (which === 'prinz') prinzInto(ctx, rerender, kids);
    else konfigInto(ctx, rerender, kids);
    kids.forEach(function (k) { box.appendChild(k); });
  }

  /** Test hook. */
  function reset() { S.param = fresh(); S.prinz = fresh(); S.konfig = fresh(); }

  return { renderInto: renderInto, loadParam: loadParam, loadPrinz: loadPrinz, loadKonfig: loadKonfig, __test: { groupConfig: groupConfig, boundsHint: boundsHint, linesToList: linesToList, listToLines: listToLines, revOf: revOf, reset: reset, S: S } };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcParams;
