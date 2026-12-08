// The one-time proof that the PERSON typed a command. A hook that runs when the person submits a prompt (never when the AI
// calls a tool) writes `nonce-<cmd>.json` in the data folder for a prompt that STARTS with `/never-twice:<cmd>`; a person-only
// script consumes it (single use, 120 seconds) before it does anything. The file is the proof: its value is never printed
// and never passed on a command line. Honest limit: a program running as the person can still read or write that file.

import fs from 'node:fs';
import os from 'node:os';
import { pickEnv } from '../util/env.js';
import path from 'node:path';
import crypto from 'node:crypto';

export const PERSON_COMMANDS = ['choose', 'share', 'optin', 'refresh', 'setup', 'get', 'prepare', 'override'];
export const NONCE_TTL_MS = 120 * 1000;
export const NONCE_REFUSAL = 'This command can only be run when you type it yourself.';
export const NONCE_PREFIX = 'nonce-';

/**
 * Claude Code gives the prompt hook the plugin data folder (CLAUDE_PLUGIN_DATA) but not the shell of a typed command, so the
 * two cannot agree on it. The proof therefore also lives in one fixed per-user folder (owner-only), which both can find.
 */
export function sharedProofDir(env = pickEnv()) {
  if (env.NEVER_TWICE_PROOF_DIR) return env.NEVER_TWICE_PROOF_DIR;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  return path.join(os.tmpdir(), `never-twice-proof-${uid}`);
}

export const nonceFile = (dataDir, cmd) => path.join(dataDir, `${NONCE_PREFIX}${cmd}.json`);

/** The command a prompt asks for, or null: the trimmed prompt must START with `/never-twice:<cmd>` followed by nothing or whitespace. */
export function commandFromPrompt(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 100000) return null;
  const t = prompt.trim();
  const head = '/never-twice:';
  if (!t.startsWith(head)) return null;
  for (const cmd of PERSON_COMMANDS) {
    if (!t.startsWith(head + cmd)) continue;
    const next = t.charAt(head.length + cmd.length);
    if (next === '' || next === ' ' || next === '\t' || next === '\n' || next === '\r') return cmd;
  }
  return null;
}

/** Write the nonce for one command (overwrites the earlier one). Returns true when the file was written. */
export function issueNonce(cmd, { dataDir, now = Date.now(), shared = false, env = pickEnv() }) {
  if (!PERSON_COMMANDS.includes(cmd)) return false;
  const dirs = typeof dataDir === 'string' ? [dataDir] : [];
  if (shared) dirs.push(sharedProofDir(env));
  let wrote = false;
  for (const dir of dirs) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = nonceFile(dir, cmd);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ cmd, nonce: crypto.randomBytes(16).toString('hex'), expires: now + NONCE_TTL_MS }), { mode: 0o600 });
      fs.renameSync(tmp, file);
      wrote = true;
    } catch {
      // try the next folder
    }
  }
  return wrote;
}

/**
 * Consume the nonce of `cmd`: the file must exist, name this command, not be expired; it is claimed by an atomic rename and
 * deleted, so a second call finds nothing. Returns { ok }.
 */
export function consumePersonNonce(cmd, { dataDir, now = Date.now(), env = pickEnv() }) {
  if (!PERSON_COMMANDS.includes(cmd) || typeof dataDir !== 'string') return { ok: false };
  const dirs = [dataDir, sharedProofDir(env)];
  let ok = false;
  for (const dir of dirs) {
    const got = consumeOne(cmd, dir, now);
    if (got) ok = true; // keep going: every copy of the proof is removed, so it stays single use
  }
  return { ok };
}

function consumeOne(cmd, dir, now) {
  const file = nonceFile(dir, cmd);
  const claimed = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.used`;
  try {
    fs.renameSync(file, claimed);
  } catch {
    return false;
  }
  let ok = false;
  try {
    const d = JSON.parse(fs.readFileSync(claimed, 'utf8'));
    ok = Boolean(d) && d.cmd === cmd && typeof d.nonce === 'string' && /^[0-9a-f]{32}$/.test(d.nonce) && typeof d.expires === 'number' && d.expires > now;
  } catch {
    ok = false;
  }
  try {
    fs.unlinkSync(claimed);
  } catch {
    ok = false; // a claim that cannot be removed is not trusted
  }
  return ok;
}
