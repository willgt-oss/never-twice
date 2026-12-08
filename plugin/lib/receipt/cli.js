// Logic of bin/share.js. Developer-only (same --from-command rule as choose). It PRINTS text; it sends nothing.

import { defaultDataDir } from '../check/cli.js';
import { pickEnv } from '../util/env.js';
import { loadLastReceipt, shareText, renderReceipt } from './receipt.js';

export const REFUSAL = 'Refused: sharing is for the developer only. Type /never-twice:share yourself.';

export function main(argv, { env = pickEnv() } = {}) {
  if (argv[0] !== '--from-command') return { code: 3, out: REFUSAL };
  if (argv.length > 1) return { code: 2, out: 'Usage: /never-twice:share (no words after it)' };
  const r = loadLastReceipt(defaultDataDir(env));
  if (!r) return { code: 1, out: 'There is no receipt yet. Reuse or adapt something first (/never-twice:choose reuse <n>).' };
  return { code: 0, out: ['Copy this text if you want to share it. Nothing was sent; this version cannot send.', '', shareText(r)].join('\n') };
}

/** The receipt command: prints the last receipt, read from the event log (the cache file is rebuilt if it was deleted). Developer-only like share. */
export function showMain(argv, { env = pickEnv() } = {}) {
  if (argv[0] !== '--from-command') return { code: 3, out: 'Refused: the receipt is for the developer only. Type the receipt command yourself.' };
  const r = loadLastReceipt(defaultDataDir(env));
  if (!r) return { code: 1, out: 'There is no receipt yet. Reuse or adapt something first (/never-twice:choose reuse <n>).' };
  return { code: 0, out: renderReceipt(r) };
}
