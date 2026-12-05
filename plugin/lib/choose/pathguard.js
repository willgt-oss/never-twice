// Guard for the model's file tools and for shell commands that write: the model must not change the reuse record, the
// NeverTwice data folder or the legacy migrated scan. The scripts the AI runs (start, end) write the record themselves;
// those are scripts, not the model's edit tools, and are not blocked. The person's own commands write the choice.
//
// Honest limit: the file-tool check compares real paths (so `..` and symlinks do not help); the shell check is a linear
// tokeniser over the command text with no pattern matching, so a program the model writes and runs, a glob or a name built
// from pieces can still get past it. The person reviews the record in version control.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultDataDir } from '../contract/env.js';
import { normalize } from './guard.js';
import { foldString, foldComponent, foldPath, hasUnexpectedChars } from './fold.js';

export const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
export const PATH_DENY_REASON =
  'Blocked: the reuse record (.willgt/decisions/*.reuse.yaml), the NeverTwice data folder and the old migrated scan are changed only by the NeverTwice scripts and by the developer\'s own commands. Do not edit them with a tool or a shell command; ask the developer to type /never-twice:choose to change a choice.';

const CHOICE_SCAN_NAMES = ['reuse-scan.yaml.migrated', 'reuse-scan.yaml'];

/**
 * The folders the plugin keeps its own files in: the effective data folder, the default one, and wherever CLAUDE_PLUGIN_DATA
 * points (the managed folder under ~/.claude/plugins/data that hooks see is not used any more, but the model may not write there either).
 */
function dataFolders(env = process.env) {
  const out = [path.resolve(defaultDataDir(env)), path.resolve(path.join(os.homedir(), '.never-twice'))];
  if (typeof env.CLAUDE_PLUGIN_DATA === 'string' && env.CLAUDE_PLUGIN_DATA) out.push(path.resolve(env.CLAUDE_PLUGIN_DATA));
  return [...new Set(out)];
}

/** realpath of the nearest existing ancestor plus the rest, so a file that does not exist yet is judged by where it would land. */
function realish(p) {
  let cur = p;
  const rest = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return path.join(real, ...rest.reverse());
    } catch (e) {
      if (!e || e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; // unreadable: the caller fails closed
      const parent = path.dirname(cur);
      if (parent === cur) throw e;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** `dev:ino` of a directory, or null when it is missing or not a directory. */
function dirIdentity(p) {
  try {
    const st = fs.statSync(p);
    return st.isDirectory() ? `${st.dev}:${st.ino}` : null;
  } catch {
    return null;
  }
}

/** The identities of the data folders and of every `.willgt/decisions` folder from the working folder up to the root. */
function protectedIdentities(cwd, env) {
  const ids = new Set();
  for (const d of dataFolders(env)) {
    const id = dirIdentity(d);
    if (id) ids.add(id);
  }
  let cur = path.resolve(cwd);
  for (;;) {
    const id = dirIdentity(path.join(cur, '.willgt', 'decisions'));
    if (id) ids.add(id);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return ids;
}

/** Does this path, or its nearest existing ancestors, name one of those directories (by device and inode, not by spelling)? */
function insideIdentity(p, ids) {
  if (ids.size === 0) return false;
  let cur = p;
  for (;;) {
    const id = dirIdentity(cur);
    if (id && ids.has(id)) return true;
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

/**
 * Folded the way the file system folds names, on every platform (the default disks of macOS and Windows compare names that way):
 * `F1.REUSE.YAML`, `f1.reu<long s>e.yaml` (the letter s written as the long s, U+017F), a Kelvin sign, full-width letters and invisible characters all name the same file.
 */
function matchesRecordPattern(p) {
  const parts = foldPath(p, path.sep).split(path.sep);
  const n = parts.length;
  if (n >= 3 && parts[n - 2] === 'decisions' && parts[n - 3] === '.willgt' && parts[n - 1].endsWith('.reuse.yaml')) return true;
  if (n >= 2 && parts[n - 2] === '.never-twice' && CHOICE_SCAN_NAMES.includes(parts[n - 1])) return true;
  if (n >= 2 && parts[n - 2] === '.willgt' && parts[n - 1] === 'never-twice.json') return true; // the guard setting is the person's to change
  if (/^events(-[0-9]+)?\.jsonl$/.test(parts[n - 1] || '')) return true; // the local event log and its closed files
  // anything else under a .willgt folder (a new one included) is not the AI's to write; only .willgt/packages (placed by get) is
  for (let w = 0; w < n; w++) if (parts[w] === '.willgt' && parts[w + 1] !== 'packages') return true; // also the folder itself
  // the plugin's own proof-of-person files
  if (parts[n - 1] === 'issue-nonce.js' || (n >= 3 && parts[n - 3] === 'lib' && parts[n - 2] === 'choose' && parts[n - 1] === 'nonce.js') || parts[n - 1].startsWith('nonce-')) return true;
  return false;
}

/**
 * Is this path one the model must not write? Fails closed: a path that cannot be resolved is protected.
 * @param {unknown} filePath
 * @param {{ cwd?: string, env?: object }} [ctx]
 */
export function isProtectedPath(filePath, { cwd = process.cwd(), env = process.env } = {}) {
  if (typeof filePath !== 'string' || filePath === '' || filePath.includes('\0')) return true;
  try {
    const abs = path.resolve(cwd, filePath);
    if (matchesRecordPattern(abs)) return true;
    const real = realish(abs);
    if (matchesRecordPattern(real)) return true;
    for (const d of dataFolders(env)) {
      let dReal = d;
      try {
        dReal = realish(d);
      } catch {
        /* the folder does not exist yet: compare by name */
      }
      const absL = foldPath(abs, path.sep);
      const realL = foldPath(real, path.sep);
      for (const root of [foldPath(d, path.sep), foldPath(dReal, path.sep)]) if (absL === root || absL.startsWith(root + path.sep) || realL === root || realL.startsWith(root + path.sep)) return true;
    }
    // the directory itself, whatever the file is called: any path that resolves into a protected directory
    const ids = protectedIdentities(cwd, env);
    for (const start of [abs, real]) if (insideIdentity(start, ids)) return true;
    // fail closed: a name with control or non-ASCII characters that mentions the record folder or the data folder cannot be judged by its spelling
    const foldedAbs = foldPath(abs, path.sep);
    if (hasUnexpectedChars(abs) || hasUnexpectedChars(real)) {
      const names = ['willgt', ...dataFolders(env).map((d) => foldComponent(path.basename(d)))].filter(Boolean);
      const foldedReal = foldPath(real, path.sep);
      if (names.some((n) => foldedAbs.includes(n) || foldedReal.includes(n))) return true;
    }
    return false;
  } catch {
    return true;
  }
}

// ---- shell commands that write -----------------------------------------------------------------------------------

const OPERATOR_CHARS = new Set([';', '|', '&', '(', ')', '<', '>', '\n']);

/** Split a (normalised) command into simple commands of tokens; a redirect keeps its operator as its own token. */
function tokenize(command) {
  const commands = [[]];
  let cur = '';
  const flush = () => {
    if (cur !== '') commands[commands.length - 1].push(cur);
    cur = '';
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === ' ') {
      flush();
    } else if (ch === '>') {
      flush();
      let op = '>';
      while (command[i + 1] === '>' || command[i + 1] === '|' || command[i + 1] === '&') op += command[++i];
      commands[commands.length - 1].push(op);
    } else if (OPERATOR_CHARS.has(ch)) {
      flush();
      if (ch !== '<') commands.push([]);
    } else cur += ch;
  }
  flush();
  return commands.filter((c) => c.length > 0);
}

const INTERPRETERS = new Set(['python', 'python3', 'node', 'ruby', 'perl', 'php', 'sh', 'bash', 'zsh', 'deno', 'bun', 'osascript']);
const ALL_ARGS = new Set([
  'tee', 'truncate', 'rm', 'rmdir', 'touch', 'mv', 'shred', 'unlink', 'ln', 'chmod', 'chown', 'chgrp', // change or remove
  'tar', 'unzip', 'ditto', 'cpio', 'pax', '7z', // unpack into (-C, -d) a protected folder
  'vim', 'vi', 'nvim', 'ed', 'ex', 'nano', 'emacs', 'pico', 'micro', 'subl', 'code', 'open', // editors
]);
const FIND_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprintf', '-fls']);
const LAST_ARG = new Set(['cp', 'install', 'rsync']);
const WRAPPERS = new Set(['sudo', 'env', 'command', 'nohup', 'exec', 'time', 'nice']);

/** NAME=value at the start of a command (an environment assignment). */
function isAssignment(tok) {
  const eq = tok.indexOf('=');
  if (eq < 1 || eq > 80) return false;
  for (let i = 0; i < eq; i++) {
    const c = tok.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || c === 95 || (i > 0 && c >= 48 && c <= 57))) return false;
  }
  return true;
}

/** python3.11 -> python, node20 -> node (digits and dots at the end are dropped). */
function stripVersion(prog) {
  let end = prog.length;
  while (end > 0 && ((prog.charCodeAt(end - 1) >= 48 && prog.charCodeAt(end - 1) <= 57) || prog[end - 1] === '.')) end--;
  return prog.slice(0, end);
}

/** The folder itself (.willgt, .never-twice, the data folder), so `rm -rf .willgt` and `mv .willgt x` are seen. */
function protectedDirToken(token, markers) {
  let t = token; // tokens come from the folded command text
  while (t.length > 1 && t.endsWith('/')) t = t.slice(0, -1);
  const base = t.slice(t.lastIndexOf('/') + 1);
  return base === '.willgt' || base === '.never-twice' || markers.includes(t);
}

function protectedToken(token, markers) {
  const t = token; // tokens come from the folded command text (normalize), and the markers are folded too
  if (t.includes('.willgt/decisions') || t.endsWith('.reuse.yaml') || t.includes('.reuse.yaml') || t.includes('.never-twice') || t.includes('reuse-scan.yaml')) return true;
  if (t.includes('.willgt') || t.includes('nonce-') || t.includes('issue-nonce')) return true;
  if (t.includes('events.jsonl') || t.includes('never-twice.json') || /events-[0-9]+\.jsonl/.test(t)) return true; // the event log, its closed files, and the project's guard setting
  return markers.some((m) => t.includes(m));
}

// ---- the read-only allowlist: with a protected token on the line, any other program is refused ----------------

const READERS = new Set(['cat', 'ls', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'diff', 'cmp', 'stat', 'file']);
const GIT_OK = new Set(['status', 'diff', 'log', 'show', 'add', 'commit', 'rev-parse', 'ls-files', 'blame']);
const FIND_WRITES = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls']);

/** One simple command (tokens, already folded) that only reads. Everything not named here is not read-only. */
function readOnlyCommand(tokens) {
  let i = 0;
  while (i < tokens.length && isAssignment(tokens[i])) i++;
  if (i >= tokens.length) return true;
  const prog = tokens[i].includes('/') ? tokens[i].slice(tokens[i].lastIndexOf('/') + 1) : tokens[i];
  const args = tokens.slice(i + 1);
  if (READERS.has(prog)) {
    if (prog === 'rg' && args.some((a) => a.startsWith('--pre'))) return false; // runs a program
    if (prog === 'file' && args.some((a) => a === '-c' || a === '-C')) return false; // writes a compiled file
    return true;
  }
  if (prog === 'echo' || prog === 'printf') return !args.some((a) => a.startsWith('>'));
  if (prog === 'find') return !args.some((a) => FIND_WRITES.has(a));
  if (prog === 'git') {
    let k = 0;
    while (k < args.length && args[k].startsWith('-')) {
      if (args[k] === '-c' || args[k].startsWith('--exec-path') || args[k].startsWith('--git-dir') || args[k].startsWith('--work-tree') || args[k].startsWith('--namespace')) return false;
      k += args[k] === '-C' ? 2 : 1;
    }
    return GIT_OK.has(args[k]) && !args.some((a) => a.startsWith('--output'));
  }
  return launcherCall(prog, args);
}

/** The plugin's own launcher: sh .../bin/run check|end ... (the two commands the AI runs). */
function launcherCall(prog, args) {
  if (prog !== 'sh' && prog !== 'bash') return false;
  const rest = args.filter((a) => !a.startsWith('-'));
  return rest.length >= 2 && (rest[0] === 'run' || rest[0].endsWith('/run')) && (rest[1] === 'check' || rest[1] === 'end');
}

/** A token that names a nonce file (a read of the proof-of-person files is refused too). */
function namesNonceFile(tokens) {
  return tokens.some((t) => t.includes('nonce-') && (t.includes('/') || t.endsWith('.json')));
}

/**
 * Does this shell command write to the reuse record, the data folder or the migrated scan? Reading (cat, grep, git add,
 * git diff, cp from the record) is allowed.
 */
export function bashWritesProtected(command, { env = process.env } = {}) {
  if (typeof command !== 'string') return false;
  const markers = dataFolders(env).map((d) => foldString(d));
  const normalized = normalize(command);
  const wholeHasMarker = protectedToken(normalized, markers);
  const hasBacktick = command.includes('`'); // the quotes are removed before tokenising, so a backtick substitution is noted here
  const commands = tokenize(normalized);
  const wholeHasDir = commands.some((c) => c.some((t) => protectedDirToken(t, markers)));
  if (commands.some((c) => namesNonceFile(c))) return true;
  // a protected name on the line: every program on it must be a read-only one (also after a pipe, ;, && or $( )
  if (wholeHasMarker || wholeHasDir) for (const tokens of commands) if (!readOnlyCommand(tokens)) return true;
  for (const tokens of commands) {
    let i = 0;
    while (i < tokens.length && (isAssignment(tokens[i]) || WRAPPERS.has(path.basename(tokens[i])))) {
      const wrapper = WRAPPERS.has(path.basename(tokens[i]));
      i++;
      while (wrapper && i < tokens.length && tokens[i].startsWith('-')) i++; // env -i python ...
    }
    const prog = path.basename(tokens[i] || '');
    const progBase = stripVersion(prog);
    const args = tokens.slice(i + 1);
    // redirects: > >> >| &> followed by a protected target, or by a name built with $ (a variable or a command substitution)
    for (let k = 0; k < tokens.length - 1; k++) {
      if (!tokens[k].startsWith('>')) continue;
      if (protectedToken(tokens[k + 1], markers) || (wholeHasMarker && (tokens[k + 1].includes('$') || hasBacktick))) return true;
    }
    if (launcherCall(prog, args)) continue; // the launcher's own check and end steps: the older rules below are for interpreters running other code
    // an interpreter running code that names a protected path anywhere in the command (the code may sit inside quotes and parentheses)
    if ((INTERPRETERS.has(progBase) || INTERPRETERS.has(prog)) && wholeHasMarker) return true;
    // xargs builds a command from its input: with a protected path anywhere in the line it is refused
    if (prog === 'xargs' && (wholeHasMarker || wholeHasDir)) return true;
    const anyProtected = args.some((a) => protectedToken(a, markers) || protectedDirToken(a, markers));
    if (!anyProtected) continue;
    if (prog === 'find' && args.some((a) => FIND_ACTIONS.has(a))) return true;
    if (ALL_ARGS.has(prog)) return true;
    if (LAST_ARG.has(prog) && protectedToken(args[args.length - 1] || '', markers)) return true;
    if (INTERPRETERS.has(progBase) || INTERPRETERS.has(prog)) return true;
    if ((prog === 'sed' || prog === 'perl' || prog === 'ruby' || prog === 'awk' || prog === 'gawk') && args.some((a) => (a.startsWith('-') && !a.startsWith('--') && a.includes('i')) || a === 'inplace' || a === '--in-place' || a.startsWith('--in-place'))) return true;
    if (prog === 'dd' && args.some((a) => a.startsWith('of=') && protectedToken(a.slice(3), markers))) return true;
    if (prog === 'git' && args.some((a) => ['checkout', 'restore', 'apply', 'am', 'mv', 'rm', 'reset', 'clean', 'stash'].includes(a))) return true;
  }
  return false;
}

/**
 * The hook's decision for one tool call.
 * @param {{ tool_name?: string, tool_input?: object }} input
 * @param {{ cwd?: string, env?: object, bashDeny?: (cmd: string) => { deny: boolean, reason?: string } }} ctx
 * @returns {{ deny: boolean, reason?: string }}
 */
export function checkToolCall(input, ctx = {}) {
  const name = input && typeof input.tool_name === 'string' ? input.tool_name : '';
  const ti = input && input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  if (WRITE_TOOLS.includes(name)) {
    const target = name === 'NotebookEdit' ? ti.notebook_path : ti.file_path;
    return isProtectedPath(target, ctx) ? { deny: true, reason: PATH_DENY_REASON } : { deny: false };
  }
  if (name === 'Read') {
    const f = typeof ti.file_path === 'string' ? foldString(ti.file_path) : '';
    return f.includes('nonce-') ? { deny: true, reason: PATH_DENY_REASON } : { deny: false };
  }
  if (name === 'Bash' || name === '') {
    const cmd = ti.command;
    const first = ctx.bashDeny ? ctx.bashDeny(cmd) : { deny: false };
    if (first.deny) return first;
    if (bashWritesProtected(cmd, ctx)) return { deny: true, reason: PATH_DENY_REASON };
  }
  return { deny: false };
}
