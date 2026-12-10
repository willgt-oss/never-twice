// 0.2.1 choose wording: every refusal that is about a choice, the skill and the choose command say that ONLY a choice the person types counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADAPTER } from '../check/env.js';
import { DENY_REASON, TYPED_CHOICE_SENTENCE, checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { REFUSAL } from '../../plugin/lib/choose/cli.js';
import { PATH_DENY_REASON, denyReason, checkToolCall } from '../../plugin/lib/choose/pathguard.js';

const SENTENCE = 'Only a choice the person types as /never-twice:choose counts; a call by the AI to the engine does not.';
test('TYPED-CHOICE the sentence is the same everywhere and says what it must', () => {
  assert.equal(TYPED_CHOICE_SENTENCE, SENTENCE);
});
test('TYPED-CHOICE every deny and refusal text about a choice, the skill and the choose command carry the sentence', () => {
  for (const [name, text] of [['DENY_REASON', DENY_REASON], ['choose REFUSAL', REFUSAL], ['PATH_DENY_REASON', PATH_DENY_REASON], ['denyReason()', denyReason('.never-twice/decisions/x.reuse.yaml', 'a reuse record')],
    ['skill', fs.readFileSync(path.join(ADAPTER, 'skills', 'never-twice-check', 'SKILL.md'), 'utf8')], ['choose command', fs.readFileSync(path.join(ADAPTER, 'commands', 'choose.md'), 'utf8')]]) {
    assert.ok(text.includes(SENTENCE), `${name} carries the sentence`);
  }
});
test('TYPED-CHOICE the real hook decisions (a Bash run of the choose script, a Write of a record) carry the sentence', () => {
  const bash = checkBashCommand('node plugin/adapters/claude-code/bin/choose.js build');
  assert.equal(bash.deny, true); assert.ok(bash.reason.includes(SENTENCE));
  const write = checkToolCall({ tool_name: 'Write', tool_input: { file_path: '.never-twice/decisions/x.reuse.yaml' } }, { cwd: '/tmp', bashDeny: checkBashCommand });
  assert.equal(write.deny, true); assert.ok(write.reason.includes(SENTENCE));
});
