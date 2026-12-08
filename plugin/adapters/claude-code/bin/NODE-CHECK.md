# Node version check for every script in this folder

Put these 4 lines first in every new `*.js` script here (get, setup, prepare, override, ...), before any import of
plugin code. Load plugin code afterwards with a dynamic `await import(...)`. Copy them exactly:

```js
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 22) {
  console.log('NeverTwice needs Node 22 or newer: install it from nodejs.org'); process.exit(1);
}
```

The launcher `run.sh` prints the same single line (and exits 1) when Node is missing, and runs `node-check.cjs` (a plain CommonJS file
that any Node can read) before every script, so an older Node gets the same line. The test `plugin-tests/runtime/node-floor.test.js` runs
every script here under a stubbed `process.versions` and fails if a script lacks the check, has a different message, or runs anything before it.
