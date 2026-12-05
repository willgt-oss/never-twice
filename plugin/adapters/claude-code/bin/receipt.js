#!/usr/bin/env node
// Claude Code adapter: prints the last savings receipt, read from the event log, run by the user-only slash command. Calls only the contract.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 14 || (nodeVer[0] === 14 && nodeVer[1] < 17)) {
  console.log('NeverTwice needs Node 14.17 or newer: install it from nodejs.org'); process.exit(1);
}
const { receiptCommand } = await import('../../../lib/contract/index.js');
const { code, out } = receiptCommand(process.argv.slice(2), { env: process.env });
console.log(out);
process.exitCode = code;
