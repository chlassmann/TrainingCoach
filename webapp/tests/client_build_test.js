// @ts-check
'use strict';
/** MIG-30 build gate: BUILD_ID is deterministic, substituted everywhere, and never changes RULES_HASH. Usage: node tests/client_build.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { DEV_PANEL_MARKERS } = require('./dev_panel_markers.js');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
let failed = 0;
/** @param {string} name @param {() => void|Promise<void>} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); }
}
function build() {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'build.mjs')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
}
const read = (/** @type {string} */ f) => fs.readFileSync(path.join(DIST, f), 'utf8');
const idOf = (/** @type {string} */ out) => (/BUILD_ID=([0-9a-f]{12})/.exec(out) || [])[1];
const hashOf = (/** @type {string} */ out) => (/RULES_HASH=([0-9a-f]{64})/.exec(out) || [])[1];

(async () => {
  const STALE = ['Removed_stale_test.gs', 'js/removed_stale_test.html'];
  fs.mkdirSync(path.join(DIST, 'js'), { recursive: true });
  for (const f of STALE) fs.writeFileSync(path.join(DIST, f), '// a source file deleted since the last build\n');
  const out1 = build();
  await test('build removes dist files whose source is gone (stale .gs would still load in the runtime)', () => {
    for (const f of STALE) assert.ok(!fs.existsSync(path.join(DIST, f)), 'stale dist/' + f + ' survived the build');
  });
  const snapshot = ['rules.gs', 'js/rules.html', 'js/queue.html', 'Index.html', 'appsscript.json'].map((f) => read(f));
  const out2 = build();

  await test('BUILD_ID is deterministic across builds and identical files', () => {
    assert.ok(idOf(out1)); assert.strictEqual(idOf(out1), idOf(out2));
    ['rules.gs', 'js/rules.html', 'js/queue.html', 'Index.html', 'appsscript.json'].forEach((f, i) => assert.strictEqual(read(f), snapshot[i], f));
  });
  await test('placeholder replaced in Index.html and every dist .gs, id present in Index', () => {
    const id = idOf(out1);
    assert.ok(read('Index.html').includes(`'${id}'`));
    for (const f of ['Index.html', 'js/queue.html', 'Config.gs', 'ApiCore.gs', 'Api.gs']) assert.ok(!read(f).includes('__BUILD_ID__'), f);
  });
  await test('RULES_HASH unchanged by the build id step (rules.gs, rules.html, build output agree)', () => {
    const h = hashOf(out1);
    assert.strictEqual(hashOf(out2), h);
    for (const f of ['rules.gs', 'js/rules.html']) assert.ok(read(f).includes(`RULES_HASH: '${h}'`), f);
    const ctx = vm.createContext({}); vm.runInContext(read('rules.gs'), ctx);
    assert.strictEqual(ctx.Rules.RULES_HASH, h);
  });
  await test('queue.html is queue.js in one script tag and exposes TcQueue without module', () => {
    const src = fs.readFileSync(path.join(ROOT, 'client', 'queue.js'), 'utf8').replace(/\r\n/g, '\n');
    assert.strictEqual(read('js/queue.html'), '<script>\n' + src + '</script>\n');
    const ctx = vm.createContext({ Date, Math, Array, JSON, Promise, Uint32Array, Object, Error });
    vm.runInContext(read('js/queue.html').replace(/^<script>\n|<\/script>\n$/g, '') + '\nthis.TcQueue = TcQueue;', ctx);
    assert.strictEqual(typeof ctx.TcQueue.create, 'function');
  });
  await test('appsscript.json: Europe/Berlin, V8, webapp access MYSELF (D197: the doPost/APK reason of 132a95b ended with D182; script owner = OWNER_EMAIL, user-confirmed 21.12.2026)', () => {
    const j = JSON.parse(read('appsscript.json'));
    assert.strictEqual(j.timeZone, 'Europe/Berlin'); assert.strictEqual(j.runtimeVersion, 'V8');
    assert.strictEqual(j.webapp.access, 'MYSELF'); assert.strictEqual(j.webapp.executeAs, 'USER_ACCESSING');
  });
  await test('Index.html uses the include scriptlets for rules and queue', () => {
    const idx = fs.readFileSync(path.join(ROOT, 'client', 'Index.html'), 'utf8');
    assert.ok(idx.includes("<?!= include_('js/rules') ?>") && idx.includes("<?!= include_('js/queue') ?>"));
    assert.ok(/name="viewport"/.test(idx));
    assert.ok(idx.includes('if (cached && d && d.session) { d.session.learningVerified = false; d.session.learningSnapshotUnverified = true; d.session.learningReason = \'cached_boot\'; }'), 'local bootstrap caches must not claim a currently verified snapshot');
  });
  await test('WP8 (L6/F5): the production build contains no dev panel, no replay button and no ?page=dev gate', () => {
    const idx = read('Index.html');
    DEV_PANEL_MARKERS.forEach((marker) =>
      assert.ok(!idx.includes(marker), 'dist/Index.html still contains ' + marker));
    assert.ok(!read('Api.gs').includes('t.page'), 'dist/Api.gs doGet still passes `page` to the template');
  });
  await test('all dist/js/*.html load into ONE browser-like context: every module defined with init, every include present in Index.html', () => {
    const idx = read('Index.html');
    const ctx = vm.createContext({ console, setTimeout, clearTimeout, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
    /** @type {Record<string,string>} */ const globalsOf = { queue: 'TcQueue', assess_buffer: 'TcAssessBuffer', runner: 'TcRunner', screens: 'TcScreens', safety: 'TcSafety', health_sync: 'TcHealthSync', shot: 'TcShot', flow: 'TcFlow', chart: 'TcChart' };
    for (const f of fs.readdirSync(path.join(DIST, 'js')).sort()) {
      const name = f.replace(/\.html$/, '');
      assert.ok(idx.includes("<?!= include_('js/" + name + "') ?>"), f + ' is built but not included by Index.html');
      vm.runInContext(read('js/' + f).replace(/^<script>\r?\n/, '').replace(/<\/script>\r?\n$/, ''), ctx, { filename: f });
    }
    for (const [name, g] of Object.entries(globalsOf)) {
      const ok = vm.runInContext('typeof ' + g + " !== 'undefined' && typeof " + g + '.' + (name === 'queue' || name === 'assess_buffer' ? 'create' : name === 'chart' ? 'render' : 'init') + " === 'function'", ctx);
      assert.ok(ok, g + ' missing or without ' + (name === 'queue' ? 'create' : name === 'chart' ? 'render' : 'init'));
    }
  });
  await test('all dist/*.gs load into ONE Apps Script-like global scope without redeclaration errors', () => {
    const stub = () => ({});
    const ctx = vm.createContext({ console, Logger: { log() {} }, SpreadsheetApp: stub(), PropertiesService: stub(), LockService: stub(), CacheService: stub(), Session: stub(), HtmlService: stub(), ContentService: stub(), DriveApp: stub(), Utilities: stub() });
    for (const f of fs.readdirSync(DIST).filter((n) => n.endsWith('.gs')).sort()) vm.runInContext(read(f), ctx, { filename: f });
    assert.ok(vm.runInContext("typeof Rules === 'object' && typeof ApiCore === 'object' && typeof ScreensCore === 'object' && typeof api_batchWrite === 'function' && typeof api_weekVolume === 'function' && typeof api_planDay === 'function' && typeof PlanCore === 'object' && typeof api_formCatalog === 'function' && typeof FormCore === 'object'", ctx));
  });
  await test('deployment excludes the legacy monolith and spikes', () => {
    assert.ok(!fs.existsSync(path.join(DIST, 'Code.gs')));
    assert.ok(!fs.existsSync(path.join(DIST, 'spikes')));
  });
  await test('aria-pressed toggle buttons (safety.js chips) have a visible selected style in Index.html', () => {
    const html = fs.readFileSync(path.join(ROOT, 'client/Index.html'), 'utf8');
    assert.ok(/button\[aria-pressed="true"\]\s*\{[^}]*background/.test(html), 'no CSS for button[aria-pressed="true"]');
  });
  await test('review(3,6): tab bar hides while a session runs (it would cover the runner sheet); onError always sets a visible message', () => {
    const html = fs.readFileSync(path.join(ROOT, 'client/Index.html'), 'utf8');
    assert.ok(/body\.running\s+#flow-nav\s*\{[^}]*display:\s*none/.test(html), 'body.running hides #flow-nav');
    assert.ok(/onError:\s*function\s*\(e\)\s*\{[^}]*textContent/.test(html), 'onError sets the status text');
  });
  if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
  console.log('all client build tests passed');
})();
