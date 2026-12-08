// The gate of every person-only script: `--from-command` first AND a one-time proof that the person typed the command.
// Without the flag the command itself refuses as before; with the flag but no proof the script prints one fixed line and stops.

import { consumePersonNonce, NONCE_REFUSAL } from '../choose/nonce.js';
import { defaultDataDir } from './env.js';
import { pickEnv } from '../util/env.js';

/** @returns {null | { code: number, out: string }} null: go on and run the command */
export function personOnlyGate(cmd, argv, { env = pickEnv(), now = Date.now() } = {}) {
  if (argv[0] !== '--from-command') return null; // the command's own refusal handles this
  return consumePersonNonce(cmd, { dataDir: defaultDataDir(env), now, env }).ok ? null : { code: 1, out: NONCE_REFUSAL };
}
