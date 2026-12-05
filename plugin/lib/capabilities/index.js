// The shared capability list: what a piece of software does for its user, by id. Local file, small line reader for this
// fixed shape (linear, fail closed), and the matcher the check's capability tier uses. No model call, no network.
//
// File shape (capabilities.yaml):
//   version: 1
//   capabilities:
//     - id: retry-with-backoff            kebab-case: lower-case letters, digits, hyphens, starts with a letter
//       name: "Retry with backoff"
//       meaning: "one line"
//       aliases: ["retry", "backoff"]
//       group: reliability

import fs from 'node:fs';
import { tokenize } from '../search/tokenize.js';
import { meaningful } from '../search/stopwords.js';

export const CAPABILITIES_FILE = new URL('./capabilities.yaml', import.meta.url);
export const MAX_BYTES = 512 * 1024;
export const MAX_ENTRIES = 2000;
export const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
export const FIELDS = ['id', 'name', 'meaning', 'aliases', 'group'];

export class CapabilityError extends Error {}

function str(raw, line) {
  const v = raw.trim();
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
    try {
      const j = JSON.parse(v);
      if (typeof j === 'string') return j;
    } catch {
      /* fall through */
    }
  } else if (v !== '' && v[0] !== '"' && v[0] !== '[') return v;
  throw new CapabilityError(`capability list line ${line}: not a text value`);
}

function list(raw, line) {
  const v = raw.trim();
  if (v === '[]') return [];
  try {
    const j = JSON.parse(v);
    if (Array.isArray(j) && j.every((x) => typeof x === 'string')) return j;
  } catch {
    /* fall through */
  }
  throw new CapabilityError(`capability list line ${line}: aliases must be a one-line list of quoted words`);
}

/** Parse the list text. Throws CapabilityError on anything not in the fixed shape. */
export function parseCapabilities(text) {
  if (typeof text !== 'string' || text.length > MAX_BYTES) throw new CapabilityError('capability list is missing or too large');
  const out = [];
  let cur = null;
  let inList = false;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (t === '' || t[0] === '#') continue;
    const n = i + 1;
    if (line === 'capabilities:') {
      inList = true;
      continue;
    }
    if (!inList) {
      if (line === 'version: 1') continue;
      throw new CapabilityError(`capability list line ${n}: unexpected line before the list`);
    }
    let body;
    if (line.startsWith('  - ')) {
      if (out.length >= MAX_ENTRIES) throw new CapabilityError('capability list has too many entries');
      cur = {};
      out.push(cur);
      body = line.slice(4);
    } else if (line.startsWith('    ') && cur) body = line.slice(4);
    else throw new CapabilityError(`capability list line ${n}: not in the expected shape`);
    const at = body.indexOf(':');
    if (at < 1) throw new CapabilityError(`capability list line ${n}: not a key`);
    const key = body.slice(0, at);
    if (!FIELDS.includes(key) || key in cur) throw new CapabilityError(`capability list line ${n}: unexpected or repeated key ${key}`);
    cur[key] = key === 'aliases' ? list(body.slice(at + 1), n) : str(body.slice(at + 1), n);
  }
  const seen = new Set();
  for (const c of out) {
    for (const k of FIELDS) if (!(k in c)) throw new CapabilityError(`capability entry ${c.id || '?'} lacks ${k}`);
    if (!ID_PATTERN.test(c.id)) throw new CapabilityError(`capability id ${JSON.stringify(c.id)} is not kebab-case`);
    if (seen.has(c.id)) throw new CapabilityError(`capability id ${c.id} is listed twice`);
    seen.add(c.id);
  }
  return out;
}

let cache = null;

/** The plugin's capability list: [{ id, name, meaning, aliases, group }]. Read once. */
export function loadCapabilities({ file } = {}) {
  if (!file && cache) return cache;
  const list = parseCapabilities(fs.readFileSync(file || CAPABILITIES_FILE, 'utf8'));
  if (!file) cache = list;
  return list;
}

export const capabilityIds = () => loadCapabilities().map((c) => c.id);

/** @returns {{ ok: boolean, unknown: string[] }} ids not on the list, in the order given */
export function checkCapabilityIds(ids, { file } = {}) {
  const known = new Set(loadCapabilities({ file }).map((c) => c.id));
  const unknown = (Array.isArray(ids) ? ids : []).filter((id) => typeof id !== 'string' || !known.has(id));
  return { ok: unknown.length === 0, unknown };
}

/** Throws CapabilityError naming the first unknown id. */
export function assertCapabilityIds(ids, opts) {
  const r = checkCapabilityIds(ids, opts);
  if (!r.ok) throw new CapabilityError(`unknown capability id: ${String(r.unknown[0])}`);
  return ids;
}

const words = (s) => tokenize(String(s));

function hasPhrase(needWords, phraseWords) {
  if (phraseWords.length === 0 || phraseWords.length > needWords.length) return false;
  for (let i = 0; i + phraseWords.length <= needWords.length; i++) {
    let ok = true;
    for (let j = 0; j < phraseWords.length; j++) if (needWords[i + j] !== phraseWords[j]) ok = false;
    if (ok) return true;
  }
  return false;
}

/**
 * Match a need to capability ids through the list's aliases, names, ids and meanings, plus the ids the caller passes.
 * No model call. The order is the strength: an alias, name or id phrase found in the need (strong); otherwise at least
 * three of the need's meaningful words (two when the need has fewer) found in the meaning (weak).
 * @param {string} need
 * @param {{ ids?: string[], list?: object[] }} [opts] ids: capability ids the AI passed in (must be on the list)
 * @returns {{ id: string, via: 'given'|'alias'|'name'|'meaning', word: string }[]} strongest first
 */
export function matchCapabilities(need, { ids = [], list = loadCapabilities() } = {}) {
  const out = [];
  const seen = new Set();
  const add = (id, via, word) => {
    if (!seen.has(id)) {
      seen.add(id);
      out.push({ id, via, word });
    }
  };
  const byId = new Map(list.map((c) => [c.id, c]));
  for (const id of ids) if (byId.has(id)) add(id, 'given', id);
  const nw = words(need);
  if (nw.length === 0) return out;
  for (const c of list) {
    for (const a of c.aliases) if (hasPhrase(nw, words(a))) add(c.id, 'alias', a);
    if (hasPhrase(nw, words(c.name))) add(c.id, 'name', c.name);
    else if (hasPhrase(nw, words(c.id))) add(c.id, 'name', c.id);
  }
  const need2 = meaningful([...new Set(nw)]);
  const want = need2.length >= 3 ? 3 : 2;
  const weak = [];
  for (const c of list) {
    if (seen.has(c.id)) continue;
    const m = new Set(words(c.meaning));
    const common = need2.filter((w) => m.has(w));
    if (common.length >= want && need2.length >= 2) weak.push({ c, n: common.length, w: common.join(' ') });
  }
  weak.sort((a, b) => b.n - a.n || (a.c.id < b.c.id ? -1 : 1));
  for (const x of weak) add(x.c.id, 'meaning', x.w);
  return out;
}
