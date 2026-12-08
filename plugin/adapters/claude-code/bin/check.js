#!/usr/bin/env node
// Claude Code adapter: start of a feature. Calls only the contract. Usage: node check.js "<one-line need>" | --setup <folder> ...
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 22) {
  console.log('NeverTwice needs Node 22 or newer: install it from nodejs.org'); process.exit(1);
}
const { startCommand, nowFrom, pickEnv } = await import('../../../lib/contract/index.js');
const { code, out } = startCommand(process.argv.slice(2), { env: pickEnv(), cwd: process.cwd(), now: nowFrom(pickEnv()) });
console.log(out);
process.exitCode = code;
