// Server-side Firebase ID token verification (no extra dependency: node:crypto + Google's public JWK set).
// Needed because the per-user runtime cache answers RPCs without any Firestore call: Firestore's own token check is not enough.
// Checks per https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
import crypto from 'node:crypto';
import { decodeFirebaseIdToken } from './firestore_store.mjs';

export const SECURETOKEN_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const CLOCK_SKEW_S = 300;
const MIN_REFRESH_MS = 60_000;

/** @type {{ keys: Record<string, any>, expiresMs: number, fetchedMs: number }} */
const keyCache = { keys: {}, expiresMs: 0, fetchedMs: 0 };

/**
 * Google's current token-signing keys, cached for the response's max-age. `forceRefresh` (unknown kid = key rotation) refetches
 * at most once a minute so a flood of bad tokens cannot turn into a flood of key downloads.
 * @param {boolean} forceRefresh
 * @returns {Promise<Record<string, any>>} kid -> JWK
 */
export async function getGoogleSigningKeys(forceRefresh) {
  const now = Date.now();
  const fresh = now < keyCache.expiresMs;
  const mayRefetch = now - keyCache.fetchedMs >= MIN_REFRESH_MS;
  if (fresh && !(forceRefresh && mayRefetch)) return keyCache.keys;
  if (fresh || mayRefetch || !Object.keys(keyCache.keys).length) {
    if (!inflight) {
      inflight = fetchKeys().finally(() => {
        inflight = null;
      });
    }
    try {
      await inflight;
    } catch (err) {
      // Google's key endpoint is down or slow: keep serving the last key set (Google keeps a retired key valid for days)
      // instead of locking every user out; without any key set the caller answers 503.
      keyCache.fetchedMs = Date.now(); // no retry storm: next attempt after MIN_REFRESH_MS
      if (!Object.keys(keyCache.keys).length) throw err;
      console.warn('[Auth] Token-Schlüssel nicht aktualisierbar, nutze den letzten Stand:', err instanceof Error ? err.message : String(err));
    }
  }
  return keyCache.keys;
}

/** @type {Promise<void> | null} one shared download while many requests wait for keys */
let inflight = null;

async function fetchKeys() {
  const res = await fetch(SECURETOKEN_JWKS_URL, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Token-Schlüssel nicht abrufbar (${res.status})`);
  const body = await res.json();
  /** @type {Record<string, any>} */
  const keys = {};
  for (const k of Array.isArray(body?.keys) ? body.keys : []) {
    if (k && typeof k.kid === 'string' && k.kty === 'RSA') keys[k.kid] = k;
  }
  if (!Object.keys(keys).length) throw new Error('Token-Schlüssel: leere Antwort');
  const maxAge = /max-age=(\d+)/i.exec(String(res.headers.get('cache-control') || ''));
  const now = Date.now();
  keyCache.keys = keys;
  keyCache.fetchedMs = now;
  keyCache.expiresMs = now + (maxAge ? Number(maxAge[1]) * 1000 : 3_600_000);
}

/** @param {string} part */
function parseJsonPart(part) {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Verify a Firebase Auth ID token: RS256 signature against Google's keys, issuer, audience, expiry, issue/auth time, subject.
 * @param {string} idToken
 * @param {{ projectId: string, now?: number, getKeys?: (forceRefresh: boolean) => Promise<Record<string, any>> }} opts
 *   now in seconds (tests); getKeys defaults to Google's JWK set.
 * @returns {Promise<{ uid: string, email: string, emailVerified: boolean, name: string } | null>} null = invalid token
 *   (throws only when the key set cannot be fetched)
 */
export async function verifyFirebaseIdToken(idToken, opts) {
  const projectId = String(opts?.projectId || '');
  if (!projectId) throw new Error('verifyFirebaseIdToken: projectId fehlt');
  const getKeys = opts.getKeys || getGoogleSigningKeys;
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Math.floor(Date.now() / 1000);

  const parts = String(idToken || '').split('.');
  if (parts.length !== 3 || !parts[2]) return null;
  const header = parseJsonPart(parts[0]);
  const payload = parseJsonPart(parts[1]);
  if (!header || !payload || header.alg !== 'RS256' || typeof header.kid !== 'string') return null;

  if (payload.aud !== projectId) return null;
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) return null;
  if (payload.user_id !== undefined && payload.user_id !== payload.sub) return null;
  if (!Number.isFinite(payload.exp) || payload.exp <= now) return null;
  if (!Number.isFinite(payload.iat) || payload.iat > now + CLOCK_SKEW_S) return null;
  if (!Number.isFinite(payload.auth_time) || payload.auth_time > now + CLOCK_SKEW_S) return null;

  let jwk = (await getKeys(false))[header.kid];
  if (!jwk) jwk = (await getKeys(true))[header.kid]; // Google rotated its keys
  if (!jwk) return null;

  let ok = false;
  try {
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  } catch {
    ok = false;
  }
  if (!ok) return null;
  return decodeFirebaseIdToken(idToken);
}
