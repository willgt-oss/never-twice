#!/usr/bin/env node
// Claude Code adapter: UserPromptSubmit hook. When the PERSON submits a prompt that starts with /never-twice:<command> for a
// person-only command, it writes the one-time proof (nonce-<command>.json) in the data folder. It writes nothing else, prints
// nothing (anything printed would reach the AI's context) and never blocks the prompt. On an old or missing Node it issues no
// proof, so the person-only commands refuse. Reads the hook input from stdin: the field `prompt`.
const nodeVer = process.versions.node.split('.').map(Number);
if (nodeVer[0] < 14 || (nodeVer[0] === 14 && nodeVer[1] < 17)) process.exit(0);
const fs = await import('node:fs');
let prompt = '';
try {
  const chunks = [];
  const buf = Buffer.alloc(65536);
  let total = 0;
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
    if (total > 1024 * 1024) process.exit(0);
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  prompt = input && typeof input.prompt === 'string' ? input.prompt : '';
} catch {
  process.exit(0);
}
const { commandFromPrompt, issueNonce } = await import('../../../lib/contract/index.js');
const cmd = commandFromPrompt(prompt);
if (cmd) issueNonce(cmd, { dataDir: null, now: Date.now(), shared: true, env: process.env });
process.exit(0);
