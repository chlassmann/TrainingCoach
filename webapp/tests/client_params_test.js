// @ts-check
'use strict';
/**
 * Param editors client (client/params.js): RuleParams list/edit/add, Principles new-version edit + history, Config all keys by type with
 * "Erweitert" and the add-key form. The endpoints are stubbed; asserts the call arguments (opId shape, baseRev, payload) and STALE_REV handling.
 * Usage: node tests/client_params_test.js
 */
const assert = require('assert');
const TcParams = require('../client/params.js');
const { El, findAll, fire, install } = require('./fake_dom.js');

const T = TcParams.__test;
let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { T.reset(); await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const PARAMS = [
  { Param_ID: 'corridor.target.min', Scope: 'global', Value: '10', Unit: 'Sätze', Principle_ID: 'P01', Valid_From: '2026-01-01', Status: 'active', rev: 2 },
  { Param_ID: 'old.cap', Scope: 'global', Value: '4', Unit: '', Principle_ID: '', Valid_From: '', Status: 'superseded', rev: 1 }
];
const PRINZ = [
  { Principle_ID: 'P01', Version: 2, Title: 'Volumen', Text_DE: 'Mehr ist nicht besser.', Evidence_Refs: '["Schoenfeld 2017","Krieger 2010"]', Status: 'current', rev: 3 },
  { Principle_ID: 'P01', Version: 1, Title: 'Volumen alt', Text_DE: 'Alt.', Evidence_Refs: '[]', Status: 'superseded', rev: 2 }
];
const CFG = [
  { key: 'addtype_core', value: '0:10', type: 'text', label: 'addtype_core', rev: 1, advanced: true, inSheet: true },
  { key: 'research_enabled', value: 'TRUE', type: 'bool', label: 'Recherche', rev: 1, advanced: false, inSheet: true },
  { key: 'applog_retention_days', value: '30', type: 'int', label: 'AppLog', rev: 4, advanced: true, inSheet: true, known: true, min: 1, max: 365, unit: 'Tage' },
  { key: 'llm_debug', value: 'FALSE', type: 'bool', label: 'Debug', rev: 0, advanced: true, inSheet: false, known: true }
];

/** @param {{saveErr?:any}=} o */
function mk(o = {}) {
  /** @type {any} */ const calls = [];
  const ctx = {
    call: (/** @type {string} */ fn, /** @type {any[]} */ ...a) => {
      calls.push([fn].concat(a));
      if (fn === 'api_listRuleParams') return Promise.resolve({ ok: true, data: { items: PARAMS, principleIds: ['P01'],
        knownParams: { 'corridor.target.min': { label: 'Wochenziel Sätze (Minimum)', unit: 'sets', scope: 'global', defaultValue: 12, description: 'Unteres Zielvolumen' } },
        missingParams: [{ paramId: 'time.util.min_ratio', label: 'Mindest-Zeitauslastung', unit: 'ratio', scope: 'global', defaultValue: 0.85, description: 'Anteil des Zeitbudgets' }] } });
      if (fn === 'api_listPrinciples') return Promise.resolve({ ok: true, data: { items: PRINZ } });
      if (fn === 'api_listConfig') return Promise.resolve({ ok: true, data: { items: CFG, types: ['int', 'num', 'text', 'bool', 'json'] } });
      if (o.saveErr) return Promise.resolve({ ok: false, err: o.saveErr });
      if (fn === 'api_saveRuleParam') return Promise.resolve({ ok: true, data: { paramId: a[1].paramId, scope: 'global', value: a[1].value, status: 'active', rev: 3 } });
      if (fn === 'api_savePrinciple') return Promise.resolve({ ok: true, data: { principleId: 'P01', version: 3, rev: 4 } });
      return Promise.resolve({ ok: true, data: { key: a[1], value: a[2], type: 'int', rev: 5, clamped: true } });
    }
  };
  return { ctx, calls };
}
/** @param {'param'|'prinz'|'konfig'} which @param {any} ctx */
function mount(which, ctx) {
  install();
  const box = new El('div');
  const redraw = () => { box.children.length = 0; TcParams.renderInto(which, ctx, box, redraw); };
  redraw();
  return { box, redraw };
}
const btn = (/** @type {any} */ n, /** @type {string} */ s) => { const b = findAll(n, (e) => e.tag === 'button' && (e.text.includes(s) || String(e.attrs['aria-label'] || '').startsWith(s)))[0]; assert.ok(b, 'button ' + s); return b; };
const typeIn = (/** @type {any} */ n, /** @type {string} */ id, /** @type {string} */ v) => { const i = findAll(n, (e) => e.attrs.id === id)[0]; assert.ok(i, 'field ' + id); i.value = v; (i.l.input || []).forEach((/** @type {any} */ f) => f({ target: i })); };

(async () => {
  await test('helpers: groupConfig keeps trigger keys out, addtype_* main, rest advanced; hints; lines <-> list', () => {
    const g = T.groupConfig(CFG);
    assert.deepStrictEqual(g.main.map((/** @type {any} */ x) => x.key), ['addtype_core']);
    assert.deepStrictEqual(g.advanced.map((/** @type {any} */ x) => x.key), ['applog_retention_days', 'llm_debug']);
    assert.strictEqual(T.boundsHint(CFG[2]), 'Erlaubt: 1 bis 365 Tage');
    assert.deepStrictEqual(T.linesToList(' a \n\n b\r\nc'), ['a', 'b', 'c']);
    assert.strictEqual(T.listToLines('["x","y"]'), 'x\ny');
    assert.strictEqual(T.revOf('3'), 3); assert.strictEqual(T.revOf(''), 0);
  });

  await test('RuleParams: lists active (superseded hidden), edit sends one api_saveRuleParam with opId + baseRev, then reloads', async () => {
    const { ctx, calls } = mk(); const m = mount('param', ctx);
    await tick(); await tick();
    assert.ok(m.box.text.includes('corridor.target.min') && !m.box.text.includes('old.cap'), 'active only');
    fire(btn(m.box, 'Parameter bearbeiten'), 'click');
    typeIn(m.box, 'param-value', '12');
    fire(btn(m.box, 'Speichern'), 'click'); await tick(); await tick();
    const c = calls.find((/** @type {any} */ x) => x[0] === 'api_saveRuleParam');
    assert.ok(c && /^OP_par-[a-z0-9-]+$/.test(c[1]), 'opId shape');
    assert.strictEqual(c[2].value, '12'); assert.strictEqual(c[2].create, false); assert.strictEqual(c[3], 2, 'baseRev = rev');
    assert.ok(m.box.text.includes('Gespeichert'), 'ack message');
    assert.ok(calls.filter((/** @type {any} */ x) => x[0] === 'api_listRuleParams').length >= 2, 'reloaded after save');
  });

  await test('RuleParams: add uses create:true, baseRev 0; STALE_REV shows the reload hint and drops the draft', async () => {
    const { ctx, calls } = mk(); const m = mount('param', ctx); await tick(); await tick();
    fire(btn(m.box, 'Neuer Parameter'), 'click');
    typeIn(m.box, 'param-id', 'cap.week.calves'); typeIn(m.box, 'param-value', '8');
    fire(btn(m.box, 'Speichern'), 'click'); await tick(); await tick();
    const c = calls.find((/** @type {any} */ x) => x[0] === 'api_saveRuleParam');
    assert.strictEqual(c[2].create, true); assert.strictEqual(c[3], 0); assert.strictEqual(c[2].paramId, 'cap.week.calves');
    const s = mk({ saveErr: { code: 'STALE_REV', msg: 'x' } }); const m2 = mount('param', s.ctx); await tick(); await tick();
    fire(btn(m2.box, 'Parameter bearbeiten'), 'click'); fire(btn(m2.box, 'Speichern'), 'click'); await tick(); await tick();
    assert.ok(m2.box.text.includes('inzwischen geändert'), 'stale hint'); assert.ok(!findAll(m2.box, (e) => e.attrs.id === 'param-form').length, 'draft dropped');
  });

  await test('RuleParams: renders German labels/descriptions from knownParams and missingParams Anlegen pre-fills the form', async () => {
    const { ctx } = mk(); const m = mount('param', ctx); await tick(); await tick();
    assert.ok(m.box.text.includes('Wochenziel Sätze (Minimum)'), 'known label shown');
    assert.ok(m.box.text.includes('Unteres Zielvolumen'), 'known description shown');
    assert.ok(m.box.text.includes('Mindest-Zeitauslastung'), 'missing param listed');
    fire(btn(m.box, 'Parameter anlegen: time.util.min_ratio'), 'click');
    assert.strictEqual(findAll(m.box, (e) => e.attrs.id === 'param-id')[0].value, 'time.util.min_ratio');
    assert.strictEqual(findAll(m.box, (e) => e.attrs.id === 'param-value')[0].value, '0,85');
    assert.strictEqual(findAll(m.box, (e) => e.attrs.id === 'param-unit')[0].value, 'ratio');
  });

  await test('Principles: current version shown with history toggle; edit = new version call with evidence array and baseRev', async () => {
    const { ctx, calls } = mk(); const m = mount('prinz', ctx); await tick(); await tick();
    assert.ok(m.box.text.includes('Version 2') && !m.box.text.includes('Volumen alt'), 'history hidden by default');
    fire(btn(m.box, 'Verlauf'), 'click'); assert.ok(m.box.text.includes('Volumen alt'), 'history visible');
    fire(btn(m.box, 'Prinzip bearbeiten'), 'click');
    assert.strictEqual(findAll(m.box, (e) => e.attrs.id === 'prinz-evidence')[0].value, 'Schoenfeld 2017\nKrieger 2010');
    typeIn(m.box, 'prinz-title', 'Volumen neu');
    fire(btn(m.box, 'Speichern'), 'click'); await tick(); await tick();
    const c = calls.find((/** @type {any} */ x) => x[0] === 'api_savePrinciple');
    assert.strictEqual(c[3], 3, 'baseRev of the current row'); assert.strictEqual(c[2].title, 'Volumen neu');
    assert.deepStrictEqual(c[2].evidenceRefs, ['Schoenfeld 2017', 'Krieger 2010']); assert.strictEqual(c[2].create, false);
    assert.ok(m.box.text.includes('Version 3'), 'ack names the new version');
  });

  await test('Config: all keys by type, Erweitert fold, save passes rev + type; clamped feedback; unseeded key baseRev 0', async () => {
    const { ctx, calls } = mk(); const m = mount('konfig', ctx); await tick(); await tick();
    assert.ok(findAll(m.box, (e) => e.tag === 'details' && e.attrs['data-fold'] === 'Erweitert').length === 1, 'Erweitert fold');
    assert.ok(!findAll(m.box, (e) => e.attrs['data-key'] === 'research_enabled').length, 'trigger keys live on the Trigger page');
    assert.ok(findAll(m.box, (e) => e.attrs['data-key'] === 'addtype_core').length === 1, 'addtype_* on the main part');
    assert.ok(m.box.text.includes('Erlaubt: 1 bis 365 Tage'), 'bounds hint');
    const inp = findAll(m.box, (e) => e.attrs['data-cfg'] === 'applog_retention_days')[0];
    inp.value = '9999'; inp.l.input.forEach((/** @type {any} */ f) => f({ target: inp }));
    fire(btn(m.box, 'AppLog speichern'), 'click'); await tick(); await tick();
    const c = calls.find((/** @type {any} */ x) => x[0] === 'api_saveConfigEntry');
    assert.deepStrictEqual([c[2], c[3], c[4], c[5]], ['applog_retention_days', '9999', 4, 'int']);
    assert.ok(m.box.text.includes('begrenzt'), 'clamped feedback');
    fire(btn(m.box, 'Debug umschalten'), 'click'); await tick();
    const c2 = calls.filter((/** @type {any} */ x) => x[0] === 'api_saveConfigEntry').pop();
    assert.deepStrictEqual([c2[2], c2[3], c2[4]], ['llm_debug', 'TRUE', 0], 'unseeded key saves with baseRev 0');
  });

  await test('Config: add-key form sends type + baseRev 0', async () => {
    const { ctx, calls } = mk(); const m = mount('konfig', ctx); await tick(); await tick();
    fire(btn(m.box, 'Neuen Schlüssel anlegen'), 'click');
    typeIn(m.box, 'konfig-key', 'my.key'); typeIn(m.box, 'konfig-value', '5');
    fire(findAll(m.box, (e) => e.attrs.id === 'btn-konfig-save')[0], 'click'); await tick();
    const c = calls.find((/** @type {any} */ x) => x[0] === 'api_saveConfigEntry');
    assert.strictEqual(c[2], 'my.key'); assert.strictEqual(c[4], 0); assert.strictEqual(c[5], 'text');
  });

  if (failed) { console.error('client_params_test: ' + failed + ' failed'); process.exit(1); }
  console.log('client_params_test: ok');
})();
