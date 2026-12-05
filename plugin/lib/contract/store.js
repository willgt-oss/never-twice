// What the contract keeps per feature in the plugin data folder: the need and the hits the check returned
// (sizes included), so the end step can make the receipt. Not a decision; the choice lives in the reuse record only.

import fs from 'node:fs';
import path from 'node:path';

export const FEATURES_DIR = 'features';
const MAX_BYTES = 2 * 1024 * 1024;

const fileFor = (dataDir, featureId) => path.join(dataDir, FEATURES_DIR, `${featureId}.json`);

export function saveFeatureData(dataDir, featureId, { need, hits, projectDir, now, capabilityIds = [], shelfAgeDays = null }) {
  const file = fileFor(dataDir, featureId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const doc = {
    version: 1,
    featureId,
    need,
    projectDir,
    capabilityIds,
    shelfAgeDays,
    savedAt: new Date(now).toISOString(),
    hits: hits.map((h) => ({
      source: h.source,
      ref: h.ref,
      name: h.name,
      kind: h.kind,
      sizeBytes: typeof h.sizeBytes === 'number' ? h.sizeBytes : null,
      what: typeof h.what === 'string' ? h.what.slice(0, 300) : '',
      licence: typeof h.licence === 'string' ? h.licence : 'unknown',
      version: typeof h.version === 'string' ? h.version : 'unknown',
      capabilities: Array.isArray(h.capabilities) ? h.capabilities : [],
      isFeature: h.isFeature === true,
      reference: typeof h.reference === 'boolean' ? h.reference : null,
      files: Array.isArray(h.files) ? h.files.filter((f) => f && typeof f.path === 'string').map((f) => ({ path: f.path, size: typeof f.size === 'number' ? f.size : 0 })).slice(0, 2000) : null,
    })),
  };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
  fs.renameSync(tmp, file);
}

export function loadFeatureData(dataDir, featureId) {
  try {
    const file = fileFor(dataDir, featureId);
    if (fs.statSync(file).size > MAX_BYTES) return null;
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!d || d.version !== 1 || typeof d.need !== 'string' || !Array.isArray(d.hits)) return null;
    return d;
  } catch {
    return null;
  }
}
