// @ts-check
'use strict';

var LearningHashCore = (function () {
  var SPEC_VERSION = 'clhash.v1';
  var LIMITS = { bytes: 65536, depth: 32, members: 128, items: 1024, keyBytes: 128, stringBytes: 4096 };

  /** @param {string} message @returns {Error} */
  function fail(message) { return new Error('clhash.v1: ' + message); }

  /** @param {string} value @returns {boolean} */
  function validUnicode(value) {
    for (var i = 0; i < value.length; i++) {
      var code = value.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        if (i + 1 >= value.length) return false;
        var low = value.charCodeAt(++i);
        if (low < 0xdc00 || low > 0xdfff) return false;
      } else if (code >= 0xdc00 && code <= 0xdfff) return false;
    }
    return true;
  }

  /** @param {string} value @returns {number[]} */
  function utf8Bytes(value) {
    var out = [];
    for (var i = 0; i < value.length; i++) {
      var code = value.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
        var low = value.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) { code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00); i++; }
      }
      if (code <= 0x7f) out.push(code);
      else if (code <= 0x7ff) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
      else if (code <= 0xffff) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    }
    return out;
  }

  /** @param {string} a @param {string} b @returns {number} */
  function compareUtf8(a, b) {
    var aa = utf8Bytes(a), bb = utf8Bytes(b), n = Math.min(aa.length, bb.length);
    for (var i = 0; i < n; i++) if (aa[i] !== bb[i]) return aa[i] - bb[i];
    return aa.length - bb.length;
  }

  /** @param {string} text @returns {string} */
  function canonicalDecimal(text) {
    var m = /^(-?)(?:(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?)$/.exec(String(text));
    if (!m) throw fail('invalid decimal');
    var exponent = m[4] ? Number(m[4]) : 0;
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) throw fail('decimal exponent');
    var integer = m[2] || '0', fraction = m[3] || '';
    var digits = (integer + fraction).replace(/^0+/, '');
    if (!digits) return '0';
    if (digits.length > 30) throw fail('decimal precision');
    var scale = fraction.length - exponent;
    if (scale > 12 || scale < -30) throw fail('decimal scale');
    var sign = m[1] === '-' ? '-' : '';
    if (scale <= 0) {
      var whole = digits + '0'.repeat(-scale);
      if (whole.length > 30) throw fail('decimal integer digits');
      return sign + whole;
    }
    while (digits.length <= scale) digits = '0' + digits;
    var head = digits.slice(0, digits.length - scale).replace(/^0+/, '') || '0';
    var tail = digits.slice(digits.length - scale).replace(/0+$/, '');
    if (head.length > 30) throw fail('decimal integer digits');
    return sign + head + (tail ? '.' + tail : '');
  }

  /** P1-6: deterministic UTF-8-boundary truncation with a marker — only used when the caller opts in via
   *  truncateStrings (never in the default path, so every previously computed hash stays byte-identical).
   * @param {string} value @param {number} maxBytes @returns {string} */
  function truncateUtf8(value, maxBytes) {
    var marker = '…', budget = maxBytes - utf8Bytes(marker).length, out = '', acc = 0;
    var parts = Array.from(value); /* code points, so a surrogate pair is never cut */
    for (var i = 0; i < parts.length; i++) {
      var b = utf8Bytes(parts[i]).length;
      if (acc + b > budget) break;
      out += parts[i]; acc += b;
    }
    return out + marker;
  }

  /** @param {string} text @param {number=} maxBytes 0/undefined = hard limit (throws), >0 = deterministic truncation @returns {string} */
  function quote(text, maxBytes) {
    var value = String(text).normalize('NFC');
    if (!validUnicode(value)) throw fail('invalid unicode');
    var bytes = utf8Bytes(value);
    var cap = maxBytes === undefined ? 0 : Number(maxBytes);
    if (bytes.length > LIMITS.stringBytes) {
      if (!(cap > 0)) throw fail('string limit');
      value = truncateUtf8(value, Math.min(cap, LIMITS.stringBytes));
    } else if (cap > 0 && bytes.length > cap) {
      value = truncateUtf8(value, cap);
    }
    var out = '"';
    for (var i = 0; i < value.length; i++) {
      var code = value.charCodeAt(i), ch = value.charAt(i);
      if (ch === '"' || ch === '\\') out += '\\' + ch;
      else if (ch === '\b') out += '\\b';
      else if (ch === '\f') out += '\\f';
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (code < 0x20) out += '\\u' + code.toString(16).padStart(4, '0');
      else out += ch;
    }
    return out + '"';
  }

  /** @param {string} text @param {number} start @returns {{value:any, next:number}} */
  function readString(text, start) {
    var i = start + 1, escaped = false;
    for (; i < text.length; i++) {
      var ch = text.charAt(i);
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') {
        var token = text.slice(start, i + 1);
        var value;
        try { value = JSON.parse(token); } catch { throw fail('invalid string'); }
        if (typeof value !== 'string' || !validUnicode(value)) throw fail('invalid unicode');
        return { value: value, next: i + 1 };
      }
      if (text.charCodeAt(i) < 0x20) throw fail('control character');
    }
    throw fail('unterminated string');
  }

  /** @param {string} text @returns {any} */
  function parse(text) {
    var pos = 0;
    /** @returns {any} */
    function whitespace() { while (/\s/.test(text.charAt(pos))) pos++; }
    /** @param {number} depth @returns {any} */
    function value(depth) {
      if (depth > LIMITS.depth) throw fail('depth limit');
      whitespace();
      var ch = text.charAt(pos);
      if (ch === '"') { var s = readString(text, pos); pos = s.next; return { kind: 'string', value: s.value }; }
      if (ch === '{') {
        pos++; whitespace();
        /** @type {any[]} */
        var pairs = [];
        if (text.charAt(pos) === '}') { pos++; return { kind: 'object', pairs: pairs }; }
        while (pos < text.length) {
          whitespace();
          if (text.charAt(pos) !== '"') throw fail('object key');
          var key = readString(text, pos); pos = key.next; whitespace();
          if (text.charAt(pos) !== ':') throw fail('colon');
          pos++;
          pairs.push({ key: key.value, value: value(depth + 1) });
          if (pairs.length > LIMITS.members) throw fail('object member limit');
          whitespace();
          if (text.charAt(pos) === '}') { pos++; return { kind: 'object', pairs: pairs }; }
          if (text.charAt(pos) !== ',') throw fail('object comma');
          pos++;
        }
        throw fail('unterminated object');
      }
      if (ch === '[') {
        pos++; whitespace();
        /** @type {any[]} */
        var items = [];
        if (text.charAt(pos) === ']') { pos++; return { kind: 'array', items: items }; }
        while (pos < text.length) {
          items.push(value(depth + 1));
          if (items.length > LIMITS.items) throw fail('array limit');
          whitespace();
          if (text.charAt(pos) === ']') { pos++; return { kind: 'array', items: items }; }
          if (text.charAt(pos) !== ',') throw fail('array comma');
          pos++;
        }
        throw fail('unterminated array');
      }
      if (text.slice(pos, pos + 4) === 'null') { pos += 4; return { kind: 'null' }; }
      if (text.slice(pos, pos + 4) === 'true') { pos += 4; return { kind: 'boolean', value: true }; }
      if (text.slice(pos, pos + 5) === 'false') { pos += 5; return { kind: 'boolean', value: false }; }
      var match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(pos));
      if (match) { pos += match[0].length; return { kind: 'decimal', value: match[0] }; }
      throw fail('unexpected token at ' + pos);
    }
    var result = value(0);
    whitespace();
    if (pos !== text.length) throw fail('trailing input');
    return result;
  }

  /** @param {any} input @returns {any} */
  function node(input) {
    if (input === null) return { kind: 'null' };
    if (typeof input === 'boolean') return { kind: 'boolean', value: input };
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw fail('non-finite number');
      if (!Number.isInteger(input)) throw fail('binary float');
      return { kind: 'decimal', value: String(input) };
    }
    if (typeof input === 'string') return { kind: 'string', value: input };
    if (Array.isArray(input)) return { kind: 'array', items: input.map(node) };
    if (typeof input === 'object') {
      return { kind: 'object', pairs: Object.keys(input).map(function (key) {
        if (input[key] === undefined) throw fail('undefined value');
        return { key: key, value: node(input[key]) };
      }) };
    }
    throw fail('unsupported type');
  }

  /** @param {string} value @returns {string} */
  function canonicalDate(value) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) throw fail('invalid date');
    var year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    var date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw fail('invalid date');
    return value;
  }

  /** @param {string} value @returns {string} */
  function canonicalTimestamp(value) {
    var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/.exec(value);
    if (!m) throw fail('invalid timestamp');
    canonicalDate(m[1]);
    if (Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4]) > 59) throw fail('invalid timestamp');
    if (m[5] && m[5].length > 3) throw fail('timestamp precision');
    var normalized = value;
    if (m[6] !== 'Z' && m[6].indexOf(':') < 0) normalized = value.slice(0, -5) + value.slice(-5, -2) + ':' + value.slice(-2);
    var ms = Date.parse(normalized);
    if (!isFinite(ms)) throw fail('invalid timestamp');
    var iso = new Date(ms).toISOString();
    return iso.replace(/\.000Z$/, 'Z').replace(/(\.\d*?)0+Z$/, '$1Z');
  }

  /**
   * @param {any} input raw JSON text or a JS value
   * @param {{fieldTypes?:Record<string,string>,optionalFields?:string[],enumFields?:string[],dateFields?:string[],timestampFields?:string[],truncateStrings?:number}=} options
   *   truncateStrings (P1-6): opt-in — string values longer than this many UTF-8 bytes are deterministically truncated
   *   (codepoint boundary + marker) instead of throwing "string limit". Only where real free text is hashed; the default
   *   contract (throw) and every previously computed hash stay unchanged.
   * @returns {string}
   */
  function canonicalize(input, options) {
    var opts = options || {};
    var types = Object.assign({}, opts.fieldTypes || {});
    (opts.enumFields || []).forEach(function (key) { types[key] = 'enum'; });
    (opts.dateFields || []).forEach(function (key) { types[key] = 'date'; });
    (opts.timestampFields || []).forEach(function (key) { types[key] = 'timestamp'; });
    var optional = new Set(opts.optionalFields || []);
    var stringLimit = (Number(opts.truncateStrings) > 0) ? Math.min(Number(opts.truncateStrings), LIMITS.stringBytes) : 0;
    var root = typeof input === 'string' ? parse(input) : node(input);

    /** @param {any} current @param {number} depth @param {string} key @returns {string} */
    function emit(current, depth, key) {
      if (depth > LIMITS.depth) throw fail('depth limit');
      var type = types[key] || '';
      if (current.kind === 'null') {
        if (!key) return 'null';
        if (optional.has(key)) return '';
        throw fail('required null');
      }
      if (current.kind === 'boolean') return current.value ? 'true' : 'false';
      if (current.kind === 'decimal') return canonicalDecimal(current.value);
      if (current.kind === 'string') {
        var stringValue = String(current.value).normalize('NFC');
        if (type === 'enum') return quote(stringValue.toLowerCase(), stringLimit);
        if (type === 'date') return quote(canonicalDate(stringValue), stringLimit);
        if (type === 'timestamp') return quote(canonicalTimestamp(stringValue), stringLimit);
        if (type === 'decimal') return canonicalDecimal(stringValue);
        return quote(stringValue, stringLimit);
      }
      if (current.kind === 'array') {
        if (current.items.length > LIMITS.items) throw fail('array limit');
        return '[' + current.items.map(function (/** @type {any} */ item) { return emit(item, depth + 1, ''); }).join(',') + ']';
      }
      if (current.pairs.length > LIMITS.members) throw fail('object member limit');
      var seen = new Set();
      /** @type {any[]} */
      var pairs = [];
      current.pairs.forEach(function (/** @type {any} */ pair) {
        var normalizedKey = String(pair.key).normalize('NFC');
        if (!validUnicode(normalizedKey)) throw fail('invalid key unicode');
        if (utf8Bytes(normalizedKey).length > LIMITS.keyBytes) throw fail('key limit');
        if (seen.has(normalizedKey)) throw fail('duplicate key');
        seen.add(normalizedKey);
        var rendered = emit(pair.value, depth + 1, normalizedKey);
        if (rendered !== '') pairs.push({ key: normalizedKey, value: rendered });
      });
      pairs.sort(function (a, b) { return compareUtf8(a.key, b.key); });
      return '{' + pairs.map(function (pair) { return quote(pair.key) + ':' + pair.value; }).join(',') + '}';
    }

    var output = emit(root, 0, '');
    if (utf8Bytes(output).length > LIMITS.bytes) throw fail('size limit');
    return output;
  }

  /** @param {string} text @returns {string} */
  function sha256Hex(text) {
    var g = /** @type {any} */ (globalThis);
    if (g.Utilities && typeof g.Utilities.computeDigest === 'function') {
      var bytes = g.Utilities.computeDigest(g.Utilities.DigestAlgorithm.SHA_256, text, g.Utilities.Charset.UTF_8);
      return bytes.map(function (/** @type {number} */ b) { return (b < 0 ? b + 256 : b).toString(16).padStart(2, '0'); }).join('');
    }
    if (typeof require === 'function') return require('crypto').createHash('sha256').update(text, 'utf8').digest('hex');
    throw fail('SHA-256 unavailable');
  }

  /** @param {any} input @param {any=} options @returns {string} */
  function hashCanonical(input, options) { return sha256Hex(canonicalize(input, options)); }

  /** @param {any} value @returns {string} */
  function revisionOf(value) { return hashCanonical({ spec_version: SPEC_VERSION, value: value }); }

  /** P1-6: opts (e.g. { truncateStrings: 2048 }) pass through to canonicalize — default behavior unchanged. @param {any} envelope @param {any=} opts @returns {string} */
  function candidateId(envelope, opts) {
    var required = ['spec_version', 'rule_id', 'rule_version', 'scope_key', 'evidence_revision', 'baseline_revision', 'signal'];
    required.forEach(function (key) {
      if (!envelope || envelope[key] === undefined || envelope[key] === null || envelope[key] === '') throw fail('missing envelope field ' + key);
    });
    if (envelope.spec_version !== SPEC_VERSION) throw fail('spec version');
    return hashCanonical(envelope, Object.assign({ enumFields: ['spec_version'] }, opts || {}));
  }

  return {
    SPEC_VERSION: SPEC_VERSION,
    LIMITS: LIMITS,
    canonicalDecimal: canonicalDecimal,
    canonicalize: canonicalize,
    sha256Hex: sha256Hex,
    hashCanonical: hashCanonical,
    revisionOf: revisionOf,
    candidateId: candidateId,
    utf8Bytes: utf8Bytes,
    compareUtf8: compareUtf8
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LearningHashCore;
