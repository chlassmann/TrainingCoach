// Worker thread of http_bridge.mjs: owns its own event loop, so it can run fetch while the main thread waits synchronously
// (Atomics.wait). Each message {id, requests} is answered on the shared port with {id, results}, then the shared flag is
// set and notified. Never logs URLs, headers or bodies: they can carry API keys.
import { workerData } from 'node:worker_threads';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** @type {{port: import("node:worker_threads").MessagePort}} */
const { port } = workerData;
const flag = new Int32Array(workerData.sab);

/** @param {{url:string, method:string, headers:Record<string,string>, body?:string, timeoutMs:number, followRedirects:boolean}} r */
async function runOne(r) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), r.timeoutMs);
  try {
    const res = await fetch(r.url, {
      method: r.method,
      headers: r.headers,
      body: r.body === undefined ? undefined : r.body,
      redirect: r.followRedirects ? 'follow' : 'manual',
      signal: ctrl.signal,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    /** @type {Record<string,string>} */
    const headers = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    return { status: res.status, headers, body: buf.subarray(0, MAX_BODY_BYTES).toString('utf8'), truncated: buf.length > MAX_BODY_BYTES };
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (ctrl.signal.aborted) return { error: 'timeout' };
    return { error: 'network', code: String((err && err.cause && err.cause.code) || (err && err.name) || 'ERROR') };
  } finally {
    clearTimeout(timer);
  }
}

// A crash must wake the blocked main thread at once (flag -1 = DEAD in http_bridge.mjs), not after the guard deadline.
const markDead = () => { Atomics.store(flag, 0, -1); Atomics.notify(flag, 0); };
process.on('uncaughtException', (e) => { markDead(); throw e; });
process.on('unhandledRejection', (e) => { markDead(); throw e; });

port.on('message', async (/** @type {{id:number, requests:Array<any>}} */ msg) => {
  let results;
  try {
    results = await Promise.all((msg.requests || []).map(runOne));
  } catch {
    results = (msg.requests || []).map(() => ({ error: 'network', code: 'BRIDGE' }));
  }
  port.postMessage({ id: msg.id, results });
  Atomics.store(flag, 0, msg.id);
  Atomics.notify(flag, 0);
});
