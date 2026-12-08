// Logic of bin/optin.js. Developer-only (same --from-command rule as choose).
//   /never-twice:optin counters on|off      share anonymous counters
//   /never-twice:optin reports on|off       report a reuse to the module page
//   /never-twice:optin preview counters|reports   show the exact payload
//   /never-twice:optin status               show both settings and the local counters

import { defaultDataDir } from '../check/cli.js';
import { pickEnv } from '../util/env.js';
import { loadSettings, setOptIn, kindFromWord } from './settings.js';
import { preview } from './payload.js';
import { loadCounters, summarize, renderCounters } from './counters.js';

export const REFUSAL = 'Refused: opt-in settings are for the developer only. Type /never-twice:optin yourself.';
export const USAGE = 'Usage: /never-twice:optin counters on|off | reports on|off | preview counters|reports | status';

export function main(argv, { env = pickEnv() } = {}) {
  if (argv[0] !== '--from-command') return { code: 3, out: REFUSAL };
  const [a, b, ...extra] = argv.slice(1);
  const dataDir = defaultDataDir(env);
  if (extra.length) return { code: 2, out: `${USAGE}\nToo many words.` };
  if (a === 'status' && b === undefined) {
    const s = loadSettings(dataDir).optIn;
    return { code: 0, out: [`Share anonymous counters: ${s.counters ? 'ON' : 'off'}`, `Report a reuse to the module page: ${s.reuseReports ? 'ON' : 'off'}`, 'Sending does not exist in this version: nothing leaves your machine.', '', renderCounters(summarize(loadCounters(dataDir)))].join('\n') };
  }
  if (a === 'preview') {
    const kind = b === undefined ? null : kindFromWord(b);
    if (!kind) return { code: 2, out: `${USAGE}\npreview needs counters or reports.` };
    return { code: 0, out: preview(kind, { dataDir }) };
  }
  const kind = a === undefined ? null : kindFromWord(a);
  if (!kind || (b !== 'on' && b !== 'off')) return { code: 2, out: USAGE };
  setOptIn(dataDir, kind, b === 'on');
  const label = kind === 'counters' ? 'sharing anonymous counters' : 'reporting a reuse to the module page';
  return { code: 0, out: `Opt-in for ${label} is now ${b === 'on' ? 'ON' : 'off'}. The other setting was not changed.\nSending does not exist in this version: nothing leaves your machine. Preview what would be sent: /never-twice:optin preview ${a}` };
}
