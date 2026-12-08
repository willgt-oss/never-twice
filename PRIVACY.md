# Privacy

This page says what the NeverTwice plugin reads, writes and sends. It describes the code in this repository.

## In one paragraph

NeverTwice runs on your machine, with your own AI. It has no account, no analytics and no telemetry. It uses the network only when you type `/never-twice:refresh` or `/never-twice:get`, and then it only reads files from the shelf address. Nothing is sent about you. Sharing (`/never-twice:optin`, `/never-twice:share`) is off by default and, in this version, nothing is ever sent: it only shows or prints text for you.

## What it reads

- The folders you set up with `/never-twice:setup`, plus the reuse records in your project (`.never-twice/decisions/`, and an old `.willgt/decisions/` if your project still has one), and an old `.never-twice/reuse-scan.yaml` if your project has one. Secret-looking files (for example `.env`, key files, files with `token` or `secret` in the name) are skipped, and secret-looking values inside the files it does read are redacted before anything is stored. This is a guard, not a guarantee.
- When you run `/never-twice:prepare <folder>`: the folder you name, and its git history through a few fixed, read-only `git` calls (`rev-parse`, `log`, `status`, `ls-files`; this is the only place the plugin starts another program). It stops after preparing a folder; it publishes nothing.

- Every tool call Claude Code makes and every prompt you submit: the two hooks are handed the text of the call (a command, or a file path and the content to write) and your prompt on standard input. The guard hook reads a tool call only to decide whether it names a protected command or file, and the prompt hook reads your prompt only to see whether it starts with a `/never-twice:` command. Neither keeps that text: what they write is listed below (the proof file keeps the command name, a random value and an expiry time; a guard log line keeps a time, a word and a feature id, which is built from the first words of your need and the date unless you give your own). In a project whose old records (`.willgt/decisions/*.reuse.yaml`) or old setting file (`.willgt/never-twice.json`) have not been moved yet, a shell command that names `.willgt` and is not a plain read is blocked until the first NeverTwice run moves them (if a move is not possible they stay protected), and some commands that only read a protected name may be refused too: use the Read, Grep and Glob tools or a terminal. The file tools can write other ordinary file names under `.willgt/` (for example `skills.yaml`).

Hooks and commands start through one launcher, `sh bin/run.sh <name>`, which only runs the Node scripts of this plugin; nothing else is started except four fixed git calls by prepare.

## What it writes, and where

| Where | What |
|---|---|
| `~/.never-twice/` (your home folder) | your settings (`config.json`, `settings.json`), the search index of your folders (`index/`), your copy of the shelf list (`shelf.json`, `shelf-source.json`), the local event log (`events.jsonl`, with a random local id in `actor-id`; a need is stored in the event log only as a short one-way fingerprint, never as text; when the file reaches 5 MB it is renamed to `events-<n>.jsonl` and a new `events.jsonl` is started), your last check and receipt (`last-check.json`, `last-receipt.json`), the local counters (`counters.json`), the guard's state and log (`guard-state.json`, `reuse-guard.log`: a log line holds only a time, a word and a feature id, which is built from the first words of your need and the date unless you give your own), and one file per feature check (`features/<feature>.json`: the need you gave, **as text**, the path of your project folder, and the hits the check returned: their names, short descriptions, licences, and file names and sizes; the end of the feature reads it to make the receipt; earlier versions also wrote these files but did not list them here) |
| `.never-twice/decisions/` in your project | one reuse record per feature (`<feature>.reuse.yaml`): what existed, what you chose, when |
| `.never-twice/decisions/` in your project, once, the first time NeverTwice writes there (a check, `/never-twice:choose`, the end of a feature) or you type `/never-twice:setup`, if an old `.willgt/decisions/` holds NeverTwice records | the old `*.reuse.yaml` files are moved, byte for byte, into `.never-twice/decisions/` and a one-line note `.migrated-from-willgt` lists their names (while a file is being moved it exists for a moment under a temporary name, `.<name>.tmp-<number>`; if a record with the same name is already in the new folder, the new one is kept and the old one is saved beside it as `<name>.from-willgt.reuse.yaml`, or `<name>.from-willgt-2.reuse.yaml`, `-3`, ... when that name is taken too); nothing else in the old folder is touched; if a move is not possible nothing is moved and the old folder is read as it is; the note exists only when every old record was moved, and after that NeverTwice reads records only from `.never-twice/decisions/`: an old-folder `*.reuse.yaml` that shows up later is not read, is never moved, and one line in the note says so |
| `.never-twice/` in your project, once, when you type `/never-twice:choose` and an old `.never-twice/reuse-scan.yaml` exists | the old scan is moved into a new record `migrated-scan-<date>.reuse.yaml` in `.never-twice/decisions/`, and the old file is renamed to `reuse-scan.yaml.migrated` (kept, not deleted) |
| `.never-twice/packages/<package>/` in your project | the files of a shelf package, only when you type `/never-twice:get` (another folder inside your project if you name one); packages an older version placed under `.willgt/packages/` stay where they are and are never moved |
| `.never-twice/project-settings.json` in your project | the guard setting (`reuse_guard`: report or enforce) that you write yourself; this is not the file `~/.never-twice/settings.json` in your home folder, which holds NeverTwice's own settings; if an old `.willgt/never-twice.json` holds the setting, it is read, and copied here once (if `project-settings.json` already exists it is kept and the old one is saved beside it as `project-settings.from-willgt.json`, or `project-settings.from-willgt-2.json`, `-3`, ... when that name is taken too; the old file is removed only when it holds nothing else); a one-line note, `.never-twice/.migrated-settings-from-willgt`, records that move |
| next to the folder you name | the prepared copy (`<name>-prepared/`, with `PREPARED-README.md` and `prepared.json` inside it), only when you type `/never-twice:prepare` and the folder passes. If an older `<name>-prepared/` is already there and was made by NeverTwice, it is deleted and written again; a folder of that name that NeverTwice did not make is left alone and the command stops |
| next to any file NeverTwice saves (in `~/.never-twice/`, in your project's `.never-twice/`, in `<name>-prepared/` and next to a reuse record), and in your temp folder's proof folder | short-lived temporary files whose names end in `.<number>.tmp`, `.tmp-<number>` or `.used`: each is written first and then renamed or removed at once; a crash can leave one behind, and it is never read as a record or a setting |
| the folder a package is placed in (by default `.never-twice/packages/`) | a staging folder `.never-twice-part-<random letters>` while the files of the package are written; it is renamed to the package folder at the end, or removed if something fails |
| your temp folder (`never-twice-proof-<your user id>/`), and `~/.never-twice/` | one-time proof files (`nonce-<command>.json`, valid for 120 seconds, used once) that show you typed a command yourself (the file keeps only the command name, a random value and an expiry time) |
| your temp folder (`never-twice-oldnode-<your user id>/m-<session>`), only on a Node that is too old | one empty marker file per Claude Code session, in a private folder (mode 700), so the "NeverTwice is off" message is shown once per session (see "On a Node that is too old") |

Nothing is written anywhere else. The plugin makes no model call of its own.

## What it sends over the network

Only two commands use the network, and only when you type them:

- `/never-twice:refresh` reads the shelf list (one `index.json` file) from the shelf address. With no address it reads `https://raw.githubusercontent.com/willgt-oss/never-twice-shelf/main/index.json`; if you give another address, it reads that.
- `/never-twice:get <package>` reads the files of ONE package from the folder next to that index.

Both are plain GET requests. The default address is HTTPS; an address you give yourself may be `http://`, `https://` or a local file path (a local path or `file://` address uses no network at all). Nothing about you, your projects, your needs or your choices is put in them. Like any web request, they reveal your IP address to the host that serves the file (GitHub, for the default shelf). The check, your choice, the receipt, the counters and every other command work offline.

There is no analytics, no account, no cookie and no telemetry. Nothing is uploaded.

## On a Node that is too old

On Node below 22 NeverTwice turns itself off with one message per session, and the check does not run. Most tool calls go through. It stops your AI from writing to the records or settings files only when the call names their path in plain text; a command that builds the path another way is not stopped. A Bash call that names those paths is stopped even when it only reads them; the Read, Grep and Glob tools are not stopped. The hook reads the tool call it is handed (as described above under "What it reads") and writes only one empty marker file per session, `never-twice-oldnode-<your user id>/m-<session>` in your temp folder, to show the message once; it sends nothing.

## Sharing is off by default and nothing is sent

- `/never-twice:optin` turns two kinds of sharing on or off (counters, and a report of a reuse), and `/never-twice:optin preview` shows the exact text that would be shared. Both are off until you turn them on. The setting is stored in `~/.never-twice/settings.json`.
- In this version there is no sending code and no address to send to: even with sharing on, nothing is sent. The plugin tells you so.
- `/never-twice:share` prints a short text about your last receipt (no file names, paths or code). Nothing is sent: you copy it yourself if you want to share it.

## GitHub

This repository, its page (`https://willgt-oss.github.io/never-twice/`) and the shelf repository are hosted by GitHub. GitHub's own handling of visitors, of the repository and of GitHub Pages is described in GitHub's own privacy statement and is not controlled by this project.

## How to delete everything

- Delete the plugin's data: `rm -rf ~/.never-twice`
- Delete the records and packages in a project: remove `.never-twice/decisions/` (and an old `.willgt/decisions/` if it is still there) and `.never-twice/packages/` (packages placed by an older version are under `.willgt/packages/`) there (the reuse records are yours; you may prefer to keep them).
- Delete leftover proof files: remove the `never-twice-proof-*` folder in your temp folder (they also expire after 120 seconds), and the `never-twice-oldnode-*` folder there if you ever ran NeverTwice on a Node that is too old.
- Delete the small note files the one-time moves leave in your project: `.never-twice/decisions/.migrated-from-willgt` and `.never-twice/.migrated-settings-from-willgt`.
- Remove the plugin: `/plugin uninstall never-twice@never-twice`, then `/plugin marketplace remove never-twice`.

## Questions

For a security problem, see [SECURITY.md](SECURITY.md). Questions: open an issue at https://github.com/willgt-oss/never-twice/issues.
