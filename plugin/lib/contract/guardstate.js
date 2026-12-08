// What the reuse guard reads and writes: the project's setting, the data folder's note of the current feature, and the guard log.
// Local files only. The setting is edited by the person; the note is written by the start call and by the person's override.
//   <project>/.never-twice/project-settings.json   { "reuse_guard": "report" | "enforce" }   default report (any other value is report)
//   (an older <project>/.willgt/never-twice.json is read too and moved once; this is NOT the home file ~/.never-twice/settings.json)
//   <data>/guard-state.json              { version: 1, projects: { <project folder>: { featureId, at } } }
//   <data>/reuse-guard.log               one line per would-refuse or refusal

import fs from 'node:fs';
import path from 'node:path';

import { readSettings, SETTINGS_REL } from './projectfiles.js';
export const SETTINGS_FILE = SETTINGS_REL;
// The guard has two states: report and enforce. Any other value in the setting is read as report.
export const MODES = ['report', 'enforce'];
export const DEFAULT_MODE = 'report';
export const STATE_FILE = 'guard-state.json';
export const GUARD_LOG = 'reuse-guard.log';
const MAX_BYTES = 256 * 1024;
const MAX_PROJECTS = 500;

export function realDir(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** realpath of the nearest existing ancestor plus the rest (a path that does not exist yet is judged by where it would land). */
export function realNearest(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** The OUTERMOST folder at or above `start` that holds a `.willgt` folder or a `.never-twice/decisions` folder (the record folder), or null (a nested one never takes over). */
export function outermostWillgt(start) {
  let cur = realNearest(start);
  let found = null;
  for (;;) {
    try {
      if (fs.statSync(path.join(cur, '.willgt')).isDirectory()) found = cur;
    } catch {
      /* keep climbing */
    }
    try {
      if (fs.statSync(path.join(cur, '.never-twice', 'decisions')).isDirectory()) found = cur;
    } catch {
      /* keep climbing */
    }
    const parent = path.dirname(cur);
    if (parent === cur) return found;
    cur = parent;
  }
}

/** The project folder: the outermost folder at or above `cwd` that holds a `.willgt` folder; else `cwd` itself. */
export function findProjectDir(cwd) {
  return outermostWillgt(cwd) || realDir(cwd);
}

/** The setting: { mode, unsupported } where unsupported is the value that was not usable (for example "off"), or null. */
export function readGuardSetting(projectDir) {
  try {
    const s = readSettings(projectDir);
    if (!s.bytes) return { mode: DEFAULT_MODE, unsupported: null, note: null };
    const v = JSON.parse(s.bytes.toString('utf8')).reuse_guard;
    if (v === undefined) return { mode: DEFAULT_MODE, unsupported: null, note: s.note };
    return MODES.includes(v) ? { mode: v, unsupported: null, note: s.note } : { mode: DEFAULT_MODE, unsupported: typeof v === 'string' ? v.slice(0, 40) : 'unknown', note: s.note };
  } catch {
    return { mode: DEFAULT_MODE, unsupported: null, note: null };
  }
}

/** The project's mode: report or enforce. Missing, `off` or any other value is report. */
export const readGuardMode = (projectDir) => readGuardSetting(projectDir).mode;

/** The one line the check prints when the setting holds a value that is not available. */
export const unsupportedLine = (value) => `reuse_guard: ${value} is not available yet (the default, report, is used)`;

function readState(dataDir) {
  try {
    const file = path.join(dataDir, STATE_FILE);
    if (fs.statSync(file).size > MAX_BYTES) return { version: 1, projects: {} };
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (d && d.version === 1 && d.projects && typeof d.projects === 'object') return d;
  } catch {
    /* none */
  }
  return { version: 1, projects: {} };
}

/** The feature id the guard treats as current for this project folder, or null. */
export function currentFeature(dataDir, projectDir) {
  const p = readState(dataDir).projects[realDir(projectDir)];
  return p && typeof p.featureId === 'string' ? p.featureId : null;
}

/** The folder whose .never-twice/decisions (or the older .willgt/decisions) holds the current feature's record (where the check ran), or null. */
export function currentRecordDir(dataDir, projectDir) {
  const p = readState(dataDir).projects[realDir(projectDir)];
  return p && typeof p.recordDir === 'string' ? p.recordDir : null;
}

/** projectDir: the guard's project (the outermost .willgt folder); recordDir: where the check wrote the record (default the same). */
export function saveCurrentFeature(dataDir, projectDir, featureId, now = Date.now(), recordDir = projectDir) {
  try {
    const st = readState(dataDir);
    st.projects[realDir(projectDir)] = { featureId, recordDir: realDir(recordDir), at: new Date(now).toISOString() };
    const keys = Object.keys(st.projects);
    if (keys.length > MAX_PROJECTS) for (const k of keys.slice(0, keys.length - MAX_PROJECTS)) delete st.projects[k];
    fs.mkdirSync(dataDir, { recursive: true });
    const target = path.join(dataDir, STATE_FILE);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
    fs.renameSync(tmp, target);
    return true;
  } catch {
    return false;
  }
}

/** `<UTC time> <WORD> reason=<word> feature=<id>`, the one line format of the guard log and of what the hook prints. */
export function guardLine(now, word, reason, featureId) {
  return `${new Date(now).toISOString().slice(0, 19)}Z ${word} reason=${reason} feature=${featureId || 'none'}`;
}

export function appendGuardLog(dataDir, line) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(path.join(dataDir, GUARD_LOG), `${line}\n`, { flag: 'a', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
