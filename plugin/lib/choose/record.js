// recordChoice: write the developer's choice into the feature's reuse record (`.never-twice/decisions/<feature_id>.reuse.yaml`).
// Called only from the developer's slash command. The record format and its writer are in lib/reuserecord.
//
// parseScan reads the OLD flat file (`.never-twice/reuse-scan.yaml`, rows of capability / candidate / decision / reason /
// decidedAt, every value a JSON string); it is kept only so the one-time migration can read it.

import { applyChoice, defaultFeatureId, RecordError } from '../reuserecord/index.js';

export const SCAN_FILE = 'reuse-scan.yaml'; // the old flat file name
export const CHOICES = ['reuse', 'adapt', 'build'];
const MAX_FILE = 2 * 1024 * 1024;
const KEYS = ['capability', 'candidate', 'decision', 'reason', 'decidedAt'];

export class ChooseError extends Error {}

/** Parse the old flat scan. Throws ChooseError on anything not in exactly the old shape. */
export function parseScan(text) {
  if (text.length > MAX_FILE) throw new ChooseError('reuse scan is too large to update safely');
  const rows = [];
  let cur = null;
  let sawVersion = false;
  let sawRows = false;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.startsWith('#')) continue;
    const bad = () => new ChooseError(`reuse scan line ${i + 1} is not in the expected shape; not changed`);
    if (line === 'version: 1') {
      sawVersion = true;
      continue;
    }
    if (line === 'rows:' || line === 'rows: []') {
      sawRows = true;
      continue;
    }
    let rest;
    if (line.startsWith('  - ')) {
      if (!sawRows) throw bad();
      cur = {};
      rows.push(cur);
      rest = line.slice(4);
    } else if (line.startsWith('    ')) {
      if (!cur) throw bad();
      rest = line.slice(4);
    } else throw bad();
    const at = rest.indexOf(': ');
    if (at < 0) throw bad();
    const key = rest.slice(0, at);
    if (!KEYS.includes(key) || key in cur) throw bad();
    let val;
    try {
      val = JSON.parse(rest.slice(at + 2));
    } catch {
      throw bad();
    }
    if (typeof val !== 'string') throw bad();
    cur[key] = val;
  }
  if (!sawVersion || !sawRows) {
    if (text.trim() !== '') throw new ChooseError('reuse scan is not in the expected shape; not changed');
  }
  for (const r of rows) for (const k of KEYS) if (typeof r[k] !== 'string') throw new ChooseError('reuse scan has an incomplete row; not changed');
  return rows;
}

/**
 * @param {{ projectDir: string, need: string, hits: object[], choice: string, index?: number, featureId?: string, why?: string, now?: number }} p
 * @returns {{ path: string, featureId: string, capabilityId: string, candidateIds: string[], entries: number }}
 */
export function recordChoice({ projectDir, need, hits, choice, index, featureId, why, now = Date.now() }) {
  if (typeof need !== 'string' || !need.trim()) throw new ChooseError('no need to record the choice for');
  if (!CHOICES.includes(choice)) throw new ChooseError(`choice must be one of ${CHOICES.join(', ')}`);
  if (!Array.isArray(hits)) throw new ChooseError('no hits list');
  if (choice === 'build') {
    if (index !== undefined && index !== null) throw new ChooseError('build takes no hit number');
  } else {
    if (hits.length === 0) throw new ChooseError(`nothing was found, so ${choice} has no hit to apply to; the only choice is build`);
    if (!Number.isInteger(index) || index < 1 || index > hits.length) throw new ChooseError(`${choice} needs a hit number from 1 to ${hits.length}`);
  }
  try {
    return applyChoice({ projectDir, featureId: featureId || defaultFeatureId(need, now), need, hits, choice, index, why, now });
  } catch (e) {
    if (e instanceof RecordError) throw new ChooseError(e.message);
    throw e;
  }
}
