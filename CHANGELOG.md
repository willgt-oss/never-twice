# Changelog

## 0.2.0

Changes you will notice:

- Node 22 or newer is now required (the oldest Node line that still receives security fixes, as of December 2026). On an older Node every NeverTwice command you type prints "NeverTwice needs Node 22 or newer: install it from nodejs.org" and stops; nothing runs half way.
- NeverTwice now keeps everything it writes in your project under `.never-twice/`, and no longer creates the older `.willgt` folder:
  - the reuse records live in `.never-twice/decisions/` (the file format is the same);
  - the guard setting is `.never-twice/project-settings.json` (not the home file `~/.never-twice/settings.json`);
  - new shelf packages are placed in `.never-twice/packages/<package>/`.
- On a Node below 22 NeverTwice turns itself off with one message per session, and the check does not run. Most tool calls go through. It stops your AI from writing to the records or settings files only when the call names their path in plain text; a command that builds the path another way is not stopped. A Bash call that names those paths is stopped even when it only reads them; the Read, Grep and Glob tools are not stopped.
- In the shell check, a new line outside quotes now separates commands, and a backtick substitution next to a protected name is refused.
- The guard no longer blocks other tools' files under the older `.willgt/` folder (for example `skills.yaml`); it protects only NeverTwice's records, settings, data folder, event log and proof files, and its message now names the path it blocked. Of the older `.willgt/` it protects only the old record files (`.willgt/decisions/*.reuse.yaml`) and the old setting file (`.willgt/never-twice.json`), only until they are moved; once they are moved, nothing under `.willgt/` is protected, apart from this: a shell command that writes, moves or deletes a `*.reuse.yaml` file is refused, because it could be a sealed record; an old-folder record that shows up after the move is not read, and the first NeverTwice call that notices it says so once. In a project whose old records (`.willgt/decisions/*.reuse.yaml`) or old setting file (`.willgt/never-twice.json`) have not been moved yet, a shell command that names `.willgt` and is not a plain read is blocked until the first NeverTwice run moves them (if a move is not possible they stay protected), and some commands that only read a protected name may be refused too: use the Read, Grep and Glob tools or a terminal. The file tools can write other ordinary file names under `.willgt/` (for example `skills.yaml`).
- Your older files are not lost. An old `.willgt/decisions/` and `.willgt/never-twice.json` are still read, and moved once, byte for byte, the first time NeverTwice writes in a project or when you type `/never-twice:setup`; other files in the old folders are left alone, and if a move is not possible nothing is moved. Packages you placed under `.willgt/packages/` stay where they are.
- PRIVACY.md now lists every file and folder the plugin writes, including `~/.never-twice/features/`, which 0.1.0 also wrote but did not list, the `PREPARED-README.md` and `prepared.json` of a prepared copy, and the short-lived temporary names (`*.tmp`, `.tmp-<number>`, `.never-twice-part-<random letters>`) that are removed again.

Also: directory-ready packaging. The plugin tests now live in `plugin-tests/` outside the installed plugin folder; the launcher is `bin/run.sh`; plain quoted command front matter; the plugin no longer passes its whole environment to its scripts; contributions are proposed by issue for now.

## 0.1.0

The first public release of NeverTwice, a free plugin for Claude Code that checks your own past work and a free shelf before you build something again.

- Nine commands: `setup`, `refresh`, `choose`, `get`, `prepare`, `override`, `share`, `optin` and `receipt`. Eight of the nine are blocked for your AI; `/never-twice:receipt` only shows the last receipt.
- A check at the start of a feature: it searches the folders you set up, shows what already exists, and you choose to reuse, adapt or build new.
- A reuse record for each feature and an estimated receipt when you finish.
- The free shelf of spec packages, with one starter package, and a tool to prepare your own.
- Runs on your machine with Node 14.17 or newer. No account, no analytics; sharing is off and nothing is sent.
- Claude Code only. Apache-2.0.
