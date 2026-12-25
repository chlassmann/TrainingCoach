// @ts-check
'use strict';
/**
 * P5 model catalog core (pure, no Apps Script globals): normalise provider model metadata into ModelCatalog rows,
 * plan an idempotent upsert, and detect price drift between ModelRouting and the catalog.
 * Adapter: Api_model_catalog.gs (fetches, cache, sheet writes, job, trigger). Nothing here guesses a value:
 * an absent price stays blank, USD is never converted without a configured usd_eur, and drift is not compared across currencies.
 */
var CatalogCore = (function () {
  var DRIFT_THRESHOLD = 0.2; // relative deviation (both directions) that becomes a DataQuality finding
  var COLUMNS = ['Model', 'Provider', 'Context_Length', 'Max_Completion_Tokens', 'Price_In_per_1M', 'Price_Out_per_1M', 'Currency', 'Source', 'Fetched_At'];

  /** Comparison key of a model id: lower-case, no 'models/' prefix, no vendor prefix ('google/gemini-x' = 'gemini-x'). @param {any} id @returns {string} */
  function normId(id) {
    var s = String(id === undefined || id === null ? '' : id).trim().toLowerCase().replace(/^models\//, '');
    var i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  /** @param {any} v @returns {number|undefined} positive finite number or undefined (blank/0/negative/non-numeric = unknown) */
  function pos(v) {
    if (v === '' || v === null || v === undefined || typeof v === 'boolean') return undefined;
    var n = Number(typeof v === 'string' ? v.trim().replace(',', '.') : v);
    return isFinite(n) && n > 0 ? n : undefined;
  }

  /**
   * First model of a parsed list (LlmCore.parseModelList output) that matches: exact id (case-insensitive) first, then the vendor-stripped id.
   * @param {Array<any>} models @param {string} wanted @returns {any|null}
   */
  function findModel(models, wanted) {
    var w = String(wanted || '').trim().toLowerCase(), wn = normId(wanted);
    if (!w || !Array.isArray(models)) return null;
    /** @type {any} */ var exact = null;
    /** @type {any} */ var loose = null;
    /** @type {any} */ var loosePriced = null;
    models.forEach(function (m) {
      var id = String(m && m.id || '').toLowerCase();
      if (!exact && id === w) exact = m;
      if (normId(id) === wn) {
        if (!loose) loose = m;
        if (!loosePriced && pos(m.priceIn1M) !== undefined && pos(m.priceOut1M) !== undefined) loosePriced = m;
      }
    });
    return exact || loosePriced || loose || null;
  }

  /**
   * Merge metadata of several sources for one model (priority order = array order): a field is taken from the first source that states it,
   * source = the names that contributed, joined with '+'. Returns null when no source knows the model.
   * @param {Array<{source:string, models:Array<any>}>} sources @param {string} model
   * @returns {{priceIn1M?:number, priceOut1M?:number, context?:number, maxCompletion?:number, source:string}|null}
   */
  function mergeMeta(sources, model) {
    /** @type {any} */ var out = {};
    /** @type {string[]} */ var used = [];
    (sources || []).forEach(function (s) {
      var m = findModel(s.models, model);
      if (!m) return;
      var took = false;
      ['priceIn1M', 'priceOut1M', 'context', 'maxCompletion'].forEach(function (k) {
        if (out[k] === undefined && pos(m[k]) !== undefined) { out[k] = Number(m[k]); took = true; }
      });
      if (took) used.push(s.source);
    });
    if (!used.length) return null;
    out.source = used.join('+');
    return out;
  }

  /**
   * Catalog row from merged metadata. Prices are EUR only when a usable usd_eur is given; otherwise USD and Currency 'USD' (never a guessed rate).
   * @param {string} provider @param {string} model @param {any} meta mergeMeta result @param {any} usdEur @param {string} fetchedAt ISO instant
   * @returns {Record<string, string|number>}
   */
  function toRow(provider, model, meta, usdEur, fetchedAt) {
    var rate = pos(usdEur);
    var cur = rate ? 'EUR' : 'USD';
    /** @type {(v:any) => number|string} */
    var price = function (v) { var n = pos(v); return n === undefined ? '' : Math.round(n * (rate || 1) * 1e6) / 1e6; };
    var hasPrice = pos(meta.priceIn1M) !== undefined || pos(meta.priceOut1M) !== undefined;
    return {
      Model: String(model), Provider: String(provider).toLowerCase(),
      Context_Length: pos(meta.context) === undefined ? '' : Math.floor(Number(meta.context)),
      Max_Completion_Tokens: pos(meta.maxCompletion) === undefined ? '' : Math.floor(Number(meta.maxCompletion)),
      Price_In_per_1M: price(meta.priceIn1M), Price_Out_per_1M: price(meta.priceOut1M),
      Currency: hasPrice ? cur : '', Source: String(meta.source || ''), Fetched_At: String(fetchedAt)
    };
  }

  var KEEP_IF_BLANK = ['Context_Length', 'Max_Completion_Tokens', 'Price_In_per_1M', 'Price_Out_per_1M', 'Currency'];
  /** @param {any} r @returns {string} */
  function keyOf(r) { return String(r.Provider || '').trim().toLowerCase() + '|' + String(r.Model || '').trim().toLowerCase(); }
  /** @param {any} v @returns {string} comparison form of a cell: numbers as plain text, blanks as '' */
  function cell(v) { if (v === '' || v === null || v === undefined) return ''; var n = Number(v); return typeof v !== 'object' && String(v).trim() !== '' && isFinite(n) ? String(n) : String(v).trim(); }

  /**
   * Idempotent upsert plan keyed by Provider+Model. A row is rewritten only when a data column or the fetch DAY differs, so a second run on the
   * same day changes nothing. Rev bumps on update. @param {Array<any>} existing sheet rows @param {Array<any>} incoming toRow results
   * @returns {{inserts:Array<Record<string,any>>, updates:Array<{key:string, values:Record<string,any>}>, unchanged:number}}
   */
  function planUpsert(existing, incoming) {
    /** @type {Record<string, any>} */ var byKey = {};
    (existing || []).forEach(function (r) { byKey[keyOf(r)] = r; });
    /** @type {Record<string, boolean>} */ var seen = {};
    /** @type {Array<any>} */ var inserts = [];
    /** @type {Array<any>} */ var updates = [];
    var unchanged = 0;
    (incoming || []).forEach(function (n) {
      var k = keyOf(n);
      if (seen[k]) return; // same model twice in one batch: first wins
      seen[k] = true;
      var old = byKey[k];
      if (!old) { inserts.push(Object.assign({ Rev: 1 }, n)); return; }
      /* a source that failed/dropped a field must not wipe a known value: blank incoming data fields keep the stored value (review finding) */
      /** @type {Record<string, any>} */ var keep = {};
      var keptPrice = false;
      KEEP_IF_BLANK.forEach(function (c) { if (cell(n[c]) === '' && cell(old[c]) !== '') { keep[c] = old[c]; if (c.indexOf('Price_') === 0) keptPrice = true; } });
      if (keptPrice) { keep.Currency = old.Currency; keep.Source = old.Source; }
      n = Object.assign({}, n, keep);
      var diff = COLUMNS.some(function (c) {
        if (c === 'Fetched_At') return cell(old[c]).slice(0, 10) !== cell(n[c]).slice(0, 10);
        return cell(old[c]) !== cell(n[c]);
      });
      if (!diff) { unchanged++; return; }
      updates.push({ key: String(old.Provider) + '|' + String(old.Model), values: Object.assign({}, n, { Rev: (Number(old.Rev) || 0) + 1 }) });
    });
    return { inserts: inserts, updates: updates, unchanged: unchanged };
  }

  /**
   * Price drift of ACTIVE ModelRouting rows against the catalog (|routing - catalog| / catalog > threshold, either direction, per price field).
   * Prices are compared only when the catalog row is EUR (ModelRouting prices are EUR: they book Cost_EUR); a USD catalog row is reported in `skipped`.
   * @param {Array<any>} routing @param {Array<any>} catalog @param {number} [threshold]
   * @returns {{findings:Array<{task:string, order:string, alias:string, model:string, field:string, routing:number, catalog:number, ratio:number, source:string, provider:string}>, skipped:Array<{task:string, order:string, model:string, reason:string}>}}
   */
  function detectDrift(routing, catalog, threshold) {
    var th = threshold === undefined ? DRIFT_THRESHOLD : threshold;
    /** @type {Array<any>} */ var findings = [];
    /** @type {Array<any>} */ var skipped = [];
    (routing || []).forEach(function (r) {
      var active = r.Active === true || String(r.Active).toUpperCase() === 'TRUE';
      if (!active) return;
      var model = String(r.Model || r.Alias || '').trim();
      if (!model) return;
      var prov = String(r.Provider || '').trim().toLowerCase();
      var wn = normId(model);
      var cands = (catalog || []).filter(function (c) { return normId(c.Model) === wn && (pos(c.Price_In_per_1M) !== undefined || pos(c.Price_Out_per_1M) !== undefined); });
      if (!cands.length) return;
      var c = cands.filter(function (x) { return String(x.Provider || '').toLowerCase() === prov; })[0] || cands[0]; // same provider first, else any priced catalog row
      var task = String(r.Task_Key || ''), order = String(r.Order || '');
      if (String(c.Currency || '').toUpperCase() !== 'EUR') { skipped.push({ task: task, order: order, model: model, reason: 'Katalogpreis in ' + (String(c.Currency || '') || 'unbekannter Waehrung') + ' (usd_eur fehlt in Config): nicht verglichen' }); return; }
      [['Price_In_per_1M', 'in'], ['Price_Out_per_1M', 'out']].forEach(function (f) {
        var rp = pos(r[f[0]]), cp = pos(c[f[0]]);
        if (rp === undefined || cp === undefined) return;
        var ratio = Math.abs(rp - cp) / cp;
        if (ratio > th) findings.push({ task: task, order: order, alias: String(r.Alias || ''), model: model, field: f[0], routing: rp, catalog: cp, ratio: Math.round(ratio * 100) / 100, source: String(c.Source || ''), provider: String(c.Provider || '') });
      });
    });
    return { findings: findings, skipped: skipped };
  }

  /** @param {string} s @returns {string} short stable hash (djb2, base36) so a drift on another model of the same Task|Order is a new finding */
  function shortHash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }

  /**
   * DataQuality rows for drift findings, deterministic DQ_ID per routing row+field. A finding whose id (or id_<date> successor) is still open is not
   * appended again, so repeated saves/syncs never pile up; a resolved/ignored earlier row lets a recurring drift raise a new dated row.
   * @param {Array<any>} findings detectDrift().findings @param {Array<any>} existingDq DataQuality rows @param {string} nowIso
   * @returns {Array<Record<string,string>>}
   */
  function driftRows(findings, existingDq, nowIso) {
    /** @type {Record<string, boolean>} */ var open = {};
    /** @type {Record<string, boolean>} */ var used = {};
    (existingDq || []).forEach(function (d) {
      var id = String(d.DQ_ID || '');
      used[id] = true;
      if (id.indexOf('DQ_price_drift_') === 0 && String(d.Status || 'open').toLowerCase() === 'open') open[id.replace(/_\d{8}$/, '')] = true;
    });
    /** @type {Array<Record<string,string>>} */ var rows = [];
    findings.forEach(function (f) {
      var base = 'DQ_price_drift_' + String(f.task).replace(/[^A-Za-z0-9-]/g, '') + '_' + String(f.order).replace(/[^0-9]/g, '') + '_' + shortHash(String(f.task) + '|' + normId(f.model)) + '_' + (f.field === 'Price_In_per_1M' ? 'in' : 'out');
      if (open[base]) return;
      var id = used[base] ? base + '_' + nowIso.slice(0, 10).replace(/-/g, '') : base;
      if (used[id]) return;
      used[id] = true; open[base] = true;
      rows.push({
        DQ_ID: id, Ts: nowIso, Tab: 'ModelRouting', Row_Key: f.task + '|' + f.order, Field: f.field, Type: 'price_drift',
        Raw_Value: JSON.stringify({ routing: f.routing, catalog: f.catalog, deviation: f.ratio, model: f.model, provider: f.provider, source: f.source }),
        Handling: 'ModelRouting ' + f.field + ' weicht ' + Math.round(f.ratio * 100) + ' % vom Modellkatalog ab (Routing ' + f.routing + ', Katalog ' + f.catalog + ', Quelle ' + f.source + '). Preis im Routing-Editor pruefen.',
        Status: 'open'
      });
    });
    return rows;
  }

  /**
   * Editor prefill from one catalog/meta result. Max_Tokens = min(task default, maxCompletion) when both are known, else whichever is known;
   * Timeout_s = clamp(maxTokens / 50, 30, 120) (a planner call of 4000 tokens needs ~80 s; /250 gave 16 s and broke AG-02 live, 24.12.2026). Only fields with a stated value are returned - the client leaves the others untouched.
   * @param {{priceIn1M?:number, priceOut1M?:number, maxCompletion?:number}} meta @param {number|undefined} taskMaxTokens task-class default (undefined = none)
   * @returns {{priceIn?:number, priceOut?:number, maxTokens?:number, timeoutS?:number}}
   */
  function prefill(meta, taskMaxTokens) {
    /** @type {{priceIn?:number, priceOut?:number, maxTokens?:number, timeoutS?:number}} */ var o = {};
    if (pos(meta.priceIn1M) !== undefined) o.priceIn = Number(meta.priceIn1M);
    if (pos(meta.priceOut1M) !== undefined) o.priceOut = Number(meta.priceOut1M);
    var mc = pos(meta.maxCompletion), td = pos(taskMaxTokens);
    var mt = mc !== undefined && td !== undefined ? Math.min(mc, td) : (mc !== undefined ? mc : td);
    if (mt !== undefined) { o.maxTokens = Math.floor(mt); o.timeoutS = Math.min(120, Math.max(30, Math.round(o.maxTokens / 50))); }
    return o;
  }

  return { DRIFT_THRESHOLD: DRIFT_THRESHOLD, COLUMNS: COLUMNS, normId: normId, findModel: findModel, mergeMeta: mergeMeta, toRow: toRow, planUpsert: planUpsert, detectDrift: detectDrift, driftRows: driftRows, prefill: prefill };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = CatalogCore;
