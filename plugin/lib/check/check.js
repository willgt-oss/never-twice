// runCheck: retrieve and list. Reads the local index and the local shelf copy only.
// It writes nothing, records no choice, and makes no network or model call.
// The developer's own AI judges fit; this function only lists candidates.

import fs from 'node:fs';
import path from 'node:path';
import { search } from '../search/search.js';
import { loadIndex, INDEX_FILE } from '../search/indexer.js';
import { loadShelf, searchShelf } from '../shelf/load.js';
import { ShelfError } from '../shelf/format.js';
import { licenceFor } from './licence.js';
import { redact } from '../search/redact.js';
import { cleanLine } from '../shelf/sanitize.js';
import { buildReceipt } from '../receipt/receipt.js';
import { matchCapabilities, loadCapabilities } from '../capabilities/index.js';
import { strength, recordsByCapability } from './capability.js';

export const UNKNOWN = 'unknown';
export const MAX_OWN = 3;
export const MAX_SHELF = 3;
export const OWN_BONUS = 1.05;
export const MAX_NEED_CHARS = 1000;
const WHAT_CHARS = 200;
export const COST_METHOD = 'size in bytes / 4';

/** Estimate of build cost: tokens = ceil(bytes / 4), or 'not measured' when the size is unknown. */
export function buildCost(sizeBytes) {
  if (typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes > 0) {
    return { tokens: Math.ceil(sizeBytes / 4), label: 'estimate', method: COST_METHOD };
  }
  return { tokens: null, label: 'not measured', method: 'size unknown' };
}

function ownHit(r, entry, folders) {
  return {
    source: 'own',
    ref: r.path,
    name: r.kind === 'feature' ? `Earlier feature ${r.featureId || path.basename(r.path)}` : path.basename(r.path),
    kind: r.kind,
    score: r.score,
    what: redact(cleanLine(r.kind === 'feature' && r.recommendation ? `${r.snippet || ''} (decided: ${r.recommendation})` : r.what || r.snippet || '', WHAT_CHARS)) || UNKNOWN,
    matched: Array.isArray(r.matched) ? r.matched : [],
    tested: UNKNOWN,
    maintainer: 'you',
    licence: licenceFor(r.path, folders),
    author: 'you',
    reuseCount: UNKNOWN,
    sizeBytes: entry && Number.isFinite(entry.size) ? entry.size : null,
    buildCost: buildCost(entry ? entry.size : null),
    capabilities: [],
    whatYouGet: 'not a spec package',
  };
}

/** "what you get" for a shelf package: the number of acceptance checks and whether a reference implementation exists. */
export function whatYouGet(m) {
  const n = Number.isInteger(m.checks) && m.checks >= 0 ? m.checks : null;
  const refv = typeof m.reference === 'boolean' ? m.reference : typeof m.referenceImplementation === 'boolean' ? m.referenceImplementation : Array.isArray(m.files) ? m.files.some((f) => f && typeof f.path === 'string' && f.path.startsWith('reference/')) : null;
  if (n === null && refv === null) return UNKNOWN;
  return `${n === null ? UNKNOWN : `${n} acceptance check${n === 1 ? '' : 's'}`}; reference implementation: ${refv === null ? UNKNOWN : refv ? 'yes' : 'no'}`;
}

function knownIds(ids) {
  const known = new Set(loadCapabilities().map((c) => c.id));
  return Array.isArray(ids) ? ids.filter((c) => typeof c === 'string' && known.has(c)) : [];
}

/** The cost of building a shelf package yourself: the SAME function and rule as the receipt (reference, else spec), named in the label. */
export function packageCost(m) {
  const row = { source: 'shelf', ref: m.id, id: m.id, name: m.name, sizeBytes: m.sizeBytes, files: Array.isArray(m.files) ? m.files : undefined, reference: m.reference };
  const r = buildReceipt({ choice: 'reuse', hit: row, priceList: null });
  if (r.tokensSaved === null) return buildCost(null);
  return { tokens: r.tokensSaved, label: 'estimate', method: `rule ${r.rule}${r.proxy ? ' (proxy: whole SPEC.md and ac.feature files)' : ''}, ${r.sizeBytes} bytes / 4` };
}

function shelfHit(r) {
  const m = r.module;
  return {
    source: 'shelf',
    ref: m.id,
    name: m.name,
    kind: r.kind,
    score: r.score,
    what: redact(m.what),
    matched: Array.isArray(r.matched) ? r.matched : [],
    tested: m.tested,
    maintainer: m.maintainer,
    licence: m.licence,
    author: m.author,
    reuseCount: m.reuseReported === null ? UNKNOWN : m.reuseReported,
    sizeBytes: m.sizeBytes,
    version: m.version,
    buildCost: packageCost(m),
    capabilities: knownIds(m.capabilities), // an id that is not on the list is dropped here; the shelf validator refuses such an entry
    whatYouGet: whatYouGet(m),
    files: Array.isArray(m.files) ? m.files : undefined,
    reference: typeof m.reference === 'boolean' ? m.reference : undefined,
  };
}

/**
 * @param {{ need: string, config?: { folders?: string[] }, dataDir: string, now?: Date|number, index?: object }} opts
 */
export function runCheck({ need, config = {}, dataDir, now = Date.now(), index, shelf: givenShelf, capabilityIds = [], projectDir, featureId }) {
  const result = { need: '', hits: [], nothingFound: false, topTier: 'none', capabilityIds: [], choice: null, own: { status: 'ok', files: 0, message: '' }, shelf: { status: 'ok', ageText: '', message: '' }, error: null };
  const q = typeof need === 'string' ? need.trim().slice(0, MAX_NEED_CHARS) : '';
  result.need = q;
  if (!q) {
    result.error = 'no need given: say in one line what the feature must do';
    return result;
  }
  const folders = Array.isArray(config.folders) ? config.folders : [];

  // own work (local index, read only)
  let ownHits = [];
  if (folders.length === 0 && !index) {
    result.own = { status: 'not-set-up', files: 0, message: 'no folders to search yet' };
  } else {
    const idx = index || loadIndex(dataDir);
    const files = Object.keys(idx.files).length;
    if (files === 0) {
      result.own = { status: 'empty', files: 0, message: 'your own work is not indexed yet or holds no matching files' };
    } else {
      result.own = { status: 'ok', files, message: `${files} files searched` };
      ownHits = search(q, { dataDir, index: idx, limit: MAX_OWN }).map((r) => ownHit(r, idx.files[r.path], folders));
    }
  }

  // capability tier: the need against the list's names, aliases and meanings, and the ids the AI passed in
  const matches = matchCapabilities(q, { ids: capabilityIds });
  result.capabilityIds = matches.map((m) => m.id);

  // shelf (local copy, read only); a broken copy is shown with its message, never hidden
  let shelfHits = [];
  try {
    const shelf = givenShelf || loadShelf({ dataDir, now });
    if (shelf.status === 'none') {
      result.shelf = { status: 'none', ageText: '', ageDays: null, message: shelf.message };
    } else {
      result.shelf = { status: 'ok', ageText: shelf.ageText, ageDays: typeof shelf.ageDays === 'number' ? shelf.ageDays : null, message: shelf.ageText };
      const entries = Array.isArray(shelf.packages) ? shelf.packages : shelf.modules;
      const text = searchShelf(q, { modules: entries });
      const byId = new Map(text.map((r) => [r.id, r]));
      const capHits = [];
      for (const m of entries) {
        const s = strength(m.capabilities, matches);
        if (s === 0) continue;
        const t = byId.get(m.id);
        byId.delete(m.id);
        capHits.push({ id: m.id, name: m.name, kind: 'capability', score: s + (t ? 0.001 * t.score : 0), matched: t ? t.matched : [], module: m });
      }
      capHits.sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : 1));
      shelfHits = [...capHits, ...text.filter((r) => byId.has(r.id))].slice(0, MAX_SHELF).map(shelfHit);
    }
  } catch (e) {
    if (!(e instanceof ShelfError)) throw e;
    result.shelf = { status: 'error', ageText: '', message: e.message };
  }

  // the record of the feature being checked now is the engine's own, not an earlier decision: never a hit
  if (featureId) ownHits = ownHits.filter((h) => h.name !== `Earlier feature ${featureId}`);

  // earlier reuse records that carry a matched capability id are capability hits too (a record found both ways is listed once)
  const recs = recordsByCapability(projectDir, matches, { skipFeatureId: featureId });
  for (const r of recs) {
    const name = `Earlier feature ${r.featureId}`;
    const at = ownHits.findIndex((h) => h.name === name);
    if (at >= 0) ownHits.splice(at, 1);
    ownHits.push({ ...ownHit({ path: r.path, kind: 'feature', featureId: r.featureId, snippet: r.describe, recommendation: r.recommendation, score: r.strength, matched: [] }, null, folders), kind: 'capability', isFeature: true, score: r.strength, capabilities: r.ids });
  }
  ownHits = ownHits.slice(0, MAX_OWN + recs.length);

  // order: capability tier first, then earlier feature decisions, then exact phrase, then keyword
  const rank = (h) => (h.kind === 'capability' ? 0 : h.kind === 'feature' ? 1 : h.kind === 'exact' ? 2 : 3);
  // The scores of the two sources are on different scales, so a close call goes to your own work (OWN_BONUS), which needs no download.
  const order = (h) => (h.source === 'own' ? h.score * OWN_BONUS : h.score);
  result.hits = [...ownHits, ...shelfHits].sort((a, b) => rank(a) - rank(b) || order(b) - order(a));
  result.nothingFound = result.hits.length === 0;
  const tiers = result.hits.map((h) => (h.kind === 'capability' ? 'capability' : h.kind === 'feature' || h.kind === 'exact' ? 'exact' : 'keyword'));
  result.topTier = tiers.includes('capability') ? 'capability' : tiers.includes('exact') ? 'exact' : tiers.includes('keyword') ? 'keyword' : 'none';
  return result;
}

/** Config file helpers (plugin data folder). */
export const CONFIG_FILE = 'config.json';

export function loadConfig(dataDir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dataDir, CONFIG_FILE), 'utf8'));
    if (c && Array.isArray(c.folders)) return { folders: c.folders.filter((f) => typeof f === 'string' && f) };
  } catch {
    /* missing or unreadable: not set up */
  }
  return null;
}

export function saveConfig(dataDir, folders) {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, CONFIG_FILE);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, folders }, null, 2));
  fs.renameSync(tmp, target);
}

export { INDEX_FILE };
