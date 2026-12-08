# Contributing to NeverTwice

Thank you for helping. NeverTwice is Apache-2.0 licensed. There is no CLA to sign.

## How contributions work for now

This repository is published from a private source, and pull requests are not merged for now. Please open an issue describing the change (https://github.com/willgt-oss/never-twice/issues). A person reads it. If the change is accepted, WillGT adds it to the source, credits you by name if you agree, and publishes it in the next release.

## Developer Certificate of Origin (DCO)

Code or text that you provide in an issue is used under the Developer Certificate of Origin 1.1 (developercertificate.org) and the Apache-2.0 licence:

- Say in the issue that you license what you provide under Apache-2.0.
- Add a line `Signed-off-by: Your Name <your email>` below the text you provide. It says you wrote it, or have the right to submit it under the project's licence.
- WillGT then includes it in a commit that WillGT signs off. You are credited by name in the CHANGELOG only if you agree.

## How to work on it

- Plain Node (22 or newer), pure JavaScript, no dependencies. Please do not add one.
- Run the tests: `cd plugin-tests && node --test` (the tests are in the `plugin-tests/` folder, next to `plugin/`, so they are not part of the installed plugin). The acceptance checks: `./plugin-tests/acceptance.sh`. Year-scale check: `./plugin-tests/scale.sh`.
- Nothing in the plugin may make a network call except refreshing the shelf copy and fetching the one package that `get` asks for, and nothing may call a model. A test checks this; keep it green.
- The person decides, the AI never does: do not add any action that lets the AI set a choice, share, or change an opt-in.

## Proposing a package for the shelf

A package is a folder with `SPEC.md`, `ac.feature` (the acceptance checks, one scenario per requirement, each tagged `@REQ-...`), the interface, a `LICENSE` file and, optionally, one reference implementation in `reference/`.

1. Run `/never-twice:prepare <folder>` (add `--terms <file>` with your own list of private terms). It scans the allow-listed files for secrets and for your terms, checks the licence and the scenarios, builds the package folder, shows the result and stops. It publishes nothing.
2. The licence is Apache-2.0. Every commit of the package carries a `Signed-off-by` line (Developer Certificate of Origin; `git commit -s`). Prepare reads the folder's git history with fixed read-only `git` calls and refuses the package if any commit lacks the line, naming the commits. A package that is not in a git repository needs `--commits <file>` (the output of `git log`); with neither, prepare refuses.
3. Open an issue in the shelf repository, [willgt-oss/never-twice-shelf](https://github.com/willgt-oss/never-twice-shelf/issues), and describe the package (attach or link the prepared folder). New packages are proposed by issue for now.
4. A person reviews the proposal. If it is accepted, WillGT adds the package to the shelf source and runs its `node tools/validate-package.js <id>` and `node tools/build-index.js`; the shelf index lists only packages added that way. No AI tool approves or adds anything.
