#!/usr/bin/env node
// Claude Code adapter: prepares a spec package for the shelf, run by the user-only slash command. Prepares and shows; publishes nothing.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 14 || (nodeVer[0] === 14 && nodeVer[1] < 17)) {
  console.log('NeverTwice needs Node 14.17 or newer: install it from nodejs.org'); process.exit(1);
}
const { personOnlyGate, prepareCommand } = await import('../../../lib/contract/index.js');
const gate = personOnlyGate('prepare', process.argv.slice(2), { env: process.env });
const { code, out } = gate || prepareCommand(process.argv.slice(2), { cwd: process.cwd() });
console.log(out);
process.exitCode = code;
