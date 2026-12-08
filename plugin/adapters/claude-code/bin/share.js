#!/usr/bin/env node
// Claude Code adapter: print the shareable text of the last receipt, run by the user-only slash command. Calls only the contract.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 22) {
  console.log('NeverTwice needs Node 22 or newer: install it from nodejs.org'); process.exit(1);
}
const { personOnlyGate, shareCommand, pickEnv } = await import('../../../lib/contract/index.js');
const gate = personOnlyGate('share', process.argv.slice(2), { env: pickEnv() }); // the person's one-time proof, besides --from-command
const { code, out } = gate || shareCommand(process.argv.slice(2), { env: pickEnv() });
console.log(out);
process.exitCode = code;
