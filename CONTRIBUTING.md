# Contributing to NeverTwice

Thank you for helping. NeverTwice is Apache-2.0 licensed. There is no CLA to sign.

## Developer Certificate of Origin (DCO)

Every commit carries a `Signed-off-by` line. It says you wrote the change, or have the right to submit it under the project's licence, as set out in the Developer Certificate of Origin 1.1 (developercertificate.org).

Add it with `git commit -s`, which adds a line of the form `Signed-off-by:` followed by your name and the email address set in your git configuration.

A pull request with a commit that has no `Signed-off-by` line is asked to add one before it is merged.

## How to work on it

- Plain Node (14.17 or newer), pure JavaScript, no dependencies. Please do not add one.
- Run the tests: `cd plugin && node --test`. The acceptance checks: `./tests/acceptance.sh`. Year-scale check: `./tests/scale.sh`.
- Nothing in the plugin may make a network call except refreshing the shelf copy and fetching the one package that `get` asks for, and nothing may call a model. A test checks this; keep it green.
- The person decides, the AI never does: do not add any action that lets the AI set a choice, share, or change an opt-in.

## Adding a package to the shelf

A package is a folder with `SPEC.md`, `ac.feature` (the acceptance checks, one scenario per requirement, each tagged `@REQ-...`), the interface, a `LICENSE` file and, optionally, one reference implementation in `reference/`.

1. Run `/never-twice:prepare <folder>` (add `--terms <file>` with your own list of private terms). It scans the allow-listed files for secrets and for your terms, checks the licence and the scenarios, builds the package folder, shows the result and stops. It publishes nothing and opens no pull request.
2. The licence is Apache-2.0. Every commit carries a `Signed-off-by` line (Developer Certificate of Origin; `git commit -s`). Prepare reads the folder's git history with fixed read-only `git` calls and refuses the package if any commit lacks the line, naming the commits. A package that is not in a git repository needs `--commits <file>` (the output of `git log`); with neither, prepare refuses.
3. You open a pull request to the shelf repository, [willgt-oss/never-twice-shelf](https://github.com/willgt-oss/never-twice-shelf): add your package folder, run its `node tools/validate-package.js <id>` and `node tools/build-index.js`, and sign off every commit.
4. WillGT reviews the pull request and merges it. The shelf index lists only merged packages. No AI tool approves or merges.
