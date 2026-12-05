# Privacy

This page says what the NeverTwice plugin reads, writes and sends. It describes the code in this repository.

## In one paragraph

NeverTwice runs on your machine, with your own AI. It has no account, no analytics and no telemetry. It uses the network only when you type `/never-twice:refresh` or `/never-twice:get`, and then it only reads files from the shelf address. Nothing is sent about you. Sharing (`/never-twice:optin`, `/never-twice:share`) is off by default and, in this version, nothing is ever sent: it only shows or prints text for you.

## What it reads

- The folders you set up with `/never-twice:setup`, plus the reuse records in your project (`.willgt/decisions/`), and an old `.never-twice/reuse-scan.yaml` if your project has one. Secret-looking files (for example `.env`, key files, files with `token` or `secret` in the name) are skipped, and secret-looking values inside the files it does read are redacted before anything is stored. This is a guard, not a guarantee.
- When you run `/never-twice:prepare <folder>`: the folder you name, and its git history through a few fixed, read-only `git` calls (`rev-parse`, `log`, `status`, `ls-files`; this is the only place the plugin starts another program). It stops after preparing a folder; it publishes nothing.

Hooks and commands start through one launcher, `sh bin/run <name>`, which only runs the Node scripts of this plugin; nothing else is started except four fixed git calls by prepare.

## What it writes, and where

| Where | What |
|---|---|
| `~/.never-twice/` (your home folder) | your settings (`config.json`, `settings.json`), the search index of your folders (`index/`), your copy of the shelf list (`shelf.json`, `shelf-source.json`), the local event log (`events.jsonl`, with a random local id in `actor-id`; a need is stored only as a short one-way fingerprint, never as text; when the file reaches 5 MB it is renamed to `events-<n>.jsonl` and a new `events.jsonl` is started), your last check and receipt (`last-check.json`, `last-receipt.json`), the local counters (`counters.json`), and the guard's state and log (`guard-state.json`, `reuse-guard.log`) |
| `.willgt/decisions/` in your project | one reuse record per feature (`<feature>.reuse.yaml`): what existed, what you chose, when |
| `.willgt/decisions/` and `.never-twice/` in your project, once, when you type `/never-twice:choose` and an old `.never-twice/reuse-scan.yaml` exists | the old scan is moved into a new record `migrated-scan-<date>.reuse.yaml` in `.willgt/decisions/`, and the old file is renamed to `reuse-scan.yaml.migrated` (kept, not deleted) |
| `.willgt/packages/<package>/` in your project | the files of a shelf package, only when you type `/never-twice:get` (another folder inside your project if you name one) |
| next to the folder you name | the prepared copy (`<name>-prepared/`), only when you type `/never-twice:prepare` and the folder passes. If an older `<name>-prepared/` is already there and was made by NeverTwice, it is deleted and written again; a folder of that name that NeverTwice did not make is left alone and the command stops |
| your temp folder (`never-twice-proof-<your user id>/`), and `~/.never-twice/` | one-time proof files (`nonce-<command>.json`, valid for 120 seconds, used once) that show you typed a command yourself |

Nothing is written anywhere else. The plugin makes no model call of its own.

## What it sends over the network

Only two commands use the network, and only when you type them:

- `/never-twice:refresh` reads the shelf list (one `index.json` file) from the shelf address. With no address it reads `https://raw.githubusercontent.com/willgt-oss/never-twice-shelf/main/index.json`; if you give another address, it reads that.
- `/never-twice:get <package>` reads the files of ONE package from the folder next to that index.

Both are plain GET requests. The default address is HTTPS; an address you give yourself may be `http://`, `https://` or a local file path (a local path or `file://` address uses no network at all). Nothing about you, your projects, your needs or your choices is put in them. Like any web request, they reveal your IP address to the host that serves the file (GitHub, for the default shelf). The check, your choice, the receipt, the counters and every other command work offline.

There is no analytics, no account, no cookie and no telemetry. Nothing is uploaded.

## Sharing is off by default and nothing is sent

- `/never-twice:optin` turns two kinds of sharing on or off (counters, and a report of a reuse), and `/never-twice:optin preview` shows the exact text that would be shared. Both are off until you turn them on. The setting is stored in `~/.never-twice/settings.json`.
- In this version there is no sending code and no address to send to: even with sharing on, nothing is sent. The plugin tells you so.
- `/never-twice:share` prints a short text about your last receipt (no file names, paths or code). Nothing is sent: you copy it yourself if you want to share it.

## GitHub

This repository, its page (`https://willgt-oss.github.io/never-twice/`) and the shelf repository are hosted by GitHub. GitHub's own handling of visitors, of the repository and of GitHub Pages is described in GitHub's own privacy statement and is not controlled by this project.

## How to delete everything

- Delete the plugin's data: `rm -rf ~/.never-twice`
- Delete the records and packages in a project: remove `.willgt/decisions/` and `.willgt/packages/` there (the reuse records are yours; you may prefer to keep them).
- Delete leftover proof files: remove the `never-twice-proof-*` folder in your temp folder (they also expire after 120 seconds).
- Remove the plugin: `/plugin uninstall never-twice@never-twice`, then `/plugin marketplace remove never-twice`.

## Questions

For a security problem, see [SECURITY.md](SECURITY.md). Questions: open an issue at https://github.com/willgt-oss/never-twice/issues.
