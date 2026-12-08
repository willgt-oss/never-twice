// Command logic of the developer's shelf refresh (/never-twice:refresh). The shelf copy is refreshed ONLY when the person asks:
// this is the one command that may reach the network (through refreshShelf). It refuses without --from-command (the flag the
// slash command passes); the slash command cannot be invoked by the model and the hook denies the model's Bash path to it.
//
//   /never-twice:refresh [<url or path of an index.json file>]
//     with an address: it is used and remembered after a successful refresh (the person's own choice);
//     without one: the remembered address if there is one, else the default shelf address (defaults.js; never remembered).

import fs from 'node:fs';
import { pickEnv } from '../util/env.js';
import path from 'node:path';
import { defaultDataDir } from '../contract/env.js';
import { refreshShelf } from './refresh.js';
import { DEFAULT_SHELF_ADDRESS } from './defaults.js';
import { loadShelf } from './load.js';
import { ShelfError } from './format.js';
import { writeEvent } from '../events/log.js';

export const REFUSAL = 'Refused: refreshing the shelf copy is for the developer only. Type /never-twice:refresh yourself.';
export const USAGE = 'Usage: /never-twice:refresh [<url of the shelf index, or the path of an index.json file>]   (without an address it uses the default shelf, or the address you gave before; an address you give is remembered)';
export const SOURCE_FILE = 'shelf-source.json';

/** The shelf source remembered after the last successful refresh (null when none). */
export function readSource(dataDir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dataDir, SOURCE_FILE), 'utf8'));
    return d && typeof d.source === 'string' && d.source ? d.source : null;
  } catch {
    return null;
  }
}

/** The shelf address in use: the one the person gave earlier, else the default. `get` reads the index (and the package files next to it) here. */
export function effectiveSource(dataDir) {
  return readSource(dataDir) || DEFAULT_SHELF_ADDRESS;
}

function saveSource(dataDir, source) {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, SOURCE_FILE);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, source }, null, 2));
  fs.renameSync(tmp, target);
}

function ageLine(dataDir, now) {
  try {
    const s = loadShelf({ dataDir, now });
    return s.status === 'ok' ? `The shelf copy on this machine: ${s.ageText} (${s.modules.length} modules).` : 'There is no shelf copy on this machine yet.';
  } catch (e) {
    if (e instanceof ShelfError) return `The shelf copy on this machine cannot be read: ${e.message}`;
    throw e;
  }
}

/**
 * @param {string[]} argv
 * @param {{ env?: object, cwd?: string, now?: number, fetch?: Function }} [ctx]
 * @returns {Promise<{ code: number, out: string }>}
 */
export async function main(argv, { env = pickEnv(), cwd = process.cwd(), now = Date.now(), fetch } = {}) {
  if (argv[0] !== '--from-command') return { code: 3, out: REFUSAL };
  const rest = argv.slice(1);
  if (rest.length > 1) return { code: 2, out: `${USAGE}\nToo many words.` };
  const dataDir = defaultDataDir(env);
  let source = rest[0];
  if (source && !source.includes('://')) source = path.resolve(cwd, source);
  const given = Boolean(source); // only an address the person typed is remembered; the default is never saved
  source = source || effectiveSource(dataDir);
  const opts = { dataDir, source, now };
  if (fetch) opts.fetch = fetch;
  const r = await refreshShelf(opts);
  if (!r.ok) {
    writeEvent('shelf.refreshed', { result: r.status === 'offline' ? 'offline' : 'failed', index_version: null, package_count: null }, { dataDir, now });
    return { code: 1, out: `${r.message}\n${ageLine(dataDir, now)}` };
  }
  writeEvent('shelf.refreshed', { result: 'ok', index_version: String(r.indexVersion), package_count: r.modules }, { dataDir, now });
  if (given) saveSource(dataDir, source);
  return { code: 0, out: `${r.message}\n${ageLine(dataDir, now)}\nNothing else was sent; only the shelf source was read.` };
}
