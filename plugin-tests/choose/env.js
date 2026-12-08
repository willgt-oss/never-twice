import fs from 'node:fs';
import path from 'node:path';
import { main as check } from '../../plugin/lib/check/cli.js';
import { main as choose } from '../../plugin/lib/choose/cli.js';
import { parseEntries, parseCandidates, moduleCandidateIds } from '../../plugin/lib/reuserecord/index.js';
import { makeEnv, NOW } from '../check/env.js';
import { tmpDir } from '../search/helpers.js';

export { NOW, makeEnv };

/** A check as the CLI runs it (saves last-check.json), then the pieces needed to choose. */
export function runCheckFor(need, opts) {
  const env0 = makeEnv(opts);
  const env = { CLAUDE_PLUGIN_DATA: env0.dataDir };
  const cwd = tmpDir('nt-project');
  const out = check([need], { env, cwd, now: NOW }); // the start step: also creates the pending record in the project
  return { ...env0, env, cwd, checkOut: out.out };
}

/** Another start step in the same session (same project folder and data folder), for example for a second need. */
export function startIn(s, need, extraArgs = []) {
  return check([need, ...extraArgs], { env: s.env, cwd: s.cwd, now: NOW });
}

export function chooseIn(s, args, extra = {}) {
  return choose(args, { env: s.env, cwd: s.cwd, now: NOW, ...extra });
}

export const decisionsDir = (cwd) => path.join(cwd, '.never-twice', 'decisions');
/** The single reuse record in the project (throws when there is none or more than one). */
export function recordFile(cwd) {
  const files = fs.readdirSync(decisionsDir(cwd)).filter((f) => f.endsWith('.reuse.yaml'));
  if (files.length !== 1) throw new Error(`expected one reuse record, found ${files.length}`);
  return path.join(decisionsDir(cwd), files[0]);
}
export const hasRecord = (cwd) => fs.existsSync(decisionsDir(cwd)) && fs.readdirSync(decisionsDir(cwd)).some((f) => f.endsWith('.reuse.yaml'));
export function readRecord(cwd) {
  const file = recordFile(cwd);
  const text = fs.readFileSync(file, 'utf8');
  return { file, text, caps: parseEntries(text), cands: parseCandidates(text), ids: moduleCandidateIds(text) };
}
