// The ONE place that reads the process environment as a whole. Everything else in the plugin gets only the variables listed here,
// as a plain object (see pickEnv), so no code passes "the installer's whole environment" around. Add a name to ENV_NAMES only when
// code really reads it.
//
// HOME, USERPROFILE: where the person's home folder is (the data folder ~/.never-twice, the home guard).
// PATH: the program search path (the four fixed git calls of `prepare`).
// TMPDIR, TMP, TEMP: the temp folder (the one-time proof of a typed command is kept in a folder of it).
// CLAUDE_CONFIG_DIR, CLAUDE_PLUGIN_DATA, CLAUDE_PLUGIN_ROOT: Claude Code's own folders (the managed data roots the guard protects).
// NEVER_TWICE_PROOF_DIR, NEVER_TWICE_NOW: test knobs of this plugin (the proof folder, a fixed clock).
// XDG_CONFIG_HOME, XDG_DATA_HOME: folders some systems use for config and data.
export const ENV_NAMES = ['HOME', 'USERPROFILE', 'PATH', 'TMPDIR', 'TMP', 'TEMP', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_PLUGIN_ROOT',
  'NEVER_TWICE_PROOF_DIR', 'NEVER_TWICE_NOW', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'];

/** A plain object with only the named variables that are set (default: ENV_NAMES), copied from `source`. */
export function pickEnv(names = ENV_NAMES, source = process.env) {
  const out = {};
  for (const n of names) if (typeof source[n] === 'string') out[n] = source[n];
  return out;
}
