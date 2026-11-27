// @ts-check
'use strict';
/**
 * MIG-45 helper: extracts string literals from JS/GAS sources (comments skipped) and flags text that reads as English.
 * Heuristic (transparent): a text is "English" when it has >= 2 letter words, >= 1 English stopword and no German stopword, or contains a banned English
 * product word (EN_WORDS). Bracketed / colon-separated segments are judged separately (a German label followed by an English detail is caught).
 * Exports: scanSource(src) -> [{line, text}], looksEnglish(text), EN_STOP, DE_STOP.
 */

const EN_STOP = new Set(('the is are were not no must got be been to of on at for with from and or but this that these those it its has have had would should ' +
  'cannot can could may might does did your you we they them as by if then than when where which who what why how too very more less only just ' +
  'exceed exceeds exceeded above below missing unknown invalid failed failure error errors found needed required allowed denied expired stale try again please ' +
  'weekly claimed recomputed estimated minutes loading saved saving unable').split(/\s+/));
// German words that are also English stopwords or look English in short labels ("Plan", "Set", "in", "was") are deliberately NOT in EN_STOP; German stopwords veto a hit.
const DE_STOP = new Set(('der die das den dem des ein eine einen einem einer und oder nicht kein keine keinen ist sind war wurde wird werden bitte noch nur auch mit ohne für fuer von vom zum zur ' +
  'bei nach vor über ueber unter im am auf aus als wie wenn dann hier dort neu alle wieder jetzt zuerst bereits schon leider fehlt fehler gespeichert speichern laden ' +
  'woche satz sätze saetze übung uebung einheit gewicht wiederholungen pause weitere weiteren z b').split(/\s+/));
/** English UI/product words that never belong in German prose even without a stopword ("Reviewer: ohne Einwand"). Whole word, case-sensitive. */
const EN_WORDS = /(?:^|[^A-Za-zäöüß])(?:Reviewer|Planner|Warnings?|Errors?|Proposals?|Accept|Reject|Draft|Cancel|Loading|Submit|Retry|Failed|Success|Click|Please|Settings|Dashboard)(?![A-Za-zäöüß])/;

/** @param {string} t @returns {string[]} lower-case letter words */
function words(t) { return (t.toLowerCase().match(/[a-zäöüß]+/g) || []); }

/** Text a user could read: HTML tags removed, identifier-like tokens (snake_case, dotted, kebab, CSS) dropped. @param {string} t @returns {string} */
function readable(t) {
  return t.replace(/<[^>]*>/g, ' ').replace(/&[a-z]+;/g, ' ').split(/\s+/)
    .filter((tok) => (tok && !/[_.:;{}#=@/-]/.test(tok.replace(/[.,;:!?)]+$/, ''))) || /^[A-Za-z]+[.,;:!?]$/.test(tok)).join(' ');
}

/** @param {string} r readable text @returns {boolean} */
function pureEnglish(r) {
  if (EN_WORDS.test(r)) return true;
  const w = words(r).filter((x) => x.length > 1);
  if (w.length < 2) return false;
  const en = w.filter((x) => EN_STOP.has(x)).length;
  const de = w.filter((x) => DE_STOP.has(x)).length;
  return en >= 1 && de === 0;
}

/** @param {string} t @returns {boolean} true when the text, or any bracketed / colon-separated segment of it, reads as English */
function looksEnglish(t) {
  const r = readable(t);
  return pureEnglish(r) || r.split(/[()[\]|]|: | – | — /).some(pureEnglish);
}

/**
 * Minimal tokenizer: skips // and block comments; collects '...', "..." and `...` literals (template literals: static parts joined, ${...} replaced by "#").
 * @param {string} src @returns {{line:number, text:string}[]}
 */
function scanSource(src) {
  /** @type {{line:number, text:string}[]} */ const out = [];
  let i = 0; let line = 1;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; } i += 2; continue; }
    if (c === '\'' || c === '"') {
      const start = line; let s = ''; i++;
      while (i < n && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') { s += src[i + 1]; i += 2; } else { s += src[i]; i++; } }
      i++; out.push({ line: start, text: s }); continue;
    }
    if (c === '`') {
      const start = line; let s = ''; i++; let depth = 0;
      while (i < n && (src[i] !== '`' || depth > 0)) {
        if (src[i] === '\n') line++;
        if (depth === 0 && src[i] === '$' && src[i + 1] === '{') { depth = 1; s += '#'; i += 2; continue; }
        if (depth > 0) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++; continue; }
        if (src[i] === '\\') { s += src[i + 1]; i += 2; continue; }
        s += src[i]; i++;
      }
      i++; out.push({ line: start, text: s }); continue;
    }
    i++;
  }
  return out;
}

module.exports = { scanSource, looksEnglish, EN_STOP, DE_STOP };
