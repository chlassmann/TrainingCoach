// @ts-check
/* global ScriptApp, HtmlService,PropertiesService, UrlFetchApp, SpreadsheetApp, LockService, Utilities */
// P0 spikes (08 MIG-01..03). Throwaway code: not part of the real app.
// Secrets live only in Script Properties: LITELLM_BASE_URL, LITELLM_KEY, optional LITELLM_KEY_SMALLBUDGET.

/** Bump on every redeploy so the MIG-01 page shows which version is running. */
var BUILD = '1';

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
 * @param {{ts:number, mode:string, moment:string, ok:number, found:boolean, build:string, origin:string}} rec
 */
function mig01_logCheck(rec) {
  var props = PropertiesService.getScriptProperties();
  var log = [];
  try { log = JSON.parse(props.getProperty('MIG01_LOG') || '[]'); } catch (e) { log = []; }
  log.push({ ts: Number(rec.ts), mode: String(rec.mode).slice(0, 20), moment: String(rec.moment).slice(0, 30),
    ok: Number(rec.ok), found: !!rec.found, build: String(rec.build).slice(0, 10), origin: String(rec.origin).slice(0, 90) });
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
    out.error = redact_(text).slice(0, 300);
  }
  return out;
}

/** List model ids visible to the virtual key. */
function mig02_models() {
  var t0 = Date.now();
  var res = UrlFetchApp.fetch(baseUrl_() + '/v1/models', {
    headers: { Authorization: 'Bearer ' + prop_('LITELLM_KEY') },
    muteHttpExceptions: true
  });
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
      return { id: existing, url: old.getUrl(), tabs: Object.keys(TABS), reused: true };
    } catch (e) { /* deleted in Drive: create a new one */ }
  }
  var ss = SpreadsheetApp.create('P0-Spike Trainingscoach (löschen)');
  props.setProperty('MIG03_SHEET_ID', ss.getId());
  var names = Object.keys(TABS);
  var first = ss.getSheets()[0];
  first.setName(names[0]);
  for (var i = 1; i < names.length; i++) ss.insertSheet(names[i]);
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

/** Bootstrap equivalent: read every tab with getValues(). @param {string} id */
function mig03_bootstrap(id) {
  var t0 = Date.now();
  var ss = SpreadsheetApp.openById(id);
  var tOpen = Date.now() - t0;
  /** @type {Object<string, number>} */
  var perTab = {};
  var cells = 0, jsonBytes = 0;
  ss.getSheets().forEach(function (sh) {
    var t1 = Date.now();
    var v = sh.getDataRange().getValues();
    perTab[sh.getName()] = Date.now() - t1;
    cells += v.length * (v[0] ? v[0].length : 0);
    jsonBytes += JSON.stringify(v).length;
  });
  return { totalMs: Date.now() - t0, openMs: tOpen, perTabMs: perTab, cells: cells, jsonBytes: jsonBytes };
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

/** Cost of one empty 1-min trigger tick: open sheet, read Jobs, find no open row. @param {string} id */
function mig03_emptyTick(id) {
  var t0 = Date.now();
  var sh = SpreadsheetApp.openById(id).getSheetByName('Jobs');
  var v = sh ? sh.getDataRange().getValues() : [];
  var open = v.filter(function (r) { return r[1] === 'queued'; }).length;
  return { ms: Date.now() - t0, open: open };
}
