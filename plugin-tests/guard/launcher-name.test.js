// The launcher is bin/run.sh (it was bin/run). The guard that keeps the AI from the person-only commands must recognise BOTH names,
// the way it always did: plain, with quotes or backslashes spliced in, from the folder itself, and through the real hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ADAPTER } from '../check/env.js';
import { checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { bashWritesProtected } from '../../plugin/lib/choose/pathguard.js';
import { PERSON_COMMANDS } from '../../plugin/lib/choose/nonce.js';

const HOOK = path.join(ADAPTER, 'hooks', 'deny-choose.js');
const LAUNCHERS = ['run.sh', 'run']; // the new name first; the old name stays refused
const hook = (command) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });

for (const l of LAUNCHERS) {
  for (const cmd of PERSON_COMMANDS) {
    const forms = [
      `sh "\${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/${l}" ${cmd} --from-command x`,
      `sh bin/${l} ${cmd} x`,
      `cd adapters/claude-code/bin && sh ${l} ${cmd} x`,
      `sh  "$P/bin/${l}"   ${cmd}`,
      `sh bin/${l}\t${cmd}`,
      `sh 'bin/${l.split('').join("'")}' ${cmd.split('').join("'")}`,
      `sh bin/${l.split('').join('\\')} ${cmd.split('').join('\\')}`,
      `bash -c 'sh bin/${l} ${cmd} x'`,
    ];
    test(`the guard denies the launcher ${l} with ${cmd} in every form (plain, spliced, from the folder)`, () => {
      for (const f of forms) assert.equal(checkBashCommand(f).deny, true, f);
    });
  }
  test(`the launcher ${l} with check or end (the two commands the AI runs) is allowed, also on a protected-name line`, () => {
    for (const f of [`sh "$P/adapters/claude-code/bin/${l}" check "retry"`, `sh bin/${l} end --feature-id a-b`, `sh "\${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/${l}" check "x"`]) {
      assert.equal(checkBashCommand(f).deny, false, f);
      assert.equal(bashWritesProtected(f), false, f);
    }
  });
}

test('the real hook script refuses a person-only command through either launcher name (exit 2) and lets check and end through (exit 0)', () => {
  for (const l of LAUNCHERS) {
    assert.equal(hook(`sh bin/${l} setup /x`).status, 2, l);
    assert.equal(hook(`sh bin/${l} choose build`).status, 2, l);
    assert.equal(hook(`sh bin/${l} get id`).status, 2, l);
    assert.equal(hook(`sh bin/${l} check "x"`).status, 0, l);
    assert.equal(hook(`sh bin/${l} end --feature-id a-b`).status, 0, l);
  }
});

test('words that merely contain "run.sh" or "run" are not refused: a script named crun.sh or "run.shell", npm run get-data', () => {
  for (const f of ['sh scripts/crun.sh get-data', 'npm run get-data', 'sh run.shell build', 'echo run.sh']) assert.equal(checkBashCommand(f).deny, false, f);
});
