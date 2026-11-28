// @ts-check
'use strict';
/**
 * RM-11 parseWeight: the one weight parser (Weight_Parse enum). Never throws.
 * D72: `negative` keeps num (e.g. -20) with flag `negative_not_allowed` unless assistedOk;
 * `out_of_range` keeps parse 'ok'/'negative' and num; the adapter rejects based on the flag.
 */

/**
 * @param {{raw:string, assistedOk?:boolean}} input
 * @param {Record<string, number>} params needs `weight.range.min`, `weight.range.max`
 * @returns {{raw:string, num:number|null, parse:'ok'|'text'|'multi'|'empty'|'negative', flag?:'out_of_range'|'negative_not_allowed'}}
 */
function parseWeight(input, params) {
  const raw = input.raw == null ? '' : String(input.raw);
  const s = raw.trim();
  if (s === '' || /^[-\u2013\u2014\u2212]$/.test(s)) return { raw, num: null, parse: 'empty' };
  if (s.includes(';') || /^\d+(?:[.,]\d+)?\s*[x\u00d7]\s*\d/i.test(s)) return { raw, num: null, parse: 'multi' };
  const m = /^([-\u2212]?)\s*(\d+(?:[.,]\d+)?)\s*(?:kg)?$/i.exec(s);
  if (!m) return { raw, num: null, parse: 'text' };
  const abs = Number(m[2].replace(',', '.'));
  const negative = m[1] !== '';
  const num = negative ? -abs : abs;
  /** @type {{raw:string, num:number, parse:'ok'|'negative', flag?:'out_of_range'|'negative_not_allowed'}} */
  const out = { raw, num, parse: negative ? 'negative' : 'ok' };
  if (num < params['weight.range.min'] || num > params['weight.range.max']) out.flag = 'out_of_range';
  else if (negative && !input.assistedOk) out.flag = 'negative_not_allowed';
  return out;
}

if (typeof module !== 'undefined') module.exports = { parseWeight };
