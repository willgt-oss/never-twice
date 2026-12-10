// Is a shell line a READ-ONLY line? (0.2.1: read-only shell commands on protected paths are allowed again.)
//
// A small, self-contained reader of the line as the shell reads it: quotes, backslashes, comments, separators. It answers ONE question, "does every
// command on this line only read?", and it answers yes only when it understood every character. Anything it does not model makes the answer "no", and
// the caller then judges the line exactly as before (the strict rules of pathguard.js and guard.js). So this file can only ALLOW MORE reads, never fewer
// refusals of anything it does not understand.
//
// What it understands: words with single quotes, double quotes (no expansion inside) and backslash escapes; `#` comments (only at the start of a word,
// to the end of that line: an apostrophe in a comment opens no quote); the separators `;` `|` `&` and every new line; the harmless redirects
// `2>/dev/null`, `>/dev/null`, `2>&1` and `&>/dev/null`.
// What makes the answer "no": any other redirect or `<`, a here-document, `$` followed by anything but a space or the end (a variable, `$(`, `${`, `$'`),
// a backtick, `(`, `)`, `{`, `}`, a carriage return, a line continuation, an unterminated quote, a word that starts with `=`, a control character.
// Then every command's first word must be one of the programs below, written as a bare name (never a path, never NAME=value in front), with arguments
// that cannot write: no `find` action, no `--output`, no `rg --pre`, a `sed` that only prints lines, a `cp` whose destination is not protected.
//
// Honest limit: this is a text reading, not a shell. A shell function or alias that shadows `cat` is not seen; a program the model writes and runs
// is not seen (see the notes in pathguard.js).

const READ_PROGRAMS = new Set(['cat', 'ls', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'diff', 'cmp', 'stat', 'file', 'find', 'echo', 'printf', 'cd', 'pwd', 'sed', 'git']);
const GIT_READ = new Set(['status', 'diff', 'log', 'show', 'add', 'commit', 'rev-parse', 'ls-files', 'blame']);
const FIND_WRITES = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls']);
const CP_FLAGS = /^-[rRpavinfLPH]+$/;
const SED_SCRIPT = /^(?:\d+|\$)?(?:,(?:\d+|\$))?p$/;

/**
 * The simple commands of a line, as lists of words (quotes and backslashes removed), or null when any character was not understood.
 * @param {string} line
 * @returns {string[][] | null}
 */
export function parseLine(line) {
  if (typeof line !== 'string' || line.length === 0 || line.length > 100000) return null;
  const commands = [[]];
  let cur = '';
  let inWord = false;
  const endWord = () => { if (inWord) { commands[commands.length - 1].push(cur); cur = ''; inWord = false; } };
  const endCommand = () => { endWord(); if (commands[commands.length - 1].length) commands.push([]); };
  const isSpace = (c) => c === ' ' || c === '\t';
  const boundary = (c) => c === undefined || isSpace(c) || c === '\n' || c === ';' || c === '|' || c === '&';
  const n = line.length;
  for (let i = 0; i < n; i++) {
    const ch = line[i];
    const code = line.charCodeAt(i);
    if (code === 0 || code === 13 || (code < 32 && ch !== '\t' && ch !== '\n') || code === 127) return null;
    if (isSpace(ch)) { endWord(); continue; }
    if (ch === '\n') { endCommand(); continue; }
    if (ch === '#' && !inWord) { while (i + 1 < n && line[i + 1] !== '\n') i++; continue; } // a comment: to the end of the line, quotes inside it mean nothing
    if (ch === "'") {
      const e = line.indexOf("'", i + 1);
      if (e < 0) return null;
      cur += line.slice(i + 1, e); inWord = true; i = e; continue;
    }
    if (ch === '"') {
      let j = i + 1; let s = '';
      for (;;) {
        if (j >= n) return null;
        const c = line[j];
        if (c === '"') break;
        if (c === '`') return null;
        if (c === '$') { const d = line[j + 1]; if (d !== '"' && d !== undefined && !isSpace(d)) return null; s += c; j++; continue; }
        if (c === '\\') { const d = line[j + 1]; if (d === undefined || d === '\n' || d === '\r') return null; s += (d === '"' || d === '\\' || d === '$' || d === '`') ? d : c + d; j += 2; continue; }
        s += c; j++;
      }
      cur += s; inWord = true; i = j; continue;
    }
    if (ch === '\\') {
      const d = line[i + 1];
      if (d === undefined || d === '\n' || d === '\r') return null;
      cur += d; inWord = true; i++; continue;
    }
    if (ch === '$') { if (!boundary(line[i + 1])) return null; cur += ch; inWord = true; continue; }
    if (ch === '`' || ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === '<') return null;
    if (ch === '=' && !inWord) return null; // zsh: =cmd is a path lookup
    if (ch === '>') {
      // only the harmless redirects: [2]>/dev/null, [2]>&1 (and &>/dev/null, where the & was kept as the start of the word)
      if (inWord && !/^(?:\d?|&)$/.test(cur)) return null;
      const rest = line.slice(i);
      const m = /^>(?:\s*&\s*[12]|\s*\/dev\/null)(?=$|[\s;|&])/.exec(rest);
      if (!m) return null;
      cur = ''; inWord = false; i += m[0].length - 1; continue;
    }
    if (ch === '&' && line[i + 1] === '>' && !inWord) { cur = '&'; inWord = true; continue; }
    if (ch === ';' || ch === '|' || ch === '&') { endCommand(); continue; }
    cur += ch; inWord = true;
  }
  endWord();
  const out = commands.filter((c) => c.length > 0);
  return out.length ? out : null;
}

/** One simple command that only reads (see the header). `ctx.cpDest(path)` says whether a cp destination is protected; without it no cp is read-only. */
function readsOnly(words, ctx) {
  const prog = words[0];
  const args = words.slice(1);
  if (!READ_PROGRAMS.has(prog) && prog !== 'cp') return false;
  if (prog === 'cp') {
    if (!ctx || typeof ctx.cpDest !== 'function') return false;
    const ops = []; let optsDone = false;
    for (const a of args) {
      if (!optsDone && a === '--') { optsDone = true; continue; }
      if (!optsDone && a.startsWith('-')) { if (!CP_FLAGS.test(a)) return false; continue; }
      ops.push(a);
    }
    if (ops.length < 2) return false;
    const dest = ops[ops.length - 1];
    return !/[*?[]/.test(dest) && !ctx.cpDest(dest);
  }
  if (prog === 'rg') return !args.some((a) => a.startsWith('--pre') || a.startsWith('--hostname'));
  if (prog === 'file') return !args.some((a) => a === '-C' || a === '-c' || a.startsWith('--compile'));
  if (prog === 'find') return !args.some((a) => FIND_WRITES.has(a));
  if (prog === 'echo' || prog === 'printf') return true;
  if (prog === 'sed') {
    // only `sed -n <print script> files`: a sed script can write (w, e) or edit in place (-i), so only plain line printing is read-only
    if (args[0] !== '-n' || args.length < 2 || !SED_SCRIPT.test(args[1])) return false;
    return args.slice(2).every((a) => !a.startsWith('-'));
  }
  if (prog === 'git') {
    let k = 0;
    while (k < args.length && args[k].startsWith('-')) {
      if (args[k] === '-c' || args[k].startsWith('--config-env') || args[k].startsWith('--exec-path') || args[k].startsWith('--git-dir') || args[k].startsWith('--work-tree') || args[k].startsWith('--namespace')) return false;
      k += args[k] === '-C' ? 2 : 1;
    }
    return GIT_READ.has(args[k]) && !args.some((a) => a.startsWith('--output'));
  }
  return true; // cat ls head tail grep wc diff cmp stat cd pwd: arguments cannot make them write
}

/**
 * Is every command on the line a read-only one, with the line fully understood?
 * @param {string} line
 * @param {{ cpDest?: (dest: string) => boolean }} [ctx] cpDest: true when this cp destination is protected (then the line is not read-only)
 */
export function isReadOnlyLine(line, ctx) {
  const commands = parseLine(line);
  if (!commands) return false;
  // after a cd the relative words of a later command mean another folder: a cp is judged only on a line that never changes folder
  const moves = commands.some((c) => c[0] === 'cd');
  return commands.every((c) => (c[0] === 'cp' && moves ? false : readsOnly(c, ctx)));
}
