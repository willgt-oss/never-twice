#!/usr/bin/env node
// Claude Code adapter: end of a feature. The AI may run it. It takes only the feature id; the outcome is read from the
// choice the person recorded, so nothing passed here can set or change it. Calls only the contract.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 22) {
  console.log('NeverTwice needs Node 22 or newer: install it from nodejs.org'); process.exit(1);
}
const { endCommand, nowFrom, pickEnv } = await import('../../../lib/contract/index.js');
const { code, out } = endCommand(process.argv.slice(2), { env: pickEnv(), cwd: process.cwd(), now: nowFrom(pickEnv()) });
console.log(out);
process.exitCode = code;
