// The ONLY place in lib/ and adapters/ that starts another program: four fixed, shell-free, read-only calls to git (rev-parse, log, status,
// ls-files), so that the prepare command can read the package folder's real commit history and see what git ignores. No shell, an argument array, the folder as its own element, no user text in
// the other arguments, a minimal environment, a time limit and a size limit. A test pins this file as the only one allowed.

import fs from 'node:fs';
import { pickEnv } from '../util/env.js';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const LIMITS = { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] };
const envFor = () => ({ PATH: pickEnv(['PATH']).PATH || '', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' });

function isDir(folder) {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/** @returns {{ state: 'repo'|'norepo'|'nogit'|'nofolder', top?: string, reason?: string }} */
export function repoInfo(folder) {
  if (!isDir(folder)) return { state: 'nofolder', reason: 'the package folder was not found' };
  try {
    const top = execFileSync('git', ['-C', folder, 'rev-parse', '--show-toplevel'], { ...LIMITS, env: envFor() }).trim();
    return { state: 'repo', top };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { state: 'nogit', reason: 'git was not found on PATH' };
    if (e && e.code === 'ETIMEDOUT') return { state: 'nogit', reason: 'git did not answer in time' };
    return { state: 'norepo', reason: 'the folder is not inside a git repository' };
  }
}

/** The commits that touch the folder, newest first.
 *  @returns {{ ok: boolean, commits?: { hash: string, message: string }[], reason?: string }} */
export function readCommits(folder) {
  let raw;
  try {
    raw = execFileSync('git', ['-C', folder, 'log', '--format=%H%x1f%B%x1e', '--', '.'], { ...LIMITS, env: envFor() });
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: false, reason: 'git was not found on PATH' };
    if (e && (e.code === 'ETIMEDOUT' || e.code === 'ENOBUFS')) return { ok: false, reason: 'the git history was too large or too slow to read' };
    return { ok: true, commits: [] }; // a repository with no commit yet ends with a fatal message and no commit
  }
  const commits = [];
  for (const rec of raw.split('\x1e')) {
    const at = rec.indexOf('\x1f');
    const hash = rec.slice(0, at).trim();
    if (at > 0 && hash) commits.push({ hash, message: rec.slice(at + 1) });
  }
  return { ok: true, commits };
}

/** Files in the folder with changes that are not committed (modified, added, deleted, renamed, untracked), as paths relative to the
 *  folder with forward slashes. `top` is the repository root from repoInfo (git v1 status paths are relative to the root).
 *  @returns {{ ok: boolean, files?: string[], reason?: string }} */
export function changedFiles(folder, top) {
  let raw;
  try {
    raw = execFileSync('git', ['-C', folder, 'status', '--porcelain=v1', '--untracked-files=all', '--', '.'], { ...LIMITS, env: envFor() });
  } catch (e) {
    return { ok: false, reason: e && e.code === 'ENOENT' ? 'git was not found on PATH' : 'the git status could not be read' };
  }
  let prefix = '';
  try {
    prefix = path.relative(fs.realpathSync(top), fs.realpathSync(folder)).split(path.sep).join('/');
  } catch {
    return { ok: false, reason: 'the folder position in the repository could not be read' };
  }
  if (prefix) prefix += '/';
  const files = [];
  for (const line of raw.split('\n')) {
    if (line.length < 4) continue;
    let p = line.slice(3);
    const arrow = p.indexOf(' -> ');
    if (arrow !== -1) {
      files.push(unquote(p.slice(0, arrow)));
      p = p.slice(arrow + 4);
    }
    files.push(unquote(p));
  }
  return { ok: true, files: files.map((f) => (prefix && f.indexOf(prefix) === 0 ? f.slice(prefix.length) : f)) };
}

function unquote(p) {
  return p.length > 1 && p[0] === '"' && p[p.length - 1] === '"' ? p.slice(1, -1) : p;
}

/** Files in the folder that .gitignore hides (so `status` never shows them), as paths relative to the folder.
 *  @returns {{ ok: boolean, files?: string[], reason?: string }} */
export function ignoredFiles(folder) {
  let raw;
  try {
    raw = execFileSync('git', ['-C', folder, 'ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', '.'], { ...LIMITS, env: envFor() });
  } catch (e) {
    return { ok: false, reason: e && e.code === 'ENOENT' ? 'git was not found on PATH' : 'the ignored files could not be listed' };
  }
  return { ok: true, files: raw.split('\0').filter(Boolean) };
}
