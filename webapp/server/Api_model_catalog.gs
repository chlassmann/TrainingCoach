// P5 model catalog adapter (Apps Script): live price/limit metadata per model (api_modelMeta, used by the routing editor prefill),
// the monthly catalog_sync job (ModelCatalog tab, TAB-40) and the price-drift check (ModelRouting vs catalog -> DataQuality).
// Pure logic lives in CatalogCore (catalog_core.js); LlmCore.parseModelList parses the three payload shapes.
//
// SOURCES (cascade, first source stating a field wins): the model's own provider (litellm = proxy /model/info, gemini = /models, limits only)
// -> OpenRouter public /api/v1/models (no key; prices in USD per token) -> gemini /models for gemini-* ids behind the proxy.
// PRICES: sources state USD. They become EUR only with a usable Config.usd_eur (never guessed): without it api_modelMeta returns limits only
// and catalog rows stay USD (drift is then skipped, see CatalogCore.detectDrift).
// LOCKING: every network fetch happens BEFORE the script lock (P2-2 pattern); the upsert and the DataQuality append are separate short lock
// sections that never nest. A failing or busy drift check never blocks a routing save.
// CACHE: per model (ScriptCache entries are limited to ~100 KB, a provider list is not), 6 h = the CacheService maximum.
var API_CAT_WINDOW_ROWS = 1500;
var API_CAT_ROUTING_ROWS = 400;
var API_CAT_DQ_ROWS = 800;
var API_CAT_CACHE_S = 21600;
var API_CAT_MAX_ROWS_PER_PROVIDER = 300;
var API_CAT_MAX_MODELS = 5000;
var API_CAT_LOCK_WAIT_MS = 30000;
var API_CAT_OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';
var API_CAT_TRIGGER_FN = 'catalogSyncTick';

/** GET with muteHttpExceptions. @returns {{ok:boolean, body?:string, code?:string, msg?:string}} */
function ApiCat_get_(url, headers) {
  var status = 0, body = '';
  try {
    var r = UrlFetchApp.fetch(url, { method: 'get', headers: headers || {}, muteHttpExceptions: true });
    status = Number(r.getResponseCode()) || 0;
    body = String(r.getContentText() || '');
  } catch (e) { return { ok: false, code: 'NETWORK', msg: 'Abruf fehlgeschlagen (Netzwerk/Timeout).' }; }
  if (status !== 200) return { ok: false, code: 'UPSTREAM', msg: 'http ' + status };
  return { ok: true, body: body };
}

/**
 * One metadata source as parsed model list. litellm/gemini need their Script Property key (+ base URL), openrouter needs nothing.
 * @param {string} src 'litellm'|'gemini'|'openrouter' @returns {{ok:boolean, source:string, models?:any[], code?:string, msg?:string}}
 */
function ApiCat_fetchSource_(src) {
  var url, headers = {};
  if (src === 'openrouter') {
    url = API_CAT_OPENROUTER_URL;
  } else {
    var pp = ApiLlmR_providerProps_(src);
    var props = PropertiesService.getScriptProperties();
    var key = pp ? String(props.getProperty(pp.keyProp) || '').trim() : '';
    if (!pp || !key) return { ok: false, source: src, code: 'NOT_CONFIGURED', msg: 'Kein Schlüssel für ' + src + ' hinterlegt.' };
    var base = String(props.getProperty(pp.baseProp) || '').trim() || (src === 'gemini' ? ApiLlm_geminiBase_(props) : '');
    if (!base) return { ok: false, source: src, code: 'NOT_CONFIGURED', msg: 'Keine Basis-URL für ' + src + ' hinterlegt.' };
    base = base.replace(/\/+$/, '');
    if (src === 'gemini') { url = base + '/models?pageSize=1000'; headers = { 'x-goog-api-key': key }; }
    else { url = base + '/model/info'; headers = { Authorization: 'Bearer ' + key }; }
  }
  var got = ApiCat_get_(url, headers);
  if (!got.ok) return { ok: false, source: src, code: got.code, msg: src + ': ' + got.msg };
  var parsed = LlmCore.parseModelList(src, got.body, { max: API_CAT_MAX_MODELS });
  if (!parsed.ok) return { ok: false, source: src, code: 'UPSTREAM', msg: 'Antwort von ' + src + ' nicht lesbar.' };
  return { ok: true, source: src, models: parsed.models };
}

/** usd_eur from Config (optional key; undefined when absent/invalid - never defaulted). */
function ApiCat_usdEur_(ss) { return ApiConfig_num_(ApiConfig_read_(ss), 'usd_eur'); }

/** Read persisted ModelCatalog rows for one provider (used by api_listModels when refresh is false). */
function ApiCat_listPersisted_(ss, prov) {
  try {
    var sh = ss.getSheetByName('ModelCatalog');
    if (!sh || sh.getLastRow() < 2) return null;
    var t = ApiJobs_readTable_(sh, API_CAT_WINDOW_ROWS);
    var p = String(prov || '').trim().toLowerCase();
    var matched = t.rows.filter(function (r) {
      return String(r.Provider || '').trim().toLowerCase() === p && String(r.Model || '').trim() !== '';
    });
    if (!matched.length) return null;
    var latestFetchedAt = '';
    var models = matched.map(function (r) {
      var fa = String(r.Fetched_At || '');
      if (fa > latestFetchedAt) latestFetchedAt = fa;
      var item = { id: String(r.Model || '').trim() };
      if (r.Context_Length !== '' && r.Context_Length !== undefined) item.context = Number(r.Context_Length);
      if (r.Max_Completion_Tokens !== '' && r.Max_Completion_Tokens !== undefined) item.maxCompletion = Number(r.Max_Completion_Tokens);
      if (r.Price_In_per_1M !== '' && r.Price_In_per_1M !== undefined) item.priceIn1M = Number(r.Price_In_per_1M);
      if (r.Price_Out_per_1M !== '' && r.Price_Out_per_1M !== undefined) item.priceOut1M = Number(r.Price_Out_per_1M);
      return item;
    });
    return { provider: p, models: models, fetchedAt: latestFetchedAt || new Date().toISOString(), cached: true, persisted: true };
  } catch (e) {
    return null;
  }
}

/** Read one persisted ModelCatalog row for api_modelMeta when currency matches current Config.usd_eur. */
function ApiCat_findPersisted_(ss, prov, model, usdEur) {
  try {
    var sh = ss.getSheetByName('ModelCatalog');
    if (!sh || sh.getLastRow() < 2) return null;
    var t = ApiJobs_readTable_(sh, API_CAT_WINDOW_ROWS);
    var p = String(prov || '').trim().toLowerCase();
    var wn = CatalogCore.normId(model);
    var want = String(model || '').trim().toLowerCase();
    var row = t.rows.filter(function (r) {
      return String(r.Provider || '').trim().toLowerCase() === p &&
        (String(r.Model || '').trim().toLowerCase() === want || CatalogCore.normId(r.Model) === wn);
    })[0];
    if (!row) return null;
    // Never serve a stored USD row when Config.usd_eur is now configured (or EUR row when usd_eur was removed)
    var cur = String(row.Currency || '').trim().toUpperCase();
    if (usdEur && cur === 'USD') return null;
    if (!usdEur && cur === 'EUR') return null;
    var hasMeta = row.Context_Length !== '' || row.Max_Completion_Tokens !== '' || row.Price_In_per_1M !== '' || row.Price_Out_per_1M !== '';
    if (!hasMeta) return null;
    var out = {
      ok: true,
      source: String(row.Source || 'database'),
      fetchedAt: String(row.Fetched_At || new Date().toISOString()),
      currency: cur === 'EUR' ? 'EUR' : '',
      cached: true,
      persisted: true
    };
    if (row.Context_Length !== '' && row.Context_Length !== undefined) out.context = Number(row.Context_Length);
    if (row.Max_Completion_Tokens !== '' && row.Max_Completion_Tokens !== undefined) out.maxCompletion = Number(row.Max_Completion_Tokens);
    if (cur === 'EUR') {
      if (row.Price_In_per_1M !== '' && row.Price_In_per_1M !== undefined) out.priceIn1M = Number(row.Price_In_per_1M);
      if (row.Price_Out_per_1M !== '' && row.Price_Out_per_1M !== undefined) out.priceOut1M = Number(row.Price_Out_per_1M);
    } else if (cur === 'USD') {
      out.note = 'Preise nicht übernommen: Config-Key usd_eur fehlt (kein geschätzter Kurs).';
    }
    return out;
  } catch (e) {
    return null;
  }
}

/** Upsert normalized CatalogCore rows into ModelCatalog (best effort, short lock, never logs to AppLog unless called from full sync). */
function ApiCat_persistRows_(ss, incomingRows, runDrift) {
  if (!incomingRows || !incomingRows.length) return { ok: true, inserted: 0, updated: 0, unchanged: 0 };
  var sh = ss.getSheetByName('ModelCatalog');
  if (!sh) return { ok: false, code: 'SCHEMA' };
  var res = ApiJobs_withLock_(function () {
    var t = ApiJobs_readTable_(sh, API_CAT_WINDOW_ROWS);
    var plan = CatalogCore.planUpsert(t.rows, incomingRows);
    ApiCat_applyPlan_(ss, sh, t, plan);
    return plan;
  }, API_CAT_LOCK_WAIT_MS);
  if (res.busy) return { ok: false, code: 'LOCK_BUSY' };
  if (runDrift && (res.inserts.length || res.updates.length)) {
    try { ApiCat_driftCheck_(ss, API_CAT_LOCK_WAIT_MS); } catch (e) { /* best effort */ }
  }
  return { ok: true, inserted: res.inserts.length, updated: res.updates.length, unchanged: res.unchanged };
}

/** Triggered on LLM model list fetch: enriches provider models with OpenRouter pricing when reachable and persists to ModelCatalog. */
function ApiCat_syncProviderModels_(ss, prov, providerModels) {
  try {
    if (!ss || !ss.getSheetByName('ModelCatalog') || !Array.isArray(providerModels) || !providerModels.length) return null;
    var usdEur = ApiCat_usdEur_(ss);
    var now = new Date().toISOString();
    var or = prov === 'openrouter' ? { ok: true, models: providerModels } : ApiCat_fetchSource_('openrouter');
    var rows = [];
    providerModels.slice(0, API_CAT_MAX_ROWS_PER_PROVIDER).forEach(function (mm) {
      var id = String(mm && mm.id || '').trim();
      if (!id || /^[=+@\t\r-]/.test(id)) return;
      var sources = [{ source: prov, models: providerModels }];
      if (or.ok && prov !== 'openrouter') sources.push({ source: 'openrouter', models: or.models });
      var meta = CatalogCore.mergeMeta(sources, id);
      if (meta) {
        rows.push(CatalogCore.toRow(prov, id, meta, usdEur, now));
      } else {
        rows.push({
          Model: id,
          Provider: String(prov).toLowerCase(),
          Context_Length: '',
          Max_Completion_Tokens: '',
          Price_In_per_1M: '',
          Price_Out_per_1M: '',
          Currency: '',
          Source: String(prov),
          Fetched_At: now
        });
      }
    });
    return ApiCat_persistRows_(ss, rows, true);
  } catch (e) {
    return null;
  }
}

/**
 * FN: live metadata of one model for the routing editor. Never throws to the client: failures are {ok:false, code, msg} data.
 * Checks ScriptCache and persisted ModelCatalog (Firestore) first so repeated lookups never refetch externally; persists new lookups into ModelCatalog.
 * Prices are EUR per 1M tokens (ModelRouting is EUR) and only present when Config.usd_eur is set.
 * @param {string} provider '' = LiteLLM proxy @param {string} model @param {number=} taskMaxTokens the row's task default Max_Tokens (optional) @returns {{ok:boolean, priceIn1M?:number, priceOut1M?:number, context?:number, maxCompletion?:number, source?:string, fetchedAt?:string, currency?:string, cached?:boolean, persisted?:boolean, note?:string, code?:string, msg?:string}}
 */
function api_modelMeta(provider, model, taskMaxTokens) {
  return Api_guardCall_(function () {
    var prov = String(provider || '').trim().toLowerCase() || 'litellm';
    var m = String(model || '').trim();
    if (!/^[a-z][a-z0-9_]{0,15}$/.test(prov) || !m || m.length > 120) return { data: { ok: false, code: 'VALIDATION', msg: 'Anbieter oder Modell ungültig.' } };
    var ss = Api_ss_();
    var usdEur = ApiCat_usdEur_(ss);
    var cache = CacheService.getScriptCache();
    var ck = 'meta:' + prov + ':' + CatalogCore.normId(m) + ':' + String(usdEur || 'x'); /* the rate is part of the key: a changed/added usd_eur must not serve stale prices */
    var hit = cache.get(ck);
    var withPrefill = function (d) {
      if (d && d.ok) d.prefill = CatalogCore.prefill({ priceIn1M: d.priceIn1M, priceOut1M: d.priceOut1M, maxCompletion: d.maxCompletion }, Number(taskMaxTokens) > 0 ? Number(taskMaxTokens) : undefined);
      return d;
    };
    if (hit) { try { var d = JSON.parse(hit); d.cached = true; return { data: withPrefill(d) }; } catch (e) { /* refetch */ } }
    var persisted = ApiCat_findPersisted_(ss, prov, m, usdEur);
    if (persisted) {
      try { cache.put(ck, JSON.stringify(persisted), API_CAT_CACHE_S); } catch (e) { /* best effort */ }
      return { data: withPrefill(persisted) };
    }
    var out;
    try { out = ApiCat_lookup_(prov, m); } catch (e) { out = { ok: false, code: 'INTERNAL', msg: 'Modellmetadaten nicht abrufbar.' }; }
    if (out.ok) {
      try { cache.put(ck, JSON.stringify(out), API_CAT_CACHE_S); } catch (e) { /* cache is best effort */ }
    }
    return { data: withPrefill(out) };
  }, 'modelMeta');
}

/** Cascade lookup, no cache. Persists discovered metadata into ModelCatalog (Firestore) so future reads come from DB. @returns {any} api_modelMeta payload */
function ApiCat_lookup_(prov, model) {
  var names = [];
  if (prov === 'litellm' || prov === 'gemini') names.push(prov); // own provider first (gemini: limits only)
  names.push('openrouter');
  if (prov === 'litellm' && /^gemini/.test(CatalogCore.normId(model))) names.push('gemini'); // limits for a gemini id behind the proxy
  var sources = [], errors = [];
  names.forEach(function (n) {
    var s = ApiCat_fetchSource_(n);
    if (s.ok) sources.push({ source: n, models: s.models }); else errors.push(n + ': ' + s.code);
  });
  var meta = CatalogCore.mergeMeta(sources, model);
  if (!meta) return { ok: false, code: sources.length ? 'NOT_FOUND' : 'UPSTREAM', msg: sources.length ? 'Modell in keiner Katalogquelle gefunden.' : 'Keine Katalogquelle erreichbar (' + errors.join(', ') + ').' };
  var now = new Date().toISOString();
  var ss = Api_ss_();
  var row = CatalogCore.toRow(prov, model, meta, ApiCat_usdEur_(ss), now);
  if (!/^[=+@\t\r-]/.test(String(model))) {
    try { ApiCat_persistRows_(ss, [row], false); } catch (e) { /* best effort DB persistence */ }
  }
  var out = { ok: true, source: meta.source, fetchedAt: now, currency: String(row.Currency) };
  if (row.Context_Length !== '') out.context = Number(row.Context_Length);
  if (row.Max_Completion_Tokens !== '') out.maxCompletion = Number(row.Max_Completion_Tokens);
  if (row.Currency === 'EUR') {
    if (row.Price_In_per_1M !== '') out.priceIn1M = Number(row.Price_In_per_1M);
    if (row.Price_Out_per_1M !== '') out.priceOut1M = Number(row.Price_Out_per_1M);
  } else if (row.Currency === 'USD') {
    out.currency = '';
    out.note = 'Preise nicht übernommen: Config-Key usd_eur fehlt (kein geschätzter Kurs).';
  }
  return out;
}

/** Writes rows of one tab: inserts appended, updates rewritten in place (key = Provider|Model). Caller holds the lock. */
function ApiCat_applyPlan_(ss, sh, t, plan) {
  var rowOf = {};
  t.rows.forEach(function (r, i) {
    var k = String(r.Provider || '').trim().toLowerCase() + '|' + String(r.Model || '').trim().toLowerCase();
    rowOf[k] = t.firstRow + i;
  });
  if (plan.inserts.length) ApiJobs_appendRows_(ss, 'ModelCatalog', plan.inserts);
  plan.updates.forEach(function (u) {
    var row = rowOf[String(u.key).toLowerCase()];
    if (row === undefined) return;
    var values = t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(u.values[h]), 50000); });
    Api_writeRowValues_(sh, 'ModelCatalog', t.header, row, values);
  });
}

/**
 * Drift check ModelRouting vs ModelCatalog -> DataQuality rows (deduped, see CatalogCore.driftRows). Best effort: never throws, never blocks a save.
 * Takes its own short lock. @returns {{ok:boolean, flagged:number, appended:number, skipped:number, busy?:boolean, msg?:string}}
 */
function ApiCat_driftCheck_(ss, lockWaitMs) {
  try {
    var routing = ApiJobs_readTable_(Api_sheet_(ss, 'ModelRouting'), API_CAT_ROUTING_ROWS).rows;
    var catalog = ApiJobs_readTable_(Api_sheet_(ss, 'ModelCatalog'), API_CAT_WINDOW_ROWS).rows;
    var d = CatalogCore.detectDrift(routing, catalog);
    var appended = 0;
    if (d.findings.length) {
      var res = ApiJobs_withLock_(function () {
        var dq = ApiJobs_readTable_(Api_sheet_(ss, 'DataQuality'), API_CAT_DQ_ROWS).rows;
        var rows = CatalogCore.driftRows(d.findings, dq, new Date().toISOString());
        ApiJobs_appendRows_(ss, 'DataQuality', rows);
        return { n: rows.length };
      }, lockWaitMs || API_CAT_LOCK_WAIT_MS);
      if (res.busy) return { ok: false, busy: true, flagged: d.findings.length, appended: 0, skipped: d.skipped.length, msg: 'Lock belegt' };
      appended = res.n;
    }
    d.skipped.forEach(function (s) { console.log('catalog drift skipped: ' + s.task + '|' + s.order + ' ' + s.model + ' - ' + s.reason); });
    return { ok: true, flagged: d.findings.length, appended: appended, skipped: d.skipped.length };
  } catch (e) {
    Api_log_('WARN', 'catalog_drift', 'Drift-Check fehlgeschlagen: ' + String(e && e.message ? e.message : e), {});
    return { ok: false, flagged: 0, appended: 0, skipped: 0, msg: String(e && e.message ? e.message : e) };
  }
}

/**
 * The sync itself (job + menu): fetch all sources (no lock) -> upsert ModelCatalog (own lock) -> drift check (own lock).
 * Idempotent: a second run on the same day changes no row. @returns {{ok:boolean, code?:string, msg?:string, permanent?:boolean, inserted?:number, updated?:number, unchanged?:number, errors?:string[], drift?:any, currency?:string}}
 */
function ApiCat_sync_(ss) {
  var usdEur = ApiCat_usdEur_(ss);
  var own = [], errors = [];
  ['litellm', 'gemini'].forEach(function (n) {
    var s = ApiCat_fetchSource_(n);
    if (s.ok) own.push({ source: n, models: s.models }); else errors.push(n + ': ' + s.code + (s.code === 'NOT_CONFIGURED' ? '' : ' ' + s.msg));
  });
  if (!own.length) return { ok: false, code: 'NOT_CONFIGURED', msg: 'Kein Anbieter (litellm/gemini) erreichbar oder konfiguriert: ' + errors.join('; '), permanent: errors.every(function (e) { return /NOT_CONFIGURED/.test(e); }) };
  var or = ApiCat_fetchSource_('openrouter');
  if (!or.ok) errors.push('openrouter: ' + or.code + ' ' + or.msg);
  var now = new Date().toISOString();
  var incoming = [];
  own.forEach(function (o) {
    var rows = [];
    o.models.forEach(function (mm) {
      if (/^[=+@\t\r-]/.test(String(mm.id))) return; /* leading formula chars: safeText would store a literal apostrophe and the key never matches again */
      var sources = [{ source: o.source, models: o.models }];
      if (or.ok) sources.push({ source: 'openrouter', models: or.models });
      var meta = CatalogCore.mergeMeta(sources, mm.id);
      if (meta) rows.push(CatalogCore.toRow(o.source, mm.id, meta, usdEur, now));
    });
    incoming = incoming.concat(rows.slice(0, API_CAT_MAX_ROWS_PER_PROVIDER));
  });
  var sh;
  try { sh = Api_sheet_(ss, 'ModelCatalog'); } catch (e) { return { ok: false, code: 'SCHEMA', msg: 'Tab ModelCatalog fehlt - Schema-Kit ausführen.', permanent: true }; }
  var res = ApiJobs_withLock_(function () {
    var t = ApiJobs_readTable_(sh, API_CAT_WINDOW_ROWS);
    var plan = CatalogCore.planUpsert(t.rows, incoming);
    ApiCat_applyPlan_(ss, sh, t, plan);
    return plan;
  }, API_CAT_LOCK_WAIT_MS);
  if (res.busy) return { ok: false, code: 'LOCK_BUSY', msg: 'Script-Lock belegt.', permanent: false };
  var drift = ApiCat_driftCheck_(ss);
  var out = { ok: true, inserted: res.inserts.length, updated: res.updates.length, unchanged: res.unchanged, errors: errors, drift: drift, currency: usdEur ? 'EUR' : 'USD' };
  Api_log_('INFO', 'catalog_sync', 'catalog_sync: +' + out.inserted + ' ~' + out.updated + ' =' + out.unchanged + ', Drift ' + drift.flagged + ', Währung ' + out.currency, {});
  return out;
}

/** Job executor (AgentsCore.executeJob -> env.catalogSync). @returns {{ok:boolean, resultRef?:string, error?:string, permanent?:boolean}} */
function ApiCat_runJob_(ss, job) {
  var r;
  try { r = ApiCat_sync_(ss); } catch (e) { return { ok: false, error: 'INTERNAL: ' + String(e && e.message ? e.message : e), permanent: false }; }
  if (!r.ok) return { ok: false, error: String(r.code) + ': ' + String(r.msg), permanent: r.permanent === true };
  return { ok: true, resultRef: 'CATALOG_SYNC_' + String(job.Job_ID), inserted: r.inserted, updated: r.updated, unchanged: r.unchanged, drift: r.drift.flagged, currency: r.currency };
}

/** Time-trigger handler: enqueues this month's catalog_sync (idempotent by opId; the jobs worker runs it). */
function catalogSyncTick() {
  var ym = Utilities.formatDate(new Date(), Api_ss_().getSpreadsheetTimeZone(), 'yyyy-MM');
  var res = ApiJobs_enqueue_('catalog_sync', {}, 'catalog-sync-' + ym, false, undefined, API_CAT_LOCK_WAIT_MS);
  if (!res.ok) Api_log_('WARN', 'catalog_sync', 'Monats-Enqueue fehlgeschlagen: ' + String(res.code || res.msg), {});
  return res;
}

/** Editor/menu entry: installs the monthly trigger (1st of the month, 04:xx). Replaces an existing one. */
function catalogSyncInstallTrigger() {
  catalogSyncRemoveTrigger();
  ScriptApp.newTrigger(API_CAT_TRIGGER_FN).timeBased().onMonthDay(1).atHour(4).create();
  console.log('catalogSyncInstallTrigger: ' + API_CAT_TRIGGER_FN + ' monatlich (1., 04 Uhr) installiert');
}

/** Editor entry: removes the monthly trigger. */
function catalogSyncRemoveTrigger() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === API_CAT_TRIGGER_FN) { ScriptApp.deleteTrigger(t); n++; } });
  console.log('catalogSyncRemoveTrigger: ' + n + ' entfernt');
  return n;
}

/** Menu backend (Admin_menu.gs -> menuCatalogSync): runs the sync right now and reports in German. @returns {string} */
function menuCatalogSync_() {
  var r = ApiCat_sync_(Api_ss_());
  if (!r.ok) return 'Modellkatalog: ' + String(r.msg);
  var msg = 'Modellkatalog: ' + r.inserted + ' neu, ' + r.updated + ' aktualisiert, ' + r.unchanged + ' unverändert (Preise in ' + r.currency + ').';
  if (r.currency === 'USD') msg += ' Config-Key usd_eur fehlt: kein Preisvergleich, keine EUR-Preise.';
  else msg += ' Preisabweichungen >20 %: ' + r.drift.flagged + ' (neu in DataQuality: ' + r.drift.appended + ').';
  if (r.errors.length) msg += ' Hinweise: ' + r.errors.join('; ');
  return msg;
}
