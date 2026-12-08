import fs from 'node:fs';
import path from 'node:path';
import { main as check } from '../../plugin/lib/check/cli.js';
import { main as choose } from '../../plugin/lib/choose/cli.js';
import { endCommand } from '../../plugin/lib/contract/commands.js';
import { makeEnv, NOW } from '../check/env.js';
import { tmpDir } from '../search/helpers.js';

export { NOW };

/** A session over the fixtures: own work (private path), shelf copy; helpers to start, choose and end a feature. */
export function session() {
  const e = makeEnv();
  const env = { CLAUDE_PLUGIN_DATA: e.dataDir };
  const cwd = tmpDir('nt-project');
  const lastCheck = () => JSON.parse(fs.readFileSync(path.join(e.dataDir, 'last-check.json'), 'utf8'));
  return {
    ...e,
    env,
    cwd,
    check: (need, now = NOW) => check([need], { env, cwd, now }),
    choose: (...args) => choose(['--from-command', ...args], { env, cwd, now: NOW }),
    /** the end step for the feature of the last check (the AI's call): only the feature id goes in */
    end: (featureId) => endCommand(['--feature-id', featureId || lastCheck().featureId], { env, cwd, now: NOW }),
    /** choose, then end: what a whole feature looks like to the person (the end output holds the receipt) */
    chooseAndEnd: (...args) => {
      const c = choose(['--from-command', ...args], { env, cwd, now: NOW });
      if (c.code !== 0) return c;
      return endCommand(['--feature-id', lastCheck().featureId], { env, cwd, now: NOW });
    },
    last: lastCheck,
    /** 1-based number of the first hit from a source in the last check */
    hitNo: (source, name) => lastCheck().hits.findIndex((h) => h.source === source && (!name || h.name === name)) + 1,
  };
}
