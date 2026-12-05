// Logic of bin/prepare.js: /never-twice:prepare <folder> [--terms <file>] [--out <dir>]. Developer-only (same --from-command rule as
// choose). It prepares and shows; it publishes nothing and exposes no publish action.

import path from 'node:path';
import { preparePackage, render } from './prepare.js';

export const REFUSAL = 'Refused: preparing a package is for the developer only. Type /never-twice:prepare yourself.';
export const USAGE = 'Usage: /never-twice:prepare <package-folder> [--terms <your-private-terms-file>] [--commits <git-log-file, only for a folder that is not in a git repository>] [--out <folder>]';

/**
 * @param {string[]} argv
 * @param {{ cwd?: string }} [ctx]
 * @returns {{ code: number, out: string }}
 */
export function main(argv, { cwd = process.cwd() } = {}) {
  const args = [...argv];
  if (args.indexOf('--from-command') !== 0) return { code: 3, out: REFUSAL };
  args.shift();
  let folder = null;
  let terms;
  let commits;
  let out;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--terms' || a === '--out' || a === '--commits') {
      if (i + 1 >= args.length) return { code: 2, out: USAGE };
      if (a === '--terms') terms = path.resolve(cwd, args[++i]);
      else if (a === '--commits') commits = path.resolve(cwd, args[++i]);
      else out = path.resolve(cwd, args[++i]);
    } else if (a.slice(0, 2) === '--') return { code: 2, out: USAGE };
    else if (folder === null) folder = a;
    else return { code: 2, out: USAGE };
  }
  if (folder === null) return { code: 2, out: USAGE };
  const res = preparePackage({ source: path.resolve(cwd, folder), outDir: out, termsFile: terms, commitsFile: commits });
  return { code: res.ok ? 0 : 1, out: render(res) };
}
