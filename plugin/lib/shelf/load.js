// Offline reads of the shelf copy: load, age, search. No network here.

import fs from 'node:fs';
import path from 'node:path';
import { parseShelf, ShelfError, SHELF_FILE, MAX_SHELF_BYTES } from './format.js';
import { tokenize, MAX_QUERY_CHARS, MAX_QUERY_TOKENS } from '../search/tokenize.js';
import { meaningful } from '../search/stopwords.js';
import { passesThreshold } from '../search/search.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const NO_COPY_TEXT = 'no shelf copy yet';
export const NAME_BOOST = 3;
export const EXACT_BASE = 1000;

export function shelfPath(dataDir) {
  return path.join(dataDir, SHELF_FILE);
}

export function ageText(ageDays) {
  if (ageDays === null) return 'last copy date unknown';
  if (ageDays === 0) return 'last copied today';
  if (ageDays === 1) return 'last copied 1 day ago';
  return `last copied ${ageDays} days ago`;
}

/**
 * @param {{ dataDir: string, now?: Date|number }} opts
 * @returns {{ status: 'none', message: string } | { status: 'ok', modules: object[], source: string, fetchedAt: string|null, ageDays: number|null, ageText: string }}
 * Throws ShelfError when the copy exists but is unreadable or invalid.
 */
export function loadShelf({ dataDir, now = Date.now() }) {
  const file = shelfPath(dataDir);
  let raw;
  try {
    const st = fs.statSync(file);
    if (st.size > MAX_SHELF_BYTES) throw new ShelfError(`shelf copy ${file} is too large`, 'corrupt');
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e instanceof ShelfError) throw e;
    if (e && e.code === 'ENOENT') return { status: 'none', message: NO_COPY_TEXT };
    throw new ShelfError(`cannot read shelf copy ${file}: ${e && e.code ? e.code : 'error'}`, 'unreadable');
  }
  let shelf;
  try {
    shelf = parseShelf(raw);
  } catch (e) {
    throw new ShelfError(`shelf copy ${file} is unusable: ${e.message}. Run a shelf refresh to replace it.`, e.code || 'invalid');
  }
  let ageDays = null;
  if (shelf.fetchedAt !== null) {
    const diff = new Date(now).getTime() - Date.parse(shelf.fetchedAt);
    ageDays = Math.max(0, Math.floor(diff / DAY_MS));
  }
  return { status: 'ok', format: shelf.version, modules: shelf.modules, rejected: shelf.rejected, source: shelf.source, fetchedAt: shelf.fetchedAt, ageDays, ageText: ageText(ageDays) };
}

const tf = (n) => (n > 0 ? 1 + Math.log(n) : 0);

function count(tokens) {
  const m = new Map();
  for (const t of tokens) m.set(t, (m.get(t) || 0) + 1);
  return m;
}

/**
 * Exact phrase first (case-insensitive, in name or what), then keyword
 * (sum over query tokens of (tf(what) + 3 * tf(name)) * idf), same idea as lib/search.
 * @returns {{ id: string, name: string, kind: 'exact'|'keyword', score: number, module: object }[]}
 */
export function searchShelf(query, shelf) {
  if (typeof query !== 'string' || !shelf || !Array.isArray(shelf.modules)) return [];
  const q = query.slice(0, MAX_QUERY_CHARS).trim().split(/\s+/).join(' ').toLowerCase();
  if (!q) return [];
  const allTokens = [...new Set(tokenize(q, { maxTokens: MAX_QUERY_TOKENS }))];
  if (allTokens.length === 0) return [];
  const qTokens = meaningful(allTokens); // stop words do not match by keyword; the exact phrase keeps them
  const mods = shelf.modules;
  const N = mods.length;
  // a version 2 package also matches on the words of its capability ids (a version 1 module has none)
  const docs = mods.map((m) => ({ m, name: count(tokenize(m.name)), what: count(tokenize(`${m.what === 'unknown' ? '' : m.what} ${Array.isArray(m.capabilities) ? m.capabilities.join(' ') : ''}`)) }));
  const idf = new Map();
  for (const t of qTokens) {
    let df = 0;
    for (const d of docs) if (d.name.has(t) || d.what.has(t)) df++;
    idf.set(t, Math.log((N + 1) / (df + 1)) + 1);
  }
  const out = [];
  for (const d of docs) {
    let score = 0;
    let matched = 0;
    const words = [];
    for (const t of qTokens) {
      const w = d.what.get(t) || 0;
      const n = d.name.get(t) || 0;
      if (w || n) {
        score += (tf(w) + NAME_BOOST * tf(n)) * idf.get(t);
        matched++;
        words.push(t);
      }
    }
    score *= matched / qTokens.length; // the share of the need's words this module has
    const nameL = d.m.name.toLowerCase();
    const whatL = d.m.what.toLowerCase();
    const exact = nameL.includes(q) || whatL.includes(q);
    if (exact) out.push({ id: d.m.id, name: d.m.name, kind: 'exact', score: Math.round((EXACT_BASE + score) * 1000) / 1000, matched: words, module: d.m });
    else if (passesThreshold(matched, qTokens.length)) out.push({ id: d.m.id, name: d.m.name, kind: 'keyword', score: Math.round(score * 1000) / 1000, matched: words, module: d.m });
  }
  out.sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}
