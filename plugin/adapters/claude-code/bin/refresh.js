#!/usr/bin/env node
// Claude Code adapter: refresh the local shelf copy, run by the user-only slash command (the only step that may use the
// network, and only when the developer asks). Calls only the contract.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 22) {
  console.log('NeverTwice needs Node 22 or newer: install it from nodejs.org'); process.exit(1);
}
const { personOnlyGate, refreshCommand, nowFrom, pickEnv } = await import('../../../lib/contract/index.js');
const gate = personOnlyGate('refresh', process.argv.slice(2), { env: pickEnv() }); // the person's one-time proof, besides --from-command
const { code, out } = gate || await refreshCommand(process.argv.slice(2), { env: pickEnv(), cwd: process.cwd(), now: nowFrom(pickEnv()) });
console.log(out);
process.exitCode = code;
