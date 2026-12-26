// MIG-40 Apps Script adapter of the LLM gateway (05 section 3). I/O ONLY: all logic is LlmCore (llm_core.js -> dist/LlmCore.gs).
// Reuses Api.gs helpers (Api_ss_, Api_sheet_, Api_readTail_, Api_append_, Api_log_; one shared Apps Script global scope). All helpers start with ApiLlm_.
// Secrets: Script properties LITELLM_BASE_URL and LITELLM_KEY (+ optional GEMINI_KEY, GEMINI_BASE_URL for ModelRouting.Provider = gemini) only. Request headers, prompts and raw responses never go to Cloud Logging; raw responses stay only in the short-lived debug cache while llm_debug=TRUE.
// Client endpoint: api_llmDebug (owner-only, returns cached raw responses only while llm_debug=TRUE). Editor entries: llmLog (real proxy check), llmGeminiProbe (real Gemini check, books usage rows), llmBudgetLog.
// Config keys read (STRICT, no code defaults — a missing key throws CONFIG_MISSING via Api_configRequired_): llm_budget_eur, llm_warn_pct;
// usd_eur (USD->EUR rate) stays optional (undefined allowed; without it the proxy cost header is ignored and the price table is used); llm_debug is optional and defaults to FALSE.
var API_LLM_ROUTING_ROWS = 300;
var API_LLM_USAGE_WINDOW_ROWS = 3000; // month-to-date window (~22 sessions/month x a few calls)
var API_LLM_DEBUG_BODY_MAX = 40000;
var API_LLM_DEBUG_CONTEXT_MAX = 30000;
var API_LLM_BACKGROUND_LOCK_WAIT_MS = typeof API_BACKGROUND_LOCK_WAIT_MS === 'number' ? API_BACKGROUND_LOCK_WAIT_MS : 8000;
var API_LLM_DEBUG_CACHE_KEY = 'llmDebugEntries';
var API_LLM_DEBUG_CACHE_TTL_S = 3600;
var API_LLM_DEBUG_CACHE_ENTRIES = 20;

/** Budget month 'yyyy-MM' of an instant in the SHEET timezone (same calendar as Review_Month / ApiJobs_todayIso_; no UTC month key). */
function ApiLlm_monthKey_(ss, d) { return Utilities.formatDate(d, ss.getSpreadsheetTimeZone(), 'yyyy-MM'); }
/** Month-of-instant function for LlmCore.monthSpend (usage rows carry UTC ISO timestamps). */
function ApiLlm_monthOf_(ss) { return function (d) { return ApiLlm_monthKey_(ss, d); }; }

function ApiLlm_debugEnabled_(ss) {
  return ApiConfig_bool_(ApiConfig_read_(ss), 'llm_debug');
}

function ApiLlm_writeDebug_(evt) {
  var now = new Date().toISOString();
  var raw = String(evt.body || ''), body = raw.slice(0, API_LLM_DEBUG_BODY_MAX);
  var status = Number(evt.status) || 0;
  var ctx = {
    kind: 'llm_response', version: 1, id: 'DBG_' + now + '_' + Math.floor(Math.random() * 1e6), ts: now,
    task: String(evt.task || '').slice(0, 100), jobId: String(evt.jobId || '').slice(0, 100), opId: String(evt.opId || '').slice(0, 100), promptId: String(evt.promptId || '').slice(0, 100),
    alias: String(evt.alias || '').slice(0, 200), model: String(evt.model || '').slice(0, 200), provider: String(evt.provider || '').slice(0, 50),
    attempt: Number(evt.attempt) || 1, fallback: !!evt.fallback, status: status, latencyMs: Number(evt.latencyMs) || 0,
    error: String(evt.error || '').slice(0, 50), errorMessage: String(evt.errorMessage || '').slice(0, 2000),
    body: body, bodyChars: raw.length, bodyTruncated: raw.length > body.length
  };
  var serialized = JSON.stringify(ctx);
  if (serialized.length > API_LLM_DEBUG_CONTEXT_MAX) {
    var remove = serialized.length - API_LLM_DEBUG_CONTEXT_MAX + 100;
    ctx.body = ctx.body.slice(0, Math.max(0, ctx.body.length - remove));
    ctx.bodyTruncated = true;
  }
  try {
    var cache = CacheService.getScriptCache();
    var ids = [];
    try {
      var stored = JSON.parse(cache.get(API_LLM_DEBUG_CACHE_KEY) || '[]');
      if (Array.isArray(stored)) ids = stored.filter(function (id) { return typeof id === 'string'; });
    } catch (_) {}
    var previousIds = ids.slice();
    ids.push(ctx.id);
    ids = ids.slice(-API_LLM_DEBUG_CACHE_ENTRIES);
    cache.put(API_LLM_DEBUG_CACHE_KEY + ':' + ctx.id, JSON.stringify(ctx), API_LLM_DEBUG_CACHE_TTL_S);
    cache.put(API_LLM_DEBUG_CACHE_KEY, JSON.stringify(ids), API_LLM_DEBUG_CACHE_TTL_S);
    var evicted = previousIds.filter(function (id) { return ids.indexOf(id) < 0; }).map(function (id) { return API_LLM_DEBUG_CACHE_KEY + ':' + id; });
    if (evicted.length) cache.removeAll(evicted);
  } catch (e) {
    Api_log_('WARN', 'llm_debug_cache', 'debug entry not cached: ' + String(e).slice(0, 120), { id: ctx.id });
  }
  var metadata = Object.assign({}, ctx);
  delete metadata.body;
  delete metadata.errorMessage;
  var summary = 'LLM ' + ctx.task + ' · ' + ctx.model + ' · HTTP ' + (status || 'Netzwerk') + ' · ' + ctx.latencyMs + ' ms';
  Api_log_(status >= 400 || status === 0 ? 'WARN' : 'INFO', 'llm_debug', summary, metadata);
}

/** llm_debug only: why a 200 answer failed the schema check (validator paths, never values). One WARN per failed answer. */
function ApiLlm_logSchemaFail_(evt) {
  var errs = (evt.errors || []).map(function (e) { return String(e).slice(0, 120); });
  Api_log_('WARN', 'llm_schema_fail', 'LLM ' + evt.task + ' · ' + evt.alias + ' · Schema ungültig (' + evt.errorCount + '): ' + errs.join(' | ').slice(0, 600), {
    task: String(evt.task || ''), jobId: String(evt.jobId || ''), opId: String(evt.opId || ''), promptId: String(evt.promptId || ''), alias: String(evt.alias || ''),
    attempt: Number(evt.attempt) || 1, fallback: !!evt.fallback, repair: !!evt.repair, chars: Number(evt.chars) || 0, errorCount: Number(evt.errorCount) || 0
  });
}

function api_llmDebug() {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    if (!ApiLlm_debugEnabled_(ss)) return { data: { enabled: false, entries: [] } };
    var entries = [];
    try {
      var cache = CacheService.getScriptCache();
      var stored = JSON.parse(cache.get(API_LLM_DEBUG_CACHE_KEY) || '[]');
      var ids = Array.isArray(stored) ? stored.filter(function (id) { return typeof id === 'string'; }).slice(-API_LLM_DEBUG_CACHE_ENTRIES) : [];
      ids.forEach(function (id) {
        try {
          var ctx = JSON.parse(cache.get(API_LLM_DEBUG_CACHE_KEY + ':' + id) || 'null');
          if (ctx && ctx.kind === 'llm_response' && ctx.version === 1 && ctx.id === id) entries.push(ctx);
        } catch (_) {}
      });
    } catch (e) {
      Api_log_('WARN', 'llm_debug_cache', 'debug entries unavailable: ' + String(e).slice(0, 120), {});
    }
    return { data: { enabled: true, entries: entries } };
  }, 'llmDebug');
}

/**
 * Gateway entry for server code. @param {{task:string, messages:Array, tools?:Array, schema?:{name:string, schema:object}, jobId?:string, opId?:string, promptId?:string, promptVersion?:number, sync?:boolean, maxTotalMs?:number}} req
 * @returns {{ok:boolean, content?:string, parsed?:*, toolCalls?:Array, usage?:object, costEur?:number, modelUsed?:string, fallbackUsed?:boolean, latencyMs?:number, repairUsed?:boolean, code?:string}}
 * Writes one LlmUsage row per HTTP attempt (also failed ones); a BUDGET refusal makes no call and writes no row.
 */
function ApiLlm_call_(req) {
  var props = PropertiesService.getScriptProperties();
  var baseUrl = props.getProperty('LITELLM_BASE_URL'), key = props.getProperty('LITELLM_KEY');
  if ((!baseUrl || !key) && !props.getProperty('GEMINI_KEY')) return { ok: false, code: 'NOT_CONFIGURED' }; // proxy rows need LITELLM_*, Gemini rows GEMINI_KEY: LlmCore skips unconfigured rows
  var ss = Api_ss_();
  var cfg = ApiLlm_config_(ss);
  var routing = Rules.tableObjects(Api_readTail_(Api_sheet_(ss, 'ModelRouting'), API_LLM_ROUTING_ROWS));
  var month = ApiLlm_monthKey_(ss, new Date());
  var spend = LlmCore.monthSpend(ApiLlm_usageRows_(ss), month, ApiLlm_monthOf_(ss));
  var out = ApiLlm_run_(cfg, routing, spend, req);
  try { ApiLlm_writeUsage_(ss, out.usageRows); } catch (e) { Api_log_('ERROR', 'llm_usage_write', 'usage rows not written: ' + String(e).slice(0, 120), { task: req.task, rows: out.usageRows.length }); } // the call is already billed: never throw it away
  if (out.warnings && out.warnings.length) Api_log_('WARN', 'llm_timeout_default', out.warnings.join(' | ').slice(0, 300), { task: req.task }); /* P1-2: a blank route Timeout_s was defaulted — fix the ModelRouting cell or set llm_timeout_default_s */
  var rejected = out.usageRows.filter(function (u) { return u.Cost_Source === 'price_table_header_rejected'; }).length;
  if (rejected) Api_log_('WARN', 'llm_cost_header', 'proxy cost header rejected, token estimate used', { task: req.task, rows: rejected }); // metadata only
  if (!out.result.ok && out.result.code !== 'NO_ROUTE') Api_log_(out.result.code === 'BUDGET' || out.result.code === 'NOT_CONFIGURED' ? 'WARN' : 'ERROR', 'llm_' + req.task, 'call failed ' + out.result.code + (out.result.status ? ' (HTTP ' + out.result.status + (out.result.reason ? ': ' + out.result.reason : '') + ')' : ''), { task: req.task, rows: out.usageRows.length, status: out.result.status, reason: out.result.reason }); // metadata only
  return out.result;
}

/**
 * Native Gemini base URL (P3-2): Property GEMINI_BASE_URL wins, else the strict Config key gemini_base_url (seeded), else the
 * last-resort literal WITH a WARN log — never a silent default. An old value ending in /openai (OpenAI-compatible path, 404 on
 * generateContent) is stripped. @param {any} props @param {string=} cfgBaseUrl the Config value (ApiLlm_config_.geminiBaseUrl); read here when omitted
 */
function ApiLlm_geminiBase_(props, cfgBaseUrl) {
  var strip = function (u) { return String(u).trim().replace(/\/+$/, '').replace(/\/openai$/, ''); };
  var fromProps = String(props.getProperty('GEMINI_BASE_URL') || '').trim();
  if (fromProps) return strip(fromProps);
  var fromCfg = cfgBaseUrl !== undefined ? String(cfgBaseUrl) : (typeof Api_ss_ === 'function' ? ApiConfig_str_(ApiConfig_read_(Api_ss_()), 'gemini_base_url') : '');
  if (fromCfg) return strip(fromCfg);
  Api_log_('WARN', 'llm_base', 'GEMINI_BASE_URL Property und Config-Key gemini_base_url fehlen — Gemini-Default-URL wird benutzt (menuSeedConfigDefaults ergaenzt die Zeile).', {});
  return 'https://generativelanguage.googleapis.com/v1beta';
}

/** One LlmCore.call with the real fetch/clock. Routing rows (and optionally the fetch) are passed in so probes can substitute them. @returns {{result:Object, usageRows:Array}} */
function ApiLlm_run_(cfg, routing, spend, req, fetchFn) {
  var props = PropertiesService.getScriptProperties();
  var hasProvider = routing.some(function (r) { return String(r.Provider || '').trim() !== ''; });
  if (hasProvider && !LlmCore.PROVIDERS) return { result: { ok: false, code: 'BUNDLE_STALE', msg: 'LlmCore.gs im Apps-Script-Projekt ist älter als Api_llm.gs: alle dist/*.gs zusammen hochladen' }, usageRows: [] }; // an old LlmCore would send Provider rows to the LiteLLM proxy
  var providers = {}; // ModelRouting.Provider = 'gemini' -> direct Gemini (native generateContent, GEMINI_BASE_URL must end in /v1beta); without GEMINI_KEY those rows are skipped
  var gemKey = String(props.getProperty('GEMINI_KEY') || '').trim();
  if (gemKey) providers.gemini = { baseUrl: ApiLlm_geminiBase_(props, cfg.geminiBaseUrl), key: gemKey }; /* P3-2: property > Config gemini_base_url */
  var deps = { fetch: fetchFn || ApiLlm_fetch_, now: function () { return Date.now(); }, sleep: function (ms) { Utilities.sleep(ms); }, random: Math.random };
  if (cfg.debug) { deps.onResponse = ApiLlm_writeDebug_; deps.onSchemaFail = ApiLlm_logSchemaFail_; }
  return LlmCore.call(
    deps,
    { baseUrl: props.getProperty('LITELLM_BASE_URL'), key: props.getProperty('LITELLM_KEY'), providers: providers, usdEur: cfg.usdEur, timeoutDefaultS: cfg.timeoutDefaultS, routing: routing, budgetEur: cfg.budgetEur, spendEur: spend, warnPct: cfg.warnPct, syncTotalMs: cfg.syncTotalMs, jobTotalMs: cfg.jobTotalMs, maxTries: cfg.maxTries }, /* P1-2 wiring fix: the review caught timeoutDefaultS being dropped here; P3-2: budgets/tries from Config */
    req
  );
}

/** UrlFetch has no timeout option: the proxy enforces payload.timeout (spikes.md MIG-02); a direct Gemini call has NO enforced timeout (UrlFetch's own limit applies), the job deadline D83 still bounds the next call. @returns {{status:number, headers?:Object, body?:string, error?:string}} */
function ApiLlm_fetch_(url, f) {
  try {
    var r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: f.headers, payload: JSON.stringify(f.payload), muteHttpExceptions: true });
    return { status: r.getResponseCode(), headers: r.getAllHeaders(), body: r.getContentText() };
  } catch (e) {
    return { status: 0, error: /timed? ?out|timeout/i.test(String(e)) ? 'timeout' : 'network', message: String(e) };
  }
}

/**
 * @returns {{budgetEur:number, warnPct:number, usdEur:(number|undefined), debug:boolean, timeoutDefaultS:(number|undefined), syncTotalMs:number, jobTotalMs:number, maxTries:number, geminiBaseUrl:string}} Config tab (Key, Value).
 * STRICT (MIG part 2/4): llm_budget_eur and llm_warn_pct are read via Api_configRequired_ — a missing key OR a non-numeric value
 * throws CONFIG_MISSING (no more default 30/80). usd_eur stays optional: absent/empty/non-numeric -> undefined.
 */
/**
 * P3-2 review: WARN-defaulted Config number WITH range clamp — a user-set value is never silently replaced by another number
 * (the nl_budget_ms rule), and a fractional value is floored, not rounded up.
 * @param {any} ss @param {Record<string, string>} m @param {string} key @param {number} dflt @param {number} min @param {number} max @returns {number}
 */
function ApiLlm_clampedNum_(ss, m, key, dflt, min, max) {
  var n = ApiConfig_defaultedNum_(m, key, dflt);
  var c = Math.max(min, Math.min(max, Math.floor(n)));
  if (c !== n) Api_log_('WARN', 'llm_config', 'Config ' + key + '=' + n + ' ausserhalb ' + min + '..' + max + ', geklemmt auf ' + c, {});
  return c;
}

function ApiLlm_config_(ss) {
  var m = ApiConfig_read_(ss); // P3-1: the ONE Config read; strict getters throw CONFIG_MISSING, optional ones return undefined
  /* P1-2: optional override for blank ModelRouting Timeout_s cells; without it LlmCore falls back to 50 s (was: silent 1 s) */
  var timeoutDefaultS = ApiConfig_num_(m, 'llm_timeout_default_s');
  if (!(isFinite(timeoutDefaultS) && timeoutDefaultS > 0)) {
    Api_log_('WARN', 'llm_config', 'Config-Key llm_timeout_default_s fehlt oder ist keine positive Zahl — Timeout-Default 50 s wird benutzt. Bitte in den Config-Einstellungen ergänzen.', {});
    timeoutDefaultS = undefined;
  }
  return { budgetEur: ApiConfig_requiredNum_(ss, m, 'llm_budget_eur'), warnPct: ApiConfig_requiredNum_(ss, m, 'llm_warn_pct'), usdEur: ApiConfig_num_(m, 'usd_eur'), timeoutDefaultS: timeoutDefaultS, debug: ApiConfig_bool_(m, 'llm_debug'),
    syncTotalMs: ApiLlm_clampedNum_(ss, m, 'llm_sync_budget_ms', LlmCore.DEFAULTS.syncTotalMs, 1000, 120000), jobTotalMs: ApiLlm_clampedNum_(ss, m, 'llm_job_budget_ms', LlmCore.DEFAULTS.jobTotalMs, 1000, 300000), maxTries: ApiLlm_clampedNum_(ss, m, 'llm_max_tries', LlmCore.DEFAULTS.maxTries, 1, 6), geminiBaseUrl: ApiConfig_str_(m, 'gemini_base_url') }; /* P3-2: new keys are clamped+WARN-defaulted until seeded (review); budget_eur/warn_pct stay strict */
}

function ApiLlm_usageRows_(ss) {
  var sh = ss.getSheetByName('LlmUsage');
  if (!sh) return [];
  var t = Api_readTail_(sh, API_LLM_USAGE_WINDOW_ROWS);
  return t.header.length ? Rules.tableObjects(t) : [];
}

/** Appends usage rows in the sheet's own column order (missing columns stay empty).
 *  P1-3: a single lock-busy used to throw and lose the rows (5 live losses on 2026-12-22) — the lock is now retried
 *  twice, and a final failure parks the rows in DataQuality (Raw_Value = the full JSON) instead of losing them. */
function ApiLlm_writeUsage_(ss, rows, waitMs) {
  if (!rows.length) return;
  var sh = Api_sheet_(ss, 'LlmUsage');
  var header = Api_header_(sh);
  var lock = LockService.getScriptLock(); // Api_append_ reads getLastRow()+1 then writes: a parallel job/sync call must not hit the same row (spend would be undercounted)
  var timeoutMs = waitMs === undefined ? API_LLM_BACKGROUND_LOCK_WAIT_MS : waitMs;
  var got = lock.tryLock(timeoutMs);
  for (var i = 0; !got && i < 2; i++) {
    if (typeof Utilities !== 'undefined' && typeof Utilities.sleep === 'function') Utilities.sleep(400);
    got = lock.tryLock(Math.min(2000, timeoutMs));
  }
  if (!got) { ApiLlm_usageLost_(ss, rows); return; }
  try {
    ApiLlm_appendRows_(sh, header, rows);
  } finally { lock.releaseLock(); }
}

/** P1-3: last resort after repeated lock-busy — the (already billed) usage rows go to DataQuality for manual reconciliation. Never throws.
 *  The append itself runs under one short lock try (review fix): this code only ever runs right after the script lock was starved,
 *  and Api_append_ is a read-then-write — two parallel fallbacks could otherwise collide on the same target row. */
function ApiLlm_usageLost_(ss, rows) {
  Api_log_('ERROR', 'llm_usage_write', 'LlmUsage lock busy nach 3 Versuchen — ' + rows.length + ' Usage-Zeile(n) nach DataQuality gerettet (Typ other, Status open).', { rows: rows.length });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) { Api_log_('ERROR', 'llm_usage_write', 'Auch DataQuality-Fallback ohne Lock — Usage-Zeilen VERLOREN (P1-3): ' + JSON.stringify(rows).slice(0, 500), { rows: rows.length }); return; }
  try {
    var dq = Api_sheet_(ss, 'DataQuality');
    var header = Api_header_(dq);
    var payload = ApiCore.safeText(JSON.stringify(rows), 45000);
    Api_append_(dq, [ApiCore.toRow({
      DQ_ID: 'DQ_llmusage_' + Date.now() + '_' + Math.floor(Math.random() * 1e6),
      Ts: new Date().toISOString(), Tab: 'LlmUsage', Row_Key: String((rows[0] && rows[0].Ts) || ''), Field: 'Usage_Rows',
      Type: 'other', Raw_Value: payload,
      Handling: 'Lock busy nach 3 Versuchen — Zeilen manuell in LlmUsage nachtragen (JSON in Raw_Value).',
      Status: 'open'
    }, header)], 'DataQuality', header);
  } catch (e) { Api_log_('ERROR', 'llm_usage_write', 'DataQuality-Fallback fehlgeschlagen — Usage-Zeilen VERLOREN: ' + String(e).slice(0, 120), { rows: rows.length }); }
  finally { try { lock.releaseLock(); } catch (e2) { /* not held */ } }
}

function ApiLlm_appendRows_(sh, header, rows) {
  Api_append_(sh, rows.map(function (r) { return header.map(function (h) { return r[h] === undefined ? '' : r[h]; }); }), 'LlmUsage', header);
}

// ---------- editor entries (the user runs them; they spend a few cents) ----------

/** One tiny call per distinct active alias (primary AND fallback rows), each forced as the only route. Check: every ok, Cost_EUR > 0 (0 = unpriced model), no Cloud Logging error. */
/** D194/H5: current month spend, the gate every editor entry shares with ApiLlm_call_. */
function ApiLlm_spend_(ss) { return LlmCore.monthSpend(ApiLlm_usageRows_(ss), ApiLlm_monthKey_(ss, new Date()), ApiLlm_monthOf_(ss)); }

function llmLog() {
  var ss = Api_ss_();
  var cfg = ApiLlm_config_(ss);
  var spend = ApiLlm_spend_(ss); // D194/H5: same budget gate as ApiLlm_call_ (was spend 0)
  var routing = Rules.tableObjects(Api_readTail_(Api_sheet_(ss, 'ModelRouting'), API_LLM_ROUTING_ROWS));
  var seen = {};
  routing.forEach(function (r) {
    if (!Api_isTrue_(r.Active) || seen[r.Alias] || String(r.Alias).indexOf('embed') >= 0) return; // embeddings use another endpoint (MIG-41+)
    seen[r.Alias] = true;
    var t0 = Date.now();
    var only = [Object.assign({}, r, { Order: 1, Active: true })];
    var out = ApiLlm_run_(cfg, only, spend, { task: String(r.Task_Key), messages: [{ role: 'user', content: 'Antworte nur mit dem Wort: ok' }], sync: false, maxTotalMs: 50000, opId: 'llmlog-' + t0 });
    ApiLlm_writeUsage_(ss, out.usageRows);
    console.log(JSON.stringify({ task: r.Task_Key, alias: r.Alias, ok: out.result.ok, code: out.result.code, model: out.result.modelUsed, costEur: out.result.costEur, ms: Date.now() - t0 }));
  });
  llmBudgetLog();
}

/** Forced primary outage: the fetch is wrapped so every call to the AG-01 primary alias returns a simulated 503 (an unknown alias would give a 4xx = REJECTED, no fallback); the fallback goes to the real proxy. */
function llmFallbackLog() {
  var ss = Api_ss_();
  var cfg = ApiLlm_config_(ss);
  var routing = Rules.tableObjects(Api_readTail_(Api_sheet_(ss, 'ModelRouting'), API_LLM_ROUTING_ROWS));
  var rows = LlmCore.routesFor(routing, 'AG-01');
  if (rows.length < 2) { console.log('llmFallbackLog: AG-01 has no active fallback row'); return; }
  var primary = String(rows[0].Alias);
  var outage = function (url, f) { return f.payload.model === primary ? { status: 503, body: 'simulated outage' } : ApiLlm_fetch_(url, f); };
  var out = ApiLlm_run_(cfg, routing, ApiLlm_spend_(ss), { task: 'AG-01', messages: [{ role: 'user', content: 'Antworte nur mit dem Wort: ok' }], sync: false, maxTotalMs: 50000, opId: 'llmfb-' + Date.now() }, outage);
  ApiLlm_writeUsage_(ss, out.usageRows);
  console.log(JSON.stringify({ ok: out.result.ok, code: out.result.code, fallbackUsed: out.result.fallbackUsed, model: out.result.modelUsed, rows: out.usageRows.map(function (u) { return [u.Model, u.Status, u.Fallback_Used]; }) }));
}

/** Diagnosis for REJECTED on Gemini rows: runs the REAL gateway path (LlmCore, same payload as production) once per active Provider=gemini row with a tiny text prompt, and logs the raw HTTP status, finishReason and the first 400 chars of Google's answer/error (no own prompt content beyond the fixed word prompt). */
function llmGeminiProbe() {
  var ss = Api_ss_();
  var cfg = ApiLlm_config_(ss);
  var props = PropertiesService.getScriptProperties();
  console.log(JSON.stringify({ baseUrlUsed: ApiLlm_geminiBase_(props, cfg.geminiBaseUrl), fromProperty: !!props.getProperty('GEMINI_BASE_URL'), keySet: !!String(props.getProperty('GEMINI_KEY') || '').trim() }));
  var routing = Rules.tableObjects(Api_readTail_(Api_sheet_(ss, 'ModelRouting'), API_LLM_ROUTING_ROWS));
  var spend = LlmCore.monthSpend(ApiLlm_usageRows_(ss), ApiLlm_monthKey_(ss, new Date()), ApiLlm_monthOf_(ss)); // same budget gate as ApiLlm_call_: an exhausted month refuses the probe too
  routing.forEach(function (r) {
    if (String(r.Provider).toLowerCase() !== 'gemini' || !Api_isTrue_(r.Active)) return;
    var seen = [];
    var spy = function (url, f) {
      var res = ApiLlm_fetch_(url, f);
      var fr = ''; try { fr = (JSON.parse(res.body).candidates || [{}])[0].finishReason || ''; } catch (e) { /* not JSON */ }
      seen.push({ status: res.status, finishReason: fr, sent: Object.keys(f.payload), gen: f.payload.generationConfig, body: String(res.body || res.error || '').slice(0, 400) });
      return res;
    };
    var only = [Object.assign({}, r, { Order: 1, Active: true })];
    var out = ApiLlm_run_(cfg, only, spend, { task: String(r.Task_Key), messages: [{ role: 'user', content: 'Antworte nur mit dem Wort: ok' }], sync: false, maxTotalMs: 50000, opId: 'gemprobe-' + Date.now() }, spy);
    ApiLlm_writeUsage_(ss, out.usageRows);
    console.log(JSON.stringify({ alias: r.Alias, ok: out.result.ok, code: out.result.code, attempts: seen }));
  });
}

function llmBudgetLog() {
  var ss = Api_ss_();
  var cfg = ApiLlm_config_(ss);
  var spend = LlmCore.monthSpend(ApiLlm_usageRows_(ss), ApiLlm_monthKey_(ss, new Date()), ApiLlm_monthOf_(ss));
  console.log(JSON.stringify({ spendEur: spend, budget: LlmCore.budgetState(spend, cfg.budgetEur, cfg.warnPct), usdEurConfigured: cfg.usdEur !== undefined }));
}

// ---------- E-6 optional "Warum?" explanation (D132, enabled per D154): one sync AG-01 call, fallback = the rule's reason_de ----------

// P3-2: the old 6000 ms constant is now the strict Config key loadcheck_budget_ms (seeded via menuSeedConfigDefaults).

/**
 * FN (E-6, D154): explain a load-check suggestion in 1-2 German sentences. Only when Config `loadcheck_llm=TRUE`.
 * payload = {exercise, weightKg, reps, rir, targetRepMin, targetRepMax, targetRirMin, targetRirMax, suggestKg, direction, reason_de}.
 * opId = idempotency key (OpsDedup, one row). Any gateway failure -> fallback {why: reason_de, llm:false}; the user never sees an error.
 * @param {string} opId @param {any} payload
 */
function api_loadCheckWhy(opId, payload) {
  return Api_guardCall_(function () {
    if (!/^[A-Za-z0-9_.:-]{8,64}$/.test(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    opId = String(opId);
    var ss = Api_ss_();
    var enabled = ApiJobs_configValue_(ss, 'loadcheck_llm');
    if (String(enabled || '').trim().toUpperCase() !== 'TRUE') return { err: { code: 'VALIDATION', msg: 'LLM-Erklärung ist deaktiviert (loadcheck_llm nicht TRUE).' } };
    var p = payload || {};
    var num = function (v) { var n = Number(v); return isFinite(n) ? n : null; };
    var facts = {
      exercise: ApiCore.safeText(String(p.exercise || ''), 100),
      weightKg: num(p.weightKg), reps: num(p.reps), rir: num(p.rir),
      targetReps: [num(p.targetRepMin), num(p.targetRepMax)], targetRir: [num(p.targetRirMin), num(p.targetRirMax)],
      suggestKg: num(p.suggestKg), direction: String(p.direction || ''), reason_de: ApiCore.safeText(String(p.reason_de || ''), 200)
    };
    // replay: known opId -> stored answer, no second LLM call. A {"state":"pending"} claim row means a parallel
    // call with the same opId is in flight right now (P1-1).
    var sh = Api_sheet_(ss, 'OpsDedup');
    var hit = ApiLlm_dedupFind_(sh, opId);
    if (hit && hit.state === 'done') return { data: Object.assign({}, hit.data, { duplicate: true }) };
    if (hit && (hit.state === 'pending' || hit.state === 'corrupt')) return { data: ApiLlm_waitForPeer_(sh, opId, facts) };
    /* P1-1: the old check-then-append was two unlocked steps with the (billed) LLM call between them — two parallel
       calls both billed (production: OpsDedup held OP_pc-20261219-… twice). The opId is now CLAIMED under the script
       lock before the LLM call, so the duplicate sees the pending claim and falls back to the rule answer.
       Finalize rewrites the claim row in place: single writer by construction (only the claimer finalizes), so no
       lock is needed there. If anything between claim and finalize throws (config error, gateway crash), the finally
       finalizes the claim with the rule answer, so the opId never degrades to a pending-forever fallback. */
    var claim = ApiLlm_dedupClaim_(sh, opId);
    if (claim.data) return { data: Object.assign({}, claim.data, { duplicate: true }) };
    if (!claim.claimed) return { data: ApiLlm_waitForPeer_(sh, opId, facts) }; /* pending claim by a parallel call, or lock busy */
    var data;
    try {
      var res = ApiLlm_call_({
        task: 'AG-01', opId: opId, promptId: 'loadcheck_why', promptVersion: 1, sync: true, maxTotalMs: ApiLlm_clampedNum_(ss, ApiConfig_read_(ss), 'loadcheck_budget_ms', 6000, 500, 30000), /* P3-2 review: clamped like nl_budget_ms */
        messages: [
          { role: 'system', content: PromptCore.LOADCHECK_SYSTEM }, /* P4-3: single source of truth — PromptCore seeds the Prompts tab from the same constant */
          { role: 'user', content: 'Fakten: ' + JSON.stringify(facts) }
        ]
      });
      var usedLlm = !!(res && res.ok && typeof res.content === 'string' && res.content.trim());
      data = { why: usedLlm ? ApiCore.safeText(res.content.trim(), 400) : facts.reason_de, llm: usedLlm };
    } finally {
      /* finalize whatever we have (LLM answer or, on a throw, the rule answer), then let the error propagate */
      if (!data) data = { why: facts.reason_de, llm: false };
      ApiLlm_dedupFinalize_(sh, claim, data); /* never throws */
    }
    return { data: data };
  }, 'loadCheckWhy');
}

/** P1-1: finalize the claim row in place (never throws). Re-verifies Op_ID at rowNo first — retention deleteRows could
 *  have shifted the grid, and an unchecked write would corrupt a foreign op's row. On drift or any write error the
 *  answer is appended as a fresh done row instead (best effort, logged) — the billed answer is never silently lost. */
function ApiLlm_dedupFinalize_(sh, claim, data) {
  var placed = false;
  try {
    var ri1 = claim.header.indexOf('Result_Json') + 1, oi1 = claim.header.indexOf('Op_ID') + 1;
    if (ri1 < 1 || oi1 < 1) throw new Error('OpsDedup header columns missing');
    var ok = false;
    try { ok = String(sh.getRange(claim.rowNo, oi1).getValues()[0][0]) === claim.opId; } catch (e) { ok = false; }
    if (ok) { sh.getRange(claim.rowNo, ri1).setValues([[JSON.stringify(data)]]); placed = true; }
    else Api_log_('WARN', 'loadcheckWhy', 'claim row drifted, appending done row', { opId: String(claim.opId).slice(0, 64) });
  } catch (e) {
    Api_log_('WARN', 'loadcheckWhy', 'dedup finalize failed: ' + String(e).slice(0, 80), { opId: String(claim.opId).slice(0, 64) });
  }
  if (!placed) {
    try { Api_append_(sh, [ApiCore.toRow({ Op_ID: claim.opId, Op_Type: 'loadcheck_why', Result_Json: JSON.stringify(data), Processed_At: new Date().toISOString() }, claim.header)], 'OpsDedup', claim.header); } catch (e2) { Api_log_('WARN', 'loadcheckWhy', 'dedup write failed: ' + String(e2).slice(0, 80), {}); }
  }
}

/** P1-1: scan the OpsDedup tail for opId. Returns {state:'done', data:object}, {state:'pending'}, {state:'corrupt'}
 *  (unparsable Result_Json — treated like pending: rule fallback, no re-billing of a possibly billed call), or null (not found). */
function ApiLlm_dedupFind_(sh, opId) {
  var t = Api_readTail_(sh, API_LLM_USAGE_WINDOW_ROWS);
  var oi = t.header.indexOf('Op_ID'), ri = t.header.indexOf('Result_Json');
  if (oi < 0 || ri < 0) return null;
  for (var i = t.rows.length - 1; i >= 0; i--) {
    if (String(t.rows[i][oi]) !== opId) continue;
    try {
      var v = JSON.parse(String(t.rows[i][ri]));
      if (!v || typeof v !== 'object') return { state: 'corrupt' };
      return (v.state === 'pending') ? { state: 'pending' } : { state: 'done', data: v };
    } catch (e) { return { state: 'corrupt' }; }
  }
  return null;
}

/** P1-1: a parallel call holds the pending claim — wait briefly for its finalize, then answer from the rule (never a second LLM call).
 *  The wait (8 x 250 ms = 2 s) is deliberately shorter than the peer's 6 s LLM budget: under real concurrency the duplicate
 *  usually still gets the rule fallback, which is acceptable per spec E-6 (the user never sees an error, only a plain answer). */
function ApiLlm_waitForPeer_(sh, opId, facts) {
  for (var w = 0; w < 8; w++) {
    if (typeof Utilities !== 'undefined' && typeof Utilities.sleep === 'function') Utilities.sleep(250);
    var hit = ApiLlm_dedupFind_(sh, opId);
    if (hit && hit.state === 'done' && hit.data) return Object.assign({}, hit.data, { duplicate: true });
  }
  Api_log_('WARN', 'loadcheckWhy', 'dedup pending/busy, rule fallback', { opId: String(opId).slice(0, 64) });
  return { why: facts.reason_de, llm: false, duplicate: true };
}

/** P1-1: atomically (script lock, ApiPlan_dedupRemember_ pattern) either return the stored answer or write the pending claim row. */
function ApiLlm_dedupClaim_(sh, opId) {
  var lock = LockService.getScriptLock(), release = false;
  if (!(typeof lock.hasLock === 'function' && lock.hasLock())) {
    if (!lock.tryLock(500)) return { busy: true };
    release = true;
  }
  try {
    var hit = ApiLlm_dedupFind_(sh, opId);
    if (hit && hit.state === 'done') return { data: hit.data };
    if (hit && (hit.state === 'pending' || hit.state === 'corrupt')) return { pending: true }; /* no second row, no re-billing */
    var header = Api_header_(sh);
    var rowNo = sh.getLastRow() + 1;
    Api_append_(sh, [ApiCore.toRow({ Op_ID: opId, Op_Type: 'loadcheck_why', Result_Json: '{"state":"pending"}', Processed_At: new Date().toISOString() }, header)], 'OpsDedup', header);
    return { claimed: true, rowNo: rowNo, header: header, opId: opId };
  } finally {
    if (release) { try { lock.releaseLock(); } catch (e) { /* not held */ } }
  }
}
