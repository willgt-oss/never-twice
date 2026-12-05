// The capability tier of the check (matched first, before exact and keyword). No model call, no network.
//   shelf entries: an entry that carries a matched capability id is a capability hit.
//   earlier reuse records of the project (`.willgt/decisions/*.reuse.yaml`): a record whose rows carry a matched id is one too.

import fs from 'node:fs';
import path from 'node:path';
import { parseReuseRecord } from '../search/features.js';
import { DECISIONS_DIR, RECORD_SUFFIX } from '../reuserecord/writer.js';

export const MAX_RECORDS = 200;
export const MAX_RECORD_BYTES = 2 * 1024 * 1024;
export const VIA_WEIGHT = { given: 4, alias: 3, name: 3, meaning: 1 };

/** The ids inside every one-line `capabilities: [a, b]` list of a record text. */
export function idsInRecord(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    const body = t.startsWith('- ') ? t.slice(2) : t;
    if (!body.startsWith('capabilities:')) continue;
    const v = body.slice(13).trim();
    if (v[0] !== '[' || v[v.length - 1] !== ']') continue;
    for (const p of v.slice(1, -1).split(',')) {
      const id = p.trim();
      if (id && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

/** Strength of a hit: the sum of the weights of the matched ids it carries (0 = no match). */
export function strength(entryIds, matches) {
  let s = 0;
  const have = new Set(entryIds || []);
  for (const m of matches) if (have.has(m.id)) s += VIA_WEIGHT[m.via] || 1;
  return s;
}

/**
 * Earlier reuse records of the project that carry a matched id.
 * @returns {{ path: string, featureId: string, describe: string, recommendation: string, ids: string[], strength: number }[]}
 */
export function recordsByCapability(projectDir, matches, { skipFeatureId } = {}) {
  if (!projectDir || matches.length === 0) return [];
  const dir = path.join(projectDir, DECISIONS_DIR);
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(RECORD_SUFFIX)).sort().slice(0, MAX_RECORDS);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    const file = path.join(dir, n);
    try {
      if (fs.statSync(file).size > MAX_RECORD_BYTES) continue;
      const text = fs.readFileSync(file, 'utf8');
      const ids = idsInRecord(text);
      const s = strength(ids, matches);
      if (s === 0) continue;
      const rec = parseReuseRecord(text);
      if (skipFeatureId && rec.featureId === skipFeatureId) continue;
      out.push({ path: file, featureId: rec.featureId, describe: rec.describe, recommendation: rec.caps.map((c) => c.recommendation).find((r) => r && r !== 'pending') || '', ids, strength: s });
    } catch {
      /* an unreadable record is skipped */
    }
  }
  return out.sort((a, b) => b.strength - a.strength || (a.path < b.path ? -1 : 1));
}
