// @ts-check
'use strict';
/**
 * D171 "Übung zuordnen" sheet (client/exmap.js): the pure request shaping plus the DOM path (fake DOM from tests/fake_dom.js).
 * Covers what the user asked for: the popup offers catalogue mapping AND create-with-muscles, "Später" closes it without a
 * write, a failure keeps it open with the reason, and the guard blocks a Zuordnen without a pick.
 * NOT covered: real browser layout/focus (user check in docs/webapp/handoff/exmap-user-checks.md).
 * Usage: node tests/client_exmap_test.js
 */
const assert = require('assert');
const TcExMap = require('../client/exmap.js');
const fakeDom = require('./fake_dom.js');

let failed = 0;
/** @param {string} name @param {() => (void|Promise<void>)} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); }
}
const L = TcExMap.logic;
/** @param {any} r @returns {any} the request, asserting it is a callable one */
const req = (r) => { assert.ok(!('err' in r), 'expected a server request, got: ' + JSON.stringify(r)); return /** @type {any} */ (r); };
const tick = () => new Promise((r) => setTimeout(r, 5));

/** @param {any[]} [options] @param {any[]} [muscles] @param {(fn:string, ...args:any[])=>Promise<any>} [answers] */
function sheet(options, muscles, answers) {
  fakeDom.install();
  const mount = new fakeDom.El('div');
  /** @type {any[][]} */ const calls = [];
  /** @type {(fn:string, ...args:any[]) => Promise<any>} */
  const call = (fn, ...args) => {
    calls.push([fn, ...args]);
    if (answers) return answers(fn, ...args);
    if (fn === 'api_exerciseOptions') return Promise.resolve({ ok: true, data: { options: options || [], muscles: muscles || [] } });
    if (fn === 'api_aliasExercise' || fn === 'api_assignExercise') return Promise.resolve({ ok: true, data: { ok: true, typedName: args[1], candidateId: args[2] } });
    if (fn === 'api_createExercise') return Promise.resolve({ ok: true, data: { ok: true, exerciseId: 'EX_neu', aliasedName: args[5] } });
    return Promise.resolve({ ok: false, err: { code: 'X', msg: 'unerwartet' } });
  };
  const ui = TcExMap.create({ doc: globalThis.document, mount, call });
  return { ui, mount, calls };
}
/** @param {any} node @param {string} t @param {any} [ev] */
const clickText = (node, t, ev) => {
  const b = fakeDom.findAll(node, (e) => e.tag === 'button' && e.text.trim() === t)[0];
  if (!b) throw new Error('button not found: ' + t + ' | have: ' + fakeDom.findAll(node, (e) => e.tag === 'button').map((e) => e.text).join('|'));
  fakeDom.fire(b, 'click', ev || {});
  return b;
};

(async () => {
  // ---------------- pure logic ----------------
  await test('filterOptions matches name and id case-insensitively, empty query keeps the list', () => {
    const all = [{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }, { id: 'EX_row', name: 'Kabelrudern' }];
    assert.deepStrictEqual(L.filterOptions(all, 'pulld').map((o) => o.id), ['EX_lat_pulldown']);
    assert.deepStrictEqual(L.filterOptions(all, 'RUDERN').map((o) => o.id), ['EX_row']);
    assert.deepStrictEqual(L.filterOptions(all, '  ').length, 2);
    assert.deepStrictEqual(L.filterOptions(all, 'nichts').length, 0);
  });

  await test('requestFor(assign) needs a catalogue pick and keeps the typed name as alias', () => {
    assert.ok('err' in L.requestFor('assign', { name: 'LifeFitness Pulldown', sel: '' }));
    const r = req(L.requestFor('assign', { name: 'LifeFitness Pulldown', sel: 'EX_lat_pulldown' }));
    assert.strictEqual(r.fn, 'api_aliasExercise', 'a logged name has no Exercises row: the alias row is the mapping');
    assert.deepStrictEqual(r.args, ['LifeFitness Pulldown', 'EX_lat_pulldown']);
    assert.ok('err' in L.requestFor('assign', { name: '', sel: 'EX_lat_pulldown' }), 'a mapping without a name is refused');
  });

  await test('requestFor(new) defaults the name to the typed one and sends direct + indirect muscle roles', () => {
    const r = req(L.requestFor('new', { name: 'LifeFitness Pulldown', newName: '', direct: 'Back', indirect: ['Biceps'] }));
    assert.strictEqual(r.fn, 'api_createExercise');
    assert.deepStrictEqual(r.args, ['LifeFitness Pulldown', 'Back', '', [{ muscle: 'Back', role: 'direct' }, { muscle: 'Biceps', role: 'indirect' }], 'LifeFitness Pulldown']);
    assert.ok('err' in L.requestFor('new', { name: 'X', direct: '' }), 'a new exercise without a muscle group is refused');
  });

  await test('rolesFrom keeps one row per muscle, direct first', () => {
    assert.deepStrictEqual(L.rolesFrom('Back', ['Back', 'Biceps', '']), [{ muscle: 'Back', role: 'direct' }, { muscle: 'Biceps', role: 'indirect' }]);
  });

  // ---------------- DOM ----------------
  await test('open renders the sheet with the typed name and loads the catalogue options', async () => {
    const s = sheet([{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }], [{ id: 'Back', name: 'Rücken' }, { id: 'Biceps', name: 'Bizeps' }]);
    assert.strictEqual(s.ui.open('LifeFitness Pulldown').ok, true);
    await tick();
    assert.ok(s.mount.text.includes('Übung zuordnen: LifeFitness Pulldown'), 'title carries the name: ' + s.mount.text);
    assert.strictEqual(s.calls[0][0], 'api_exerciseOptions');
    const opts = fakeDom.findAll(s.mount, (e) => e.tag === 'select' && e.attrs.id === 'exmap-cat')[0];
    assert.ok(opts.children.some((/** @type {any} */ o) => String(o.text).includes('Lat Pulldown')), 'catalogue option rendered');
  });

  await test('Zuordnen without a pick is blocked (no server call, message shown)', async () => {
    const s = sheet([{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }]);
    s.ui.open('LifeFitness Pulldown'); await tick();
    clickText(s.mount, 'Zuordnen'); await tick();
    assert.strictEqual(s.calls.filter((c) => c[0] === 'api_aliasExercise').length, 0, 'no call without a candidate');
    assert.ok(s.mount.text.includes('Bitte zuerst eine Übung aus dem Katalog wählen.'), 'guard message: ' + s.mount.text);
    assert.strictEqual(s.ui.isOpen(), true, 'still open for the retry');
  });

  await test('assign: one api_assignExercise call with the typed name, sheet closes, onDone reports the target', async () => {
    const s = sheet([{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }]);
    /** @type {string[]} */ const done = [];
    s.ui.open('LifeFitness Pulldown', { onDone: (msg, target) => done.push(msg + '|' + target) }); await tick();
    const sel = fakeDom.findAll(s.mount, (e) => e.tag === 'select' && e.attrs.id === 'exmap-cat')[0];
    sel.value = 'EX_lat_pulldown'; fakeDom.fire(sel, 'change', { target: sel });
    clickText(s.mount, 'Zuordnen'); await tick();
    const asg = s.calls.filter((c) => c[0] === 'api_aliasExercise');
    assert.strictEqual(asg.length, 1, 'exactly one alias call');
    assert.ok(/^OP_exm-[a-z0-9]+$/.test(String(asg[0][1])), 'opId shape: ' + asg[0][1]);
    assert.deepStrictEqual([asg[0][2], asg[0][3]], ['LifeFitness Pulldown', 'EX_lat_pulldown']);
    assert.strictEqual(s.ui.isOpen(), false, 'closed after success');
    assert.ok(done[0].includes('EX_lat_pulldown'), 'onDone carries the target id: ' + done[0]);
  });

  await test('create mode: name + muscle roles go to api_createExercise(al…, muscleRoles)', async () => {
    const s = sheet([], [{ id: 'Back', name: 'Rücken' }, { id: 'Biceps', name: 'Bizeps' }]);
    s.ui.open('LifeFitness Pulldown'); await tick();
    clickText(s.mount, 'Neu anlegen'); await tick();
    const nameInp = fakeDom.findAll(s.mount, (e) => e.tag === 'input' && e.attrs.id === 'exmap-name')[0];
    nameInp.value = 'Latzug Maschine'; fakeDom.fire(nameInp, 'input', { target: nameInp });
    const mus = fakeDom.findAll(s.mount, (e) => e.tag === 'select' && e.attrs.id === 'exmap-muscle')[0];
    mus.value = 'Back'; fakeDom.fire(mus, 'change', { target: mus });
    clickText(s.mount, 'Bizeps'); // the indirect chip is labelled with the muscle name
    clickText(s.mount, 'Anlegen & zuordnen'); await tick();
    const cr = s.calls.filter((c) => c[0] === 'api_createExercise');
    assert.strictEqual(cr.length, 1, 'one create call');
    assert.strictEqual(cr[0][2], 'Latzug Maschine', 'new name');
    assert.strictEqual(cr[0][3], 'Back', 'direct muscle');
    assert.strictEqual(cr[0][4], '', 'aliasFor stays empty for a logged name');
    assert.deepStrictEqual(cr[0][5], [{ muscle: 'Back', role: 'direct' }, { muscle: 'Biceps', role: 'indirect' }], 'muscle roles');
    assert.strictEqual(cr[0][6], 'LifeFitness Pulldown', 'the typed name becomes the ExerciseAlias row (aliasName)');
  });

  await test('"Später" closes without any mapping call; the next open starts clean', async () => {
    const s = sheet([{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }]);
    s.ui.open('LifeFitness Pulldown'); await tick();
    clickText(s.mount, 'Später'); await tick();
    assert.strictEqual(s.ui.isOpen(), false);
    assert.strictEqual(s.calls.filter((c) => c[0] === 'api_aliasExercise' || c[0] === 'api_createExercise').length, 0, 'nothing was written');
    s.ui.open('LifeFitness Pulldown');
    assert.ok(s.mount.text.includes('Übung zuordnen: LifeFitness Pulldown'), 'reopens for the same name');
  });

  await test('offline/failure keeps the sheet open with the reason so the user can retry or dismiss', async () => {
    const s = sheet([{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }], [], (fn) => (fn === 'api_exerciseOptions' ? Promise.resolve({ ok: true, data: { options: [{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }], muscles: [] } }) : Promise.reject(new Error('offline'))));
    s.ui.open('LifeFitness Pulldown'); await tick();
    const sel = fakeDom.findAll(s.mount, (e) => e.tag === 'select' && e.attrs.id === 'exmap-cat')[0];
    sel.value = 'EX_lat_pulldown'; fakeDom.fire(sel, 'change', { target: sel });
    clickText(s.mount, 'Zuordnen'); await tick();
    assert.strictEqual(s.ui.isOpen(), true, 'stays open');
    assert.ok(s.mount.text.includes('Keine Verbindung: Zuordnung nicht gespeichert.'), 'reason shown: ' + s.mount.text);
  });

  await test('server rejection message is shown verbatim and the sheet stays open', async () => {
    const s = sheet([{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }], [], (fn) => (fn === 'api_exerciseOptions' ? Promise.resolve({ ok: true, data: { options: [{ id: 'EX_lat_pulldown', name: 'Lat Pulldown' }], muscles: [] } }) : Promise.resolve({ ok: false, err: { code: 'VALIDATION', msg: 'Zuordnung: Ziel existiert nicht im Katalog.' } })));
    s.ui.open('LifeFitness Pulldown'); await tick();
    const sel = fakeDom.findAll(s.mount, (e) => e.tag === 'select' && e.attrs.id === 'exmap-cat')[0];
    sel.value = 'EX_lat_pulldown'; fakeDom.fire(sel, 'change', { target: sel });
    clickText(s.mount, 'Zuordnen'); await tick();
    assert.ok(s.mount.text.includes('Zuordnung: Ziel existiert nicht im Katalog.'), 'server msg: ' + s.mount.text);
    assert.strictEqual(s.ui.isOpen(), true);
  });

  if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
})();
