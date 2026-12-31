// Synchronous HTTP for the Apps Script emulator (gas_runtime.mjs). UrlFetchApp.fetch/fetchAll are synchronous in Apps Script,
// so the .gs code cannot await. The bridge hands the requests to one long-lived worker thread (http_bridge_worker.mjs), which
// runs fetch on its own event loop; the main thread blocks in Atomics.wait and then pulls the answer synchronously with
// receiveMessageOnPort. No process spawn per call (a child process cost ~1.2 s on Windows).
//
// Trade-off: while a request runs, the Node event loop of the server is blocked (all users, all routes). The per-user queue
// in server.mjs serialises a user's calls anyway; moving the whole runtime into a worker would lift that limit.
//
// Apps Script semantics kept: default GET; object payload -> form-encoded; contentType; muteHttpExceptions (default false
// throws on >= 400); followRedirects (default true); fetchAll runs in parallel, keeps the order and throws on the first
// failure. Extra option `timeout` (ms) as used by Api_research.gs. Error messages name only the host: a URL can carry a key
// (?key=...) and a response body can echo request fragments (Known pitfall "error messages quoting a provider response").
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';

const WORKER_URL = new URL('./http_bridge_worker.mjs', import.meta.url);
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 300_000;

/** @param {string} url */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '(ungültige URL)';
  }
}

/**
 * Apps Script fetch params -> plain request for the child.
 * @param {string} url
 * @param {any} params
 */
export function toRequest(url, params) {
  const u = String(url || '');
  if (!/^https?:\/\//i.test(u)) throw new Error('UrlFetchApp: nur http(s)-URLs sind erlaubt (' + hostOf(u) + ').');
  const p = params || {};
  const method = String(p.method || 'get').toUpperCase();
  /** @type {Record<string,string>} */
  const headers = {};
  for (const [k, v] of Object.entries(p.headers || {})) if (v !== undefined && v !== null) headers[k] = String(v);
  /** @type {string|undefined} */
  let body;
  if (p.payload !== undefined && p.payload !== null && method !== 'GET' && method !== 'HEAD') {
    if (typeof p.payload === 'string') {
      body = p.payload;
    } else if (typeof p.payload === 'object' && !Array.isArray(p.payload)) {
      const form = new URLSearchParams();
      for (const [k, v] of Object.entries(p.payload)) form.append(k, String(v));
      body = form.toString();
    } else {
      body = String(p.payload);
    }
    const hasCt = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
    if (!hasCt) headers['content-type'] = String(p.contentType || 'application/x-www-form-urlencoded');
  } else if (p.contentType && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers['content-type'] = String(p.contentType);
  }
  const t = Number(p.timeout);
  const timeoutMs = Number.isFinite(t) && t > 0 ? Math.min(t, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  return {
    url: u,
    method,
    headers,
    body,
    timeoutMs,
    followRedirects: p.followRedirects !== false,
    mute: p.muteHttpExceptions === true,
  };
}

/** @param {{status:number, headers?:Record<string,string>, body?:string}} r */
export function makeResponse(r) {
  const headers = r.headers || {};
  const text = String(r.body ?? '');
  return {
    getResponseCode: () => Number(r.status) || 0,
    getContentText: () => text,
    getContent: () => Array.from(Buffer.from(text, 'utf8')),
    getAllHeaders: () => ({ ...headers }),
    getHeaders: () => ({ ...headers }),
  };
}

/** @type {{worker: Worker, port: import('node:worker_threads').MessagePort, flag: Int32Array} | null} */
let bridge = null;
let seq = 0;
/** Flag value the worker sets when it dies (http_bridge_worker.mjs); the blocked main thread cannot see the 'exit' event. */
export const DEAD = -1;

function getBridge() {
  if (bridge) return bridge;
  const sab = new SharedArrayBuffer(4);
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(WORKER_URL, { workerData: { sab, port: port2 }, transferList: [port2] });
  worker.unref(); // an idle bridge must not keep the process alive
  port1.unref();
  const b = { worker, port: port1, flag: new Int32Array(sab) };
  worker.on('exit', () => { if (bridge === b) bridge = null; });
  worker.on('error', () => { if (bridge === b) bridge = null; }); // without a listener a worker error would crash the server
  bridge = b;
  return b;
}

function dropBridge() {
  const b = bridge;
  bridge = null;
  if (b) b.worker.terminate().catch(() => {});
}

/**
 * Runs the requests in the bridge worker and blocks until all answered (or the guard timeout hits).
 * @param {Array<ReturnType<typeof toRequest>>} reqs
 * @returns {Array<any>}
 */
export function runSync(reqs) {
  if (!reqs.length) return [];
  const b = getBridge();
  const id = (seq = (seq % 2_000_000_000) + 1);
  const deadline = Date.now() + Math.max(...reqs.map((r) => r.timeoutMs)) + 10_000; // the worker aborts each request itself; this guards a hung worker
  Atomics.store(b.flag, 0, 0);
  b.port.postMessage({ id, requests: reqs.map(({ mute, ...r }) => r) });
  for (;;) {
    // Answers of an earlier, abandoned call may still arrive: skip them by id.
    const msg = receiveMessageOnPort(b.port);
    if (msg && msg.message && msg.message.id === id) {
      const results = msg.message.results;
      if (!Array.isArray(results) || results.length !== reqs.length) throw new Error('HTTP-Brücke: unerwartete Antwort.');
      return results;
    }
    if (msg) continue;
    if (Atomics.load(b.flag, 0) === DEAD) {
      dropBridge();
      throw new Error('HTTP-Brücke: Worker abgestürzt.');
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      dropBridge();
      throw new Error('Timeout: HTTP-Brücke hat nicht rechtzeitig geantwortet.');
    }
    Atomics.wait(b.flag, 0, 0, Math.min(left, 1000)); // wakes on notify; the 1 s slice re-checks the port (e.g. first call while the worker still loads)
    if (Atomics.load(b.flag, 0) !== DEAD) Atomics.store(b.flag, 0, 0);
  }
}

/**
 * Apps Script result handling for one request: throws on network failure, timeout and (unless muted) status >= 400.
 * @param {ReturnType<typeof toRequest>} req
 * @param {any} res
 */
export function settle(req, res) {
  const host = hostOf(req.url);
  if (res.error === 'timeout') throw new Error('Timeout: Anfrage an ' + host + ' nach ' + req.timeoutMs + ' ms abgebrochen.');
  if (res.error) throw new Error('Address unavailable: ' + host + ' (' + String(res.code || 'network') + ')');
  if (!req.mute && res.status >= 400) throw new Error('Request failed for ' + host + ' returned code ' + res.status);
  return makeResponse(res);
}

/**
 * UrlFetchApp for the emulator. `lookupPrefetched(url)` returns a prefetched {status, body, headers} or undefined;
 * prefetched URLs never touch the network (catalog calls in server.mjs prepare them in advance).
 * @param {(url:string) => any} lookupPrefetched
 * @param {(reqs:Array<ReturnType<typeof toRequest>>) => Array<any>} [run] injectable for tests
 */
export function createUrlFetchApp(lookupPrefetched, run = runSync) {
  /** @param {any} item */
  const split = (item) => (typeof item === 'string' ? { url: item, params: {} } : { url: item && item.url, params: item || {} });
  return {
    /** @param {string} url @param {any} [params] */
    fetch(url, params) {
      const hit = lookupPrefetched(String(url || ''));
      if (hit) return makeResponse({ status: Number(hit.status) || 200, headers: hit.headers || {}, body: hit.body });
      const req = toRequest(url, params);
      return settle(req, run([req])[0]);
    },
    /** @param {Array<any>} items */
    fetchAll(items) {
      const list = (items || []).map(split);
      /** @type {Array<any>} */
      const responses = new Array(list.length);
      /** @type {Array<{i:number, req:ReturnType<typeof toRequest>}>} */
      const pending = [];
      list.forEach((it, i) => {
        const hit = lookupPrefetched(String(it.url || ''));
        if (hit) responses[i] = makeResponse({ status: Number(hit.status) || 200, headers: hit.headers || {}, body: hit.body });
        else pending.push({ i, req: toRequest(it.url, it.params) });
      });
      const results = run(pending.map((p) => p.req));
      pending.forEach((p, k) => { responses[p.i] = settle(p.req, results[k]); });
      return responses;
    },
  };
}
