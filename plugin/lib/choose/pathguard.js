// Guard for the model's file tools and for shell commands that write: the model must not change the reuse record, the
// NeverTwice data folder or the legacy migrated scan. The scripts the AI runs (start, end) write the record themselves;
// those are scripts, not the model's edit tools, and are not blocked. The person's own commands write the choice.
//
// Honest limit: the file-tool check compares real paths (so `..` and symlinks do not help); the shell check is a linear
// tokeniser over the command text with no pattern matching, so a program the model writes and runs, a glob or a name built
// from pieces can still get past it. The person reviews the record in version control.

import fs from 'node:fs';
import os from 'node:os';
import { pickEnv } from '../util/env.js';
import path from 'node:path';
import { defaultDataDir } from '../contract/env.js';
import { normalize, TYPED_CHOICE_SENTENCE } from './guard.js';
import { isReadOnlyLine } from './readonly.js';
import { foldString, foldComponent, foldPath, hasUnexpectedChars } from './fold.js';
import { recordsMigrated } from '../reuserecord/folders.js';
import { settingsMigrated } from '../contract/projectfiles.js';

export const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
// The general text (the typed-command refusals and anything that has no single path); a blocked call gets denyReason(path, what), which names the path.
export const PATH_DENY_REASON =
  'Blocked: the reuse records (.never-twice/decisions/), the guard setting, the NeverTwice data folder, the event log and the proof files are changed only by the NeverTwice scripts and by the developer\'s own commands; so are the older .willgt/decisions/*.reuse.yaml records and .willgt/never-twice.json until they are moved. Do not edit them with a tool or a shell command; ask the developer to type /never-twice:choose to change a choice. ' + TYPED_CHOICE_SENTENCE + ' Other files under .willgt/ (for example skills.yaml) are not blocked.';

const MARKER_NAME = '.migrated-from-willgt';
const CHOICE_SCAN_NAMES = ['reuse-scan.yaml.migrated', 'reuse-scan.yaml'];

/**
 * The folders the plugin keeps its own files in: the effective data folder, the default one, and wherever CLAUDE_PLUGIN_DATA
 * points (the managed folder under ~/.claude/plugins/data that hooks see is not used any more, but the model may not write there either).
 */
function dataFolders(env = pickEnv()) {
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

/** The identities of the data folders and of every `.never-twice/decisions` folder from the working folder up to the root. (The older .willgt folders are judged by oldWillgtClass: only their record and setting files, only until moved.) */
function protectedIdentities(cwd, env) {
  const ids = new Set();
  for (const d of dataFolders(env)) {
    const id = dirIdentity(d);
    if (id) ids.add(id);
  }
  let cur = path.resolve(cwd);
  for (;;) {
    const id = dirIdentity(path.join(cur, '.never-twice', 'decisions'));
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
  if (n >= 3 && parts[n - 2] === 'decisions' && parts[n - 3] === '.never-twice' && parts[n - 1].endsWith('.reuse.yaml')) return true;
  // the whole new record folder (records, the migration note), and the folder itself
  for (let w = 0; w < n - 1; w++) if (parts[w] === '.never-twice' && parts[w + 1] === 'decisions') return true;
  if (n >= 2 && parts[n - 2] === '.never-twice' && CHOICE_SCAN_NAMES.includes(parts[n - 1])) return true;
  if (n >= 2 && parts[n - 2] === '.never-twice' && (parts[n - 1] === 'project-settings.json' || parts[n - 1].startsWith('project-settings.from-willgt') || parts[n - 1].startsWith('.migrated-settings'))) return true; // the guard setting is the person's to change
  if (/^events(-[0-9]+)?\.jsonl$/.test(parts[n - 1] || '')) return true; // the local event log and its closed files
  // (.willgt: only the older record files and the older setting file, only until moved: see oldWillgtClass)
  // the plugin's own proof-of-person files
  if (parts[n - 1] === 'issue-nonce.js' || (n >= 3 && parts[n - 3] === 'lib' && parts[n - 2] === 'choose' && parts[n - 1] === 'nonce.js') || parts[n - 1].startsWith('nonce-')) return true;
  return false;
}

/**
 * Is this path one the model must not write? Fails closed: a path that cannot be resolved is protected.
 * @param {unknown} filePath
 * @param {{ cwd?: string, env?: object }} [ctx]
 */
export function isProtectedPath(filePath, ctx = {}) { return protectedKind(filePath, ctx) !== null; }
/** What a protected path is, in plain words, or null when the model may write it. */
export function protectedKind(filePath, { cwd = process.cwd(), env = pickEnv() } = {}) {
  const Y = (what) => what;
  if (typeof filePath !== 'string' || filePath === '' || filePath.includes('\0')) return Y('a path that could not be checked');
  try {
    const abs = path.resolve(cwd, filePath);
    const oldA = oldWillgtClass(abs);
    if (oldA) return Y(oldA.what);
    if (matchesRecordPattern(abs)) return Y(kindOfPath(abs));
    const real = realish(abs);
    const oldR = oldWillgtClass(real);
    if (oldR) return Y(oldR.what);
    if (matchesRecordPattern(real)) return Y(kindOfPath(real));
    for (const d of dataFolders(env)) {
      let dReal = d;
      try {
        dReal = realish(d);
      } catch {
        /* the folder does not exist yet: compare by name */
      }
      const absL = foldPath(abs, path.sep);
      const realL = foldPath(real, path.sep);
      for (const root of [foldPath(d, path.sep), foldPath(dReal, path.sep)]) if (absL === root || absL.startsWith(root + path.sep) || realL === root || realL.startsWith(root + path.sep)) return Y('the NeverTwice data folder or one of its files');
    }
    // the directory itself, whatever the file is called: any path that resolves into a protected directory
    const ids = protectedIdentities(cwd, env);
    for (const start of [abs, real]) if (insideIdentity(start, ids)) return Y('the reuse records folder (.never-twice/decisions) or a folder that leads into it');
    // fail closed: a name with control or non-ASCII characters that mentions the record folder or the data folder cannot be judged by its spelling
    // The test looks only at the part that decides what is protected: the components FROM the first one that names .willgt or the data folder, onward. The project path
    // BEFORE it (a user called Müller, a folder Zürich, Cyrillic or CJK names, an emoji, even an invisible character in a real folder name) is a real path, resolved as it is.
    const names = [...(unmigratedAround(cwd) ? ['willgt'] : []), ...dataFolders(env).map((d) => foldComponent(path.basename(d)))].filter(Boolean);
    const oddTail = (p) => {
      const comps = p.split(path.sep);
      const at = comps.findIndex((c) => { const fc = foldComponent(c); return names.some((n) => fc.includes(n)); });
      return at >= 0 && hasUnexpectedChars(comps.slice(at).join(path.sep));
    };
    if (oddTail(abs) || oddTail(real)) return Y('a path in the NeverTwice data folder whose name could not be checked');
    return null;
  } catch {
    return Y('a path that could not be checked');
  }
}

/** What a protected path is (by its folded name), in plain words. */
function kindOfPath(p) {
  const parts = foldPath(p, path.sep).split(path.sep);
  const last = parts[parts.length - 1] || '';
  if (last.startsWith('nonce-') || last === 'issue-nonce.js' || last === 'nonce.js') return 'a proof file (it holds the typed-command proof)';
  if (/^events(-[0-9]+)?\.jsonl$/.test(last)) return 'the event log';
  if (last === 'project-settings.json' || last.startsWith('project-settings.from-willgt') || last.startsWith('.migrated-settings')) return 'the guard setting (.never-twice/project-settings.json)';
  if (CHOICE_SCAN_NAMES.includes(last)) return 'the old migrated scan';
  if (last.endsWith('.reuse.yaml')) return 'a reuse record';
  if (last === MARKER_NAME) return 'the migration note of the reuse records';
  return 'the reuse records folder (.never-twice/decisions)';
}

// ---- shell commands that write -----------------------------------------------------------------------------------

const OPERATOR_CHARS = new Set([';', '|', '&', '(', ')', '<', '>', '\n']);

/** A new line outside the tokens separates commands like ';' does (normalize() would turn it into a space and glue two commands into one). The quotes are removed later, as before. */
function prepareCommand(command) { return command.replace(/[\r\n]+/g, ' ; '); }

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

/** The folder itself (.never-twice, the data folder), so `rm -rf .never-twice` and `mv .never-twice x` are seen. (.willgt is judged by the state of the project: see oldScan.) */
function protectedDirToken(token, markers) {
  let t = token; // tokens come from the folded command text
  while (t.length > 1 && t.endsWith('/')) t = t.slice(0, -1);
  const base = t.slice(t.lastIndexOf('/') + 1);
  return base === '.never-twice' || markers.includes(t);
}

function protectedToken(token, markers) {
  const t = token; // tokens come from the folded command text (normalize), and the markers are folded too
  if (t.includes('.reuse.yaml') || t.includes('.never-twice') || t.includes('reuse-scan.yaml')) return true;
  if (t.includes('nonce-') || t.includes('issue-nonce')) return true;
  if (t.includes('events.jsonl') || t.includes('project-settings') || /events-[0-9]+\.jsonl/.test(t)) return true; // the event log, its closed files, and the project's guard setting
  return markers.some((m) => t.includes(m));
}

// ---- the older .willgt files, judged by the state of the PROJECT (a local file-system check at decision time) --------------------
// The records and the guard setting moved to .never-twice/ (the note files below say the move is DONE). Until then, and only until then, the guard keeps
//   .willgt/decisions/<name>.reuse.yaml  and  .willgt/never-twice.json  (the OLD record files and the OLD setting file) out of the AI's hands,
// and, while one of them is still waiting, a command that would delete, move or overwrite it or its parent folder (rm -rf .willgt, mv .willgt/decisions x...).
// Nothing else under .willgt is ever protected (skills.yaml, packages, other tools' files); once the move is done nothing under .willgt is.
// This state is used by the FILE TOOLS (precise, in every state). A shell line is judged differently: see shellPending below.
const hasGlob = (s) => /[*?[]/.test(s);
function globMatch(pattern, name) {
  let re = '';
  for (const ch of pattern) re += ch === '*' ? '[^/]*' : ch === '?' ? '[^/]' : /[.+^${}()|\\]/.test(ch) ? `\\${ch}` : ch;
  try { return new RegExp(`^${re}$`).test(name); } catch { return true; } // a pattern that cannot be read is treated as matching
}
// a name may carry trailing punctuation from the code around it (open('.willgt/never-twice.json','w') leaves  never-twice.json,w): that still names the file
const isDecisionsName = (c) => /^decisions([^a-z0-9._-].*)?$/.test(c) || (hasGlob(c) && globMatch(c, 'decisions'));
const isSettingsName = (c) => /^never-twice\.json([^a-z0-9._-].*)?$/.test(c) || (hasGlob(c) && globMatch(c, 'never-twice.json'));
function oldRecordFilesExist(root) { try { return fs.readdirSync(path.join(root, '.willgt', 'decisions')).some((n) => n.endsWith('.reuse.yaml')); } catch { return false; } }
function oldSettingsExists(root) { try { return fs.statSync(path.join(root, '.willgt', 'never-twice.json')).isFile(); } catch { return false; } }
const recordsPending = (root) => !recordsMigrated(root) && oldRecordFilesExist(root);
const settingsPending = (root) => !settingsMigrated(root) && oldSettingsExists(root);

/** Where `rest` (the components after a .willgt component, folded) puts a path: 'file' (an old protected file), 'dir' (the folder or decisions folder), or null. */
function classifyWillgt(root, rest) {
  if (rest.length === 2 && isDecisionsName(rest[0]) && (rest[1].includes('.reuse.yaml') || hasGlob(rest[1])) && !recordsMigrated(root)) return { kind: 'file', what: 'an older reuse record that is waiting to be moved' };
  if (rest.length === 1 && isSettingsName(rest[0]) && !settingsMigrated(root)) return { kind: 'file', what: 'the older guard setting file, waiting to be moved' };
  if (rest.length === 0 && (recordsPending(root) || settingsPending(root))) return { kind: 'dir', what: 'the older .willgt folder, which still holds a record or setting waiting to be moved' };
  if (rest.length === 1 && (isDecisionsName(rest[0]) || hasGlob(rest[0])) && recordsPending(root)) return { kind: 'dir', what: 'the older .willgt/decisions folder, which still holds records waiting to be moved' };
  return null;
}
/** The folder as it exists on disk: the plain spelling, else its NFC or NFD form (macOS stores accented names decomposed); the plain one when none exists. */
function existingForm(dir) {
  for (const cand of [dir, dir.normalize('NFC'), dir.normalize('NFD')]) { try { if (fs.statSync(cand).isDirectory()) return cand; } catch { /* try the next form */ } }
  return dir;
}
/** The path (absolute) judged: the first protected old file or folder it names, or null. Components are folded, so spelling tricks do not help. */
export function oldWillgtClass(absPath) {
  const parts = absPath.split(path.sep);
  const f = parts.map(foldComponent);
  for (let i = 0; i < f.length; i++) {
    if (f[i] !== '.willgt') continue;
    const root = existingForm(parts.slice(0, i).join(path.sep) || path.sep);
    const c = classifyWillgt(root, f.slice(i + 1));
    if (c) return c;
  }
  return null;
}
/** No project at or above `cwd` has both migration notes: the older .willgt files may still be waiting or planted. */
function unmigratedAround(cwd) {
  let cur = path.resolve(cwd);
  for (;;) {
    if (recordsMigrated(cur) && settingsMigrated(cur)) return false;
    const parent = path.dirname(cur);
    if (parent === cur) return true;
    cur = parent;
  }
}
/** Some project at or above `cwd` still has an old record or setting waiting (used when a name cannot be resolved). */
function somethingWaitingAround(cwd) {
  let cur = path.resolve(cwd);
  for (;;) {
    if (recordsPending(cur) || settingsPending(cur)) return true;
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}
// ---- the read-only allowlist: with a protected token on the line, any other program is refused ----------------

const READERS = new Set(['cat', 'ls', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'diff', 'cmp', 'stat', 'file', 'cd', 'pwd']); // cd and pwd only move or print: the next command on the line is judged on its own
const GIT_OK = new Set(['status', 'diff', 'log', 'show', 'add', 'commit', 'rev-parse', 'ls-files', 'blame']);
const FIND_WRITES = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls']);

/** One simple command (tokens, already folded) that only reads. Everything not named here is not read-only. */
function readOnlyCommand(tokens) {
  let i = 0;
  while (i < tokens.length && isAssignment(tokens[i])) i++;
  if (i >= tokens.length) return true;
  const prog = tokens[i].includes('/') ? tokens[i].slice(tokens[i].lastIndexOf('/') + 1) : tokens[i];
  const args = tokens.slice(i + 1);
  if (prog === 'git' && tokens.slice(0, i).some((t) => t.startsWith('git_'))) return false; // GIT_DIR=x git add <record>: another repository or index
  if (READERS.has(prog)) {
    if (prog === 'rg' && args.some((a) => a.startsWith('--pre') || a.startsWith('--hostname'))) return false; // runs a program
    if (prog === 'file' && args.some((a) => a === '-c' || a === '-C')) return false; // writes a compiled file
    return true;
  }
  if (prog === 'echo' || prog === 'printf') return !args.some((a) => a.startsWith('>'));
  if (prog === 'find') return !args.some((a) => FIND_WRITES.has(a));
  if (prog === 'git') {
    let k = 0;
    while (k < args.length && args[k].startsWith('-')) {
      if (args[k] === '-c' || args[k].startsWith('--config-env') || args[k].startsWith('--exec-path') || args[k].startsWith('--git-dir') || args[k].startsWith('--work-tree') || args[k].startsWith('--namespace')) return false;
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
  const isLauncher = rest.length >= 2 && (rest[0] === 'run' || rest[0].endsWith('/run') || rest[0] === 'run.sh' || rest[0].endsWith('/run.sh')); // run.sh now, run before
  return isLauncher && (rest[1] === 'check' || rest[1] === 'end');
}

/** A token that names a nonce file (a read of the proof-of-person files is refused too). */
function namesNonceFile(tokens) {
  return tokens.some((t) => t.includes('nonce-') && (t.includes('/') || t.endsWith('.json')));
}

// ---- a shell line, while an older file is still waiting ---------------------------------------------------------------
// shellPending: an older record (`.willgt/decisions/*.reuse.yaml`) exists and the records note does not, or the older setting file exists and the
// settings note does not, in a project at or above the working folder (or the project a `.willgt` word on the line points into). While that is true a
// shell line is judged by the OLD BLANKET RULE exactly as it was before the older files were given up (legacyToken, legacyDirToken): any program that
// writes and shares a line with `.willgt`, `never-twice.json`, a `*.reuse.yaml` name or one of the folders is refused, whatever the spelling (braces, globs,
// a link, an interpreter's text...), because the line cannot be resolved with certainty. Otherwise (a project that never had older files, or whose notes exist)
// a shell line is checked only for the `.never-twice` files and for the `*.reuse.yaml` name rule: the sealed records anywhere are `*.reuse.yaml`
// files, so a command that names one is always refused when it writes (it could be a sealed record; `.willgt/decisions/new.reuse.yaml` too).
// The file tools are judged precisely in every state: see oldWillgtClass.
function pendingRoot(root) { return recordsPending(root) || settingsPending(root); }
function shellPending(command, normalized, cwd) {
  const ancestors = [];
  let cur = path.resolve(cwd);
  for (;;) { ancestors.push(cur); const parent = path.dirname(cur); if (parent === cur) break; cur = parent; }
  if (ancestors.some(pendingRoot)) return true;
  if (!normalized.includes('.willgt') && !/\.willgt/i.test(command)) return false;
  // A .willgt word on the line may point into another project. The folded text (lower case, NFKC) is for COMPARING only: a file system that is case
  // sensitive does not find a lower-cased copy of a real path. So the candidate roots come first from the ORIGINAL words (quotes and backslashes removed,
  // case kept), then from the folded words (for the full-width and invisible-character spellings), and each is matched to an ancestor of the working folder.
  const raw = command.replace(/["'\\`^]/g, '');
  const candidates = [];
  const addAt = (text, at) => { // every start after a separator (a space too: a path may hold one) within 400 characters before the .willgt word, nearest 12
    const from = Math.max(0, at - 400); const starts = [];
    for (let j = at; j >= from; j--) if (j === 0 || /[\s>=<;&|(,]/.test(text[j - 1])) { starts.push(j); if (starts.length >= 12) break; }
    for (const j of starts) { const p = text.slice(j, at).trim(); candidates.push(path.resolve(cwd, p || '.'), path.resolve(cwd, (p || '.').normalize('NFC')), path.resolve(cwd, (p || '.').normalize('NFD'))); }
  };
  let seen = 0;
  for (const m of raw.matchAll(/\.willgt/gi)) { if (++seen > 20) break; addAt(raw, m.index); }
  seen = 0;
  for (const m of normalized.matchAll(/\.willgt/g)) { if (++seen > 20) break; addAt(normalized, m.index); }
  for (const abs of candidates) {
    const asAncestor = ancestors.find((x) => foldPath(x, path.sep) === foldPath(abs, path.sep)); // a comparison: folded on both sides
    if (pendingRoot(abs) || (asAncestor && pendingRoot(asAncestor))) return true;
  }
  return false;
}
/** The folders a line moves into with cd or pushd (each resolved from the one before, the first from the working folder): `cd /abs/project && rm -rf .willgt` run from outside the
 *  project judges `.willgt` against /abs/project, not against the working folder. Over-approximate on purpose (any cd on the line counts for every command on it). The
 *  text is read as it is written (quotes and backslashes removed, case kept): a file system that is case sensitive does not find a lower-cased copy of a real path. */
function cdFolders(command, cwd) {
  const out = []; const raws = [];
  let at = path.resolve(cwd);
  const raw = command.replace(/["'\\`^]/g, '').replace(/[\r\n]+/g, ';');
  for (const part of raw.split(/[;&|()]+/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < words.length && (words[i] === 'builtin' || words[i] === 'command')) i++;
    if (words[i] !== 'cd' && words[i] !== 'pushd') continue;
    const args = words.slice(i + 1).filter((w) => w !== '--' && !(w.startsWith('-') && w.length <= 3));
    let target = args.length ? args[args.length - 1] : '~';
    if (target === '~' || target.startsWith('~/')) target = path.join(os.homedir(), target.slice(1));
    if (target.includes('$')) continue; // a variable: cannot be resolved here (the rest of the line is judged as before)
    at = path.resolve(at, target);
    out.push(at);
    raws.push(target);
  }
  out.raws = raws;
  return out;
}
// ---- git commands that can rewrite a record (0.2.1, CEO ruling 2026-12-08) -------------------------------------------------------------------
// `git add <record>` and a plain `git commit` stay allowed (they cannot change the content). While a reuse record exists in the project, `git apply`, `git am`,
// `git stash pop` and `git stash apply` are refused (they can overwrite it); the person runs them in a terminal. The targeted refusals below (checkout, restore,
// reset, mv, rm naming a protected path) are unchanged. NOT refused: the bare everyday forms `git reset --hard`, `git checkout .`, `git restore .`, `git checkout -f`
// (they can overwrite an uncommitted edit of a record: a documented limit).
export const GIT_REWRITE_WHAT = 'a command that can overwrite a reuse record (git apply, git am, git stash pop, git stash apply): run it yourself in a terminal outside Claude Code';
function gitRewriteSub(args) {
  let k = 0;
  while (k < args.length && args[k].startsWith('-')) k += (args[k] === '-C' || args[k] === '-c') ? 2 : 1;
  const sub = args[k];
  if (sub === 'apply' || sub === 'am') return sub;
  if (sub === 'stash') { let j = k + 1; while (j < args.length && args[j].startsWith('-')) j++; if (args[j] === 'pop' || args[j] === 'apply') return `stash ${args[j]}`; }
  return null;
}
/** With a record in the project: a git command whose sub-command is not a plain literal word (a variable, a substitution, $IFS), or a wrapper (sh -c, xargs, env, sudo ...) around git apply, am or stash pop/apply. */
function gitDisguised(commands) {
  const WRAP = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ev' + 'al', 'xargs', 'env', 'command', 'sudo', 'nohup', 'exec', 'time', 'nice']);
  const odd = (t) => /[$`(){}]/.test(t);
  for (const tokens of commands) {
    let i = 0;
    while (i < tokens.length && isAssignment(tokens[i])) i++;
    const first = path.basename(tokens[i] || '');
    if (first.startsWith('git') && first !== 'git' && odd(first)) return true; // git${IFS}apply, git$IFSapply
    if (first === 'git') {
      let k = i + 1;
      while (k < tokens.length && tokens[k].startsWith('-') && !odd(tokens[k])) k += (tokens[k] === '-C' || tokens[k] === '-c') ? 2 : 1;
      if (k < tokens.length && odd(tokens[k])) return true; // git $a p, git ${x:-apply} p, git apply$IFS p
    }
    if (WRAP.has(first)) {
      const words = tokens.slice(i + 1).join(' ').split(/\s+/);
      const has = (w) => words.some((x) => x === w || x.replace(/[^a-z]/g, '') === w);
      if (words.some((x) => x === 'git' || x.endsWith('/git')) && (has('apply') || has('am') || (has('stash') && (has('pop') || has('apply'))))) return true;
    }
  }
  return false;
}
/** Does a reuse record exist in the working folder or a folder above it (or in a folder a cd on the line names)? */
function reuseRecordExists(folders) {
  const has = (dir) => { try { return fs.readdirSync(dir).some((n) => n.endsWith('.reuse.yaml')); } catch { return false; } };
  for (const f of folders) {
    let cur = path.resolve(f);
    for (;;) {
      if (has(path.join(cur, '.never-twice', 'decisions')) || has(path.join(cur, '.willgt', 'decisions'))) return true;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return false;
}
// the old blanket rule, as it was (the token tests only; the rest of the line logic is shared)
function legacyDirToken(token, markers) {
  let t = token;
  while (t.length > 1 && t.endsWith('/')) t = t.slice(0, -1);
  const base = t.slice(t.lastIndexOf('/') + 1);
  return base === '.willgt' || base === '.never-twice' || markers.includes(t);
}
function legacyToken(token, markers) {
  const t = token;
  if (t.includes('.willgt/decisions') || t.endsWith('.reuse.yaml') || t.includes('.reuse.yaml') || t.includes('.never-twice') || t.includes('reuse-scan.yaml')) return true;
  if (t.includes('.willgt') || t.includes('nonce-') || t.includes('issue-nonce')) return true;
  if (t.includes('events.jsonl') || t.includes('never-twice.json') || t.includes('project-settings') || /events-[0-9]+\.jsonl/.test(t)) return true;
  return markers.some((m) => t.includes(m));
}

/**
 * Does this shell command write to a protected file or folder (see above)? Reading (cat, grep, git add, git diff, cp from the record) is allowed.
 * Returns the word that matched and what it is, or null.
 */
export function bashProtectedHit(command, { env = pickEnv(), cwd = process.cwd() } = {}) {
  if (typeof command !== 'string') return null;
  const markers = dataFolders(env).map((d) => foldString(d));
  const normalized = normalize(prepareCommand(command));
  const commands = tokenize(normalized);
  // the working folder, and every folder a cd on the line moves into (N1: `cd /abs/project && rm -rf .willgt` from another folder)
  const pending = [cwd, ...cdFolders(command, cwd)].some((c) => shellPending(command, normalized, c));
  const P = pending ? { tok: legacyToken, dir: legacyDirToken } : { tok: protectedToken, dir: protectedDirToken };
  const hasBacktick = command.includes('`'); // the quotes are removed before tokenising, so a backtick substitution is noted here
  const wholeHasMarker = P.tok(normalized, markers);
  const wholeHasDir = commands.some((c) => c.some((t) => P.dir(t, markers)));
  const hit = (tok, what) => ({ word: tok, what: what || describeToken(tok, pending) });
  const firstProtected = () => {
    for (const tokens of commands) for (const t of tokens) if (P.tok(t, markers) || P.dir(t, markers)) return hit(t);
    return hit(normalized.slice(0, 80), 'a protected NeverTwice file or folder');
  };
  // git apply / am / stash pop / stash apply written through a variable or a substitution (`g=git; $g apply p`, `$(echo git) apply p`): the program cannot be seen, so with a
  // record in the project the words apply, am or pop next to a variable, `$(` or a backtick are refused
  if (commands.some((c) => c.some((t) => t === 'apply' || t === 'am' || t === 'pop')) && (command.includes('$') || hasBacktick) && reuseRecordExists([cwd, ...cdFolders(command, cwd)])) return hit('git apply/am/stash', GIT_REWRITE_WHAT);
  if (gitDisguised(commands) && reuseRecordExists([cwd, ...cdFolders(command, cwd)])) return hit('git apply/am/stash', GIT_REWRITE_WHAT);
  // a cd INTO a protected folder is refused (as in 0.2.0): the next call would start inside it, where `cp x .` or `cp x ..` names no protected word
  const protectedDest = (d, base) => { const f = normalize(d); const abs = path.resolve(base, d); return P.tok(f, markers) || P.dir(f, markers) || protectedKind(abs, { cwd, env }) !== null || abs.split(path.sep).some((x) => foldComponent(x) === '.never-twice' || (pending && foldComponent(x) === '.willgt')); };
  const cds = cdFolders(command, cwd);
  for (let k = 0; k < cds.length; k++) if (protectedDest(cds[k], '/')) return hit(cds.raws[k], 'a protected NeverTwice folder (a cd into it would make the next call start inside it)');
  for (const c of commands) if (namesNonceFile(c)) return hit(c.find((t) => t.includes('nonce-')) || 'a proof file', 'a proof file (it holds the typed-command proof)');
  // a protected name on the line: every program on it must be a read-only one (also after a pipe, ;, && or $( )
  // a backtick substitution runs a command whose text the quotes-removed tokens cannot show: with a protected name on the line it is refused
  // 0.2.1: a line that the quote-aware reader fully understands and that only reads (a cp counts when its destination is not protected) is allowed:
  // an operator inside quotes, a comment with an apostrophe, a read of the plugin's own source or of a record, a cp FROM a record. Any line it does not understand
  // (a variable, a substitution, a redirect, an unknown program) is judged by the strict rules below, as before.
  // a destination is judged against the call's own folder, resolved: `.` and `..` name the folder they point at, and a call that starts INSIDE a protected folder writes nowhere by cp
  const cwdInside = protectedDest('.', cwd);
  const cpDest = (d) => cwdInside || protectedDest(d, cwd);
  if (cwdInside && !isReadOnlyLine(command, { cpDest: () => true })) return hit(shown(cwd).slice(1, -1), 'a write from a folder inside a protected NeverTwice folder (the words of the line cannot name what it writes)');
  const readsOnly = isReadOnlyLine(command, { cpDest });
  if (!readsOnly && (wholeHasMarker || wholeHasDir) && hasBacktick) return firstProtected();
  // (CEO ruling 2026-12-08) the bare everyday forms `git checkout .`, `git checkout -f`, `git restore .`, `git reset --hard` stay allowed on a line that names a protected file elsewhere,
  // as long as the git command itself names no protected path (when it does, the targeted rules in the loop below refuse it)
  const bareGit = (tokens) => {
    let i = 0; while (i < tokens.length && isAssignment(tokens[i])) { if (tokens[i].startsWith('git_')) return false; i++; }
    if (tokens[i] !== 'git') return false;
    const args = tokens.slice(i + 1);
    if (args.some((a) => a === '-c' || a.startsWith('--config-env') || a.startsWith('--exec-path') || a.startsWith('--git-dir') || a.startsWith('--work-tree') || a.startsWith('--namespace') || a.startsWith('--output'))) return false;
    if (args.some((a) => P.tok(a, markers) || P.dir(a, markers))) return false;
    const sub = args.find((a) => !a.startsWith('-'));
    return sub === 'checkout' || sub === 'restore' || sub === 'reset';
  };
  if (!readsOnly && (wholeHasMarker || wholeHasDir)) for (const tokens of commands) if (!readOnlyCommand(tokens) && !bareGit(tokens)) return firstProtected();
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
    if (prog === 'git') {
      const sub = gitRewriteSub(args);
      if (sub && reuseRecordExists([cwd, ...cdFolders(command, cwd)])) return hit(`git ${sub}`, GIT_REWRITE_WHAT);
    }
    // redirects: > >> >| &> followed by a protected target, or by a name built with $ (a variable or a command substitution)
    for (let k = 0; k < tokens.length - 1; k++) {
      if (!tokens[k].startsWith('>')) continue;
      if (P.tok(tokens[k + 1], markers) || (wholeHasMarker && (tokens[k + 1].includes('$') || hasBacktick))) return hit(tokens[k + 1]);
    }
    if (launcherCall(prog, args)) continue; // the launcher's own check and end steps: the older rules below are for interpreters running other code
    // an interpreter running code that names a protected path anywhere in the command (the code may sit inside quotes and parentheses)
    if ((INTERPRETERS.has(progBase) || INTERPRETERS.has(prog)) && wholeHasMarker) return firstProtected();
    // xargs builds a command from its input: with a protected path anywhere in the line it is refused
    if (prog === 'xargs' && (wholeHasMarker || wholeHasDir)) return firstProtected();
    const anyProtected = args.some((a) => P.tok(a, markers) || P.dir(a, markers));
    if (!anyProtected) continue;
    const which = () => hit(args.find((a) => P.tok(a, markers) || P.dir(a, markers)));
    if (prog === 'find' && args.some((a) => FIND_ACTIONS.has(a))) return which();
    if (ALL_ARGS.has(prog)) return which();
    if (LAST_ARG.has(prog) && P.tok(args[args.length - 1] || '', markers)) return which();
    if (INTERPRETERS.has(progBase) || INTERPRETERS.has(prog)) return which();
    if ((prog === 'sed' || prog === 'perl' || prog === 'ruby' || prog === 'awk' || prog === 'gawk') && args.some((a) => (a.startsWith('-') && !a.startsWith('--') && a.includes('i')) || a === 'inplace' || a === '--in-place' || a.startsWith('--in-place'))) return which();
    if (prog === 'dd' && args.some((a) => a.startsWith('of=') && P.tok(a.slice(3), markers))) return which();
    if (prog === 'git' && args.some((a) => ['checkout', 'restore', 'apply', 'am', 'mv', 'rm', 'reset', 'clean', 'stash'].includes(a))) return which();
  }
  return null;
}
export function bashWritesProtected(command, ctx) { return bashProtectedHit(command, ctx) !== null; }

/** What a token is, in plain words, for the message. */
function describeToken(t, pending) {
  if (pending && t.includes('never-twice.json') && !t.includes('.never-twice')) return 'the older guard setting file, waiting to be moved';
  if (pending && t.includes('.willgt') && t.includes('.reuse.yaml')) return 'an older reuse record that is waiting to be moved';
  if (pending && t.includes('.willgt')) return 'the older .willgt folder, which still holds a record or setting waiting to be moved (a shell line that names it is refused until they are moved)';
  if (t.includes('nonce-') || t.includes('issue-nonce')) return 'a proof file (it holds the typed-command proof)';
  if (t.includes('project-settings')) return 'the guard setting (.never-twice/project-settings.json)';
  if (t.includes('events')) return 'the event log';
  if (t.includes('reuse-scan')) return 'the old migrated scan';
  if (t.includes('.reuse.yaml')) return 'a reuse record';
  if (t.includes('.never-twice/decisions')) return 'the reuse records folder (.never-twice/decisions)';
  if (t.includes('.never-twice')) return 'the NeverTwice folder (.never-twice)';
  return 'the NeverTwice data folder or one of its files';
}
// Characters that are never shown, although some are not "format" characters: variation selectors, the combining grapheme joiner, the Mongolian free variation
// selectors, the Khmer inherent vowels, the Hangul fillers, the braille blank, the object replacement character. They are built from numbers, not typed.
const HIDDEN = new RegExp('[' + [[0x034f, 0x034f], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180e], [0x2800, 0x2800], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xffa0, 0xffa0], [0xfffc, 0xfffc], [0xe0100, 0xe01ef]]
  .map(([x, y]) => String.fromCodePoint(x) + '-' + String.fromCodePoint(y)).join('') + ']', 'gu');
const EMPTY_NAME = '(a name made only of invisible characters)';
/**
 * The path (or word) as the person should see it. It comes from the model's own call, so it is NEVER echoed raw: only printable characters are kept
 * (an allow-list: control, format, surrogate, private-use, unassigned and line/paragraph separator characters, the tag characters, the variation selectors and the
 * listed fillers are removed), white space is collapsed, and it is put in backticks. A long name is cut so that the PROTECTED part stays visible: from the first
 * .willgt or .never-twice component on (with up to 8 characters before it), else the end of the name; never more than 80 characters.
 */
function shown(p) {
  let s = String(p);
  s = s.replace(/\u001b\[[0-?]*[ -\/]*[@-~]/g, '').replace(/\u001b[@-_]/g, ''); // ANSI sequences, whole
  s = s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/[\p{Cf}\p{Cs}\p{Co}\p{Cn}]+/gu, '').replace(HIDDEN, '');
  s = s.replace(/\s+/g, ' ').trim().replace(/`/g, "'");
  if (!s) return `\`${EMPTY_NAME}\``;
  if (s.length > 80) {
    const m = /\.(?:willgt|never-twice)/i.exec(s);
    if (m) {
      const start = Math.max(0, m.index - 8); const lead = start > 0 ? '...' : ''; let body = s.slice(start);
      if (lead.length + body.length > 80) body = `${body.slice(0, 80 - lead.length - 3)}...`;
      s = lead + body;
    } else s = `...${s.slice(-77)}`;
  }
  return `\`${s}\``;
}
/** The deny message: the exact path it blocked, what it is, and how the developer can change it. */
export function denyReason(target, what) {
  return `NeverTwice blocked this call because it would change ${shown(target)}: ${what}. These files hold your choices and settings, so only you change them: type the command (/never-twice:choose ..., /never-twice:setup ...) or edit the file yourself in a terminal outside Claude Code. ${TYPED_CHOICE_SENTENCE} Other files under .willgt/ (for example skills.yaml) are not blocked.`;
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
    const k = protectedKind(target, ctx);
    return k ? { deny: true, reason: denyReason(typeof target === 'string' ? target : '(no path given)', k) } : { deny: false };
  }
  if (name === 'Read') {
    const f = typeof ti.file_path === 'string' ? foldString(ti.file_path) : '';
    return f.includes('nonce-') ? { deny: true, reason: denyReason(ti.file_path, 'a proof file (it holds the typed-command proof)') } : { deny: false };
  }
  if (name === 'Bash' || name === '') {
    const cmd = ti.command;
    const first = ctx.bashDeny ? ctx.bashDeny(cmd) : { deny: false };
    if (first.deny) return first;
    const h = bashProtectedHit(cmd, ctx);
    if (h) return { deny: true, reason: denyReason(h.word, h.what) };
  }
  return { deny: false };
}
