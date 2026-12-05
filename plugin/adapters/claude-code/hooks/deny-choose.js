#!/usr/bin/env node
// Claude Code adapter: PreToolUse hook (matcher Bash|Edit|Write|MultiEdit|NotebookEdit|Read). Denies the model's Bash path to the developer-only scripts
// (choose, share, opt-in, refresh, get, setup, prepare, override), the AI's edit tools and shell writes on the record, the data
// folder and the event log, and, by the project's reuse_guard setting (off, report, enforce), an edit with no check run.
// Reads the hook input from stdin. Fails closed: input that cannot be read is denied. Calls only the contract.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 14 || (nodeVer[0] === 14 && nodeVer[1] < 17)) {
  process.stderr.write('Blocked: NeverTwice needs Node 14.17 or newer to guard this tool call: install it from nodejs.org\n'); process.exit(2); // exit 2 blocks; exit 1 would let the call through
}
import fs from 'node:fs';
const { checkBashCommand, checkToolCall, guardDecision, nowFrom } = await import('../../../lib/contract/index.js');

const MAX_STDIN = 1024 * 1024;

function readStdin() {
  const chunks = [];
  let total = 0;
  const buf = Buffer.alloc(65536);
  for (;;) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, buf.length, null);
    } catch (e) {
      if (e.code === 'EOF') break;
      if (e.code === 'EAGAIN') continue;
      throw e;
    }
    if (n === 0) break;
    total += n;
    if (total > MAX_STDIN) throw new Error('input too large');
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  process.stderr.write(`${reason}\n`);
  process.exit(2);
}

let input;
try {
  input = JSON.parse(readStdin());
} catch {
  deny('Blocked: the NeverTwice guard could not read this tool call.');
}
const verdict = checkToolCall(input, { cwd: process.cwd(), env: process.env, bashDeny: checkBashCommand });
if (verdict.deny) deny(verdict.reason);
const guard = guardDecision(input, { cwd: process.cwd(), env: process.env, now: nowFrom(process.env) });
if (guard.deny) deny(guard.reason);
if (guard.context) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: guard.context } }));
process.exit(0);
