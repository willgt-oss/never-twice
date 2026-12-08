#!/usr/bin/env node
// Claude Code adapter: the developer's choice, run by the user-only slash command. Calls only the contract.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 22) {
  console.log('NeverTwice needs Node 22 or newer: install it from nodejs.org'); process.exit(1);
}
const { personOnlyGate, chooseCommand, nowFrom, pickEnv } = await import('../../../lib/contract/index.js');
const gate = personOnlyGate('choose', process.argv.slice(2), { env: pickEnv() }); // the person's one-time proof, besides --from-command
const { code, out } = gate || chooseCommand(process.argv.slice(2), { env: pickEnv(), cwd: process.cwd(), now: nowFrom(pickEnv()) });
console.log(out);
process.exitCode = code;
