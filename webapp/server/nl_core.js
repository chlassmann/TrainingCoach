// @ts-check
'use strict';

/**
 * E-2.2 natural-language input core (docs/webapp/specs/E-2.2-nl-input.md, D130/D147): schema, classification validation,
 * German diff builder, Rule_Json validator, supersede plan, safety-first routing. PURE: no Sheet, no clock, no Apps Script
 * globals — Api_nl.gs (later) does the I/O and injects the gateway. Single global `NlCore` (build.mjs ships
 * server/nl_core.js as NlCore.gs; Node tests require the file directly).
 *
 * Safety-first (CLAUDE.md Prinzip 7): pain/illness keywords are matched in CODE before any LLM call; a hit is routed
 * to the safety gate and NEVER reaches the gateway (handleInput short-circuits, the gateway is an injected dep so tests
 * can prove the call count is 0). Every free text that can end up in a cell goes through safeText (formula guard,
 * same rule as ApiCore.safeText: leading = + - @ TAB CR gets a leading apostrophe).
 */

var NlCore = (function () {

  var MAX_INPUT_LEN = 500;
  var CAP_TEXT = 200;

  /** Output schema of the AG-10 prompt (spec E-2.2): class + confidence + optional clarifying question + diff lines. */
  var CLASSES = ['rule_preference', 'session_edit', 'combination', 'question'];
  var NL_SCHEMA = {
    name: 'nl_classification',
    schema: {
      type: 'object',
      required: ['class', 'confidence', 'diff'],
      properties: {
        class: { type: 'string', enum: CLASSES },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        question: { type: 'string', maxLength: CAP_TEXT },
        diff: { type: 'array', items: { type: 'string', maxLength: CAP_TEXT }, minItems: 1, maxItems: 5 },
      },
      additionalProperties: false,
    },
  };

  /** Whitelists from tabs.json TAB-03 (Preferences): only these enums may enter Rule_Json/columns. */
  var RULE_TYPES = ['exclude', 'require', 'pairing', 'order', 'cap', 'ui', 'note', 'rest_min_hours'];
  var SCOPE_TYPES = ['global', 'exercise', 'superset', 'muscle', 'week_count', 'session_type'];
  var PRIORITIES = ['hard', 'soft'];
  var NOTE_FLAG = 'wirkt nicht automatisch';

  /**
   * Formula-injection guard: the single copy lives in ApiCore.safeText (global in Apps Script, required in Node) —
   * never copy the regex here (two copies drift; server_core_test.js proves this file has no copy).
   * @param {any} v @param {number} [max]
   */
  function safeText(v, max) { var g = /** @type {any} */ (globalThis); var core = g.ApiCore || /** @type {any} */ (require)('./api_core.js'); return core.safeText(v, max == null ? CAP_TEXT : max); }

  /**
   * Code-only pain-keyword routing (NEVER LLM). Same keyword semantics as rules/safetyGate.js keywordHit:
   * `keywords` is either a string array (substring match) or the Config.safety_keywords shape
   * {stems_substring, stems_boundary, phrases}. @param {any} text @param {any} keywords
   * @returns {{hit:boolean, keyword:string}}
   */
  function painKeywordHit(text, keywords) {
    if (typeof text !== 'string' || !text || !keywords) return { hit: false, keyword: '' };
    var t = text.toLowerCase();
    /** @param {string} s */
    var esc = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
    /** @param {any} k */
    var has = function (k) { return typeof k === 'string' && k && t.indexOf(k.toLowerCase()) >= 0 ? k : ''; };
    if (Array.isArray(keywords)) {
      for (var i = 0; i < keywords.length; i++) { var m = has(keywords[i]); if (m) return { hit: true, keyword: m }; }
      return { hit: false, keyword: '' };
    }
    var sub = (keywords.stems_substring || []); var phr = (keywords.phrases || []); var bnd = (keywords.stems_boundary || []);
    for (var j = 0; j < sub.length; j++) { var m1 = has(sub[j]); if (m1) return { hit: true, keyword: m1 }; }
    for (var k = 0; k < phr.length; k++) { var m2 = has(phr[k]); if (m2) return { hit: true, keyword: m2 }; }
    for (var l = 0; l < bnd.length; l++) {
      var stem = String(bnd[l] || '').toLowerCase();
      if (stem && new RegExp('(?<![\\p{L}\\p{N}])' + esc(stem), 'u').test(t)) return { hit: true, keyword: stem };
    }
    return { hit: false, keyword: '' };
  }

  /**
   * Input gate before the gateway: empty / garbage (no letter at all) / over-length is rejected.
   * @param {any} text @returns {{ok:true, text:string}|{ok:false, err:{code:string, msg:string}}}
   */
  function validateInput(text) {
    if (typeof text !== 'string') return { ok: false, err: { code: 'EMPTY', msg: 'Eingabe fehlt.' } };
    var s = text.trim();
    if (s.length === 0) return { ok: false, err: { code: 'EMPTY', msg: 'Eingabe fehlt.' } };
    if (s.length > MAX_INPUT_LEN) return { ok: false, err: { code: 'TOO_LONG', msg: 'Eingabe zu lang (max. ' + MAX_INPUT_LEN + ' Zeichen).' } };
    if (!/[\p{L}]/u.test(s)) return { ok: false, err: { code: 'GARBAGE', msg: 'Eingabe nicht verständlich.' } };
    return { ok: true, text: s };
  }

  /**
   * Schema check of the gateway output against NL_SCHEMA (prompt-injection guard: anything the model writes outside
   * the schema is rejected, except one tolerated case: class question without a question field falls back to the first
   * diff line (the live model regularly puts its Rückfrage there; D29 stays intact — only the model's own text is shown).
   * diff/question are additionally passed through safeText). Optional pass-through extras
   * `rule` / `before` / `after` (object/string, sanitized) carry the structured payload the caller validates next.
   * @param {any} raw (JSON string or object) @returns {{ok:true, value:{class:string, confidence:number, question:string, diff:string[], rule?:any, before?:string, after?:string}}|{ok:false, err:{code:string, msg:string}}}
   */
  function validateClassification(raw) {
    var o = raw;
    if (typeof raw === 'string') { try { o = JSON.parse(raw); } catch { return { ok: false, err: { code: 'SCHEMA', msg: 'Gateway-Antwort ist kein JSON.' } }; } }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, err: { code: 'SCHEMA', msg: 'Gateway-Antwort ungültig.' } };
    if (CLASSES.indexOf(o.class) < 0) return { ok: false, err: { code: 'SCHEMA', msg: 'Unbekannte Klasse.' } };
    var c = Number(o.confidence);
    if (!(typeof o.confidence === 'number' && isFinite(c) && c >= 0 && c <= 1)) return { ok: false, err: { code: 'SCHEMA', msg: 'Confidence muss zwischen 0 und 1 liegen.' } };
    if (!Array.isArray(o.diff) || o.diff.length < 1 || o.diff.length > 5) return { ok: false, err: { code: 'SCHEMA', msg: 'diff fehlt oder ist ungültig.' } };
    /** @type {string[]} */ var diff = [];
    for (var i = 0; i < o.diff.length; i++) { if (typeof o.diff[i] !== 'string' || !o.diff[i].trim()) return { ok: false, err: { code: 'SCHEMA', msg: 'diff-Eintrag ungültig.' } }; diff.push(safeText(o.diff[i])); }
    var question = o.question == null ? '' : safeText(o.question);
    if (o.class === 'question' && !question) question = diff[0]; // live AG-10 often puts the Rückfrage into diff instead of question: fall back to the model's own first line (still no guessing, D29)
    if (o.class !== 'question' && question) return { ok: false, err: { code: 'SCHEMA', msg: 'Rückfrage nur bei Klasse question.' } };
    /** @type {any} */ var value = { class: o.class, confidence: c, question: question, diff: diff };
    if (o.rule != null) { if (typeof o.rule !== 'object' || Array.isArray(o.rule)) return { ok: false, err: { code: 'SCHEMA', msg: 'rule ungültig.' } }; value.rule = o.rule; } // null = absent (gateway schema marks optional fields nullable)
    if (o.before != null) value.before = safeText(o.before);
    if (o.after != null) value.after = safeText(o.after);
    return { ok: true, value: value };
  }

  /**
   * Plain German diff text built from before/after (the sheet/UI shows this, the user confirms with one tap, D7).
   * @param {{class:string, question?:string, diff?:string[]}} cls validated classification
   * @param {{before?:string, after?:string, supersedesId?:string, supersedesText?:string}} ctx
   * @returns {string[]}
   */
  function buildDiffDe(cls, ctx) {
    var c = ctx || {};
    var after = c.after || '';
    if (cls.class === 'question') return [cls.question || (cls.diff && cls.diff[0]) || ''];
    if (cls.class === 'rule_preference') {
      var line = 'Neue Regel: ' + (after || (cls.diff && cls.diff[0]) || '');
      if (c.supersedesId) line += ', ersetzt ' + c.supersedesId + (c.supersedesText ? ' [' + c.supersedesText + ']' : '');
      return [line];
    }
    if (cls.class === 'combination') return ['Heute: ' + (after || (cls.diff && cls.diff[0]) || '')];
    // session_edit
    return [c.before ? 'Heute: ' + c.before + ' → ' + after : 'Heute: ' + (after || (cls.diff && cls.diff[0]) || '')];
  }

  /**
   * Rule_Json validator: whitelist of Rule_Type/Scope_Type (tabs.json TAB-03 enums) only. Unparseable text or an
   * unknown enum is downgraded to a `note` rule with flag "wirkt nicht automatisch" (no machine effect, spec E-2.2 risks).
   * A rule that violates an ACTIVE `hard` pairing rule (Rule_Json.neverWith pair) is REJECTED with the conflict list.
   * @param {any} ruleJson (object or JSON string) @param {{ruleTypes?:string[], scopeTypes?:string[], priorities?:string[], oldRules?:any[]}} [opts]
   * @returns {{ok:true, rule:Record<string,any>, downgraded?:boolean, flag?:string}|{ok:false, err:{code:string,msg:string}, conflicts?:Array<{ruleId:string, msg:string}>}}
   */
  function validateRuleJson(ruleJson, opts) {
    var o = ruleJson;
    var ruleTypes = (opts && opts.ruleTypes) || RULE_TYPES;
    var scopeTypes = (opts && opts.scopeTypes) || SCOPE_TYPES;
    var priorities = (opts && opts.priorities) || PRIORITIES;
    var oldRules = (opts && opts.oldRules) || [];
    if (typeof ruleJson === 'string') { try { o = JSON.parse(ruleJson); } catch { o = null; } }
    /** Downgrade to a note rule: stored, but no machine effect. @param {any} src @returns {{ok:true, downgraded:boolean, flag:string, rule:Record<string,any>}} */
    var downgrade = function (src) {
      return {
        ok: true,
        downgraded: true,
        flag: NOTE_FLAG,
        rule: { Rule_ID: (src && src.Rule_ID) || '', Priority: 'soft', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'note', Rule_Json: null, Text_DE: safeText(typeof ruleJson === 'string' ? ruleJson : JSON.stringify(src)) },
      };
    };
    if (!o || typeof o !== 'object' || Array.isArray(o)) return downgrade(null);
    var ruleType = typeof o.Rule_Type === 'string' ? o.Rule_Type : '';
    var scopeType = typeof o.Scope_Type === 'string' ? o.Scope_Type : '';
    var priority = typeof o.Priority === 'string' ? o.Priority : 'soft';
    if (ruleTypes.indexOf(ruleType) < 0 || scopeTypes.indexOf(scopeType) < 0 || priorities.indexOf(priority) < 0) return downgrade(o);
    if (ruleType === 'rest_min_hours' && scopeType !== 'muscle' && scopeType !== 'global') return downgrade(o); // rest_min_hours: one muscle group (Scope_Value) or global = all muscle groups
    if (ruleType === 'rest_min_hours' && scopeType === 'muscle' && !String(o.Scope_Value == null ? '' : o.Scope_Value).trim()) return downgrade(o); // muscle scope needs the group
    var payload = o.Rule_Json;
    if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch { payload = null; } }
    var rule = {
      Rule_ID: typeof o.Rule_ID === 'string' ? o.Rule_ID : '',
      Priority: priority,
      Scope_Type: scopeType,
      Scope_Value: safeText(o.Scope_Value == null ? '' : String(o.Scope_Value), CAP_TEXT),
      Rule_Type: ruleType,
      Rule_Json: payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null,
      Text_DE: safeText(o.Text_DE == null ? '' : String(o.Text_DE)),
    };
    // hard-pairing conflict: new pairing rule whose pair is forbidden by an active hard neverWith rule
    if (rule.Rule_Type === 'rest_min_hours') {
      var rh = rule.Rule_Json ? Number(rule.Rule_Json.rest_h) : NaN; // Rule_Json { "rest_h": 1..168 } hours before the muscle group is trained again
      if (!(isFinite(rh) && rh >= 1 && rh <= 168)) return downgrade(o);
      rule.Rule_Json = { rest_h: rh };
    }
    if (rule.Rule_Type === 'pairing' && rule.Rule_Json && Array.isArray(rule.Rule_Json.pair)) {
      var pair = rule.Rule_Json.pair.map(function (/** @type {any} */ x) { return String(x).toLowerCase(); }).sort();
      /** @type {Array<{ruleId:string, msg:string}>} */ var conflicts = [];
      oldRules.forEach(function (/** @type {any} */ old) {
        if (!old || String(old.Active).toUpperCase() !== 'TRUE' && old.Active !== true) return;
        if (String(old.Priority) !== 'hard' || String(old.Rule_Type) !== 'pairing') return;
        var pj = old.Rule_Json;
        if (typeof pj === 'string') { try { pj = JSON.parse(pj); } catch { pj = null; } }
        if (pj && Array.isArray(pj.neverWith)) {
          var nw = pj.neverWith.map(function (/** @type {any} */ x) { return String(x).toLowerCase(); }).sort();
          if (nw.length === pair.length && nw.every(function (/** @type {string} */ v, /** @type {number} */ i) { return v === pair[i]; })) {
            conflicts.push({ ruleId: String(old.Rule_ID || ''), msg: 'Verletzt harte Regel ' + String(old.Rule_ID || '') + ': ' + String(old.Text_DE || '') });
          }
        }
      });
      if (conflicts.length) return { ok: false, err: { code: 'RULE_CONFLICT', msg: conflicts[0].msg }, conflicts: conflicts };
    }
    return { ok: true, rule: rule };
  }

  /**
   * Supersede plan (pure): the new rule supersedes every ACTIVE rule with the same Rule_Type + Scope_Type + Scope_Value;
   * the old rows stay as history (update Active=false, never a delete). @param {any[]} oldRules Preferences rows
   * @param {Record<string,any>} newRule @returns {{writes:Array<Record<string,any>>, supersedes:string[]}}
   */
  function supersedePlan(oldRules, newRule) {
    /** @type {string[]} */ var supersedes = [];
    (Array.isArray(oldRules) ? oldRules : []).forEach(function (/** @type {any} */ r) {
      if (!r || (r.Active !== true && String(r.Active).toUpperCase() !== 'TRUE')) return;
      if (String(r.Rule_Type) === String(newRule.Rule_Type) && String(r.Scope_Type) === String(newRule.Scope_Type) && String(r.Scope_Value) === String(newRule.Scope_Value)) {
        var id = String(r.Rule_ID || '');
        if (id && supersedes.indexOf(id) < 0) supersedes.push(id);
      }
    });
    /** @type {Array<Record<string,any>>} */ var writes = [{
      op: 'append', tab: 'Preferences',
      row: Object.assign({}, newRule, { Supersedes: supersedes[0] || '', Source: 'proposal', Active: true }),
    }];
    supersedes.forEach(function (id) { writes.push({ op: 'update', tab: 'Preferences', keyCol: 'Rule_ID', key: id, values: { Active: false } }); });
    return { writes: writes, supersedes: supersedes };
  }

  /**
   * Safety-first orchestration (the gateway is an injected dep; this function is pure). Pain keyword -> routed to the
   * safety gate WITHOUT calling the gateway; invalid input -> rejected before the gateway; otherwise the gateway
   * classifies and the result is schema-validated. rule_preference additionally runs the Rule_Json validator (hard
   * conflict = reject) and the supersede plan.
   * @param {{text:string, keywords?:any, oldRules?:any[]}} input
   * @param {{gateway:(text:string)=>any}} deps
   * @returns {Record<string,any>}
   */
  function handleInput(input, deps) {
    var text = input && typeof input.text === 'string' ? input.text : '';
    var pk = painKeywordHit(text, input && input.keywords);
    if (pk.hit) return { ok: false, safety: true, branch: 'red_flag', llmAllowed: false, keyword: pk.keyword, safeInput: safeText(text, MAX_INPUT_LEN) };
    var vin = validateInput(text);
    if (!vin.ok) return { ok: false, err: vin.err, safeInput: safeText(text, MAX_INPUT_LEN) };
    var raw = deps && typeof deps.gateway === 'function' ? deps.gateway(vin.text) : null;
    var vc = validateClassification(raw);
    if (!vc.ok) return { ok: false, err: vc.err, safeInput: safeText(vin.text, MAX_INPUT_LEN) };
    var cls = vc.value;
    var oldRules = (input && input.oldRules) || [];
    /** @type {any} */ var result = { ok: true, classification: cls, safeInput: safeText(vin.text, MAX_INPUT_LEN) };
    if (cls.class === 'rule_preference' && cls.rule !== undefined) {
      var vr = validateRuleJson(cls.rule, { oldRules: oldRules });
      if (!vr.ok) { result.ok = false; result.err = vr.err; result.conflicts = vr.conflicts; return result; }
      var newRule = Object.assign({}, vr.rule, cls.rule && cls.rule.Rule_ID ? { Rule_ID: cls.rule.Rule_ID } : {});
      var sp = supersedePlan(oldRules, newRule);
      /* the stored rule must satisfy ProposalCore.applyPreference at accept time: Text_DE never empty (fall back to the German
         diff line) and Supersedes from the supersede plan, so accept really deactivates the replaced rule */
      if (!newRule.Text_DE) newRule.Text_DE = safeText(cls.after || (cls.diff && cls.diff[0]) || '', 300);
      newRule.Supersedes = sp.supersedes[0] || '';
      /** @type {any} */ var oldMatch = null;
      oldRules.forEach(function (/** @type {any} */ r) { if (r && sp.supersedes.indexOf(String(r.Rule_ID || '')) >= 0 && !oldMatch) oldMatch = r; });
      result.rule = newRule;
      if (vr.downgraded) { result.downgraded = true; result.flag = vr.flag; }
      result.supersede = sp;
      result.diff = buildDiffDe(cls, { after: cls.after || '', supersedesId: sp.supersedes[0] || '', supersedesText: oldMatch ? String(oldMatch.Text_DE || '') : '' });
      return result;
    }
    result.diff = buildDiffDe(cls, { before: cls.before || '', after: cls.after || '' });
    return result;
  }

  return {
    NL_SCHEMA: NL_SCHEMA, CLASSES: CLASSES, RULE_TYPES: RULE_TYPES, SCOPE_TYPES: SCOPE_TYPES, PRIORITIES: PRIORITIES,
    NOTE_FLAG: NOTE_FLAG, MAX_INPUT_LEN: MAX_INPUT_LEN,
    safeText: safeText, painKeywordHit: painKeywordHit, validateInput: validateInput, validateClassification: validateClassification,
    buildDiffDe: buildDiffDe, validateRuleJson: validateRuleJson, supersedePlan: supersedePlan, handleInput: handleInput,
  };
})();

if (typeof module !== 'undefined') module.exports = NlCore;
