'use strict';

const assert = require('assert');
const TcAssessBuffer = require('../client/assess_buffer.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

test('WP4 fake clock: edits inside 30 s form one diff and flush only after the quiet window', () => {
  let now = 1000000;
  const buffer = TcAssessBuffer.create({ now: () => now });
  assert.strictEqual(buffer.add('SES1', 'Übung getauscht: A').accepted, true);
  now += 1000;
  const added = buffer.add('SES1', 'Übung hinzugefügt: B');
  assert.strictEqual(added.dueAt, now + 30000);
  assert.strictEqual(buffer.flush('SES1', now + 29999), null);
  const flushed = buffer.flush('SES1', now + 30000);
  assert.strictEqual(flushed.callNumber, 1);
  assert.strictEqual(flushed.diff, 'Übung getauscht: A; Übung hinzugefügt: B');
  assert.deepStrictEqual(buffer.snapshot(), { sessionId: 'SES1', calls: 1, pending: 0, lastAt: 0 });
});

test('WP4 scripted swap storm: 40 edits produce one compact call, never 40', () => {
  let now = 0;
  const buffer = TcAssessBuffer.create({ now: () => now });
  for (let i = 0; i < 40; i++) {
    now = i * 1000;
    assert.strictEqual(buffer.add('SES1', 'Übung getauscht: Alternative ' + i).accepted, true);
  }
  assert.strictEqual(buffer.flush('SES1', now + 29999), null);
  const flushed = buffer.flush('SES1', now + 30000);
  assert.strictEqual(flushed.callNumber, 1);
  assert.ok(flushed.diff.includes('40 Änderungen'));
  assert.ok(flushed.diff.includes('Alternative 39'));
  assert.ok(flushed.diff.length <= 300);
  assert.strictEqual(buffer.snapshot().calls, 1);
});

test('WP4 hard budget: at most ten flush attempts per session and a new session gets a fresh budget', () => {
  let now = 0;
  const buffer = TcAssessBuffer.create({ now: () => now });
  let flushed = 0;
  for (let i = 0; i < 14; i++) {
    const added = buffer.add('SES1', 'Übung getauscht: Runde ' + i);
    if (i < 10) assert.strictEqual(added.accepted, true);
    else assert.strictEqual(added.reason, 'budget');
    now += 30000;
    if (buffer.flush('SES1', now)) flushed++;
  }
  assert.strictEqual(flushed, 10);
  assert.strictEqual(buffer.snapshot().calls, 10);
  assert.strictEqual(buffer.add('SES2', 'Übung getauscht: neue Einheit').accepted, true);
  now += 30000;
  const next = buffer.flush('SES2', now);
  assert.strictEqual(next.callNumber, 1);
  assert.strictEqual(buffer.snapshot().calls, 1);
});

test('WP4 bundle stays within the server limit and keeps the latest change', () => {
  const diff = TcAssessBuffer.bundle(['x'.repeat(280), 'latest'.repeat(40), 'Übung entfernt: letzte Änderung']);
  assert.ok(diff.length <= 300);
  assert.ok(diff.includes('Übung entfernt: letzte Änderung'));
  assert.strictEqual(TcAssessBuffer.bundle([]), '');
});

if (failed) process.exitCode = 1;
else console.log('assess_buffer_test: all ok');
