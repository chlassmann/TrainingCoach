// Regression: the server trusted the ID token's claims without checking its signature. Within the 120 s runtime cache an RPC is
// answered from memory without any Firestore call, so a self-made token carrying someone's uid read that user's cached data.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyFirebaseIdToken } from '../firebase_auth.mjs';

const PROJECT = 'demo-project';
const NOW = 1_800_000_000; // seconds
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'kid-1';
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };

/** @param {any} obj */
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

/**
 * @param {Record<string, any>} [claims]
 * @param {{ header?: Record<string, any>, key?: crypto.KeyObject, sig?: string }} [opt]
 */
function makeToken(claims = {}, opt = {}) {
  const header = { alg: 'RS256', kid: KID, typ: 'JWT', ...(opt.header || {}) };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT,
    auth_time: NOW - 100,
    user_id: 'user_A1',
    sub: 'user_A1',
    iat: NOW - 50,
    exp: NOW + 3000,
    email: 'a@example.com',
    email_verified: true,
    ...claims,
  };
  const data = `${b64url(header)}.${b64url(payload)}`;
  const sig = opt.sig ?? crypto.sign('RSA-SHA256', Buffer.from(data), opt.key || privateKey).toString('base64url');
  return `${data}.${sig}`;
}

/** @param {Record<string, any>} [extra] */
function opts(extra = {}) {
  /** @type {boolean[]} */
  const calls = [];
  return {
    calls,
    o: {
      projectId: PROJECT,
      now: NOW,
      getKeys: async (/** @type {boolean} */ force) => {
        calls.push(force);
        return { [KID]: jwk };
      },
      ...extra,
    },
  };
}

test('a correctly signed token is accepted and yields the user', async () => {
  const user = await verifyFirebaseIdToken(makeToken(), opts().o);
  assert.ok(user);
  assert.equal(user.uid, 'user_A1');
  assert.equal(user.emailVerified, true);
});

test('a token signed with a foreign key is rejected (forged token)', async () => {
  assert.equal(await verifyFirebaseIdToken(makeToken({}, { key: other.privateKey }), opts().o), null);
});

test('a token with a garbage signature is rejected', async () => {
  assert.equal(await verifyFirebaseIdToken(makeToken({}, { sig: 'AAAA' }), opts().o), null);
});

test('alg "none" and HS256 are rejected', async () => {
  assert.equal(await verifyFirebaseIdToken(makeToken({}, { header: { alg: 'none' }, sig: '' }), opts().o), null);
  assert.equal(await verifyFirebaseIdToken(makeToken({}, { header: { alg: 'HS256' } }), opts().o), null);
});

test('wrong audience or issuer is rejected', async () => {
  assert.equal(await verifyFirebaseIdToken(makeToken({ aud: 'other-project' }), opts().o), null);
  assert.equal(await verifyFirebaseIdToken(makeToken({ iss: 'https://securetoken.google.com/other' }), opts().o), null);
});

test('expired, future-issued and subject-less tokens are rejected', async () => {
  assert.equal(await verifyFirebaseIdToken(makeToken({ exp: NOW - 1 }), opts().o), null);
  assert.equal(await verifyFirebaseIdToken(makeToken({ iat: NOW + 600 }), opts().o), null);
  assert.equal(await verifyFirebaseIdToken(makeToken({ auth_time: NOW + 600 }), opts().o), null);
  assert.equal(await verifyFirebaseIdToken(makeToken({ sub: '' }), opts().o), null);
});

test('user_id differing from sub is rejected', async () => {
  assert.equal(await verifyFirebaseIdToken(makeToken({ user_id: 'user_B2' }), opts().o), null);
});

test('an unknown kid refreshes the key set once, then rejects', async () => {
  const { calls, o } = opts();
  assert.equal(await verifyFirebaseIdToken(makeToken({}, { header: { kid: 'rotated' } }), o), null);
  assert.deepEqual(calls, [false, true]);
});
