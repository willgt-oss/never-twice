// The last check result, kept in the plugin data folder so the developer's choose command can apply a choice to it.
// Saving it is not a decision.

import fs from 'node:fs';
import path from 'node:path';

export const LAST_CHECK_FILE = 'last-check.json';
const MAX_BYTES = 1024 * 1024;

export function saveLastCheck(dataDir, result, now = Date.now(), extra = {}) {
  const doc = {
    version: 1,
    savedAt: new Date(now).toISOString(),
    need: result.need,
    featureId: typeof extra.featureId === 'string' ? extra.featureId : null,
    projectDir: typeof extra.projectDir === 'string' ? extra.projectDir : null,
    hits: result.hits.map((h) => ({ source: h.source, ref: h.ref, name: h.name, kind: h.kind, sizeBytes: typeof h.sizeBytes === 'number' ? h.sizeBytes : null, what: typeof h.what === 'string' ? h.what.slice(0, 300) : '', licence: typeof h.licence === 'string' ? h.licence : 'unknown', version: typeof h.version === 'string' ? h.version : 'unknown' })),
  };
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, LAST_CHECK_FILE);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
  fs.renameSync(tmp, target);
}

/** @returns {{ need: string, hits: object[], savedAt: string } | null} null when absent or unusable */
export function loadLastCheck(dataDir) {
  try {
    const file = path.join(dataDir, LAST_CHECK_FILE);
    if (fs.statSync(file).size > MAX_BYTES) return null;
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!d || d.version !== 1 || typeof d.need !== 'string' || !d.need || !Array.isArray(d.hits)) return null;
    const hits = d.hits.map((h) => ({ source: String(h.source), ref: String(h.ref), name: String(h.name), kind: String(h.kind), what: typeof h.what === 'string' ? h.what : '', licence: typeof h.licence === 'string' ? h.licence : 'unknown', version: typeof h.version === 'string' ? h.version : 'unknown', sizeBytes: typeof h.sizeBytes === 'number' && Number.isFinite(h.sizeBytes) ? h.sizeBytes : null }));
    return { need: d.need, hits, savedAt: String(d.savedAt), featureId: typeof d.featureId === 'string' ? d.featureId : null, projectDir: typeof d.projectDir === 'string' ? d.projectDir : null };
  } catch {
    return null;
  }
}
