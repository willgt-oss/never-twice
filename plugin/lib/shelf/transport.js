// Reading one address: the only network code in the plugin (used by the shelf refresh and by the package fetch, nothing else).
// An address is an http(s) URL, a file:// URL or a local path. The global `fetch` is used when it exists (newer Node versions);
// otherwise Node's own https/http modules do the same job: up to 3 redirects, a timeout and a size cap. AbortController is used
// only when it exists. No dependency. A failure is a TransportError whose code says what went wrong:
//   offline      the host could not be reached, the connection broke or it timed out
//   http         the server answered with an error status (or too many redirects)
//   too-large    the answer is bigger than the cap
//   unsupported  the address is not http(s), file:// or a local path
//   missing      a local path cannot be read

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';

export const FETCH_TIMEOUT_MS = 10000;
export const MAX_READ_BYTES = 5 * 1024 * 1024;
export const MAX_REDIRECTS = 3;

export class TransportError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'TransportError';
    this.code = code;
    if (status !== undefined) this.status = status; // the HTTP status, for code 'http'
  }
}

/** The scheme of an address ('http', 'https', 'file', ...) or null for a plain path. */
export function schemeOf(source) {
  const i = source.indexOf('://');
  if (i <= 0 || i > 12) return null;
  return source.slice(0, i).toLowerCase();
}

const reasonOf = (e) => (e && e.cause && e.cause.code ? `${e.cause.code}` : e && e.code ? `${e.code}` : e && e.message ? e.message : 'unreachable');

function viaNode(url, { timeoutMs, maxBytes, redirects }) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      reject(new TransportError('unsupported', 'not a valid address'));
      return;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      reject(new TransportError('unsupported', `unsupported address "${u.protocol}//"; use http(s) or a local path`));
      return;
    }
    let done = false;
    let req = null;
    let timer = null;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(v);
    };
    timer = setTimeout(() => {
      if (req) req.destroy();
      finish(reject, new TransportError('offline', 'timed out'));
    }, timeoutMs);
    const mod = u.protocol === 'https:' ? https : http;
    req = mod.get(u, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) {
          finish(reject, new TransportError('http', 'too many redirects'));
          return;
        }
        clearTimeout(timer);
        done = true;
        let next;
        try {
          next = new URL(res.headers.location, u).toString();
        } catch {
          reject(new TransportError('http', 'bad redirect'));
          return;
        }
        resolve(viaNode(next, { timeoutMs, maxBytes, redirects: redirects - 1 }));
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        finish(reject, new TransportError('http', `server answered ${status}`, status));
        return;
      }
      const len = Number(res.headers['content-length'] || 0);
      if (len > maxBytes) {
        res.resume();
        req.destroy();
        finish(reject, new TransportError('too-large', 'the answer is too large'));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) {
          req.destroy();
          finish(reject, new TransportError('too-large', 'the answer is too large'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => finish(resolve, Buffer.concat(chunks)));
      res.on('error', (e) => finish(reject, new TransportError('offline', reasonOf(e))));
      res.on('close', () => {
        if (!res.complete) finish(reject, new TransportError('offline', 'the connection was cut'));
      });
    });
    req.on('error', (e) => finish(reject, new TransportError('offline', reasonOf(e))));
  });
}

async function viaFetch(fetchFn, url, { timeoutMs, maxBytes }) {
  const Ctl = typeof globalThis.AbortController === 'function' ? globalThis.AbortController : null;
  const ctl = Ctl ? new Ctl() : null;
  let timer = null;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => {
      if (ctl) ctl.abort();
      rej(new TransportError('offline', 'timed out'));
    }, timeoutMs);
  });
  const work = (async () => {
    let res;
    try {
      res = await fetchFn(url, ctl ? { signal: ctl.signal, redirect: 'follow' } : { redirect: 'follow' });
    } catch (e) {
      throw new TransportError('offline', reasonOf(e));
    }
    if (!res || !res.ok) throw new TransportError('http', `server answered ${res ? res.status : 'nothing'}`, res ? res.status : undefined);
    const len = Number(res.headers && res.headers.get ? res.headers.get('content-length') : 0);
    if (len > maxBytes) throw new TransportError('too-large', 'the answer is too large');
    let buf;
    try {
      buf = typeof res.arrayBuffer === 'function' ? Buffer.from(await res.arrayBuffer()) : Buffer.from(await res.text(), 'utf8');
    } catch (e) {
      throw new TransportError('offline', reasonOf(e));
    }
    if (buf.length > maxBytes) throw new TransportError('too-large', 'the answer is too large');
    return buf;
  })();
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    work.catch(() => {}); // a late failure after the timeout is not an unhandled rejection
  }
}

/**
 * @param {string} source http(s) URL, file:// URL or local path
 * @param {{ fetch?: Function, timeoutMs?: number, maxBytes?: number }} [opts] `fetch` defaults to the global one when it exists
 * @returns {Promise<Buffer>}
 */
export async function readBytes(source, { fetch: fetchFn = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_READ_BYTES } = {}) {
  const scheme = schemeOf(source);
  if (scheme === 'http' || scheme === 'https') {
    if (typeof fetchFn === 'function') return viaFetch(fetchFn, source, { timeoutMs, maxBytes });
    return viaNode(source, { timeoutMs, maxBytes, redirects: MAX_REDIRECTS });
  }
  if (scheme && scheme !== 'file') throw new TransportError('unsupported', `unsupported source "${scheme}://"; use http(s) or a local path`);
  const file = scheme === 'file' ? fileURLToPath(source) : source;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) throw new TransportError('missing', 'not a readable file');
    if (st.size > maxBytes) throw new TransportError('too-large', 'the file is too large');
    return fs.readFileSync(file);
  } catch (e) {
    if (e instanceof TransportError) throw e;
    throw new TransportError('missing', 'not a readable file');
  }
}

/** The address of a file that sits next to (or below) `source`: a URL stays a URL, a path stays a path. Segments are encoded for URLs. */
export function siblingOf(source, segments) {
  const scheme = schemeOf(source);
  if (scheme === 'http' || scheme === 'https') {
    const rel = segments.map((s) => encodeURIComponent(s)).join('/');
    return new URL(rel, source).toString();
  }
  const base = scheme === 'file' ? fileURLToPath(source) : source;
  return path.join(path.dirname(base), ...segments);
}
