// Test helper: the one-time proof that the person typed a person-only command. In a real session a prompt hook writes it;
// a test that runs a person-only SCRIPT with --from-command writes it first, with the same function, once per run.
import { issueNonce } from '../plugin/lib/choose/nonce.js';

/** Issue the proof for `cmd` in `dataDir` (valid for 120 seconds, single use). Returns true when written. */
export const typed = (dataDir, cmd, now = Date.now()) => issueNonce(cmd, { dataDir, now });
