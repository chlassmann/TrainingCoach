// @ts-check
/* global ScriptApp, CacheService, Sheets, HtmlService,PropertiesService, UrlFetchApp, SpreadsheetApp, LockService, Utilities */
// P0 spikes (08 MIG-01..03). Throwaway code: not part of the real app.
// Secrets live only in Script Properties: LITELLM_BASE_URL, LITELLM_KEY, optional LITELLM_KEY_SMALLBUDGET.

/** Bump on every redeploy so the MIG-01 page shows which version is running. */
var BUILD = '4';

var PAGES = { index: 'Index', mig01: 'Mig01', mig02: 'Mig02', mig03: 'Mig03' };

/** @param {{parameter?: Object<string,string>}} e */
function doGet(e) {
  var p = (e && e.parameter && e.parameter.page) || 'index';
  var file = Object.prototype.hasOwnProperty.call(PAGES, p) ? PAGES[p] : 'Index';
  var t = HtmlService.createTemplateFromFile(file);
  t.build = BUILD;
  t.url = ScriptApp.getService().getUrl();
  return t.evaluate()
    .setTitle('Trainingscoach – P0-Spikes')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Server time and build, used for round-trip and cold-start measurement. */
function spike_ping() {
  return { serverTs: Date.now(), build: BUILD };
}

// ---------------------------------------------------------------- MIG-01 check log (server copy)

/**
 * Keep a copy of every MIG-01 check outside localStorage, so a wipe of the browser storage
 * does not also erase the evidence of when it happened. Last 60 entries (Properties value limit 9 KB).
 * @param {{ts:number, mode:string, moment:string, ok:number, found:boolean, build:string, origin:string, standalone?:boolean, writtenAt?:number}} rec
 */
function mig01_logCheck(rec) {
  var props = PropertiesService.getScriptProperties();
  var log = [];
  try { log = JSON.parse(props.getProperty('MIG01_LOG') || '[]'); } catch (e) { log = []; }
  log.push({ ts: Number(rec.ts), mode: String(rec.mode).slice(0, 20), moment: String(rec.moment).slice(0, 30),
    ok: Number(rec.ok), found: !!rec.found, build: String(rec.build).slice(0, 10), origin: String(rec.origin).slice(0, 90),
    standalone: !!rec.standalone, writtenAt: Number(rec.writtenAt) || null });
  while (JSON.stringify(log).length > 8500) log.shift();
  props.setProperty('MIG01_LOG', JSON.stringify(log));
  return log;
}

/** Server copy of the MIG-01 check log. */
function mig01_getLog() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('MIG01_LOG') || '[]'); } catch (e) { return []; }
}

// ---------------------------------------------------------------- MIG-02 LiteLLM

/** @param {string} name */
function prop_(name) {
  var v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v) throw new Error('Script-Property fehlt: ' + name);
  return v;
}

function baseUrl_() {
  return prop_('LITELLM_BASE_URL').replace(/\/+$/, '');
}

/**
 * Remove every configured secret from a string before it leaves the server.
 * @param {string} s
 */
function redact_(s) {
  var props = PropertiesService.getScriptProperties();
  ['LITELLM_KEY', 'LITELLM_KEY_SMALLBUDGET', 'LITELLM_BASE_URL'].forEach(function (k) {
    var v = props.getProperty(k);
    if (v) s = s.split(v).join('[REDACTED]');
  });
  var base = props.getProperty('LITELLM_BASE_URL');
  var host = base ? (base.match(/^https?:\/\/([^\/:]+)/) || [])[1] : '';
  if (host) s = s.split(host).join('[PROXY]');
  return s;
}

/** Only cost/spend headers, never the full header set. @param {Object<string, any>} h */
function pickHeaders_(h) {
  /** @type {Object<string,string>} */
  var out = {};
  Object.keys(h || {}).forEach(function (k) {
    var lk = k.toLowerCase();
    if (lk.indexOf('x-litellm') === 0 && (lk.indexOf('cost') >= 0 || lk.indexOf('spend') >= 0 || lk.indexOf('budget') >= 0)) {
      out[lk] = String(h[k]);
    }
  });
  return out;
}

/** About 3k tokens of German filler text (~4 chars per token). */
function longPrompt_() {
  var s = 'Trainingsprotokoll: Bankdrücken 3 Sätze à 8 Wiederholungen mit 62,5 kg, RIR 2. ' +
    'Rudern am Kabel 3 Sätze à 10 Wiederholungen mit 55 kg, RIR 1. Schlaf 7 Stunden, Energie normal. ';
  var out = '';
  while (out.length < 12000) out += s;
  return out + '\nFasse das Protokoll in einem deutschen Satz zusammen.';
}

/**
 * One chat completion. Returns timings and status, never the key or full headers.
 * @param {string} model
 * @param {'small'|'large'|'long_output'} size
 * @param {number=} timeoutS  passed to LiteLLM as request timeout (UrlFetchApp itself has no timeout option)
 * @param {boolean=} smallBudgetKey use LITELLM_KEY_SMALLBUDGET instead of LITELLM_KEY
 */
function mig02_call(model, size, timeoutS, smallBudgetKey) {
  var content = size === 'large' ? longPrompt_()
    : size === 'long_output' ? 'Schreibe einen deutschen Aufsatz mit mindestens 1500 Wörtern über Krafttraining.'
    : 'Antworte nur mit: OK';
  /** @type {Object<string, any>} */
  var body = {
    model: model,
    messages: [{ role: 'user', content: content }],
    // Generous caps: reasoning models count hidden tokens against the cap; the prompts ask for short answers.
    max_tokens: size === 'long_output' ? 3000 : (size === 'large' ? 400 : 200)
  };
  if (timeoutS) body.timeout = timeoutS;
  var key = prop_(smallBudgetKey ? 'LITELLM_KEY_SMALLBUDGET' : 'LITELLM_KEY');
  var t0 = Date.now();
  var res;
  try {
    res = UrlFetchApp.fetch(baseUrl_() + '/v1/chat/completions', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + key, 'x-request-id': Utilities.getUuid() },
      muteHttpExceptions: true,
      payload: JSON.stringify(body)
    });
  } catch (err) {
    return { model: model, size: size, ms: Date.now() - t0, status: 0, error: redact_(String(err)).slice(0, 300) };
  }
  var ms = Date.now() - t0;
  var text = res.getContentText();
  var status = res.getResponseCode();
  /** @type {Object<string, any>} */
  var out = { model: model, size: size, ms: ms, status: status, bytes: text.length, headers: pickHeaders_(res.getHeaders()) };
  if (status === 200) {
    try {
      var j = JSON.parse(text);
      out.usage = j.usage || null;
      out.servedModel = j.model || null;
      var ch = j.choices && j.choices[0] ? j.choices[0] : null;
      out.finish = ch ? ch.finish_reason : null;
      out.contentChars = ch && ch.message && ch.message.content ? String(ch.message.content).length : 0;
      // An empty answer cut off by the token cap is not a usable result (reasoning models).
      if (out.contentChars === 0) out.error = 'leere Antwort (finish ' + out.finish + ')';
    } catch (e2) {
      out.error = 'Antwort ist kein JSON';
    }
  } else {
    out.error = redact_(text).slice(0, 800);
  }
  return out;
}

/** List model ids visible to the virtual key. */
function mig02_models() {
  var t0 = Date.now();
  var res;
  try {
    res = UrlFetchApp.fetch(baseUrl_() + '/v1/models', {
      headers: { Authorization: 'Bearer ' + prop_('LITELLM_KEY') },
      muteHttpExceptions: true
    });
  } catch (err) {
    return { ms: Date.now() - t0, status: 0, ids: [], error: redact_(String(err)).slice(0, 300) };
  }
  var status = res.getResponseCode();
  var ids = [];
  if (status === 200) {
    try { ids = (JSON.parse(res.getContentText()).data || []).map(function (m) { return m.id; }); } catch (e) { ids = []; }
  }
  return { ms: Date.now() - t0, status: status, ids: ids, error: status === 200 ? null : redact_(res.getContentText()).slice(0, 300) };
}

// ---------------------------------------------------------------- MIG-03 quotas / sheet timing

/** Tab layout of the test sheet: name -> [rows at 1x, columns]. 1x = about one year of per-set logging. */
var TABS = {
  Sets: [5500, 30], Sessions: [300, 15], BodyMetrics: [400, 12], Readiness: [300, 6],
  PlanHorizon: [150, 20], Exercises: [150, 15], ExerciseMuscle: [300, 4], Preferences: [60, 8],
  Jobs: [500, 12], Proposals: [200, 12], LlmUsage: [3000, 10], OpsDedup: [6000, 4], AppLog: [5000, 8],
  RuleParams: [80, 5], Config: [40, 3]
};

/**
 * Create the test spreadsheet once; later calls reuse it (id kept in Script Properties, not in the
 * browser, so a blocked localStorage cannot orphan sheets). User deletes it after the spike.
 */
function mig03_createSheet() {
  var props = PropertiesService.getScriptProperties();
  var existing = props.getProperty('MIG03_SHEET_ID');
  if (existing) {
    try {
      var old = SpreadsheetApp.openById(existing);
      // Reuse only a complete sheet. A sheet in the Drive trash still opens: delete MIG03_SHEET_ID by hand then.
      var complete = Object.keys(TABS).every(function (t) { return !!old.getSheetByName(t); });
      if (complete) return { id: existing, url: old.getUrl(), tabs: Object.keys(TABS), reused: true };
    } catch (e) { /* deleted in Drive: create a new one */ }
  }
  var ss = SpreadsheetApp.create('P0-Spike Trainingscoach (löschen)');
  var names = Object.keys(TABS);
  var first = ss.getSheets()[0];
  first.setName(names[0]);
  for (var i = 1; i < names.length; i++) ss.insertSheet(names[i]);
  props.setProperty('MIG03_SHEET_ID', ss.getId()); // only after all tabs exist
  return { id: ss.getId(), url: ss.getUrl(), tabs: names, reused: false };
}

/** Id of the test sheet, if created. */
function mig03_sheetId() {
  return PropertiesService.getScriptProperties().getProperty('MIG03_SHEET_ID');
}

/**
 * Fill one tab with synthetic rows at the given scale. One call per tab keeps each execution short.
 * @param {string} id @param {string} tab @param {number} scale
 */
function mig03_fillTab(id, tab, scale) {
  if (!Object.prototype.hasOwnProperty.call(TABS, tab)) throw new Error('Unbekannter Tab: ' + tab);
  var dims = TABS[tab];
  var rows = Math.round(dims[0] * scale), cols = dims[1];
  var sh = SpreadsheetApp.openById(id).getSheetByName(tab);
  if (!sh) throw new Error('Tab fehlt: ' + tab);
  var t0 = Date.now();
  var header = [];
  for (var c = 0; c < cols; c++) header.push('Col_' + c);
  var data = [header];
  for (var r = 0; r < rows; r++) {
    var row = [];
    for (var c2 = 0; c2 < cols; c2++) {
      row.push(c2 === 0 ? 'ID_' + r : (c2 % 3 === 0 ? 'Text ' + r + '-' + c2 : r * 0.5 + c2));
    }
    data.push(row);
  }
  sh.clear();
  if (sh.getMaxRows() < data.length) sh.insertRowsAfter(sh.getMaxRows(), data.length - sh.getMaxRows());
  if (sh.getMaxColumns() < cols) sh.insertColumnsAfter(sh.getMaxColumns(), cols - sh.getMaxColumns());
  sh.getRange(1, 1, data.length, cols).setValues(data);
  SpreadsheetApp.flush();
  return { tab: tab, rows: rows, cols: cols, ms: Date.now() - t0 };
}

/** Actual size of the test sheet (rows per tab and the scale it implies), logged before every measurement. @param {string} id */
function mig03_sheetInfo(id) {
  var ss = SpreadsheetApp.openById(id);
  /** @type {Object<string, number>} */
  var rows = {};
  var cells = 0;
  ss.getSheets().forEach(function (sh) {
    var r = Math.max(0, sh.getLastRow() - 1);
    rows[sh.getName()] = r;
    cells += sh.getLastRow() * sh.getLastColumn();
  });
  return { rows: rows, cells: cells, scaleFromSets: Math.round(((rows.Sets || 0) / TABS.Sets[0]) * 100) / 100 };
}

/** Bootstrap equivalent: read every tab with getValues(). @param {string} id */
function mig03_bootstrap(id) {
  var t0 = Date.now();
  var ss = SpreadsheetApp.openById(id);
  var tOpen = Date.now() - t0;
  /** @type {Object<string, number>} */
  var perTab = {};
  var cells = 0;
  /** @type {any[][][]} */
  var all = [];
  ss.getSheets().forEach(function (sh) {
    var t1 = Date.now();
    var v = sh.getDataRange().getValues();
    perTab[sh.getName()] = Date.now() - t1;
    cells += v.length * (v[0] ? v[0].length : 0);
    all.push(v);
  });
  var totalMs = Date.now() - t0;
  // Serialised size measured outside the timer, like the other bootstrap arms.
  var jsonBytes = all.reduce(function (n, v) { return n + JSON.stringify(v).length; }, 0);
  return { totalMs: totalMs, openMs: tOpen, perTabMs: perTab, cells: cells, jsonBytes: jsonBytes };
}

/** Bootstrap variant that skips the large append-only tabs (what the real app would likely do). @param {string} id */
function mig03_bootstrapSmall(id) {
  var skip = { Sets: 1, LlmUsage: 1, OpsDedup: 1, AppLog: 1 };
  var t0 = Date.now();
  var ss = SpreadsheetApp.openById(id);
  var cells = 0;
  ss.getSheets().forEach(function (sh) {
    if (Object.prototype.hasOwnProperty.call(skip, sh.getName())) return;
    var v = sh.getDataRange().getValues();
    cells += v.length * (v[0] ? v[0].length : 0);
  });
  // Last 600 Sets rows (about 6 weeks) instead of the whole tab.
  var sets = ss.getSheetByName('Sets');
  if (sets) {
    var last = sets.getLastRow();
    var n = Math.min(600, Math.max(0, last - 1));
    if (n > 0) cells += sets.getRange(last - n + 1, 1, n, sets.getLastColumn()).getValues().length * sets.getLastColumn();
  }
  return { totalMs: Date.now() - t0, cells: cells };
}

var BIG_TABS = { Sets: 1, LlmUsage: 1, OpsDedup: 1, AppLog: 1 };

/** A1 ranges of the reduced bootstrap: all small tabs whole, Sets only the last 600 rows. @param {string} id */
function smallRanges_(id) {
  var ranges = Object.keys(TABS).filter(function (t) { return !Object.prototype.hasOwnProperty.call(BIG_TABS, t); });
  var sets = SpreadsheetApp.openById(id).getSheetByName('Sets');
  if (sets) {
    var last = sets.getLastRow();
    ranges.push('Sets!A' + Math.max(2, last - 599) + ':AD' + last);
  }
  return ranges;
}

/** Reduced bootstrap with ONE Sheets API call (values.batchGet) instead of one getValues per tab. @param {string} id */
function mig03_bootstrapBatch(id) {
  var t0 = Date.now();
  var ranges = smallRanges_(id);
  var tRanges = Date.now() - t0;
  var res = Sheets.Spreadsheets.Values.batchGet(id, { ranges: ranges, valueRenderOption: 'UNFORMATTED_VALUE' });
  var cells = 0;
  (res.valueRanges || []).forEach(function (vr) { (vr.values || []).forEach(function (r) { cells += r.length; }); });
  return { totalMs: Date.now() - t0, rangesMs: tRanges, cells: cells, jsonBytes: JSON.stringify(res.valueRanges || []).length };
}

/**
 * Reduced bootstrap that returns the data itself, so the client round trip (clientMs) includes
 * serialisation and transport to the phone, as the real app would pay it. @param {string} id
 */
function mig03_bootstrapPayload(id) {
  var t0 = Date.now();
  var res = Sheets.Spreadsheets.Values.batchGet(id, { ranges: smallRanges_(id), valueRenderOption: 'UNFORMATTED_VALUE' });
  return { serverMs: Date.now() - t0, data: res.valueRanges || [] };
}

var CACHE_PREFIX = 'mig03_bundle_';
var CHUNK = 90000; // below the 100 KB per-value cache limit

/** Build the reduced bundle and store it in CacheService in chunks (what a write would refresh). @param {string} id */
function mig03_cachePut(id) {
  var t0 = Date.now();
  var res = Sheets.Spreadsheets.Values.batchGet(id, { ranges: smallRanges_(id), valueRenderOption: 'UNFORMATTED_VALUE' });
  var json = JSON.stringify(res.valueRanges || []);
  /** @type {Object<string,string>} */
  var parts = {};
  var n = Math.ceil(json.length / CHUNK);
  for (var i = 0; i < n; i++) parts[CACHE_PREFIX + i] = json.slice(i * CHUNK, (i + 1) * CHUNK);
  parts[CACHE_PREFIX + 'n'] = String(n);
  CacheService.getScriptCache().putAll(parts, 21600);
  return { totalMs: Date.now() - t0, bytes: json.length, chunks: n };
}

/** Bootstrap from the cached bundle only (no Sheet access). */
function mig03_cacheRead() {
  var t0 = Date.now();
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get(CACHE_PREFIX + 'n') || 0);
  if (!n) return { totalMs: Date.now() - t0, hit: false };
  var keys = [];
  for (var i = 0; i < n; i++) keys.push(CACHE_PREFIX + i);
  var got = cache.getAll(keys);
  var json = keys.map(function (k) { return got[k] || ''; }).join('');
  var complete = keys.every(function (k) { return Object.prototype.hasOwnProperty.call(got, k); });
  var data = complete ? JSON.parse(json) : null;
  return { totalMs: Date.now() - t0, hit: complete, bytes: json.length, ranges: data ? data.length : 0 };
}

/** api_batchWrite equivalent: 30 rows appended to Sets under ScriptLock. @param {string} id */
function mig03_batchWrite(id) {
  var t0 = Date.now();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var tLock = Date.now() - t0;
  try {
    var sh = SpreadsheetApp.openById(id).getSheetByName('Sets');
    if (!sh) throw new Error('Tab fehlt: Sets');
    var cols = sh.getLastColumn();
    var rows = [];
    for (var r = 0; r < 30; r++) {
      var row = [];
      for (var c = 0; c < cols; c++) row.push(c === 0 ? 'W_' + Utilities.getUuid() : r + c);
      rows.push(row);
    }
    var last = sh.getLastRow();
    if (last + rows.length > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), last + rows.length - sh.getMaxRows());
    sh.getRange(last + 1, 1, rows.length, cols).setValues(rows);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { totalMs: Date.now() - t0, lockMs: tLock };
}

var TICK_HANDLER = 'mig03_tickHandler';

/** Start a real 1-min time-driven trigger running the empty tick (stop it with mig03_tickStop). */
function mig03_tickStart() {
  mig03_tickStop();
  PropertiesService.getScriptProperties().deleteProperty('MIG03_TICKS');
  ScriptApp.newTrigger(TICK_HANDLER).timeBased().everyMinutes(1).create();
  return { started: Date.now() };
}

/** Delete every trigger of the tick test. */
function mig03_tickStop() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === TICK_HANDLER) { ScriptApp.deleteTrigger(t); n++; }
  });
  return { deleted: n };
}

/** Trigger handler: one empty tick, duration kept in Script Properties (last ~150). Billed time incl. cold start: Executions page. */
function mig03_tickHandler() {
  var t0 = Date.now();
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('MIG03_SHEET_ID');
  var r = id ? mig03_emptyTick(id) : { ms: 0, open: 0 };
  var log = [];
  try { log = JSON.parse(props.getProperty('MIG03_TICKS') || '[]'); } catch (e) { log = []; }
  log.push([t0, r.ms, Date.now() - t0]);
  while (JSON.stringify(log).length > 8500) log.shift();
  props.setProperty('MIG03_TICKS', JSON.stringify(log));
}

/** Recorded real ticks: [startTs, tickMs, handlerMs]. */
function mig03_tickLog() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('MIG03_TICKS') || '[]'); } catch (e) { return []; }
}

/** Cost of one empty 1-min trigger tick: open sheet, read Jobs, find no open row. @param {string} id */
function mig03_emptyTick(id) {
  var t0 = Date.now();
  var sh = SpreadsheetApp.openById(id).getSheetByName('Jobs');
  var v = sh ? sh.getDataRange().getValues() : [];
  var open = v.filter(function (r) { return r[1] === 'queued'; }).length;
  return { ms: Date.now() - t0, open: open };
}
