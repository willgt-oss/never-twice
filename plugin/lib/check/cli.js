// Command logic of the start step (the adapter's check script): argument parsing around the contract's startFeature.
// Local only. Writes the plugin data folder (index, last check, event log) and, for the feature, the reuse record in the
// project folder; the record holds no choice. Choosing what is read is the person's own command (setup), not this one.

import { loadConfig } from './check.js';
import { pickEnv } from '../util/env.js';
import { startFeature, setupHelp } from '../contract/feature.js';
import { defaultDataDir } from '../contract/env.js';

export { defaultDataDir };

export const USAGE = 'Usage: check.js "<one-line need>" [--feature-id <id>] [--capabilities <id>,<id>]';

/**
 * @param {string[]} argv
 * @param {{ env?: object, cwd?: string, now?: number }} [ctx]
 * @returns {{ code: number, out: string }}
 */
export function main(argv, { env = pickEnv(), cwd = process.cwd(), now = Date.now() } = {}) {
  const dataDir = defaultDataDir(env);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') return { code: argv.length === 0 ? 2 : 0, out: USAGE };

  let args = [...argv];
  let featureId;
  let capabilityIds = [];
  for (const flag of ['--feature-id', '--capabilities']) {
    const at = args.indexOf(flag);
    if (at < 0) continue;
    const value = args[at + 1];
    if (!value) return { code: 2, out: `${USAGE}\n${flag} needs a value` };
    if (flag === '--feature-id') featureId = value;
    else capabilityIds = value.split(',').map((x) => x.trim()).filter(Boolean);
    args = [...args.slice(0, at), ...args.slice(at + 2)];
  }
  if (args[0] === '--setup') return { code: 2, out: 'Choosing what is read is the developer\'s own command: type /never-twice:setup' };
  const config = loadConfig(dataDir);
  if (!config || config.folders.length === 0) return { code: 0, out: setupHelp(cwd) };
  const r = startFeature({ description: args.join(' '), projectDir: cwd, dataDir, now, featureId, capabilityIds });
  return { code: r.ok || r.error === 'not set up' ? 0 : 1, out: r.text };
}
