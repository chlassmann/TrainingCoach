import test from 'node:test';
import assert from 'node:assert/strict';
import { applyStatePut, parseStateMatrix, stateToMatrix, MAX_STATE_CHARS } from '../client_state.mjs';

const A = 'devAAAAAAAA1', B = 'devBBBBBBBB2', NOW = '2026-12-31T10:00:00.000Z';

test('put/get round-trips through the matrix and bumps rev', () => {
  const m = new Map();
  const r1 = applyStatePut(m, 'runner', { value: { sessionId: 'S1' }, deviceId: A, baseRev: 0 }, NOW);
  assert.ok(r1.ok && r1.entry && r1.entry.rev === 1);
  const m2 = parseStateMatrix(stateToMatrix(m));
  const r2 = applyStatePut(m2, 'runner', { value: { sessionId: 'S1', n: 2 }, deviceId: A, baseRev: 1 }, NOW);
  assert.ok(r2.ok && r2.entry && r2.entry.rev === 2 && r2.entry.value.n === 2);
});

test('another device with a stale rev gets 409 + current; force takes over; the old device then conflicts', () => {
  const m = new Map();
  applyStatePut(m, 'runner', { value: { s: 'A' }, deviceId: A, baseRev: 0 }, NOW);
  const c = applyStatePut(m, 'runner', { value: { s: 'B' }, deviceId: B, baseRev: 0 }, NOW);
  assert.equal(c.ok, false);
  assert.equal(c.ok === false && c.status, 409);
  assert.deepEqual(c.ok === false && c.current.value, { s: 'A' });
  const t = applyStatePut(m, 'runner', { value: { s: 'B' }, deviceId: B, baseRev: 0, force: true }, NOW);
  assert.ok(t.ok);
  const old = applyStatePut(m, 'runner', { value: { s: 'A2' }, deviceId: A, baseRev: 1 }, NOW);
  assert.equal(old.ok === false && old.status, 409, 'device A is told it was taken over');
});

test('null deletes; unknown key, bad device id and oversize are refused', () => {
  const m = new Map();
  applyStatePut(m, 'safety', { value: { date: '2026-12-31' }, deviceId: A }, NOW);
  assert.ok(applyStatePut(m, 'safety', { value: null, deviceId: A, baseRev: 1 }, NOW).ok);
  assert.equal(m.size, 0);
  assert.equal(applyStatePut(m, 'secrets', { value: 1, deviceId: A }, NOW).ok, false);
  assert.equal(applyStatePut(m, 'runner', { value: 1, deviceId: 'x' }, NOW).ok, false);
  const big = 'x'.repeat(MAX_STATE_CHARS + 1);
  const r = applyStatePut(m, 'runner', { value: big, deviceId: A }, NOW);
  assert.equal(r.ok === false && r.status, 413);
});

test('identical same-device write and deleting an absent key are no-ops (save Firestore writes)', () => {
  const m = new Map();
  const delEmpty = applyStatePut(m, 'runner', { value: null, deviceId: A, baseRev: 0 }, NOW);
  assert.ok(delEmpty.ok && delEmpty.unchanged === true);
  const first = applyStatePut(m, 'runner', { value: { sessionId: 'S1', sets: 2 }, deviceId: A, baseRev: 0 }, NOW);
  assert.ok(first.ok && !first.unchanged && first.entry.rev === 1);
  const dup = applyStatePut(m, 'runner', { value: { sessionId: 'S1', sets: 2 }, deviceId: A, baseRev: 1 }, '2026-12-31T10:01:00.000Z');
  assert.ok(dup.ok && dup.unchanged === true && dup.entry.rev === 1);
  // Different device with force must still write & take ownership even if payload matches
  const takeover = applyStatePut(m, 'runner', { value: { sessionId: 'S1', sets: 2 }, deviceId: B, baseRev: 0, force: true }, '2026-12-31T10:02:00.000Z');
  assert.ok(takeover.ok && !takeover.unchanged && takeover.entry.rev === 2 && takeover.entry.deviceId === B);
});
