// @ts-check
/**
 * ARCH-04 build: webapp/rules/*.js -> dist/rules.gs (server) and dist/js/rules.html (client), one `Rules` namespace.
 * Every module runs in its own function scope with `module` and `require` (a registry over the bundled modules), so
 * top-level `const` names of different modules never collide in the single global scope of Apps Script / the browser.
 * Both outputs carry the same RULES_HASH: SHA-256 of the whole generated code (wrapper, module names, sources; LF-normalised,
 * modules sorted by file name), computed with a placeholder, so a wrapper or rename change also changes the hash (ARCH-07).
 * server/*.gs (editor entry points such as Crosscheck.gs) are copied unchanged to dist/ next to rules.gs.
 * Usage: node build.mjs
 */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const RULES_DIR = join(ROOT, 'rules');
const DIST = join(ROOT, 'dist');

/** @returns {{name:string, src:string}[]} */
export function readSources() {
  return readdirSync(RULES_DIR)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => ({ name: f.slice(0, -3), src: readFileSync(join(RULES_DIR, f), 'utf8').replace(/\r\n/g, '\n').replace(/^\uFEFF/, '') }));
}

const HASH_PLACEHOLDER = '__RULES_HASH__';

/** @param {{name:string, src:string}[]} sources */
export function buildBundle(sources) {
  for (const { name, src } of sources) {
    if (/<\/script|<!--/i.test(src)) throw new Error(`${name}.js contains "</script" or "<!--", which would break the HTML wrapper`);
  }
  const modules = sources
    .map(({ name, src }) => `__defs[${JSON.stringify(name)}] = function (module, require) {\n${src}\n};`)
    .join('\n');
  const template = `var Rules = (function () {
  'use strict';
  var __defs = {};
  var __cache = {};
  function __require(id) {
    var name = String(id).replace(/^\\.\\//, '').replace(/\\.js$/, '');
    if (!Object.prototype.hasOwnProperty.call(__defs, name)) throw new Error('Rules bundle: unknown module ' + id);
    if (!__cache[name]) {
      var module = { exports: {} };
      __cache[name] = module;
      __defs[name](module, __require);
    }
    return __cache[name].exports;
  }
${modules}
  var ns = { RULES_HASH: '${HASH_PLACEHOLDER}' };
  Object.keys(__defs).forEach(function (name) {
    var ex = __require(name);
    Object.keys(ex).forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(ns, k)) throw new Error('Rules bundle: duplicate export ' + k + ' in ' + name);
      ns[k] = ex[k];
    });
  });
  return ns;
})();
`;
  const hash = createHash('sha256').update(template).digest('hex');
  const code = template.replace(HASH_PLACEHOLDER, hash);
  return { hash, gs: code, html: `<script>\n${code}</script>\n` };
}

/** Same module evaluated twice would diverge from the Node tests, so the bundle is only ever built here. */
function main() {
  const { hash, gs, html } = buildBundle(readSources());
  mkdirSync(join(DIST, 'js'), { recursive: true });
  writeFileSync(join(DIST, 'rules.gs'), gs);
  writeFileSync(join(DIST, 'js', 'rules.html'), html);
  for (const f of readdirSync(join(ROOT, 'server')).filter((n) => n.endsWith('.gs'))) copyFileSync(join(ROOT, 'server', f), join(DIST, f)); // Apps Script entries shipped next to rules.gs
  console.log(`built dist/rules.gs, dist/js/rules.html  RULES_HASH=${hash}`);
}

// realpath.native normalises case, 8.3 short names and symlinks on Windows, so the guard cannot silently skip main()
if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) main();
