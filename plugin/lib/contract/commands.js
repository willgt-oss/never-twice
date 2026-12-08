// The command layer an adapter calls: each function takes the script's argument list and returns { code, out }.
// An adapter holds no logic of its own; it passes its arguments here and prints what comes back.

import { main as startCommand } from '../check/cli.js';
import { pickEnv } from '../util/env.js';
import { main as chooseCommand } from '../choose/cli.js';
import { main as shareCommand } from '../receipt/cli.js';
import { main as optinCommand } from '../counters/cli.js';
import { main as refreshCommand } from '../shelf/command.js';
import { endFeature } from './feature.js';
import { defaultDataDir, nowFrom } from './env.js';
import { isKebab } from '../reuserecord/yaml.js';
import { setupCommand } from './setup.js';
import { overrideCommand } from './override.js';

export { startCommand, chooseCommand, shareCommand, optinCommand, refreshCommand, setupCommand, overrideCommand };

export const END_USAGE = 'Usage: end.js --feature-id <id>   (the id the check printed)';

/** The end step. Takes only the feature id: the outcome comes from the choice the person recorded. */
export function endCommand(argv, { env = pickEnv(), cwd = process.cwd(), now = nowFrom(env) } = {}) {
  if (argv.length !== 2 || argv[0] !== '--feature-id' || !isKebab(argv[1])) return { code: 2, out: END_USAGE };
  const r = endFeature({ featureId: argv[1], projectDir: cwd, dataDir: defaultDataDir(env), now });
  return { code: r.ok ? 0 : 1, out: r.text };
}
