// /never-twice:override <reason>: the person's own command. In enforce mode the guard denies edits until a check has run or the
// person types this. The reason is written into the feature's reuse record (top-level `override:`). The AI cannot call it:
// the slash command is person-only (--from-command) and the hook blocks the shell path.

import fs from 'node:fs';
import { pickEnv } from '../util/env.js';
import path from 'node:path';
import { recordPath } from '../reuserecord/writer.js';
import { oneLine, scalar } from '../reuserecord/yaml.js';
import { defaultDataDir } from './env.js';
import { findProjectDir, saveCurrentFeature, currentRecordDir } from './guardstate.js';
import { featureStatus } from './guard.js';

export const OVERRIDE_REFUSAL = 'Refused: an override is for the developer only. Type /never-twice:override <reason> yourself.';
export const OVERRIDE_USAGE = 'Usage: /never-twice:override <reason>   (a few words: why this feature goes ahead without the reuse check)';
export const MAX_REASON = 300;

function persist(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text.endsWith('\n') ? text : `${text}\n`);
  fs.renameSync(tmp, file);
}

function overrideBlock(reason, now) {
  return ['override:', '  by: person', `  at: ${new Date(now).toISOString().slice(0, 10)}`, `  reason: ${scalar(reason)}`];
}

/** Write the override into the current feature's record (or a new record when no feature is open). Returns the feature id and path. */
export function applyOverride({ projectDir, dataDir, reason, now = Date.now() }) {
  const r = oneLine(reason, MAX_REASON);
  if (r.split(' ').filter(Boolean).length < 1 || r === '') return null;
  let { status, featureId } = featureStatus(dataDir, projectDir);
  const day = new Date(now).toISOString().slice(0, 10);
  if (status === 'none') {
    // no open feature: a new record that holds only the override
    let id = `override-${day}`;
    for (let n = 2; fs.existsSync(recordPath(projectDir, id)); n++) id = `override-${day}-${n}`;
    const file = recordPath(projectDir, id);
    persist(file, [`feature_id: ${id}`, `date: ${day}`, 'by: implementer', 'capabilities: []', 'integrations: []', 'module_candidates: []', ...overrideBlock(r, now)].join('\n'));
    saveCurrentFeature(dataDir, projectDir, id, now, projectDir);
    return { featureId: id, path: file, created: true };
  }
  const file = recordPath(currentRecordDir(dataDir, projectDir) || projectDir, featureId);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  // replace an earlier override block (one top-level key and its indented lines), then append the new one at the end
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === 'override:') {
      while (i + 1 < lines.length && lines[i + 1].startsWith(' ')) i++;
      continue;
    }
    out.push(lines[i]);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  persist(file, [...out, ...overrideBlock(r, now)].join('\n'));
  return { featureId, path: file, created: false };
}

/**
 * @param {string[]} argv
 * @param {{ env?: object, cwd?: string, now?: number }} [ctx]
 * @returns {{ code: number, out: string }}
 */
export function overrideCommand(argv, { env = pickEnv(), cwd = process.cwd(), now = Date.now() } = {}) {
  const args = [...argv];
  if (args.indexOf('--from-command') !== 0) return { code: 3, out: OVERRIDE_REFUSAL };
  args.shift();
  const reason = args.join(' ').trim();
  if (!reason) return { code: 2, out: OVERRIDE_USAGE };
  const projectDir = findProjectDir(cwd);
  const r = applyOverride({ projectDir, dataDir: defaultDataDir(env), reason, now });
  if (!r) return { code: 2, out: OVERRIDE_USAGE };
  return { code: 0, out: [`Override recorded for feature ${r.featureId}: ${oneLine(reason, MAX_REASON)}`, `Reuse record: ${r.path}`, 'Edits for this feature are allowed until it is finished.'].join('\n') };
}

