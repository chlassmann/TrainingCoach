// E-8b Apps Script adapter: model discovery + provider keys + ModelRouting editor (client-callable, owner-only via Api_guardCall_).
// Secrets stay in Script Properties (<PROVIDER>_KEY / <PROVIDER>_BASE_URL); this API never returns a key, only names/ids.
// Shares the Apps Script global scope with Api.gs / Api_llm.gs / Api_jobs.gs / Api_settings.gs. All helpers start with ApiLlmR_.

var API_LLMR_MODEL_CACHE_S = 600; // 10 min
var API_LLMR_KNOWN_TASKS = ['AG-01', 'AG-02', 'AG-03', 'AG-04', 'AG-05-screen', 'AG-05-synth', 'AG-06', 'AG-06-embed', 'AG-06-pick', 'AG-07', 'AG-09', 'AG-10', 'AG-11', 'AG-12'];
/** German function name per Task_Key (docs/webapp/04-agents.md B.2 + E-2.2 AG-10): the editor shows these instead of the tech ids. */
var API_LLMR_TASK_LABELS = {
  'AG-01': 'Chat-Assistent',
  'AG-02': 'Planer (Tag & Horizont)',
  'AG-03': 'Plan-Prüfer',
  'AG-04': 'Wochen-Review',
  'AG-05-screen': 'Recherche – Screening',
  'AG-05-synth': 'Recherche – Synthese',
  'AG-06': 'Übungs-Zuordnung',
  'AG-06-embed': 'Übungs-Zuordnung – Ähnlichkeit berechnen (Embedding)',
  'AG-06-pick': 'Übungs-Zuordnung – besten Treffer wählen',
  'AG-07': 'Datenqualität – Auffälligkeiten erklären',
  'AG-09': 'Screenshot auslesen',
  'AG-10': 'Anweisung (NL)',
  'AG-11': 'Nachbetrachtung',
  'AG-12': 'Session-Bewertung (kurz)'
};

/** provider slug -> script-property names. @param {string} provider @returns {{name:string, keyProp:string, baseProp:string}|null} */
function ApiLlmR_providerProps_(provider) {
  var p = String(provider || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{0,15}$/.test(p)) return null;
  var up = p.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  return { name: p, keyProp: up + '_KEY', baseProp: up + '_BASE_URL' };
}

/** Live model list of one provider, no cache. @param {string} provider @returns {{ok:boolean, models?:any[], code?:string, msg?:string}} */
function ApiLlmR_fetchModels_(provider) {
  var pp = ApiLlmR_providerProps_(provider);
  if (!pp) return { ok: false, code: 'VALIDATION', msg: 'Anbieter unbekannt.' };
  var props = PropertiesService.getScriptProperties();
  var key = String(props.getProperty(pp.keyProp) || '').trim();
  if (!key) return { ok: false, code: 'NOT_CONFIGURED', msg: 'Kein Schlüssel für ' + pp.name + ' hinterlegt.' };
  var base = String(props.getProperty(pp.baseProp) || '').trim() || (pp.name === 'gemini' ? ApiLlm_geminiBase_(props) : '');
  if (!base) return { ok: false, code: 'NOT_CONFIGURED', msg: 'Keine Basis-URL für ' + pp.name + ' hinterlegt.' };
  var url = base.replace(/\/+$/, '') + '/models';
  var headers = pp.name === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key };
  var status = 0, body = '', error = '', errorMessage = '', t0 = Date.now();
  try {
    var r = UrlFetchApp.fetch(url, { method: 'get', headers: headers, muteHttpExceptions: true });
    status = Number(r.getResponseCode()) || 0;
    body = String(r.getContentText() || '');
  } catch (e) { error = 'network'; errorMessage = String(e); }
  if (ApiLlm_debugEnabled_(Api_ss_())) ApiLlm_writeDebug_({ task: 'MODEL_LIST', alias: pp.name, model: pp.name, provider: pp.name, attempt: 1, fallback: false, status: status, latencyMs: Date.now() - t0, body: body, error: error, errorMessage: errorMessage });
  if (error) return { ok: false, code: 'NETWORK', msg: 'Abruf fehlgeschlagen (Netzwerk/Timeout).' };
  if (status !== 200) return { ok: false, code: 'UPSTREAM', msg: pp.name + ' antwortet http ' + status + '.' };
  var parsed = LlmCore.parseModelList(pp.name, body);
  if (!parsed.ok) return { ok: false, code: 'UPSTREAM', msg: 'Antwort von ' + pp.name + ' nicht lesbar.' };
  return { ok: true, models: parsed.models };
}

/** FN: model ids of one provider ('litellm' = proxy, 'gemini' = direct, 'openrouter', or custom <NAME>_KEY). Reads persisted ModelCatalog (Firestore) first when !refresh; triggers catalog sync persistence on live fetch. Models only — never keys. */
function api_listModels(provider, refresh) {
  return Api_guardCall_(function () {
    var pp = ApiLlmR_providerProps_(provider);
    if (!pp) return { err: { code: 'VALIDATION', msg: 'Anbietername ungültig (a-z, 0-9, _, max 16 Zeichen).' } };
    var cache = CacheService.getScriptCache();
    var ck = 'models:' + pp.name;
    var ss = Api_ss_();
    if (!refresh) {
      var hit = cache.get(ck);
      if (hit) { try { var d = JSON.parse(hit); d.cached = true; return { data: d }; } catch { /* refetch */ } }
      if (typeof ApiCat_listPersisted_ === 'function') {
        var persisted = ApiCat_listPersisted_(ss, pp.name);
        if (persisted && persisted.models.length) {
          try { cache.put(ck, JSON.stringify(persisted), API_LLMR_MODEL_CACHE_S); } catch (e) { /* best effort */ }
          return { data: persisted };
        }
      }
    }
    var out = pp.name === 'openrouter' && typeof ApiCat_fetchSource_ === 'function'
      ? ApiCat_fetchSource_('openrouter')
      : ApiLlmR_fetchModels_(pp.name);
    if (!out.ok) return { err: { code: out.code, msg: out.msg }, retryable: out.code === 'NETWORK' || out.code === 'UPSTREAM' };
    var syncSummary = null;
    if (typeof ApiCat_syncProviderModels_ === 'function') {
      syncSummary = ApiCat_syncProviderModels_(ss, pp.name, out.models);
    }
    var data = {
      provider: pp.name,
      models: out.models,
      fetchedAt: new Date().toISOString(),
      cached: false,
      persisted: !!(syncSummary && syncSummary.ok)
    };
    try { cache.put(ck, JSON.stringify(data), API_LLMR_MODEL_CACHE_S); } catch (e) { /* cache is best effort */ }
    return { data: data };
  }, 'listModels');
}

/** FN: which providers have a key/base URL configured (names and base URLs only, never key values). */
function api_listProviders() {
  return Api_guardCall_(function () {
    var props = PropertiesService.getScriptProperties().getProperties();
    /** @type {Record<string, boolean>} */ var names = {};
    Object.keys(props).forEach(function (k) { var m = /^(.+)_KEY$/.exec(k); if (m && props[k]) names[m[1].toLowerCase()] = true; });
    var out = Object.keys(names).sort().map(function (n) {
      var pp = ApiLlmR_providerProps_(n);
      return { name: n, keySet: true, baseUrl: pp && props[pp.baseProp] ? String(props[pp.baseProp]) : '' };
    });
    return { data: { providers: out } };
  }, 'listProviders');
}

/** FN: bind/rotate/remove one API key (+ optional base URL) as Script Property <NAME>_KEY / <NAME>_BASE_URL. Empty key removes it. The key itself is never logged or returned. */
function api_setProviderConfig(provider, key, baseUrl) {
  return Api_guardCall_(function () {
    var pp = ApiLlmR_providerProps_(provider);
    if (!pp) return { err: { code: 'VALIDATION', msg: 'Anbietername ungültig (a-z, 0-9, _, max 16 Zeichen).' } };
    var k = String(key || '').trim(), b = String(baseUrl || '').trim();
    if (k && !/^[A-Za-z0-9_.:+=\/-]{8,256}$/.test(k)) return { err: { code: 'VALIDATION', msg: 'Schlüssel enthält unzulässige Zeichen oder ist zu kurz.' } };
    if (b && !/^https:\/\/[A-Za-z0-9_.:-]+(\/[A-Za-z0-9_.:\/-]*)?$/.test(b)) return { err: { code: 'VALIDATION', msg: 'Basis-URL muss https://… sein.' } };
    var props = PropertiesService.getScriptProperties();
    if (k) props.setProperty(pp.keyProp, k); else props.deleteProperty(pp.keyProp);
    if (b) props.setProperty(pp.baseProp, b); else props.deleteProperty(pp.baseProp);
    CacheService.getScriptCache().remove('models:' + pp.name); // a new key/base invalidates the cached model list
    Api_log_('INFO', 'setProviderConfig', 'provider=' + pp.name + ' key=' + (k ? 'set' : 'removed') + ' baseUrl=' + (b ? 'set' : 'removed'), {});
    return { data: { provider: pp.name, keySet: !!k, baseUrl: b } };
  }, 'setProviderConfig');
}

/** FN: current ModelRouting grouped by Task_Key (client view; the tab has no secrets). */
function api_getRouting() {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    var t = Api_readTail_(Api_sheet_(ss, 'ModelRouting'), API_LLM_ROUTING_ROWS);
    var rows = Rules.tableObjects(t);
    /** @type {Record<string, any[]>} */ var byTask = {};
    rows.forEach(function (r) {
      var k = String(r.Task_Key || '').trim();
      if (!k) return;
      (byTask[k] = byTask[k] || []).push({
        order: Number(r.Order) || 0, alias: String(r.Alias || ''), model: String(r.Model || ''), provider: String(r.Provider || ''),
        active: String(r.Active).toUpperCase() === 'TRUE' || r.Active === true, timeoutS: String(r.Timeout_s || ''), maxTokens: String(r.Max_Tokens || ''),
        temperature: String(r.Temperature || ''), priceIn: String(r.Price_In_per_1M || ''), priceOut: String(r.Price_Out_per_1M || '')
      });
    });
    var tasks = Object.keys(byTask).sort().map(function (k) {
      byTask[k].sort(function (a, b) { return a.order - b.order; });
      return { task: k, rows: byTask[k] };
    });
    return { data: { tasks: tasks, knownTasks: API_LLMR_KNOWN_TASKS, taskLabels: API_LLMR_TASK_LABELS } };
  }, 'getRouting');
}

/**
 * FN: replace ALL rows of one Task_Key (one task per call, D144). rows = [{order, alias, model?, provider?, active, timeoutS?, maxTokens?, temperature?, priceIn?, priceOut?}].
 * Aliases must exist in ModelRouting already OR in the live model list (best effort). At least one active row with both prices (D29). opId = idempotency key.
 */
function api_saveRouting(opId, task, rows) {
  return Api_guardCall_(function () {
    if (!ApiCore.idOk(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    task = String(task || '').trim();
    // P2-2: both live model fetches run BEFORE the lock — a slow provider must not block every other sheet op for seconds.
    /** @type {Record<string, boolean>} */ var known = {};
    ['litellm', 'gemini'].forEach(function (p) { // live aliases: the proxy list is the source of truth for "aktuell gültig"
      var m = ApiLlmR_fetchModels_(p);
      if (m.ok) m.models.forEach(function (x) { known[x.id] = true; });
    });
    var saved;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(API_INTERACTIVE_LOCK_WAIT_MS)) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    try {
      var ss = Api_ss_();
      var sh = Api_sheet_(ss, 'ModelRouting');
      var t = Api_readTail_(sh, API_LLM_ROUTING_ROWS);
      var sheetRows = Rules.tableObjects(t);
      /** @type {Record<string, boolean>} */ var allowedTasks = {};
      sheetRows.forEach(function (r) { var k = String(r.Task_Key || '').trim(); if (k) allowedTasks[k] = true; });
      API_LLMR_KNOWN_TASKS.forEach(function (k) { allowedTasks[k] = true; });
      sheetRows.forEach(function (r) { var a = String(r.Alias || '').trim(); if (a) known[a] = true; });
      var inRows = Array.isArray(rows) ? rows : [];
      /* decimal comma is the UI format ("0,4"), so normalise before ANY numeric check (the validator used to see Number("0,4") = NaN) */
      var numOrNull = function (v) { var s = String(v === undefined || v === null ? '' : v).trim().replace(',', '.'); if (s === '') return null; var n = Number(s); return isFinite(n) && n >= 0 ? n : NaN; };
      var edit = { task: task, rows: inRows.map(function (r) {
        r = r || {};
        var active = r.active === true || String(r.active).toUpperCase() === 'TRUE';
        return { alias: String(r.alias || ''), order: Number(r.order), active: active, price: r.priceIn !== undefined && r.priceIn !== '' ? numOrNull(r.priceIn) : (r.price !== undefined ? r.price : '') };
      }) };
      var chk = SettingsCore.validateRoutingEdit(edit, { allowedTasks: Object.keys(allowedTasks), knownAliases: Object.keys(known) });
      if (!chk.ok) return { err: chk.err };
      for (var i = 0; i < inRows.length; i++) { // active rows need both prices (direct provider rows bill via the price table, llm_core pricesOk)
        var r = inRows[i] || {};
        var active = r.active === true || String(r.active).toUpperCase() === 'TRUE';
        var pin = numOrNull(r.priceIn), pout = numOrNull(r.priceOut);
        if (isNaN(pin) || isNaN(pout)) return { err: { code: 'VALIDATION', msg: 'Preis ungültig bei "' + String(r.alias || '') + '".' } };
        if (active && (pin === null || pout === null)) return { err: { code: 'VALIDATION', msg: 'Aktives Modell "' + String(r.alias || '') + '" braucht Ein- und Ausgabepreis (pro 1 Mio. Token).' } };
      }
      var header = t.header;
      var num = function (v) { var n = numOrNull(v); return n === null ? '' : String(n); };
      var newRows = inRows.map(function (r) {
        r = r || {};
        var o = {};
        o.Task_Key = task;
        o.Order = String(Number(r.order));
        o.Alias = ApiCore.safeText(String(r.alias || '').trim(), 128);
        o.Model = ApiCore.safeText(String(r.model || r.alias || '').trim(), 128);
        o.Provider = ApiCore.safeText(String(r.provider || '').trim().toLowerCase(), 16);
        o.Timeout_s = num(r.timeoutS);
        o.Max_Tokens = num(r.maxTokens);
        o.Temperature = num(r.temperature);
        o.Price_In_per_1M = num(r.priceIn);
        o.Price_Out_per_1M = num(r.priceOut);
        o.Active = (r.active === true || String(r.active).toUpperCase() === 'TRUE') ? 'TRUE' : 'FALSE';
        return o;
      });
      var firstRow = sh.getLastRow() - t.rows.length + 1;
      /** @type {number[]} */ var delIdx = [];
      var tkCol = header.indexOf('Task_Key');
      t.rows.forEach(function (r, i) { if (tkCol >= 0 && String(r[tkCol]) === task) delIdx.push(i); });
      delIdx.sort(function (a, b) { return b - a; }).forEach(function (i) { sh.deleteRow(firstRow + i); });
      if (newRows.length) Api_append_(sh, newRows.map(function (o) { return ApiCore.toRow(o, header); }), 'ModelRouting', header);
      ApiJobs_appendRow_(ss, 'ChangeLog', {
        Change_ID: 'CHG_' + String(opId).replace(/[^A-Za-z0-9_.:-]/g, ''), Ts: new Date().toISOString(), Entity: 'model_routing', Entity_ID: task, Action: 'update',
        Before_Json: JSON.stringify(sheetRows.filter(function (r) { return String(r.Task_Key) === task; })), After_Json: JSON.stringify(newRows),
        Source: 'user', Proposal_ID: '', Reason: 'Einstellungen: Modell-Routing ' + task
      });
      Api_log_('INFO', 'saveRouting', task + ' -> ' + newRows.length + ' Zeilen', { task: task });
      saved = { data: { task: task, rows: newRows.length } };
    } finally {
      try { lock.releaseLock(); } catch (e) { /* not held */ }
    }
    /* P5-4: price drift vs. the model catalog, best effort AFTER the lock is released (the check takes its own lock). It only flags (DataQuality) and can never fail or delay the save. */
    try { ApiCat_driftCheck_(Api_ss_(), API_INTERACTIVE_LOCK_WAIT_MS); } catch (e) { Api_log_('WARN', 'saveRouting', 'drift check failed: ' + String(e)); }
    return saved;
  }, 'saveRouting');
}
