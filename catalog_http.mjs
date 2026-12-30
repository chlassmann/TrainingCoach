import dns from 'node:dns/promises';
import net from 'node:net';

const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

/**
 * Return true if an IPv4 or IPv6 address belongs to a private, loopback, link-local,
 * carrier-grade NAT, multicast, or unspecified range.
 * @param {string} ip
 */
export function isPrivateOrReservedIp(ip) {
  const clean = String(ip || '').trim().toLowerCase();
  if (!clean) return true;

  // Handle IPv4-mapped IPv6 addresses (::ffff:127.0.0.1)
  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(clean);
  if (v4Mapped) return isPrivateOrReservedIp(v4Mapped[1]);

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (clean.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

/**
 * Validate an outbound URL so server-side model catalog fetches only target public HTTPS hosts.
 * Blocks non-HTTPS protocols, embedded credentials, localhost, local TLDs, raw IP literals, and private networks.
 * @param {string} rawUrl
 */
export function isSafeExternalHttpsUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) return false;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return false;
  }
  // Reject IPv6 bracket literals and raw IPv4 / integer IP literals
  if (host.startsWith('[') || net.isIP(host) !== 0 || /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return false;
  }
  if (!host.includes('.')) return false;
  return true;
}

/**
 * Perform a DNS-verified HTTPS GET with a hard timeout and redirect disabled.
 * Never logs headers or secrets.
 * @param {string} rawUrl
 * @param {Record<string, string>} [headers]
 * @param {number} [timeoutMs]
 */
export async function safeHttpsGet(rawUrl, headers = {}, timeoutMs = 10_000) {
  if (!isSafeExternalHttpsUrl(rawUrl)) {
    return { status: 400, body: JSON.stringify({ error: { message: 'Ziel-URL nicht zulässig.' } }) };
  }
  const u = new URL(rawUrl);
  try {
    const resolved = await dns.lookup(u.hostname, { all: true });
    if (!resolved.length || resolved.some((r) => isPrivateOrReservedIp(r.address))) {
      return { status: 403, body: JSON.stringify({ error: { message: 'Privates Netzwerkziel blockiert.' } }) };
    }
  } catch {
    return { status: 502, body: JSON.stringify({ error: { message: 'Hostname konnte nicht aufgelöst werden.' } }) };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(u.toString(), {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: ctrl.signal,
    });
    const body = await res.text();
    return { status: res.status, body };
  } catch {
    return { status: 504, body: JSON.stringify({ error: { message: 'Zeitüberschreitung oder Netzwerkfehler.' } }) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pre-fetch all safe catalog/model URLs needed for a synchronous GAS VM call and return a URL -> response map.
 * @param {any} runtime
 * @param {{ provider?: string, includeOpenRouter?: boolean }} [opts]
 */
export async function prefetchCatalogResponses(runtime, opts = {}) {
  const targets = [];
  const seen = new Set();
  const addTarget = (url, headers = {}) => {
    if (!url || seen.has(url) || !isSafeExternalHttpsUrl(url)) return;
    seen.add(url);
    targets.push({ url, headers });
  };

  if (opts.includeOpenRouter !== false) {
    addTarget(OPENROUTER_MODELS_URL, {});
  }

  const targetProv = String(opts.provider || '').trim().toLowerCase();
  const providersToCheck = targetProv && targetProv !== 'openrouter' ? [targetProv] : ['litellm', 'gemini'];

  for (const prov of providersToCheck) {
    if (!/^[a-z][a-z0-9_]{0,15}$/.test(prov)) continue;
    const up = prov.toUpperCase();
    const key = String(runtime.getScriptProperty(`${up}_KEY`) || '').trim();
    if (!key) continue;
    const baseRaw =
      String(runtime.getScriptProperty(`${up}_BASE_URL`) || '').trim() ||
      (prov === 'gemini' ? DEFAULT_GEMINI_BASE : '');
    const base = baseRaw.replace(/\/+$/, '');
    if (!base) continue;

    if (prov === 'gemini') {
      const headers = { 'x-goog-api-key': key };
      addTarget(`${base}/models`, headers);
      addTarget(`${base}/models?pageSize=1000`, headers);
    } else if (prov === 'litellm') {
      const headers = { Authorization: `Bearer ${key}` };
      addTarget(`${base}/models`, headers);
      addTarget(`${base}/model/info`, headers);
    } else {
      const headers = { Authorization: `Bearer ${key}` };
      addTarget(`${base}/models`, headers);
    }
  }

  const map = new Map();
  await Promise.all(
    targets.map(async (t) => {
      const res = await safeHttpsGet(t.url, t.headers);
      map.set(t.url, res);
    })
  );
  return map;
}
