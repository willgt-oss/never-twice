#!/usr/bin/env node
// Claude Code adapter: start of a feature. Calls only the contract. Usage: node check.js "<one-line need>" | --setup <folder> ...
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 14 || (nodeVer[0] === 14 && nodeVer[1] < 17)) {
  console.log('NeverTwice needs Node 14.17 or newer: install it from nodejs.org'); process.exit(1);
}
const { startCommand, nowFrom } = await import('../../../lib/contract/index.js');
const { code, out } = startCommand(process.argv.slice(2), { env: process.env, cwd: process.cwd(), now: nowFrom(process.env) });
console.log(out);
process.exitCode = code;
