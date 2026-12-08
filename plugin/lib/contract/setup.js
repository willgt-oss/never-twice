// /never-twice:setup [folder]: the person's own command. It shows exactly what it will read (the folder, the number of files by
// kind, what it skips), asks nothing else, saves the folder to the data folder and reads nothing outside it.
// Developer-only: refuses unless called with --from-command first (the slash command passes it; the hook blocks the AI's shell path).

import fs from 'node:fs';
import { pickEnv } from '../util/env.js';
import path from 'node:path';
import { ALLOWED_EXT, SKIP_DIRS, MAX_FILE_BYTES, MAX_FILES, MAX_DEPTH, isSecretName, isGeneratedName } from '../search/indexer.js';
import { saveConfig } from '../check/check.js';
import { defaultDataDir } from './env.js';
import { findProjectDir } from './guardstate.js';
import { migrateProject } from './projectfiles.js';

export const SETUP_REFUSAL = 'Refused: choosing what is read is for the developer only. Type /never-twice:setup yourself.';
export const SETUP_USAGE = 'Usage: /never-twice:setup [folder]   (no folder: the current project folder)';

/** Count what the indexer would read in one folder, without opening any file. Symbolic links are not followed. */
export function previewFolder(root) {
  const byKind = {};
  const skipped = { 'secret': 0, generated: 0, large: 0, other: 0, folders: [] };
  let total = 0;
  let truncated = false;
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length && !truncated) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || depth + 1 > MAX_DEPTH) {
          if (!skipped.folders.includes(e.name) && SKIP_DIRS.has(e.name)) skipped.folders.push(e.name);
          continue;
        }
        stack.push({ dir: full, depth: depth + 1 });
      } else if (e.isFile()) {
        if (isSecretName(e.name)) {
          skipped.secret++;
          continue;
        }
        if (isGeneratedName(e.name)) {
          skipped.generated++;
          continue;
        }
        const ext = path.extname(e.name).toLowerCase();
        if (!ALLOWED_EXT.has(ext)) {
          skipped.other++;
          continue;
        }
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          continue;
        }
        if (size > MAX_FILE_BYTES) {
          skipped.large++;
          continue;
        }
        if (++total > MAX_FILES) {
          truncated = true;
          break;
        }
        byKind[ext] = (byKind[ext] || 0) + 1;
      }
    }
  }
  return { byKind, total: Math.min(total, MAX_FILES), skipped, truncated };
}

export function renderPreview(root, p) {
  const kinds = Object.keys(p.byKind).sort((a, b) => p.byKind[b] - p.byKind[a] || (a < b ? -1 : 1));
  return [
    'NeverTwice will read this folder, and nothing outside it:',
    `  ${root}`,
    `Files it will read: ${p.total}${p.truncated ? ' (stopped counting at the limit)' : ''}`,
    ...(kinds.length ? [`  by kind: ${kinds.map((k) => `${k} ${p.byKind[k]}`).join(', ')}`] : ['  by kind: none (no readable files here yet)']),
    'What it skips:',
    `  folders: ${[...SKIP_DIRS].join(', ')}; symbolic links`,
    `  files with a secret-like name (.env, keys, tokens, credentials ...): ${p.skipped.secret} here`,
    `  generated files: ${p.skipped.generated} here; files over ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB: ${p.skipped.large} here`,
    `  other kinds of file: ${p.skipped.other} here (only these kinds are read: ${[...ALLOWED_EXT].sort().join(' ')})`,
  ].join('\n');
}

/**
 * @param {string[]} argv
 * @param {{ env?: object, cwd?: string }} [ctx]
 * @returns {{ code: number, out: string }}
 */
export function setupCommand(argv, { env = pickEnv(), cwd = process.cwd() } = {}) {
  const args = [...argv];
  if (args.indexOf('--from-command') !== 0) return { code: 3, out: SETUP_REFUSAL };
  args.shift();
  if (args.length > 1) return { code: 2, out: SETUP_USAGE };
  const folder = path.resolve(cwd, args.length === 1 ? args[0] : '.');
  let ok = false;
  try {
    ok = fs.statSync(folder).isDirectory();
  } catch {
    ok = false;
  }
  if (!ok) return { code: 1, out: `Not a folder: ${folder}. Nothing was saved.` };
  const preview = previewFolder(folder);
  saveConfig(defaultDataDir(env), [folder]);
  // the person's own command: also moves the project's reuse records from .willgt/decisions to .never-twice/decisions, once
  const moved = migrateProject(findProjectDir(cwd));
  const note = moved.lines.length ? `\n\n${moved.lines.join('\n')}` : '';
  return { code: 0, out: `${renderPreview(folder, preview)}\n\nSaved. NeverTwice reads this folder when it checks. Run /never-twice:setup <folder> again to change it.${note}` };
}
