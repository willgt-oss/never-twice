// Where the plugin keeps its own files, and the clock. Shared by the contract and the older command modules.

import os from 'node:os';
import path from 'node:path';
import { pickEnv } from '../util/env.js';

/** The home folders to judge by: HOME of the given environment (when set) and the process's own. */
function homes(env) {
  const out = [];
  if (typeof env.HOME === 'string' && env.HOME) out.push(path.resolve(env.HOME));
  out.push(path.resolve(os.homedir()));
  return [...new Set(out)];
}

/**
 * The folders Claude Code manages for plugin data: `<home>/.claude/plugins/data`, and, when CLAUDE_CONFIG_DIR is set in this
 * environment, `<CLAUDE_CONFIG_DIR>/plugins/data` (the config folder may lie anywhere, outside the home folder too).
 * Only these two places are recognised: any other path is the person's or a test's own choice.
 */
export function managedDataRoots(env = pickEnv()) {
  const roots = homes(env).map((h) => path.join(h, '.claude', 'plugins', 'data'));
  const cfg = env.CLAUDE_CONFIG_DIR;
  if (typeof cfg === 'string' && cfg !== '' && !cfg.includes('\0')) roots.push(path.join(path.resolve(cfg), 'plugins', 'data'));
  return [...new Set(roots)];
}

/**
 * Does this value point at (or under) a managed plugin data folder (see managedDataRoots)? Judged by the path as written
 * after path.resolve (so a trailing slash or `..` cannot dodge it); no realpath.
 */
export function isManagedDataDir(value, env = pickEnv()) {
  if (typeof value !== 'string' || value === '' || value.includes('\0')) return false;
  const v = path.resolve(value);
  return managedDataRoots(env).some((root) => v === root || v.startsWith(root + path.sep));
}

/**
 * The ONE data folder of every script and hook. Claude Code gives the hooks CLAUDE_PLUGIN_DATA (a folder under
 * ~/.claude/plugins/data/, or <CLAUDE_CONFIG_DIR>/plugins/data/) but not the shell of a typed command or the AI's shell, so that value is ignored: all of them use
 * ~/.never-twice. Any other CLAUDE_PLUGIN_DATA (tests, scripted use) is honoured.
 */
export function defaultDataDir(env = pickEnv()) {
  const v = env.CLAUDE_PLUGIN_DATA;
  if (v && !isManagedDataDir(v, env)) return v;
  return path.join(homes(env)[0], '.never-twice');
}

/** The clock: NEVER_TWICE_NOW (an ISO date, for repeatable runs and tests) when set and valid, otherwise now. */
export function nowFrom(env = pickEnv()) {
  const v = env.NEVER_TWICE_NOW;
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return Date.now();
}
