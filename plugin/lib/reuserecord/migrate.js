// One-time migration of the old flat `.never-twice/reuse-scan.yaml` (rows: capability, candidate, decision, reason, decidedAt)
// into the reuse record. The old file is read once, written as `migrated-scan-<date>.reuse.yaml`, then kept as `.migrated`.
// An old file that does not parse in exactly the old shape is left untouched.

import fs from 'node:fs';
import path from 'node:path';
import { parseScan } from '../choose/record.js';
import { renderNewRecord, upsertCapability, recordPath } from './writer.js';
import { slug, scalar, oneLine } from './yaml.js';
import { tokenize } from '../search/tokenize.js';

export const OLD_DIR = '.never-twice';
export const OLD_FILE = 'reuse-scan.yaml';

function capabilityFromRows(need, rows) {
  const id = slug(need, 48) || 'capability';
  const chosen = rows.find((r) => r.decision === 'reuse' || r.decision === 'adapt');
  const build = rows.find((r) => r.decision === 'build');
  const hits = rows.filter((r) => r.candidate !== 'none');
  const internal = hits.map((r) => {
    const fit = r.decision === 'reuse' ? 'full' : r.decision === 'adapt' ? 'partial' : 'none';
    const gap = r.decision === 'reuse' ? 'none' : r.decision === 'adapt' ? 'to be adapted' : 'not chosen by the developer';
    return [`        - name: ${scalar(path.basename(r.candidate))}`, `          where: ${scalar(r.candidate)}`, `          fit: ${fit}`, `          gap: ${scalar(gap)}`];
  });
  const terms = [...new Set(tokenize(need))].slice(0, 12);
  const rec = chosen ? 'reuse-internal' : 'build';
  const why = (chosen || build || rows[0]).reason;
  return {
    id,
    lines: [
      `  - id: ${id}`,
      '    need: >-',
      `      ${oneLine(need) || 'unknown'}`,
      '    ac_ids: []',
      '    found:',
      ...(internal.length ? ['      internal:', ...internal.flat()] : ['      internal: []']),
      '      oss: []',
      '      service: []',
      `    search_terms: [${terms.join(', ')}]`,
      `    recommendation: ${rec}`,
      `    choice: ${chosen ? scalar(path.basename(chosen.candidate)) : 'build'}`,
      '    why: >-',
      `      ${oneLine(why) || 'migrated from the old scan'}`,
      '    product_opportunity: unclear',
    ],
  };
}

/**
 * @returns {{ migrated: boolean, path?: string, capabilities?: number, reason?: string }}
 */
export function migrateFlatScan({ projectDir, now = Date.now() }) {
  const old = path.join(projectDir, OLD_DIR, OLD_FILE);
  let text;
  try {
    text = fs.readFileSync(old, 'utf8');
  } catch {
    return { migrated: false };
  }
  let rows;
  try {
    rows = parseScan(text);
  } catch (e) {
    return { migrated: false, reason: `the old scan was left as it is (${e.message})` };
  }
  const byNeed = new Map();
  for (const r of rows) {
    if (!byNeed.has(r.capability)) byNeed.set(r.capability, []);
    byNeed.get(r.capability).push(r);
  }
  const caps = [...byNeed].map(([need, rs]) => capabilityFromRows(need, rs));
  if (caps.length === 0) return { migrated: false, reason: 'the old scan has no rows' };
  const featureId = `migrated-scan-${new Date(now).toISOString().slice(0, 10)}`;
  const file = recordPath(projectDir, featureId);
  let doc = null;
  try {
    doc = fs.readFileSync(file, 'utf8');
  } catch {
    doc = null;
  }
  if (doc === null) doc = renderNewRecord({ featureId, now, capLines: caps.flatMap((c) => c.lines), candLines: [] });
  else for (const c of caps) doc = upsertCapability(doc, c);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, doc.endsWith('\n') ? doc : `${doc}\n`);
  fs.renameSync(tmp, file);
  fs.renameSync(old, `${old}.migrated`); // kept, not deleted
  return { migrated: true, path: file, capabilities: caps.length };
}
