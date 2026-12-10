// Guard for the model's Bash tool: deny any command that runs the choose action.
// The developer's own choice goes through the slash command, never through this path.
//
// Honest limit: this is a text check. It catches the obvious ways (the script name,
// the command name, the library name), including quotes or backslashes spliced into
// the words. It cannot catch every disguise (a glob, a variable built from pieces,
// an encoded string). The real boundary is that the plugin exposes no choose action
// to the AI and the slash command is developer-only; this guard blocks the obvious path.

import { foldString } from './fold.js';
import { isReadOnlyLine } from './readonly.js';

export const MAX_COMMAND_CHARS = 200000;

// Only the developer-only actions are denied: the choose, share and opt-in scripts and commands, and the functions behind
// them. Ordinary commands on the reuse record, counters and settings files are NOT denied (the AI may read the record and
// `git add` it); the real boundary for those is that the plugin exposes no way for the AI to set the choice.
const NEEDLES = ['choose.js', 'never-twice choose', 'never-twice:choose', 'never-twice/choose', 'lib/choose', 'recordchoice', 'applychoice', 'writechoice',
  // the launcher form: sh .../bin/run choose|share|optin
  'bin/run choose', 'bin/run share', 'bin/run optin', 'run choose', 'run share', 'run optin', 'run refresh',
  // the launcher is bin/run.sh (it was bin/run: both forms stay denied)
  'bin/run.sh choose', 'bin/run.sh share', 'bin/run.sh optin', 'run.sh choose', 'run.sh share', 'run.sh optin', 'run.sh refresh',
  // the flag only the developer's typed command passes, and the other ways to reach the same code (a relative path after cd, an import)
  '--from-command', 'choose/cli', 'lib/contract', 'choosecommand', 'sharecommand', 'optincommand', 'refreshcommand',
  'refresh.js', 'never-twice refresh', 'never-twice:refresh', 'never-twice/refresh', 'refreshshelf',
  'share.js', 'optin.js', 'never-twice share', 'never-twice:share', 'never-twice/share', 'never-twice optin', 'never-twice:optin', 'never-twice/optin', 'setoptin'];

// The newer person-only commands (get, setup, prepare, override). Their names are short words, so they are matched in forms that
// name the script or the command (a path, the launcher, the slash command, the function), not as bare words.
const NEEDLES_NEW = ['bin/get.js', 'bin/setup.js', 'bin/prepare.js', 'bin/override.js', ' get.js', ' setup.js', ' prepare.js', ' override.js', '/get.js', '/setup.js', '/prepare.js', '/override.js',
  'never-twice get', 'never-twice setup', 'never-twice prepare', 'never-twice override',
  'never-twice:get', 'never-twice:setup', 'never-twice:prepare', 'never-twice:override',
  'never-twice/get', 'never-twice/setup', 'never-twice/prepare', 'never-twice/override',
  'bin/run get', 'bin/run setup', 'bin/run prepare', 'bin/run override',
  'bin/run.sh get', 'bin/run.sh setup', 'bin/run.sh prepare', 'bin/run.sh override',
  'getcommand', 'setupcommand', 'preparecommand', 'overridecommand', 'applyoverride', 'preparepackage', 'previewfolder', 'lib/package', 'lib/publish'];
// the launcher called from the folder itself (sh run get ...): the word after "run" must end there
const RUN_WORDS = ['get', 'setup', 'prepare', 'override'];

// the launcher file is run.sh (it was run): both names are recognised
const RUN_FILES = ['run ', 'run.sh '];
function runLauncher(n) {
  for (const file of RUN_FILES) {
    let from = 0;
    for (;;) {
      const at = n.indexOf(file, from);
      if (at < 0) break;
      from = at + file.length;
      if (at > 0 && n[at - 1] !== ' ' && n[at - 1] !== '/') continue; // "run" must be a word of its own
      for (const w of RUN_WORDS) if (n.startsWith(w, at + file.length) && (n.length === at + file.length + w.length || n[at + file.length + w.length] === ' ')) return true;
    }
  }
  return false;
}

// The one sentence every choice-related refusal, the skill and the command text carry (a test greps for it).
export const TYPED_CHOICE_SENTENCE = 'Only a choice the person types as /never-twice:choose counts; a call by the AI to the engine does not.';

export const DENY_REASON =
  'Blocked: recording a reuse/adapt/build choice is for the developer only. Ask the developer to type /never-twice:choose reuse <n>, /never-twice:choose adapt <n> or /never-twice:choose build themselves. ' + TYPED_CHOICE_SENTENCE;

/** Remove characters that are used to split a word in a shell (quotes, backslash, backtick, caret) and lowercase. */
export function normalize(command) {
  let out = '';
  let space = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === '"' || ch === "'" || ch === '\\' || ch === '`' || ch === '^') continue;
    if (command.charCodeAt(i) <= 32) {
      if (!space) out += ' '; // runs of spaces, tabs and newlines count as one space
      space = true;
      continue;
    }
    space = false;
    out += ch;
  }
  return foldString(out); // lower case, and names folded the way a file system folds them (the long s, full-width letters, invisible characters)
}

/**
 * @param {unknown} command the Bash tool's command text
 * @returns {{ deny: boolean, reason?: string }}
 */
export function checkBashCommand(command) {
  if (typeof command !== 'string') return { deny: false };
  if (command.length > MAX_COMMAND_CHARS) return { deny: true, reason: 'Blocked: command too long to check.' };
  // 0.2.1: a line that only READS (cat, grep, ls, head, sed -n, git log ... and pipes between them, fully understood) can run nothing: the person-only words in it are text
  // to read or search (the plugin's own source), not a call. Anything the reader does not understand is judged by the word lists below, as before.
  if (isReadOnlyLine(command)) return { deny: false };
  const n = normalize(command);
  for (const needle of NEEDLES) if (n.includes(needle)) return { deny: true, reason: DENY_REASON };
  const padded = ` ${n}`; // a script named at the very start of the command still has a space before it
  for (const needle of NEEDLES_NEW) if (padded.includes(needle)) return { deny: true, reason: DENY_REASON };
  if (runLauncher(padded)) return { deny: true, reason: DENY_REASON };
  return { deny: false };
}
