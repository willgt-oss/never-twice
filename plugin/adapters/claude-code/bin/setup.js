#!/usr/bin/env node
// Claude Code adapter: the developer's choice of what is read, run by the user-only slash command. Shows what it will read and saves the folder. Calls only the contract.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 22) {
  console.log('NeverTwice needs Node 22 or newer: install it from nodejs.org'); process.exit(1);
}
const { personOnlyGate, setupCommand, pickEnv } = await import('../../../lib/contract/index.js');
const gate = personOnlyGate('setup', process.argv.slice(2), { env: pickEnv() }); // the person's one-time proof, besides --from-command
const { code, out } = gate || setupCommand(process.argv.slice(2), { env: pickEnv(), cwd: process.cwd() });
console.log(out);
process.exitCode = code;
