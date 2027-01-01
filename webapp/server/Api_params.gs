// Parameter editors (31.12.2026): frontend editors for everything that used to be maintained in the Sheet — Config (ALL keys),
// RuleParams and Principles. I/O ONLY: every rule is ParamCore (param_core.js -> dist/ParamCore.gs). Same doctrine as api_saveConfig
// (Api_settings.gs): ONE script-lock section per save = read + validate + ChangeLog row FIRST (Change_ID derives from the client opId) +
// upsert; a crash after the ChangeLog row replays from the stored After_Json (idempotent by opId); baseRev/Rev conflict -> STALE_REV;
// every cell goes through ApiCore.safeText (ApiJobs_appendRow_ / Api_writeRowValues_ text format); Api_bumpVersion_ drops the cached bootstrap.
// Reuses Api.gs / Api_jobs.gs / Api_settings.gs helpers. All helpers start with ApiPar_ (one shared Apps Script global scope).
var API_PAR_ROWS = 2000;          // these tabs are small (Config ~40, RuleParams ~50, Principles ~30): read them whole
var API_PAR_CHANGELOG_ROWS = 400;

/**
 * Upsert one row by the key columns: rewrite in place or append. Caller holds the lock. t = Api_readTail_ result (the whole tab for these small tabs).
 * @param {any} ss @param {any} sh @param {{header:string[], rows:any[][]}} t @param {string} tab @param {string[]} keyCols @param {Record<string, any>} rowObj
 */
function ApiPar_upsert_(ss, sh, t, tab, keyCols, rowObj) {
  var kis = keyCols.map(function (k) { return t.header.indexOf(k); });
  for (var i = t.rows.length - 1; i >= 0; i--) {
    var hit = true;
    for (var j = 0; j < kis.length; j++) if (String(t.rows[i][kis[j]]).trim() !== String(rowObj[keyCols[j]]).trim()) { hit = false; break; }
    if (!hit) continue;
    var start = Math.max(2, sh.getLastRow() - t.rows.length + 1); // t.rows is the tail window: map the index back to the sheet row
    var values = t.header.map(function (h) { return ApiPar_cell_(tab, h, rowObj[h]); });
    var changed = false;
    for (var c = 0; c < t.header.length; c++) if (!Api_cellEqual_(t.rows[i][c], values[c])) { changed = true; break; }
    if (changed) Api_writeRowValues_(sh, tab, t.header, start + i, values);
    return;
  }
  Api_append_(sh, [t.header.map(function (h) { return ApiPar_cell_(tab, h, rowObj[h]); })], tab, t.header); // same guarded cells as the rewrite path
}

/** One cell: free text via ApiCore.safeText; RuleParams.Value is written as a real number (a "2.5" string could be parsed as a date in a de-locale sheet, and safeText would quote a leading minus). */
function ApiPar_cell_(tab, h, v) {
  if (tab === 'RuleParams' && h === 'Value' && v !== '' && isFinite(Number(v))) return Number(v);
  return ApiCore.safeText(ApiJobs_cell_(v), 50000);
}

/** @param {string[]} header @param {any[]} row @returns {Record<string, any>} */
function ApiPar_obj_(header, row) {
  var o = {};
  header.forEach(function (h, i) {
    var v = row[i];
    o[h] = v instanceof Date ? Utilities.formatDate(v, Api_ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd') : v; // date cells (Valid_From) travel as plain yyyy-MM-dd text
  });
  return o;
}

/** Read-only list helper: rows as objects (+ rev) of one small tab. @param {string} tab @returns {{header:string[], rows:any[][]}} */
function ApiPar_read_(ss, tab) {
  return Api_readTail_(Api_sheet_(ss, tab), API_PAR_ROWS);
}

/**
 * One guarded edit. plan(t, nowIso) -> {err} | {action, entityId, before, after, reason, apply(afterObj, t, sh), result(afterObj)};
 * `after` is JSON-serialisable and is what the crash replay re-applies (apply is deterministic in it).
 * @param {string} opId @param {string} tab @param {string} entity ChangeLog.Entity @param {string} logTag
 * @param {(t:{header:string[], rows:any[][]}, nowIso:string)=>any} plan @param {(ss:any, sh:any, t:{header:string[], rows:any[][]}, after:any)=>void} apply @param {(after:any)=>any} result
 */
function ApiPar_edit_(opId, tab, entity, logTag, plan, apply, result) {
  if (!ApiCore.idOk(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(API_INTERACTIVE_LOCK_WAIT_MS)) return { err: { code: 'LOCK_BUSY' }, retryable: true };
  try {
    var ss = Api_ss_();
    var sh = Api_sheet_(ss, tab);
    var t = ApiPar_read_(ss, tab);
    var chgId = 'CHG_' + String(opId).replace(/[^A-Za-z0-9_.:-]/g, '');
    var cl = Api_readTail_(Api_sheet_(ss, 'ChangeLog'), API_PAR_CHANGELOG_ROWS);
    var ci = cl.header.indexOf('Change_ID'), ai = cl.header.indexOf('After_Json');
    /** @type {any[]|null} */ var prior = null;
    cl.rows.forEach(function (r) { if (String(r[ci]) === chgId) prior = r; });
    if (prior) {
      var afterPrior;
      try { afterPrior = JSON.parse(String(prior[ai])); } catch { afterPrior = null; }
      if (!afterPrior) return { err: { code: 'INTERNAL', msg: 'ChangeLog-Zeile ist nicht lesbar.' }, retryable: true };
      apply(ss, sh, t, afterPrior);
      Api_bumpVersion_();
      var rep = result(afterPrior); rep.duplicate = true;
      return { data: rep };
    }
    var nowIso = new Date().toISOString();
    var p = plan(t, nowIso);
    if (p.err) return { err: p.err };
    ApiJobs_appendRow_(ss, 'ChangeLog', { // FIRST: a crash after this line replays from the stored After_Json
      Change_ID: chgId, Ts: nowIso, Entity: entity, Entity_ID: p.entityId, Action: p.action,
      Before_Json: p.before ? JSON.stringify(p.before) : '', After_Json: JSON.stringify(p.after),
      Source: 'user', Proposal_ID: '', Reason: p.reason
    });
    apply(ss, sh, t, p.after);
    Api_bumpVersion_(); // parameters changed: the next bootstrap must not serve the cached payload
    Api_log_('INFO', logTag, p.entityId, {});
    var out = result(p.after); out.duplicate = false;
    if (p.extra) Object.keys(p.extra).forEach(function (k) { out[k] = p.extra[k]; });
    return { data: out };
  } finally {
    try { lock.releaseLock(); } catch (e) { /* not held */ }
  }
}

// ---------- Config: ALL keys ----------

/** FN: read-only. Every Config key (sheet rows + known/trigger keys not yet seeded) with value/type/rev, bounds and the advanced flag. */
function api_listConfig() {
  return Api_guardCall_(function () {
    var t = ApiPar_read_(Api_ss_(), 'Config');
    return { data: { items: ParamCore.configCatalog(t.header, t.rows), types: ParamCore.CONFIG_TYPES } };
  }, 'listConfig');
}

/**
 * FN: one Config key per call, any key. opId = idempotency key (CHG_<opId>); baseRev = Rev from api_listConfig (0 for a key not in the sheet);
 * type only for a NEW free key. Known bounds clamp (response.clamped), wrong types are rejected.
 * @param {string} opId @param {string} key @param {any} value @param {any} baseRev @param {string=} type
 */
function api_saveConfigEntry(opId, key, value, baseRev, type) {
  return Api_guardCall_(function () {
    return ApiPar_edit_(opId, 'Config', 'config', 'saveConfigEntry',
      function (t, nowIso) {
        var res = ParamCore.validateConfigSave(t.header, t.rows, { key: key, value: value, baseRev: baseRev, type: type }, nowIso);
        if (!res.ok) return { err: res.err };
        return { action: res.action, entityId: String(key).trim(), before: res.before ? ApiPar_obj_(t.header, res.before) : null, after: ApiPar_obj_(t.header, res.row), reason: 'Konfiguration: ' + res.label, extra: { clamped: res.clamped } };
      },
      function (ss, sh, t, after) { ApiPar_upsert_(ss, sh, t, 'Config', ['Key'], after); },
      function (after) { return { key: String(after.Key), value: String(after.Value), type: String(after.Type), rev: SettingsCore.revOf(after.Rev) }; });
  }, 'saveConfigEntry');
}

// ---------- RuleParams ----------

/** FN: read-only. All RuleParams rows (active and superseded) with rev, plus the Principle_IDs known from Principles (for the picker). */
function api_listRuleParams() {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    var t = ApiPar_read_(ss, 'RuleParams');
    var items = t.rows.map(function (r) { var o = ApiPar_obj_(t.header, r); o.rev = SettingsCore.revOf(o.Rev); delete o.Rev; return o; })
      .filter(function (o) { return String(o.Param_ID || '').trim() !== ''; });
    /** @type {string[]} */ var pids = [];
    try {
      var pt = ApiPar_read_(ss, 'Principles'), pi = pt.header.indexOf('Principle_ID');
      pt.rows.forEach(function (r) { var id = String(r[pi] || '').trim(); if (id && pids.indexOf(id) < 0) pids.push(id); });
    } catch (e) { /* Principles tab missing: the picker falls back to free input */ }
    return { data: { items: items, principleIds: pids, knownParams: ParamCore.KNOWN_PARAMS, missingParams: ParamCore.missingParams(items) } };
  }, 'listRuleParams');
}

/**
 * FN: edit (existing Param_ID+Scope, baseRev = its rev) or add (create=true, baseRev 0) one RuleParams row.
 * @param {string} opId @param {{paramId:string, scope:string, value:any, unit:any, principleId:any, validFrom?:any, status?:any, create?:boolean}} p @param {any} baseRev
 */
function api_saveRuleParam(opId, p, baseRev) {
  return Api_guardCall_(function () {
    p = p || /** @type {any} */ ({});
    return ApiPar_edit_(opId, 'RuleParams', 'rule_param', 'saveRuleParam',
      function (t, nowIso) {
        var res = ParamCore.validateParamSave(t.header, t.rows, { paramId: p.paramId, scope: p.scope, value: p.value, unit: p.unit, principleId: p.principleId, validFrom: p.validFrom, status: p.status, baseRev: baseRev, create: p.create === true }, nowIso);
        if (!res.ok) return { err: res.err };
        return { action: res.action, entityId: res.entityId, before: res.before ? ApiPar_obj_(t.header, res.before) : null, after: ApiPar_obj_(t.header, res.row), reason: 'Rechenparameter: ' + res.entityId };
      },
      function (ss, sh, t, after) { ApiPar_upsert_(ss, sh, t, 'RuleParams', ['Param_ID', 'Scope'], after); },
      function (after) { return { paramId: String(after.Param_ID), scope: String(after.Scope), value: String(after.Value), status: String(after.Status), rev: SettingsCore.revOf(after.Rev) }; });
  }, 'saveRuleParam');
}

// ---------- Principles (edit = new version) ----------

/** FN: read-only. Every Principles row (all versions, current and superseded) with rev; Version as number. */
function api_listPrinciples() {
  return Api_guardCall_(function () {
    var t = ApiPar_read_(Api_ss_(), 'Principles');
    var items = t.rows.map(function (r) {
      var o = ApiPar_obj_(t.header, r); o.rev = SettingsCore.revOf(o.Rev); delete o.Rev;
      var v = Number(o.Version); o.Version = isFinite(v) ? v : 0;
      return o;
    }).filter(function (o) { return String(o.Principle_ID || '').trim() !== ''; });
    return { data: { items: items } };
  }, 'listPrinciples');
}

/**
 * FN: edit a principle = NEW version row (Version+1, Status current), the previous current row becomes superseded (Rev+1); history stays.
 * create=true adds a new Principle_ID (Version 1). baseRev = rev of the current row the editor saw (0 on create).
 * @param {string} opId @param {{principleId:string, title:any, text:any, evidenceRefs?:any, driveFileId?:any, create?:boolean}} p @param {any} baseRev
 */
function api_savePrinciple(opId, p, baseRev) {
  return Api_guardCall_(function () {
    p = p || /** @type {any} */ ({});
    return ApiPar_edit_(opId, 'Principles', 'principle', 'savePrinciple',
      function (t, nowIso) {
        var res = ParamCore.validatePrincipleSave(t.header, t.rows, { principleId: p.principleId, title: p.title, text: p.text, evidenceRefs: p.evidenceRefs, driveFileId: p.driveFileId, baseRev: baseRev, create: p.create === true }, nowIso);
        if (!res.ok) return { err: res.err };
        return {
          action: res.action, entityId: res.entityId, before: res.oldBefore ? ApiPar_obj_(t.header, res.oldBefore) : null,
          after: { newRow: ApiPar_obj_(t.header, res.newRow), oldRow: res.oldRow ? ApiPar_obj_(t.header, res.oldRow) : null },
          reason: 'Prinzip: ' + res.entityId
        };
      },
      function (ss, sh, t, after) { // old row first (superseded), then the new version: a replay after a crash converges on the same state
        if (after.oldRow) ApiPar_upsert_(ss, sh, t, 'Principles', ['Principle_ID', 'Version'], after.oldRow);
        ApiPar_upsert_(ss, sh, t, 'Principles', ['Principle_ID', 'Version'], after.newRow);
      },
      function (after) { return { principleId: String(after.newRow.Principle_ID), version: Number(after.newRow.Version), rev: SettingsCore.revOf(after.newRow.Rev) }; });
  }, 'savePrinciple');
}
