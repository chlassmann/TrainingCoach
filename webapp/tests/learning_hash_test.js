// @ts-check
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('../server/learning_hash_core.js');

const spec = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'webapp', 'specs', 'clhash-v1.json'), 'utf8'));
for (const vector of spec.test_vectors) {
  const options = { fieldTypes: vector.field_types || {}, optionalFields: vector.optional_fields || [] };
  for (const input of vector.inputs) {
    const canonical = H.canonicalize(input, options);
    assert.strictEqual(canonical, vector.canonical, vector.id + ': ' + input);
    assert.strictEqual(H.sha256Hex(canonical), vector.sha256, vector.id + ' digest');
  }
}
for (const vector of spec.invalid_test_vectors) {
  if (vector.id === 'excess-size') {
    assert.throws(() => H.canonicalize(Array(17).fill('x'.repeat(4096))), /size limit/);
    continue;
  }
  if (vector.id === 'non-finite') {
    assert.throws(() => H.canonicalize({ n: NaN }), /non-finite/);
    continue;
  }
  assert.throws(() => H.canonicalize(vector.input), Error, vector.id);
}
assert.throws(() => H.canonicalize({ n: 0.5 }), /binary float/);
assert.throws(() => H.canonicalize('{"required":null}'), /required null/);
assert.strictEqual(H.canonicalize('{"optional":null}', { optionalFields: ['optional'] }), '{}');
assert.strictEqual(H.canonicalize('{"a":[null]}'), '{"a":[null]}');
assert.throws(() => H.canonicalize('{"\\u00e4":1,"a\\u0308":2}'), /duplicate key/);
assert.throws(() => H.canonicalize({ s: '\ud800' }), /invalid unicode/);
assert.throws(() => H.canonicalize(Array(1025).fill(0)), /array limit/);
assert.throws(() => H.canonicalize(Object.fromEntries(Array.from({ length: 129 }, (_, index) => ['k' + index, 0]))), /object member limit/);
assert.throws(() => H.canonicalize('{"d":"2026-02-30"}', { dateFields: ['d'] }), /invalid date/);
assert.strictEqual(H.canonicalize('{"d":"0000-01-01"}', { dateFields: ['d'] }), '{"d":"0000-01-01"}');
{
  const host = /** @type {any} */ (globalThis), previous = host.Utilities;
  host.Utilities = { DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' }, computeDigest: (/** @type {string} */ algorithm, /** @type {string} */ text, /** @type {string} */ charset) => {
    assert.strictEqual(algorithm, 'SHA_256');
    assert.strictEqual(charset, 'UTF_8', 'Apps Script requires the Charset enum, not a charset name string');
    const digest = require('crypto').createHash('sha256').update(text, 'utf8').digest();
    return Array.from(digest).map((/** @type {number} */ value) => value > 127 ? value - 256 : value);
  } };
  try {
    assert.strictEqual(H.sha256Hex('{"n":1}'), '2bfd14f43d17fc7cea24e0917a8879b4b2f880b8baeec1b9d90fbaad655e71bd', 'Apps Script signed-byte digest matches Node');
    assert.strictEqual(H.sha256Hex('{"s":"Café"}'), 'd4f21edc957c8d5f5c6ba620f820dabb8b4afc2398a7603cf49e875cf2a36269');
  } finally { if (previous === undefined) delete host.Utilities; else host.Utilities = previous; }
}
assert.strictEqual(H.canonicalize('{"n":1e-3}'), '{"n":0.001}');
assert.strictEqual(H.canonicalize('{"n":-0.00}'), '{"n":0}');
assert.strictEqual(H.canonicalize('{"t":"2026-12-19T05:00:00+01:00"}', { timestampFields: ['t'] }), '{"t":"2026-12-19T04:00:00Z"}');
assert.throws(() => H.canonicalize('{"t":"2026-12-19T04:00:00.0000Z"}', { timestampFields: ['t'] }), /precision/);
assert.throws(() => H.canonicalize('{"n":0.1234567890123}'), /scale/);

const envelope = {
  spec_version: 'clhash.v1', rule_id: 'CL-03', rule_version: 1, scope_key: 'global',
  evidence_revision: 'e1', baseline_revision: 'b1', signal: { minutes: '2.50' }
};
const first = H.candidateId(envelope);
assert.strictEqual(first, H.candidateId(envelope));
assert.notStrictEqual(first, H.candidateId(Object.assign({}, envelope, { evidence_revision: 'e2' })));
assert.throws(() => H.candidateId(Object.assign({}, envelope, { spec_version: 'other' })), /spec version/);

/* P1-6: opt-in truncateStrings — default hashes and all spec vectors above stay byte-identical */
{
  const long = 'x'.repeat(5000);
  assert.throws(() => H.hashCanonical({ s: long }), /string limit/, 'default unchanged without the option');
  const opt = { truncateStrings: 2048 };
  assert.strictEqual(H.hashCanonical({ s: long }, opt), H.hashCanonical({ s: long }, opt), 'truncation is deterministic');
  assert.notStrictEqual(H.hashCanonical({ s: long }, opt), H.hashCanonical({ s: long.slice(0, 2048) }, opt), 'truncated values are marked, not silently equal to the plain prefix');
  assert.strictEqual(H.hashCanonical({ s: 'kurz' }, opt), H.hashCanonical({ s: 'kurz' }), 'short strings hash identical with and without the option');
  const umlauts = 'ä'.repeat(3000); /* 6000 UTF-8 bytes: truncation must cut on a codepoint boundary, deterministically */
  assert.strictEqual(H.hashCanonical({ s: umlauts }, opt), H.hashCanonical({ s: umlauts }, opt));
  assert.ok(H.canonicalize(JSON.stringify({ s: umlauts }), opt).includes('…'), 'the truncation marker is in the canonical output');
  assert.strictEqual(H.hashCanonical({ k1: long, k2: 'y'.repeat(3000) }, opt), H.hashCanonical({ k2: 'y'.repeat(3000), k1: long }, opt), 'truncation composes with key sorting');
  assert.ok(H.utf8Bytes(H.canonicalize({ s: long }, opt)).length <= 65536);
  /* candidateId passes the option through */
  const bigEnvelope = Object.assign({}, envelope, { signal: { note: 'x'.repeat(5000) } });
  assert.throws(() => H.candidateId(bigEnvelope), /string limit/, 'candidateId default unchanged');
  assert.strictEqual(H.candidateId(bigEnvelope, { truncateStrings: 2048 }), H.candidateId(bigEnvelope, { truncateStrings: 2048 }), 'candidateId with truncation is deterministic');
}
console.log('learning_hash_test: ok (' + spec.test_vectors.length + ' vectors)');
