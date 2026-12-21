// @ts-check
/**
 * ARCH-04 build: webapp/rules/*.js -> dist/rules.gs (server) and dist/js/rules.html (client), one `Rules` namespace.
 * Every module runs in its own function scope with `module` and `require` (a registry over the bundled modules), so
 * top-level `const` names of different modules never collide in the single global scope of Apps Script / the browser.
 * Both outputs carry the same RULES_HASH: SHA-256 of the whole generated code (wrapper, module names, sources; LF-normalised,
 * modules sorted by file name), computed with a placeholder, so a wrapper or rename change also changes the hash (ARCH-07).
 * server/*.gs (Crosscheck.gs, API) and client/ (queue.js -> js/queue.html, Index.html) plus appsscript.json go to dist/ too;
 * the literal __BUILD_ID__ in them is replaced by BUILD_ID (MIG-30), computed after RULES_HASH and never altering it.
 * Usage: node build.mjs
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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

const BUILD_ID_PLACEHOLDER = '__BUILD_ID__';
const CLIENT_DIR = join(ROOT, 'client');

/**
 * BUILD_ID = first 12 hex of SHA-256 over every dist file (sorted by name) while it still carries the placeholder, so the id
 * covers all content, is deterministic and never depends on itself. Rules outputs are hashed but never rewritten.
 * @param {{name:string, content:string}[]} files
 */
export function computeBuildId(files) {
  const h = createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) h.update(`${f.name}
${f.content.length}
${f.content}
`);
  return h.digest('hex').slice(0, 12);
}

/** @param {string} name @param {string} src */
function wrapScript(name, src) {
  if (/<\/script|<!--/i.test(src)) throw new Error(`${name} contains "</script" or "<!--", which would break the HTML wrapper`);
  return `<script>
${src}</script>
`;
}

/**
 * Assembles all dist files in memory (rules bundle, server/*.gs, client queue + Index, appsscript.json) and substitutes the build id.
 * @returns {{files:{name:string, content:string}[], rulesHash:string, buildId:string}}
 */
export function assembleDist() {
  const { hash, gs, html } = buildBundle(readSources());
  /** @type {{name:string, content:string}[]} */
  const files = [{ name: 'rules.gs', content: gs }, { name: 'js/rules.html', content: html }];
  const norm = (/** @type {string} */ s) => s.replace(/\r\n/g, '\n').replace(/^\u{FEFF}/u, '');
  for (const f of readdirSync(join(ROOT, 'server')).filter((n) => n.endsWith('.gs'))) files.push({ name: f, content: norm(readFileSync(join(ROOT, 'server', f), 'utf8')) }); // Apps Script entries shipped next to rules.gs
  files.push({ name: 'ApiCore.gs', content: norm(readFileSync(join(ROOT, 'server', 'api_core.js'), 'utf8')) }); // pure core (global ApiCore), Node-tested; the module.exports guard is inert in Apps Script
  files.push({ name: 'catalog_data.gs', content: norm(readFileSync(join(ROOT, 'catalog_data.gs'), 'utf8')) }); // editor-only CATALOG_REVIEW_DATA of catalogReviewLoad (server/catalog_load.gs references it); clasp's rootDir is dist, so without this copy the live project loses the data (drift audit 30.11.2026)
  files.push({ name: 'report_data.gs', content: norm(readFileSync(join(ROOT, 'report_data.gs'), 'utf8')) }); // D182: REPORT_DATA evidence pack of the research report; Api_jobs.gs reads it as a guarded global, so the live project needs the copy in dist
  files.push({ name: 'Schema_data.gs', content: '// GENERATED at build time from schema/tabs.json (WP7/M8 schema check); do not edit.\nvar SCHEMA_TABS_JSON = ' + JSON.stringify(JSON.stringify(JSON.parse(readFileSync(join(ROOT, 'schema', 'tabs.json'), 'utf8')))) + ';\n' }); // tabs.json for the runtime schema check (Api_schema_check.gs); generated every build, so it can never go stale like a committed copy
  for (const f of readdirSync(CLIENT_DIR).filter((n) => n.endsWith('.js')).sort()) files.push({ name: `js/${f.slice(0, -3)}.html`, content: wrapScript(`client/${f}`, norm(readFileSync(join(CLIENT_DIR, f), 'utf8'))) }); // one script include per client module (queue, runner, screens, safety, shot)
  for (const f of readdirSync(join(ROOT, 'server')).filter((n) => n.endsWith('_core.js') && n !== 'api_core.js')) files.push({ name: f.replace(/_core\.js$/, 'Core').replace(/^./, (c) => c.toUpperCase()) + '.gs', content: norm(readFileSync(join(ROOT, 'server', f), 'utf8')) }); // further pure cores: server/<x>_core.js -> <X>Core.gs
  files.push({ name: 'Index.html', content: norm(readFileSync(join(CLIENT_DIR, 'Index.html'), 'utf8')) });
  files.push({ name: 'appsscript.json', content: norm(readFileSync(join(ROOT, 'appsscript.json'), 'utf8')) });
  const buildId = computeBuildId(files);
  const out = files.map((f) => (f.name === 'rules.gs' || f.name === 'js/rules.html' ? f : { name: f.name, content: f.content.split(BUILD_ID_PLACEHOLDER).join(buildId) }));
  for (const f of out.slice(0, 2)) if (!f.content.includes(`RULES_HASH: '${hash}'`)) throw new Error(`${f.name}: RULES_HASH changed by the build id step`);
  return { files: out, rulesHash: hash, buildId };
}

/** Same module evaluated twice would diverge from the Node tests, so the bundle is only ever built here. */
function main() {
  const { files, rulesHash, buildId } = assembleDist();
  mkdirSync(join(DIST, 'js'), { recursive: true });
  for (const f of files) writeFileSync(join(DIST, f.name), f.content);
  console.log(`built ${files.map((f) => 'dist/' + f.name).join(', ')}  RULES_HASH=${rulesHash}  BUILD_ID=${buildId}`);
}

// realpath.native normalises case, 8.3 short names and symlinks on Windows, so the guard cannot silently skip main()
if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) main();
