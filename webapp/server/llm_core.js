// @ts-check
'use strict';
/**
 * MIG-40 LlmGateway core (05 section 3, ARCH-08). PURE: no UrlFetch, no Sheet, no clock, no secrets. All I/O is injected:
 *   deps.fetch(url, {headers, payload, timeoutS}) -> {status, headers, body} | {status: 0, error: 'timeout'|'network'}
 *   deps.now() -> ms, deps.sleep(ms), deps.random() -> [0,1)
 * `call` returns the result plus the LlmUsage rows (one per HTTP attempt incl. the repair call); the adapter writes them.
 * Global `LlmCore` (build.mjs ships server/*_core.js as LlmCore.gs). Contract = webapp/schema/tabs.json (TAB-22, TAB-24), not prose.
 * Not in this module: tool-call loop (MIG-41 agents), prompts, Jobs (jobs_core.js).
 */
var LlmCore = (function () {
  var SYNC_TOTAL_MS = 8000;   // 05 3.5: client gives up at 8 s
  var FALLBACK_MIN_LEFT_MS = 2000; // fallback only if >= 2 s remain (sync path)
  var JOB_TOTAL_MS = 200000;  // job calls: < 4 min per step (05 3.5), well inside the 6 min execution limit
  var MAX_TRIES = 3;          // per route row: first try + 2 retries (1 s, 2 s backoff; the 4 s step is never reached with 3 tries)
  var DEFAULT_TIMEOUT_S = 50; // P1-2: blank/0/non-numeric Timeout_s in a ModelRouting row used to become a silent 1 s timeout (Number('') = 0); now the Config key llm_timeout_default_s (cfg.timeoutDefaultS) or this fallback applies
  var BACKOFF_MS = [1000, 2000, 4000];

  // ---------- JSON schema subset (Apps Script has no npm): type, required, properties, enum, items, additionalProperties ----------

  /** @param {any} v @returns {string} */
  function typeOf(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    if (typeof v === 'number' && Math.floor(v) === v) return 'integer';
    return typeof v;
  }
  /** @param {any} schema @param {any} value @param {string=} path @returns {string[]} error messages, empty = valid */
  function validate(schema, value, path) {
    var p = path || '$';
    /** @type {string[]} */
    var errs = [];
    if (!schema || typeof schema !== 'object') return errs;
    // keywords this validator cannot check are an error, never silently "valid" (a strict schema sent to the proxy must not pass unchecked)
    var unsupported = ['oneOf', 'allOf', 'not', '$ref', 'pattern', 'format', 'exclusiveMinimum', 'exclusiveMaximum', 'patternProperties', 'uniqueItems', 'if', 'then', 'else', 'dependentRequired'];
    var bad = unsupported.filter(function (k) { return k in schema; });
    if (bad.length) return [p + ': unsupported schema keyword ' + bad.join(',')];
    if (Array.isArray(schema.anyOf)) {
      var alts = schema.anyOf.map(function (/** @type {any} */ s) { return validate(s, value, p); });
      if (!alts.some(function (/** @type {string[]} */ e) { return e.length === 0; })) return [p + ': matches none of anyOf'];
    }
    if ('const' in schema && schema.const !== value) errs.push(p + ': value is not the const');
    if (typeof value === 'number') {
      if (typeof schema.minimum === 'number' && value < schema.minimum) errs.push(p + ': below minimum ' + schema.minimum);
      if (typeof schema.maximum === 'number' && value > schema.maximum) errs.push(p + ': above maximum ' + schema.maximum);
    }
    if (typeof value === 'string') {
      if (typeof schema.minLength === 'number' && value.length < schema.minLength) errs.push(p + ': shorter than minLength');
      if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) errs.push(p + ': longer than maxLength');
    }
    if (Array.isArray(value)) {
      if (typeof schema.minItems === 'number' && value.length < schema.minItems) errs.push(p + ': fewer than minItems');
      if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) errs.push(p + ': more than maxItems');
    }
    if (schema.type) {
      var types = Array.isArray(schema.type) ? schema.type : [schema.type];
      var t = typeOf(value);
      var okType = types.some(function (/** @type {string} */ x) { return x === t || (x === 'number' && t === 'integer'); });
      if (!okType) { errs.push(p + ': type ' + t + ', expected ' + types.join('|')); return errs; }
    }
    if (schema.enum && schema.enum.indexOf(value) < 0) errs.push(p + ': value not in enum');
    if (typeOf(value) === 'object') {
      var props = schema.properties || {};
      (schema.required || []).forEach(function (/** @type {string} */ k) { if (!(k in value)) errs.push(p + '.' + k + ': required'); });
      Object.keys(props).forEach(function (k) { if (k in value) errs = errs.concat(validate(props[k], value[k], p + '.' + k)); });
      if (schema.additionalProperties === false) Object.keys(value).forEach(function (k) { if (!(k in props)) errs.push(p + '.' + k + ': not allowed'); });
    }
    if (typeOf(value) === 'array' && schema.items) value.forEach(function (/** @type {any} */ x, /** @type {number} */ i) { errs = errs.concat(validate(schema.items, x, p + '[' + i + ']')); });
    return errs;
  }

  // ---------- routing, cost, budget ----------

  /** Active rows of one task in Order. Rows come from the sheet (strings or typed). @param {any[]} rows @param {string} task @returns {any[]} */
  function routesFor(rows, task) {
    return rows.filter(function (r) { return String(r.Task_Key) === task && isTrue(r.Active) && pricesOk(r); })
      .sort(function (a, b) { return Number(a.Order) - Number(b.Order); });
  }
  /** Active rows of one task whose price cell is not a number (a German-locale "1.2" typed into a Sheet can become a date). @param {any[]} rows @param {string} task @returns {string[]} */
  function invalidPriceAliases(rows, task) {
    return rows.filter(function (r) { return String(r.Task_Key) === task && isTrue(r.Active) && !pricesOk(r); })
      .map(function (r) { return String(r.Alias); });
  }
  /** Blank price = unpriced (allowed on proxy rows only); a Date or non-numeric text is a broken cell and must not be priced. @param {any} r @returns {boolean} */
  function pricesOk(r) { return priceOk(r.Price_In_per_1M) && priceOk(r.Price_Out_per_1M) && (!providerOf(r) || (!isBlank(r.Price_In_per_1M) && !isBlank(r.Price_Out_per_1M))); } // a direct provider has no cost header: blank prices would book 0 and hide the spend
  /** @param {any} v @returns {boolean} */
  function priceOk(v) {
    if (v === null || v === undefined || v === '') return true;
    if (v instanceof Date) return false;
    if (typeof v === 'number') return isFinite(v);
    return typeof v === 'string' && v.trim() !== '' && isFinite(Number(v));
  }
  /** Optional ModelRouting.Provider ('' = LiteLLM proxy). @param {any} r @returns {string} */
  function providerOf(r) { return r && r.Provider !== undefined && r.Provider !== null ? String(r.Provider).trim().toLowerCase() : ''; }
  /** @param {any} v @returns {boolean} */
  function isTrue(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

  /**
   * Cost in EUR. Header (USD, `x-litellm-response-cost`) only when > 0 and a USD/EUR rate is configured; else price table (EUR per 1M tokens).
   * azure_ai/gpt-5.4-mini reports 0.0 (spikes.md MIG-02), so 0 means "not priced", never "free".
   * Priced route (a price cell is filled): a header is rejected unless it is within 100x the token estimate; with no usage (0 tokens) every
   * header is rejected and 0 is booked (MIG-40 live run: 7695219 USD for 15+4 tokens became 7079601 EUR). Rejections are logged by the adapter.
   * Unpriced route (both price cells blank): no estimate exists, so the header is the only cost signal and is kept.
   * @param {Record<string,string>} headers lower-cased @param {{promptTokens:number, completionTokens:number}} u @param {any} route @param {number|undefined} usdEur
   * @returns {{costEur:number, source:'proxy_header'|'price_table'|'price_table_header_rejected'}}
   */
  function cost(headers, u, route, usdEur) {
    var h = Number(headers && headers['x-litellm-response-cost']);
    var pin = Number(route.Price_In_per_1M), pout = Number(route.Price_Out_per_1M);
    var c = (isFinite(pin) ? pin : 0) * u.promptTokens / 1e6 + (isFinite(pout) ? pout : 0) * u.completionTokens / 1e6;
    if (isFinite(h) && h > 0 && typeof usdEur === 'number' && usdEur > 0) {
      var hEur = h * usdEur;
      var hasPrice = !isBlank(route.Price_In_per_1M) || !isBlank(route.Price_Out_per_1M);
      if (!hasPrice || (c > 0 && hEur <= 100 * c + 0.001)) return { costEur: round6(hEur), source: 'proxy_header' };
      return { costEur: round6(c), source: 'price_table_header_rejected' };
    }
    return { costEur: round6(c), source: 'price_table' };
  }
  /** @param {number} x @returns {number} */
  function round6(x) { return Math.round(x * 1e6) / 1e6; }
  /** @param {any} v @returns {boolean} */
  function isBlank(v) { return v === null || v === undefined || v === ''; }

  /** @param {number} spendEur month to date (computed on read from LlmUsage) @param {number} budgetEur @param {number} warnPct @returns {{state:'ok'|'warn'|'exhausted', pct:number}} */
  function budgetState(spendEur, budgetEur, warnPct) {
    var pct = budgetEur > 0 ? spendEur / budgetEur * 100 : 100;
    return { state: pct >= 100 ? 'exhausted' : pct >= warnPct ? 'warn' : 'ok', pct: Math.round(pct * 10) / 10 };
  }

  /**
   * Classifies one HTTP response. BUDGET is decided on the body, not on the status alone (429 is also the rate limit; ARCH-08).
   * @param {{status:number, headers?:Record<string,string>, body?:string, error?:string}} r
   * @returns {'ok'|'budget'|'rate_limit'|'server'|'timeout'|'network'|'rejected'}
   */
  function classify(r) {
    if (r.status === 0) return r.error === 'timeout' ? 'timeout' : 'network';
    if (r.status >= 200 && r.status < 300) return 'ok';
    var body = String(r.body || '');
    if ((r.status === 429 || r.status === 400 || r.status === 401 || r.status === 403) && /budget_exceeded|ExceededBudget|budget has been exceeded|exceeded.{0,20}budget/i.test(body)) return 'budget'; // LiteLLM markers only: a bare 'budget' also matches 'Zeitbudget' echoed from a prompt
    if (r.status === 408) return 'timeout'; // the proxy enforces payload.timeout and answers 408: retry/fallback like a timeout
    if (r.status === 429) return 'rate_limit';
    if (r.status >= 500) return 'server';
    return 'rejected';
  }

  /** Short reason for a 4xx: the provider's JSON error.message (LiteLLM, OpenAI and Gemini all use it), capped at 160 chars; a plain body is never quoted. @param {number} status @param {any} body @returns {string} */
  function errorReason(status, body) {
    var j = parseJson(String(body || ''));
    var m = j && j.error && (typeof j.error === 'string' ? j.error : j.error.message);
    var t = typeof m === 'string' ? m.replace(/\s+/g, ' ').trim() : '';
    t = t.replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]').replace(/\b(?:sk|AIza|key)[-_A-Za-z0-9]{8,}/g, '[redacted]').replace(/[A-Za-z0-9+/_=-]{24,}/g, '[redacted]'); // a provider message can echo an API key, key hash or request fragment: never copy those into Jobs.Error / AppLog
    if (!t) return 'http ' + status;
    return t.length > 160 ? t.slice(0, 157) + '...' : t;
  }

  /** @param {Record<string,string>|undefined} headers @returns {Record<string,string>} lower-cased keys */
  function lowerHeaders(headers) {
    var o = /** @type {Record<string,string>} */ ({});
    Object.keys(headers || {}).forEach(function (k) { o[k.toLowerCase()] = String(/** @type {any} */ (headers)[k]); });
    return o;
  }

  /** @param {string} s @returns {any} parsed JSON or undefined; tolerates a ```json fence */
  function parseJson(s) {
    var t = String(s || '').trim();
    var m = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(t);
    if (m) t = m[1];
    try { return JSON.parse(t); } catch { return undefined; }
  }

  // ---------- the call ----------

  /**
   * @typedef {{task:string, messages:any[], tools?:any[], schema?:{name:string, schema:any}, jobId?:string, opId?:string, promptId?:string, promptVersion?:number, sync?:boolean, maxTotalMs?:number, skipPrimary?:boolean}} CallReq
   * @param {{fetch:Function, now:()=>number, sleep:(ms:number)=>void, random:()=>number, onResponse?:Function, onSchemaFail?:Function}} deps
   * @param {{baseUrl:string, key:string, providers?:Record<string,{baseUrl:string, key:string}>, usdEur?:number, timeoutDefaultS?:number, routing:any[], budgetEur:number, spendEur:number, warnPct:number, syncTotalMs?:number, jobTotalMs?:number, maxTries?:number}} cfg
   * @param {CallReq} req
   * @returns {{result:any, usageRows:any[], warnings?:string[]}}
   */
  function call(deps, cfg, req) {
    /** @type {any[]} */
    var usageRows = [];
    var routes = routesFor(cfg.routing, req.task);
    var primaryDropped = false; // the primary row names a provider without a key: every attempt runs on a fallback row
    var isFb = function (/** @type {number} */ i) { return i > 0 || !!req.skipPrimary || primaryDropped; }; // skipPrimary: every attempt is on a fallback row, flag it as such (usage row + result)
    if (req.skipPrimary) routes = routes.slice(1); // MIG-41: AG-02 repairs exhausted -> the next attempt goes straight to the fallback row(s); no fallback row = NO_ROUTE
    if (routes.length) { // Provider column: a row of a provider without a configured key is skipped (never sent to the proxy by mistake)
      var directOk = !req.tools && geminiFits(req.messages); // a direct route cannot do tool calls or non-base64-data-URL images: skip it up front (no attempt, no usage row)
      var configured = routes.filter(function (/** @type {any} */ r) { var pv = providerOf(r); return pv ? !!(cfg.providers && cfg.providers[pv]) : !!(cfg.baseUrl && cfg.key); });
      var usable = configured.filter(function (/** @type {any} */ r) { return !providerOf(r) || directOk; });
      if (configured.length && !usable.length) return { result: { ok: false, code: 'UNSUPPORTED', msg: 'Direkter Anbieter unterstützt diese Anfrage nicht (Tools oder Bild ohne Data-URL): ' + req.task }, usageRows: usageRows };
      if (!usable.length) return { result: { ok: false, code: 'NOT_CONFIGURED', msg: 'Kein Schlüssel für Anbieter ' + (providerOf(routes[0]) || 'LiteLLM') + ' (' + req.task + ')' }, usageRows: usageRows };
      primaryDropped = !req.skipPrimary && usable[0] !== routes[0];
      routes = usable;
    }
    if (!routes.length) {
      var bad = invalidPriceAliases(cfg.routing, req.task);
      if (bad.length) return { result: { ok: false, code: 'BAD_PRICE', msg: 'Preiszelle ist keine Zahl (Datum?) bei Route ' + bad.join(', ') + ' — ' + req.task + ' übersprungen' }, usageRows: usageRows };
      return { result: { ok: false, code: 'NO_ROUTE', msg: 'Keine aktive Modellroute für ' + req.task }, usageRows: usageRows };
    }
    if (budgetState(cfg.spendEur, cfg.budgetEur, cfg.warnPct).state === 'exhausted') return { result: { ok: false, code: 'BUDGET' }, usageRows: usageRows }; // no usage row: no call was made
    var t0 = deps.now();
    /** @param {any} v @param {number} dflt */ var cfgNum = function (v, dflt) { var n = Number(v); return isFinite(n) && n > 0 ? n : dflt; }; /* P3-2: budgets/tries come from Config (cfg), the module constants are the inert fallback for the pure core and its unit tests */
    var totalMs = req.maxTotalMs || (req.sync ? cfgNum(cfg.syncTotalMs, SYNC_TOTAL_MS) : cfgNum(cfg.jobTotalMs, JOB_TOTAL_MS));
    var left = function () { return totalMs ? totalMs - (deps.now() - t0) : Infinity; };
    /** @type {string[]} */
    var warnings = []; /* P1-2: observability for defaulted route timeouts, logged by the adapter (Api_llm.gs) */
    var timeoutOf = function (/** @type {any} */ route) {
      var cell = route.Timeout_s;
      /* a German-locale price/timeout cell can silently become a Date (epoch ms: finite, huge) — treat as blank */
      var raw = (cell instanceof Date) ? NaN : Number(cell);
      if (isFinite(raw) && raw > 0) return raw; /* blank cell / 0 / text / Date -> default below */
      var s = isFinite(Number(cfg.timeoutDefaultS)) && Number(cfg.timeoutDefaultS) > 0 ? Number(cfg.timeoutDefaultS) : DEFAULT_TIMEOUT_S;
      warnings.push('timeout_defaulted:' + req.task + ':' + String(route.Alias) + '->' + s + 's');
      return s;
    };
    /** @type {{code:string, status?:number, reason?:string}} */
    var lastErr = { code: 'ERROR' };

    for (var ri = 0; ri < routes.length; ri++) {
      var route = routes[ri];
      if (ri > 0 && left() < FALLBACK_MIN_LEFT_MS) break; // sync: fallback only if >= 2 s remain
      var repairUsed = false;
      var messages = req.messages;
      var tries = 0;
      var routeDone = false;
      while (!routeDone) {
        if (left() <= 0) { lastErr = { code: 'TIMEOUT' }; break; }
        var a = attempt(route, messages);
        tries++;
        var kind = a.kind;
        if (kind === 'ok' && !req.schema && !a.content && !(a.toolCalls && a.toolCalls.length)) kind = 'server'; // empty 200 (content filter; a cut "length" answer is already rejected in attempt()): retry, then fall back
        if (kind === 'budget') return { result: { ok: false, code: 'BUDGET' }, usageRows: usageRows }; // not retryable, no fallback (ARCH-08); no row
        if (kind === 'ok') {
          var parsed;
          if (req.schema) {
            parsed = parseJson(a.content);
            var errs = parsed === undefined ? ['invalid JSON'] : validate(req.schema.schema, parsed);
            var valid = errs.length === 0;
            if (!valid && typeof deps.onSchemaFail === 'function') { // debug hook: validator paths only (never values), so it is safe to log
              try { deps.onSchemaFail({ task: req.task, jobId: req.jobId || '', opId: req.opId || '', promptId: req.promptId || '', alias: String(route.Alias), attempt: tries, fallback: isFb(ri), repair: repairUsed, chars: String(a.content || '').length, errorCount: errs.length, errors: errs.slice(0, 8).map(function (/** @type {string} */ e) { return e.replace(/\.[^.]*: not allowed$/, '.<extra key>: not allowed'); }) /* an unknown key is model-chosen text: mask it */ }); } catch (e) { void e; }
            }
            if (!valid && !repairUsed) { // one repair on the same model, error message appended (05 3.4)
              repairUsed = true;
              record(a, route, 'schema_fail', false, isFb(ri), true);
              messages = req.messages.concat([{ role: 'assistant', content: a.content }, { role: 'user', content: 'Die Antwort war ungültig (' + errs.slice(0, 5).join('; ') + '). Antworte erneut ausschließlich mit gültigem JSON nach dem Schema.' }]);
              continue;
            }
            if (!valid) { record(a, route, 'schema_fail', false, isFb(ri), repairUsed); lastErr = { code: 'SCHEMA_FAIL' }; break; } // -> fallback model
          }
          record(a, route, 'ok', req.schema ? true : undefined, isFb(ri), repairUsed);
          return { result: { ok: true, content: a.content, parsed: parsed, toolCalls: a.toolCalls, usage: a.usage, costEur: a.cost.costEur, modelUsed: a.model || route.Alias, fallbackUsed: isFb(ri), latencyMs: deps.now() - t0, repairUsed: repairUsed }, usageRows: usageRows, warnings: warnings };
        }
        // failure kinds: retry inside the budget for rate_limit/server/timeout/network, never for rejected
        record(a, route, kind === 'timeout' ? 'timeout' : 'error', undefined, isFb(ri), repairUsed);
        if (kind === 'rejected') { lastErr = { code: 'REJECTED', status: a.status, reason: a.reason || 'http ' + a.status }; break; } // 4xx (proxy or direct: bad schema, unknown/retired model, bad key): no retry on this row, but the next row may still work
        lastErr = { code: kind === 'timeout' ? 'TIMEOUT' : kind === 'rate_limit' ? 'RATE_LIMIT' : 'ERROR', status: kind === 'timeout' && a.status ? a.status : undefined };
        if (tries >= cfgNum(cfg.maxTries, MAX_TRIES)) break;
        var wait = a.retryAfterMs !== undefined ? a.retryAfterMs : Math.round(BACKOFF_MS[tries - 1] * (0.5 + deps.random()));
        if (totalMs && left() - wait < FALLBACK_MIN_LEFT_MS) break; // sync: a retry needs the wait plus >= 2 s, else try the fallback or give up
        deps.sleep(wait);
      }
    }
    return { result: { ok: false, code: lastErr.code, status: lastErr.status, reason: lastErr.reason, latencyMs: deps.now() - t0 }, usageRows: usageRows, warnings: warnings };

    /** One HTTP attempt. @param {any} route @param {any[]} messages */
    function attempt(route, messages) {
      var timeoutS = Math.max(1, Math.min(timeoutOf(route), Math.floor(left() / 1000))); // never longer than the time left in the total budget
      var prov = providerOf(route);
      var direct = prov && cfg.providers ? cfg.providers[prov] : null; // direct provider (Gemini, NATIVE generateContent: the OpenAI-compatible path answered 404 for the user's key)
      var rq = direct ? geminiRequest(direct, route, messages) : proxyRequest(route, messages, timeoutS);
      var s = deps.now();
      var r = deps.fetch(rq.url, { headers: rq.headers, payload: rq.payload, timeoutS: timeoutS });
      var latency = deps.now() - s;
      if (typeof deps.onResponse === 'function') {
        try {
          deps.onResponse({ task: req.task, jobId: req.jobId || '', opId: req.opId || '', promptId: req.promptId || '',
            alias: String(route.Alias), model: String(route.Model || route.Alias), provider: providerOf(route) || 'litellm',
            attempt: tries + 1, fallback: isFb(ri), status: r.status, latencyMs: latency,
            body: typeof r.body === 'string' ? r.body : String(r.body || ''), error: r.error || '', errorMessage: r.message || '' });
        } catch (e) { void e; }
      }
      var headers = direct ? {} : lowerHeaders(r.headers); // a direct provider has no proxy cost header; Retry-After is still honoured below
      if (direct && r.headers) { var rh = lowerHeaders(r.headers); if (rh['retry-after'] !== undefined) headers['retry-after'] = rh['retry-after']; }
      var kind = classify(r);
      /** @type {any} */
      var out = { kind: kind, status: r.status, latency: latency, headers: headers, content: '', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } };
      if (kind === 'rate_limit' && headers['retry-after'] !== undefined) {
        var ra = Number(headers['retry-after']);
        if (isFinite(ra) && ra >= 0) out.retryAfterMs = Math.round(ra * 1000);
      }
      if (kind === 'ok') {
        var pr = direct ? parseGemini(parseJson(r.body) || {}) : parseProxy(parseJson(r.body) || {});
        out.content = pr.content; out.toolCalls = pr.toolCalls; out.model = pr.model; out.usage = pr.usage;
        if (pr.blocked) { out.kind = 'rejected'; out.reason = 'blocked:' + (pr.finishReason || 'no candidate'); } // safety block / truncated / no candidate: deterministic, no repair, no retry; the next row may still work (billed tokens stay in the usage row)
      }
      if (kind === 'rejected') out.reason = errorReason(r.status, r.body);
      out.cost = cost(headers, out.usage, route, cfg.usdEur);
      return out;
    }

    /** @param {any} route @param {any[]} messages @param {number} timeoutS */
    function proxyRequest(route, messages, timeoutS) {
      /** @type {any} */
      var payload = { model: route.Alias, messages: messages, stream: false, timeout: timeoutS };
      if (isNum(route.Max_Tokens)) payload.max_tokens = Number(route.Max_Tokens);
      if (isNum(route.Temperature)) payload.temperature = Number(route.Temperature);
      if (req.tools) { payload.tools = req.tools; payload.tool_choice = 'auto'; }
      if (req.schema) payload.response_format = { type: 'json_schema', json_schema: { name: req.schema.name, strict: true, schema: req.schema.schema } };
      payload.user = 'owner';
      payload.metadata = { agent: req.task, job_id: req.jobId || '', prompt_version: req.promptVersion === undefined ? '' : String(req.promptVersion) };
      return { url: String(cfg.baseUrl).replace(/\/+$/, '') + '/v1/chat/completions', headers: { Authorization: 'Bearer ' + cfg.key, 'x-request-id': req.opId || '' }, payload: payload };
    }

    /** @param {any} direct @param {any} route @param {any[]} messages */
    function geminiRequest(direct, route, messages) {
      return { url: String(direct.baseUrl).replace(/\/+$/, '') + '/models/' + encodeURIComponent(String(route.Alias)) + ':generateContent', headers: { 'x-goog-api-key': direct.key }, payload: geminiPayload(route, messages) };
    }

    /** OpenAI-compatible answer. blocked = finish_reason "length" with a schema or without text. @param {any} body @returns {{content:string, toolCalls:any, model:any, usage:{promptTokens:number, completionTokens:number, cachedTokens:number}, blocked:boolean, finishReason?:string}} */
    function parseProxy(body) {
      var ch = (body.choices && body.choices[0]) || {};
      var msg = ch.message || {};
      var u = body.usage || {};
      var text = typeof msg.content === 'string' ? msg.content : '';
      var fr = ch.finish_reason ? String(ch.finish_reason) : '';
      // finish_reason "length" = cut at max_tokens (e.g. thinking used the whole budget, content null): the same request on the same model ends the same way,
      // so no repair turn and no retry - the next row runs. A cut free-text answer with visible text stays usable (already paid), as on Gemini MAX_TOKENS.
      var cut = fr === 'length' && (!!req.schema || !text);
      return { content: text, toolCalls: msg.tool_calls, model: body.model, blocked: cut, finishReason: fr,
        usage: { promptTokens: Number(u.prompt_tokens) || 0, completionTokens: Number(u.completion_tokens) || 0, cachedTokens: Number(u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0 } };
    }

    /** Native generateContent answer. blocked = no candidate (promptFeedback.blockReason) or finishReason other than STOP (SAFETY, MAX_TOKENS, ...). @param {any} body @returns {{content:string, toolCalls:any, model:any, usage:{promptTokens:number, completionTokens:number, cachedTokens:number}, blocked:boolean, finishReason?:string}} */
    function parseGemini(body) {
      var cand = (body.candidates && body.candidates[0]) || null;
      var parts = (cand && cand.content && cand.content.parts) || [];
      var um = body.usageMetadata || {};
      var text = parts.filter(function (/** @type {any} */ p) { return typeof p.text === 'string' && !p.thought; }).map(function (/** @type {any} */ p) { return p.text; }).join('');
      var fr = cand && cand.finishReason ? String(cand.finishReason) : '';
      var okFinish = !fr || fr === 'STOP' || (fr === 'MAX_TOKENS' && !req.schema && !!text); // explicit list: a cut-off free-text answer with visible text is usable (already paid); everything else (SAFETY, RECITATION, cut JSON, ...) is not
      return { toolCalls: undefined, model: body.modelVersion, blocked: !cand || !okFinish, finishReason: fr, content: text,
        usage: { promptTokens: Number(um.promptTokenCount) || 0, completionTokens: (Number(um.candidatesTokenCount) || 0) + (Number(um.thoughtsTokenCount) || 0), cachedTokens: Number(um.cachedContentTokenCount) || 0 } }; // thinking tokens are billed as output
    }

    /** True when every message part can be sent natively: text, or an image_url that is a base64 data URL (anything else would be dropped silently). @param {any[]} messages */
    function geminiFits(messages) {
      return messages.every(function (/** @type {any} */ m) {
        if (typeof m.content === 'string') return true;
        if (m.role === 'system') return Array.isArray(m.content) && m.content.every(function (/** @type {any} */ it) { return it.type === 'text'; }); // systemInstruction is text only: an image there would be dropped
        return Array.isArray(m.content) && m.content.every(function (/** @type {any} */ it) { return it.type === 'text' || (it.type === 'image_url' && !!geminiImage(it)); });
      });
    }

    /** @param {any} it @returns {RegExpExecArray|null} */
    function geminiImage(it) {
      var url = it.image_url && (typeof it.image_url === 'string' ? it.image_url : it.image_url.url);
      return typeof url === 'string' ? /^data:([^;,]+);base64,(.*)$/.exec(url) : null;
    }

    /** OpenAI-style messages -> native Gemini body. system -> systemInstruction; assistant -> model; image_url data URLs -> inlineData. @param {any} route @param {any[]} messages */
    function geminiPayload(route, messages) {
      /** @type {string[]} */
      var system = [];
      /** @type {any[]} */
      var contents = [];
      messages.forEach(function (/** @type {any} */ m) {
        var items = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (Array.isArray(m.content) ? m.content : []);
        /** @type {any[]} */
        var parts = [];
        items.forEach(function (/** @type {any} */ it) {
          if (it.type === 'text') { if (String(it.text) !== '') parts.push({ text: String(it.text) }); return; } // Gemini rejects empty text parts (e.g. an empty answer repaired as the assistant turn)
          var mt = geminiImage(it);
          if (mt) parts.push({ inlineData: { mimeType: mt[1], data: mt[2] } });
        });
        if (m.role === 'system') parts.forEach(function (p) { if (p.text !== undefined) system.push(p.text); });
        else if (parts.length) contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: parts });
      });
      /** @type {any} */
      var body = { contents: contents };
      if (system.length) body.systemInstruction = { parts: [{ text: system.join('\n') }] };
      /** @type {any} */
      var gc = {};
      if (isNum(route.Max_Tokens)) gc.maxOutputTokens = Number(route.Max_Tokens);
      if (isNum(route.Temperature)) gc.temperature = Number(route.Temperature);
      if (req.schema) { gc.responseMimeType = 'application/json'; gc.responseJsonSchema = geminiSchema(req.schema.schema); } // slim copy; the answer is still validated against the full schema
      if (Object.keys(gc).length) body.generationConfig = gc;
      return body;
    }

    /** @param {any} a @param {any} route @param {'ok'|'schema_fail'|'timeout'|'error'} status @param {boolean|undefined} schemaValid @param {boolean} fb @param {boolean} repair */
    function record(a, route, status, schemaValid, fb, repair) {
      var ts = new Date(deps.now()).toISOString();
      usageRows.push({
        Usage_ID: 'LU_' + ts + '_' + Math.floor(deps.random() * 1e6), Ts: ts, Task_Key: req.task, Model: a.model || String(route.Model || route.Alias), Fallback_Used: fb,
        Prompt_ID: req.promptId || '', Prompt_Version: req.promptVersion === undefined ? '' : req.promptVersion,
        Tokens_In: a.usage.promptTokens, Tokens_Out: a.usage.completionTokens, Cost_EUR: a.cost.costEur, Latency_ms: a.latency, Status: status,
        Cached_Tokens: a.usage.cachedTokens, Cost_Source: a.cost.source, Schema_Valid: schemaValid === undefined ? '' : schemaValid, Repair_Used: repair,
        Job_ID: req.jobId || '', Op_ID: req.opId || ''
      });
    }
  }

  /** Keywords that blow up Gemini's constrained decoding ("schema produces a constraint that has too many states", 400 on the AG-02 horizon schema). */
  var GEMINI_DROP = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'format', 'pattern', 'multipleOf', 'uniqueItems'];
  /** Deep copy of a response schema without bounds/length limits/formats, for Gemini only. Structure (type, properties, required, items, enum, additionalProperties, anyOf) stays;
   * the dropped constraints are still enforced by validate() on the parsed answer (schema_fail -> repair turn). Never mutates the input. @param {any} s @returns {any} */
  function geminiSchema(s) {
    if (Array.isArray(s)) return s.map(geminiSchema);
    if (!s || typeof s !== 'object') return s;
    /** @type {any} */ var o = {};
    Object.keys(s).forEach(function (k) {
      if (GEMINI_DROP.indexOf(k) >= 0) return;
      o[k] = (k === 'enum' || k === 'const' || k === 'default' || k === 'examples') ? s[k] // values, not schemas
        : ((k === 'properties' || k === '$defs' || k === 'definitions') && s[k] && typeof s[k] === 'object') ? mapValues(s[k]) : geminiSchema(s[k]);
    });
    return o;
  }
  /** properties map: keys are field names (a field may be called "format" or "pattern"), only the values are schemas. @param {any} props @returns {any} */
  function mapValues(props) {
    /** @type {any} */
    var o = {};
    Object.keys(props).forEach(function (k) { o[k] = geminiSchema(props[k]); });
    return o;
  }

  /** @param {any} v @returns {boolean} */
  function isNum(v) { return v !== '' && v !== null && v !== undefined && isFinite(Number(v)); }

  /** Month-to-date spend from LlmUsage rows (computed on read, no rollup). @param {any[]} rows @param {string} monthPrefix 'YYYY-MM' @param {(d: Date) => string} [monthOf] month key of an instant (Apps Script: sheet timezone); default = UTC prefix of the ISO Ts @returns {number} */
  function monthSpend(rows, monthPrefix, monthOf) {
    var s = 0;
    rows.forEach(function (r) {
      var ts = r.Ts && typeof r.Ts.getTime === 'function' ? r.Ts.toISOString() : String(r.Ts); // Sheets may hand back a Date for a ts cell
      var inMonth = monthOf ? (isNaN(Date.parse(ts)) ? false : monthOf(new Date(Date.parse(ts))) === monthPrefix) : ts.indexOf(monthPrefix) === 0; // monthOf = sheet-timezone month of an instant
      if (inMonth) s += Number(r.Cost_EUR) || 0;
    });
    return round6(s);
  }

  /**
   * Parse a provider model-list response. LiteLLM/OpenAI-compatible: {data:[{id, owned_by}]}; Gemini: {models:[{name:'models/x', ...}]}.
   * P5-1: also LiteLLM /model/info ({data:[{model_name, model_info:{input_cost_per_token, ...}}]}) and OpenRouter ({data:[{id, context_length, pricing:{prompt, completion}, top_provider}]}).
   * Pure; never returns keys or the raw body. Metadata keys (priceIn1M/priceOut1M USD per 1M tokens, context, maxCompletion) appear ONLY when the provider states a positive finite value —
   * absent/0/negative/non-numeric = unknown, never guessed (Gemini lists limits but no prices). @param {string} provider @param {string} body @param {{max?:number}} [opts] max models kept (default 200 = editor dropdown; the catalog sync passes a large cap so OpenRouter's 300+ list is not cut)
   * @returns {{ok:boolean, models:Array<{id:string, ownedBy:string, priceIn1M?:number, priceOut1M?:number, context?:number, maxCompletion?:number}>}}
   */
  function parseModelList(provider, body, opts) {
    var j;
    try { j = JSON.parse(body); } catch { return { ok: false, models: [] }; }
    if (!j || typeof j !== 'object') return { ok: false, models: [] };
    var arr = Array.isArray(j) ? j : (Array.isArray(j.data) ? j.data : (Array.isArray(j.models) ? j.models : null));
    if (!arr) return { ok: false, models: [] };
    /** @type {(v:any) => number|undefined} */
    var pos = function (v) { var n = (v === '' || v === null || v === undefined || typeof v === 'boolean') ? NaN : Number(v); return isFinite(n) && n > 0 ? n : undefined; };
    /** USD per token -> USD per 1M tokens, 6 decimals (kills 0.0000025*1e6 float noise). @type {(v:any) => number|undefined} */
    var per1M = function (v) { var n = pos(v); return n === undefined ? undefined : Math.round(n * 1e6 * 1e6) / 1e6; };
    /** @type {Record<string, boolean>} */ var seen = {};
    /** @type {Array<{id:string, ownedBy:string, priceIn1M?:number, priceOut1M?:number, context?:number, maxCompletion?:number}>} */ var out = [];
    arr.forEach(function (/** @type {any} */ m) {
      var id = String((m && (m.id || m.name || m.model_name)) || '').replace(/^models\//, '').trim();
      if (!id || seen[id]) return;
      seen[id] = true;
      /** @type {{id:string, ownedBy:string, priceIn1M?:number, priceOut1M?:number, context?:number, maxCompletion?:number}} */
      var e = { id: id.slice(0, 128), ownedBy: String((m && (m.owned_by || m.owner || '')) || '').slice(0, 64) };
      var mi = (m && m.model_info && typeof m.model_info === 'object') ? m.model_info : m; // LiteLLM nests the numbers
      var pr = (m && m.pricing && typeof m.pricing === 'object') ? m.pricing : null;        // OpenRouter: strings, USD per token
      var tp = (m && m.top_provider && typeof m.top_provider === 'object') ? m.top_provider : null;
      var pIn = per1M(pr ? pr.prompt : mi.input_cost_per_token), pOut = per1M(pr ? pr.completion : mi.output_cost_per_token);
      var ctx = pos(m && m.context_length) || pos(tp && tp.context_length) || pos(mi.max_input_tokens) || pos(m && m.inputTokenLimit);
      var mc = pos(tp && tp.max_completion_tokens) || pos(mi.max_output_tokens) || pos(m && m.outputTokenLimit) || pos(mi.max_tokens);
      if (pIn !== undefined) e.priceIn1M = pIn;
      if (pOut !== undefined) e.priceOut1M = pOut;
      if (ctx !== undefined) e.context = Math.floor(ctx);
      if (mc !== undefined) e.maxCompletion = Math.floor(mc);
      out.push(e);
    });
    return { ok: true, models: out.slice(0, (opts && opts.max) || 200) };
  }

  return { PROVIDERS: true, validate: validate, routesFor: routesFor, invalidPriceAliases: invalidPriceAliases, cost: cost, budgetState: budgetState, classify: classify, call: call, monthSpend: monthSpend, parseJson: parseJson, parseModelList: parseModelList, DEFAULTS: { syncTotalMs: SYNC_TOTAL_MS, jobTotalMs: JOB_TOTAL_MS, maxTries: MAX_TRIES } }; /* P3-2: the adapter's inert fallbacks (ApiLlm_config_) */
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LlmCore;
