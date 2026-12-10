// Command logic of the developer's choose command. Developer-only: refuses unless called with --from-command
// (the slash command passes it). The flag is no secret, since the real guards are that the slash command cannot be
// invoked by the model and the hook blocks the model's Bash path. It only SETS the choice in the reuse record;
// it prints no receipt (the end step makes the receipt from the recorded choice).
//
//   /never-twice:choose [--project-dir <dir>] [--feature-id <id>] reuse <n> | adapt <n> [--why <words>] | build [--why <words>]

import path from 'node:path';
import { defaultDataDir } from '../contract/env.js';
import { pickEnv } from '../util/env.js';
import { applyChoice } from '../contract/feature.js';
import { TYPED_CHOICE_SENTENCE } from './guard.js';
import { loadLastCheck } from './lastcheck.js';
import { CHOICES } from './record.js';
import { isKebab } from '../reuserecord/yaml.js';

export const REFUSAL = 'Refused: choosing is for the developer only. Type /never-twice:choose reuse <n>, adapt <n> or build yourself. ' + TYPED_CHOICE_SENTENCE;
export const USAGE = 'Usage: /never-twice:choose reuse <n> | adapt <n> [--why <words>] | build [--why <words>]   (optional first: --project-dir <dir> --feature-id <id>)';

/**
 * @param {string[]} argv
 * @param {{ env?: object, cwd?: string, now?: number }} [ctx]
 * @returns {{ code: number, out: string }}
 */
export function main(argv, { env = pickEnv(), cwd = process.cwd(), now = Date.now() } = {}) {
  let args = [...argv];
  if (args.indexOf('--from-command') !== 0) return { code: 3, out: REFUSAL }; // must be the first argument, exactly as the slash command writes it
  args = args.slice(1);

  let projectDir = null;
  let featureId;
  for (;;) {
    if (args[0] === '--project-dir') {
      if (!args[1]) return { code: 2, out: `${USAGE}\n--project-dir needs a folder` };
      projectDir = path.resolve(cwd, args[1]);
      args = args.slice(2);
    } else if (args[0] === '--feature-id') {
      if (!args[1] || !isKebab(args[1])) return { code: 2, out: `${USAGE}\n--feature-id needs lowercase letters, digits and single dashes` };
      featureId = args[1];
      args = args.slice(2);
    } else break;
  }
  const whyAt = args.indexOf('--why');
  let why;
  if (whyAt >= 0) {
    why = args.slice(whyAt + 1).join(' ').trim();
    args = args.slice(0, whyAt);
    if (!why) return { code: 2, out: `${USAGE}\n--why needs some words` };
  }
  const [choice, num, ...extra] = args;
  if (!CHOICES.includes(choice)) return { code: 2, out: `${USAGE}\nThe first word must be reuse, adapt or build.` };
  if (extra.length > 0) return { code: 2, out: `${USAGE}\nToo many words.` };
  if (why && choice === 'reuse') return { code: 2, out: `${USAGE}\n--why is for adapt (what to change) or build (why).` };
  let index;
  if (choice !== 'build') {
    if (num === undefined || !/^[0-9]{1,4}$/.test(num)) return { code: 2, out: `${USAGE}\n${choice} needs the hit number from the check, for example: /never-twice:choose ${choice} 1` };
    index = Number(num);
  } else if (num !== undefined) {
    return { code: 2, out: `${USAGE}\nbuild takes no number.` };
  }

  const dataDir = defaultDataDir(env);
  const last = loadLastCheck(dataDir);
  if (!last || (!featureId && !last.featureId)) return { code: 1, out: 'There is no check to choose from yet. Run the check first (the AI runs it when you start a feature), then choose.' };
  const r = applyChoice({ featureId: featureId || last.featureId, projectDir: projectDir || last.projectDir || cwd, dataDir, outcome: choice, index, why, now });
  if (!r.ok) return { code: 1, out: `Not recorded: ${r.error}` };
  const what = choice === 'build' ? 'build it new' : `${choice} hit ${index} (${r.hits[index - 1].name})`;
  return {
    code: 0,
    out: [`Recorded your choice: ${what}.`, `For: "${r.need}"`, `Reuse record: ${r.recordPath} (${r.entries} ${r.entries === 1 ? 'entry' : 'entries'})`, ...r.notes, '', 'No receipt yet: it is made when the feature is finished.'].join('\n'),
  };
}
