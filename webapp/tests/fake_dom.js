// @ts-check
'use strict';
/** Minimal fake DOM shared by the screen tests (TcScreens builds nodes with document.createElement/createTextNode only). */
class El {
  /** @type {any[]} */ children = [];
  /** @type {Record<string,any>} */ attrs = {};
  /** @type {Record<string,any[]>} */ l = {};
  className = ''; disabled = false; value = ''; nodeType = 1;
  /** @param {string} tag */ constructor(tag) { this.tag = tag; }
  get firstChild() { return this.children[0] || null; }
  /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
  /** @param {any} c */ removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
  /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; }
  /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
  scrollIntoView() { /* noop */ }
  /** @returns {string} */ get text() { return this.children.map((c) => (typeof c === 'string' ? c : c.text)).join(' '); }
}
class Txt {
  text = '';
  /** @param {string} t */ constructor(t) { this.text = t; }
}
/** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
/** Fire all listeners of type t on node n. @param {any} n @param {string} t @param {any} [ev] */
const fire = (n, t, ev) => { (n.l[t] || []).forEach((/** @type {any} */ f) => f(ev || {})); };
/** @param {any} n @param {string} s button whose text or aria-label matches */
const click = (n, s) => { const b = findAll(n, (e) => e.tag === 'button' && (e.text.includes(s) || e.attrs['aria-label'] === s))[0]; if (!b) throw new Error('button ' + s); fire(b, 'click'); };
/** Install document.createElement/createTextNode on globalThis. */
const install = () => { Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } }); };
module.exports = { El, Txt, findAll, fire, click, install };
