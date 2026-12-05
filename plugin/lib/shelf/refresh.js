// refreshShelf: with the package fetch (lib/package), the ONLY code in the plugin that may use the network, and only
// when called (the developer asked for a refresh). Everything else reads the local copy. It requests the index and nothing else.
// The index is read with the global `fetch` when it exists and otherwise with Node's https/http modules (see transport.js).

import fs from 'node:fs';
import path from 'node:path';
import { parseShelf, toCopy, SHELF_FILE, MAX_SHELF_BYTES } from './format.js';
import { readBytes, schemeOf, FETCH_TIMEOUT_MS, TransportError } from './transport.js';

export { FETCH_TIMEOUT_MS };

function safeSourceLabel(source, scheme) {
  if (!scheme) return path.basename(source);
  try {
    const u = new URL(source);
    return `${u.origin}${u.pathname}`; // no query string, no credentials
  } catch {
    return 'url';
  }
}

/**
 * @param {{ dataDir: string, source: string, fetch?: Function, now?: Date|number, timeoutMs?: number }} opts
 * @returns {Promise<{ ok: boolean, status: 'refreshed'|'offline'|'missing'|'invalid', message: string, modules?: number, indexVersion?: number, rejected?: object[] }>}
 * On any failure the existing copy is left untouched.
 */
export async function refreshShelf({ dataDir, source, fetch: fetchFn = globalThis.fetch, now = Date.now(), timeoutMs = FETCH_TIMEOUT_MS }) {
  if (typeof source !== 'string' || !source) return { ok: false, status: 'invalid', message: 'no shelf source given' };
  const scheme = schemeOf(source);
  if (scheme && scheme !== 'http' && scheme !== 'https') return { ok: false, status: 'invalid', message: `unsupported source "${scheme}://"; use http(s) or a local path` };

  let body;
  try {
    body = (await readBytes(source, { fetch: fetchFn, timeoutMs, maxBytes: MAX_SHELF_BYTES })).toString('utf8');
  } catch (e) {
    const why = e instanceof TransportError && e.message ? e.message : e && e.message ? e.message : 'unreachable';
    // the host answered, so this is not "offline": a 404 means the shelf is not there (yet), another error status is the host's
    if (e instanceof TransportError && e.code === 'http' && (e.status === 404 || e.status === 410)) {
      return { ok: false, status: 'missing', message: `the shelf was not found at ${source} (not published yet, or moved); kept the last copy` };
    }
    return { ok: false, status: 'offline', message: `offline: could not read the shelf (${why}); kept the last copy` };
  }

  let shelf;
  try {
    shelf = parseShelf(body);
  } catch (e) {
    return { ok: false, status: 'invalid', message: `the shelf source is not usable (${e.message}); kept the last copy` };
  }

  const out = toCopy(shelf, { fetchedAt: new Date(now).toISOString(), source: safeSourceLabel(source, scheme) });
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const target = path.join(dataDir, SHELF_FILE);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
    fs.renameSync(tmp, target);
  } catch {
    return { ok: false, status: 'invalid', message: 'could not write the shelf copy; kept the last copy' };
  }
  const n = shelf.modules.length;
  const skipped = shelf.rejected.length ? `; ${shelf.rejected.length} skipped (incomplete: ${shelf.rejected.map((r) => r.id).join(', ')})` : '';
  return { ok: true, status: 'refreshed', message: `shelf refreshed: ${n} modules${skipped}`, modules: n, indexVersion: shelf.version, rejected: shelf.rejected };
}

/** Write the seed copy (version 2, the starter package) when none exists yet (no network). Returns true if written. */
export function installSeed({ dataDir, now = Date.now() }) {
  const target = path.join(dataDir, SHELF_FILE);
  if (fs.existsSync(target)) return false;
  const seedUrl = new URL('./seed/shelf.json', import.meta.url);
  const seed = parseShelf(fs.readFileSync(seedUrl, 'utf8'));
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(target, JSON.stringify(toCopy(seed, { fetchedAt: new Date(now).toISOString() }), null, 2));
  return true;
}
