// @ts-check
'use strict';
/**
 * RM-10 safetyGate (CLAUDE.md principle 7, D7, D62-D64). LLM-free, pure.
 * Branches: ok | red_flag | msk_warning | pain_free_variants | needs_answers.
 * Keywords (input.keywords from Config.safety_keywords) may only escalate to red_flag, never dismiss.
 */

/**
 * @typedef {{stems_substring?:string[], stems_boundary?:string[], phrases?:string[]}} Keywords
 */

const RED = ['chest_pain', 'syncope', 'dyspnea', 'dizziness', 'fever_infection'];
const MSK = ['trauma', 'swelling', 'instability', 'locking', 'function_loss', 'worsening_or_unclear'];

/** Sheet/form cells may arrive as 'true'/'ja'/1; a safety flag must never fail open on the type (D78). @param {any} v */
const yes = (v) => v === true || v === 1 || (typeof v === 'string' && /^\s*(true|yes|ja|1|x)\s*$/i.test(v));

/** @param {string} s */
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {string|undefined} text @param {Keywords|undefined} kw
 * @returns {boolean}
 */
function keywordHit(text, kw) {
  if (!text || !kw) return false;
  const t = text.toLowerCase();
  const sub = (kw.stems_substring || []).some((s) => t.includes(s.toLowerCase()));
  const phr = (kw.phrases || []).some((s) => t.includes(s.toLowerCase()));
  const bnd = (kw.stems_boundary || []).some((s) =>
    new RegExp('(?<![\\p{L}\\p{N}])' + esc(s.toLowerCase()), 'u').test(t));
  return sub || phr || bnd;
}

/**
 * @param {{flag?:boolean, text?:string, answers?:any, override?:string, painMode?:{region?:string}|null, keywords?:Keywords}} input
 * @param {Record<string, number>} [_params]
 * @returns {{branch:string, llmAllowed:boolean, painMode?:{region?:string}, overridden?:boolean}}
 */
function safetyGate(input, _params) {
  const { flag, text, answers, keywords } = input;
  const carried = input.painMode ? { painMode: input.painMode } : {};
  const answeredRed = !!(answers && answers.red_flags && RED.some((k) => yes(answers.red_flags[k])));
  const red = answeredRed || keywordHit(text, keywords);
  // D64/D75: `misclick` clears only the red flag (answered or keyword-only); the override travels top-level or in answers.
  const override = input.override === 'misclick' || !!(answers && answers.override === 'misclick');
  if (red && !override) return { branch: 'red_flag', llmAllowed: false, ...carried };
  if (answers && answers.msk && MSK.some((k) => yes(answers.msk[k]))) {
    return { branch: 'msk_warning', llmAllowed: false, ...carried };
  }
  if (red) return { branch: 'ok', llmAllowed: true, overridden: true, ...carried };
  if (!answers) {
    if (flag) return { branch: 'needs_answers', llmAllowed: false, ...carried };
    return { branch: 'ok', llmAllowed: true, ...carried };
  }
  return { branch: 'pain_free_variants', llmAllowed: true, painMode: { region: answers.region } };
}

if (typeof module !== 'undefined') module.exports = { safetyGate };
