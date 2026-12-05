# Security

## Reporting a problem

Report vulnerabilities privately via GitHub: Security -> Report a vulnerability (https://github.com/willgt-oss/never-twice/security/advisories/new). Do not open public issues or pull requests for security problems.

This uses GitHub private vulnerability reporting:

1. Open this repository on GitHub and go to the **Security** tab.
2. Choose **Report a vulnerability**.
3. Fill in the form and submit it. Only the maintainer sees it until a fix is ready.

If you cannot use GitHub's form, write to dev+opensource@willgt.com.

## What to include

- What you found, in a few plain sentences.
- The steps to see it, ideally the smallest ones that work.
- Which file or command it involves, and the version of the plugin (see `plugin/.claude-plugin/plugin.json`).
- What you think the harm is, and whether you tried it on your own machine only.
- How you would like to be credited, or that you would rather not be.

## What to expect

The maintainer (WillGT) will reply as soon as they can. This is a small free project, so no response time is promised. You will get an acknowledgement, then either a fix or a clear answer about why not, and credit if you want it. Please give a fix time to ship before you publish the details.

## What is in scope

- The plugin's scripts and hooks (`plugin/adapters/` and `plugin/lib/`), including the check that keeps your AI from choosing for you and the one-time proof that you typed a command yourself.
- The shelf fetch and verify code: `/never-twice:refresh` and `/never-twice:get` (`plugin/lib/shelf/` and `plugin/lib/package/`), including how a downloaded package is checked and where its files are placed.
- The scan that `/never-twice:prepare` runs before a package is prepared for the shelf.

## What is out of scope

- The behaviour of Claude Code itself, of Node, of GitHub or of GitHub Pages: report those to their own owners.
- A package on the shelf that you disagree with, or a bug that is not a security problem: use a normal issue for those.
- Attacks that need you to have already given the attacker control of your machine or your account.
- The known limit below.

## Known limit, stated plainly

The guard that keeps your AI from choosing for you is a text check on its shell commands plus commands the model cannot invoke. It blocks the obvious path, not every disguised one. A program your AI writes and runs, or a command hidden in an encoding, can get past it. Reports that show a new way around it are welcome; the fact that such ways exist is already known.

See [PRIVACY.md](PRIVACY.md) for what the plugin reads, writes and sends.
