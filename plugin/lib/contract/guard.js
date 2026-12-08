// The reuse guard (the adapter's hook calls this): did a check run for the current feature? It looks at nothing else.
//   report   (the default; also what any other value in the setting means) allow, add a reminder to run the check; the line REUSE_WOULD_REFUSE is printed and appended to the guard log.
//   enforce  deny until a check has run or the person has typed /never-twice:override <reason>; the line REUSE_REFUSED is logged.
// The setting is the project's (`.never-twice/project-settings.json`, key reuse_guard; the older `.willgt/never-twice.json` is read too); the plugin does not read any other switch.
// Only the edit tools are looked at; a change made by a shell command is not (the person reviews the record in version control).

import fs from 'node:fs';
import { pickEnv } from '../util/env.js';
import path from 'node:path';
import { recordPath } from '../reuserecord/writer.js';
import { defaultDataDir } from './env.js';
import { findProjectDir, outermostWillgt, readGuardMode, currentFeature, currentRecordDir, guardLine, appendGuardLog, realDir, realNearest } from './guardstate.js';

export const GUARD_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
export const REMINDER = 'NeverTwice: no reuse check has run for this feature. Run the check before you write code: sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" check "<one-line need>".';
export const ENFORCE_REASON = 'Blocked: no reuse check has run for this feature. Run the check first, or ask the developer to type /never-twice:override <reason> themselves.';

/** @returns {'checked'|'overridden'|'none'} for the project's current feature */
export function featureStatus(dataDir, projectDir) {
  const id = currentFeature(dataDir, projectDir);
  if (!id) return { status: 'none', featureId: null };
  let text;
  try {
    text = fs.readFileSync(recordPath(currentRecordDir(dataDir, projectDir) || projectDir, id), 'utf8');
  } catch {
    return { status: 'none', featureId: id };
  }
  if (/^ {4}finished_at:/m.test(text)) return { status: 'none', featureId: id }; // the feature is finished: the next one needs its own check
  return { status: /^override:/m.test(text) ? 'overridden' : 'checked', featureId: id };
}

/**
 * @param {{ tool_name?: string, tool_input?: object }} input
 * @param {{ cwd?: string, env?: object, now?: number }} [ctx]
 * @returns {{ deny: boolean, reason?: string, context?: string, line?: string }}
 */
export function guardDecision(input, { cwd = process.cwd(), env = pickEnv(), now = Date.now() } = {}) {
  const name = input && typeof input.tool_name === 'string' ? input.tool_name : '';
  if (!GUARD_TOOLS.includes(name)) return { deny: false };
  const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  const target = name === 'NotebookEdit' ? ti.notebook_path : ti.file_path;
  if (typeof target !== 'string' || target === '') return { deny: false };
  // the project is taken from the TARGET path: the outermost .willgt above it (a nested .willgt never turns the guard off); else from the working folder
  const targetAbs = path.resolve(realDir(cwd), target);
  const projectDir = outermostWillgt(path.dirname(targetAbs)) || findProjectDir(cwd);
  const mode = readGuardMode(projectDir);
  // only the files of this project (not the record folder, which the path guard handles)
  const rel = path.relative(projectDir, realNearest(targetAbs));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { deny: false };
  if (['.willgt', '.never-twice'].includes(rel.split(path.sep)[0])) return { deny: false };
  const dataDir = defaultDataDir(env);
  const st = featureStatus(dataDir, projectDir);
  if (st.status !== 'none') return { deny: false };
  if (mode === 'enforce') {
    const line = guardLine(now, 'REUSE_REFUSED', 'no-check', st.featureId);
    appendGuardLog(dataDir, line);
    return { deny: true, reason: `${ENFORCE_REASON} ${line}`, line };
  }
  const line = guardLine(now, 'REUSE_WOULD_REFUSE', 'no-check', st.featureId);
  appendGuardLog(dataDir, line);
  return { deny: false, context: `${REMINDER} ${line}`, line };
}
