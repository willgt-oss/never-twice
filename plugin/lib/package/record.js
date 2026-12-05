// After a package is placed: the licence and version that were verified go into the feature's reuse record row.
// The row is the `found.oss` entry of the module (keys license and latest_release, as the reuse-scan template names them).
// A record that does not list the module gets one new module_candidates entry that states both.
// Which record: the one of the last check in this project; else the only record in the project; else none (nothing is created).

import fs from 'node:fs';
import path from 'node:path';
import { loadLastCheck } from '../choose/lastcheck.js';
import { recordPath, upsertList, DECISIONS_DIR, RECORD_SUFFIX } from '../reuserecord/writer.js';
import { scalar, slug, oneLine, isKebab } from '../reuserecord/yaml.js';

const PERMISSIVE = new Set(['mit', 'apache-2.0', 'apache', 'bsd', 'isc', 'unlicense', 'cc0', 'bsd-3-clause', 'bsd-2-clause']);
const COPYLEFT = new Set(['gpl', 'gpl-3.0', 'gpl-2.0', 'agpl', 'agpl-3.0', 'lgpl', 'lgpl-3.0', 'mpl', 'mpl-2.0']);
const riskOf = (l) => (PERMISSIVE.has(String(l).toLowerCase()) ? 'none' : COPYLEFT.has(String(l).toLowerCase()) ? 'copyleft' : 'unknown');

function findRecordFile(projectDir, dataDir) {
  const last = loadLastCheck(dataDir);
  if (last && last.featureId && isKebab(last.featureId) && last.projectDir && path.resolve(last.projectDir) === path.resolve(projectDir)) {
    const f = recordPath(projectDir, last.featureId);
    if (fs.existsSync(f)) return f;
  }
  let names = [];
  try {
    names = fs.readdirSync(path.join(projectDir, DECISIONS_DIR)).filter((n) => n.endsWith(RECORD_SUFFIX));
  } catch {
    return null;
  }
  return names.length === 1 ? path.join(projectDir, DECISIONS_DIR, names[0]) : null;
}

/** Set `key: value` inside the oss row at `start` (indent 8 dash line); returns the new lines or null when the row has no such key. */
function setRowKeys(lines, start, pairs) {
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === '' || /^ {10}\S/.test(lines[end]))) end++;
  const out = lines.slice();
  let seen = 0;
  for (let i = start + 1; i < end; i++) {
    for (const [k, v] of pairs) {
      if (out[i].startsWith(`          ${k}:`)) {
        out[i] = `          ${k}: ${v}`;
        seen++;
      }
    }
  }
  return seen === pairs.length ? out : null;
}

/**
 * @returns {{ written: boolean, path?: string, row?: 'updated'|'added', reason?: string }}
 */
export function writeFetchedRow({ projectDir, dataDir, id, name, licence, version }) {
  const file = findRecordFile(projectDir, dataDir);
  if (!file) return { written: false, reason: 'no reuse record found for this project (run the check first); nothing was written to a record' };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { written: false, reason: 'the reuse record could not be read; it was not changed' };
  }
  const lines = text.split('\n');
  const want = `        - name: ${scalar(name)}`;
  let next = null;
  let row = 'updated';
  for (let i = 0; i < lines.length && !next; i++) {
    if (lines[i] === want) next = setRowKeys(lines, i, [['license', scalar(licence)], ['license_risk', riskOf(licence)], ['latest_release', scalar(version)]]);
  }
  let out;
  if (next) out = next.join('\n');
  else {
    row = 'added';
    const cid = slug(id, 80) || 'module';
    const entry = {
      id: cid,
      lines: [
        `  - id: ${cid}`,
        `    part: ${scalar(name)}`,
        '    why_reusable: >-',
        `      fetched from the free shelf with /never-twice:get; licence ${oneLine(licence, 80)}, version ${oneLine(version, 40)} (verified against the index)`,
        `    covered_by: ${scalar(`${name} (free shelf)`)}`,
        '    recommendation: pending',
        '    confirmation: unconfirmed',
      ],
    };
    out = upsertList(text, 'module_candidates', [entry]);
  }
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, out.endsWith('\n') ? out : `${out}\n`);
    fs.renameSync(tmp, file);
  } catch {
    return { written: false, reason: 'the reuse record could not be written; it was not changed' };
  }
  return { written: true, path: file, row };
}
