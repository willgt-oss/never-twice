#!/usr/bin/env node
// Claude Code adapter: fetch one package of the free shelf, run by the user-only slash command (with refresh, the only step that
// may use the network, and only when the developer asks). Calls only the contract.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 14 || (nodeVer[0] === 14 && nodeVer[1] < 17)) {
  console.log('NeverTwice needs Node 14.17 or newer: install it from nodejs.org'); process.exit(1);
}
const { personOnlyGate, getCommand, nowFrom } = await import('../../../lib/contract/index.js');
const gate = personOnlyGate('get', process.argv.slice(2), { env: process.env }); // the person's one-time proof, besides --from-command
const { code, out } = gate || await getCommand(process.argv.slice(2), { env: process.env, cwd: process.cwd(), now: nowFrom(process.env) });
console.log(out);
process.exitCode = code;
