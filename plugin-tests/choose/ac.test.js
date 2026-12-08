// Acceptance checks of the saved reuse record, the saved nothing-found row and the AI never choosing. Test names start with the AC id; tests/acceptance.sh prints PASS/FAIL per id.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCheckFor, chooseIn, readRecord, hasRecord } from './env.js';
import { hitId } from '../../plugin/lib/reuserecord/index.js';
import { listAiExposedActions, frontmatter } from '../../plugin/lib/choose/exposed.js';
import { ADAPTER } from '../check/env.js';
import { tmpDir } from '../search/helpers.js';

const NEED = 'retry with exponential backoff';
const hook = (command) => {
  const r = spawnSync(process.execPath, [path.join(ADAPTER, 'hooks', 'deny-choose.js')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });
  return r;
};

test('after a run the reuse record has a module_candidates entry per hit and the choice made', () => {
  const s = runCheckFor(NEED);
  const last = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'last-check.json'), 'utf8'));
  assert.ok(last.hits.length >= 2, 'fixture gives at least two hits');
  const r = chooseIn(s, ['--from-command', 'reuse', '2']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Recorded your choice: reuse hit 2/);
  const rec = readRecord(s.cwd);
  assert.match(rec.file, /\.never-twice\/decisions\/retry-with-exponential-backoff-2026-11-23\.reuse\.yaml$/);
  // the shared reader's view: exactly the fixture's hit ids, in order
  const expected = last.hits.map((h) => hitId(h, s.cwd));
  assert.deepEqual(rec.ids, expected);
  assert.equal(new Set(rec.ids).size, rec.ids.length);
  assert.ok(rec.ids.includes('rate-limiter') || last.hits.every((h) => h.source !== 'shelf' || rec.ids.includes(hitId(h, s.cwd))));
  // the choice: hit 2 is chosen, the others are not
  rec.cands.forEach((c, i) => {
    assert.equal(c.confirmation, i === 1 ? 'already-exists' : 'unconfirmed');
    assert.notEqual(c.recommendation, 'pending');
    assert.equal(c.recommendation === 'build', i !== 1);
  });
  assert.deepEqual(rec.caps.map((c) => [c.need, c.recommendation]), [[NEED, 'adopt']]); // hit 2 is a free-shelf module: adopt (own work would be reuse-internal)
  assert.equal(rec.caps[0].found.length, last.hits.length, 'one found entry per hit');
  assert.deepEqual(rec.caps[0].found.map((f) => f.fit), last.hits.map((_, i) => (i === 1 ? 'full' : 'none')));
});

test('a fixture with no match saves a record with recommendation build and a why', () => {
  const s = runCheckFor('kubernetes operator reconciler');
  assert.match(s.checkOut, /nothing exists that matches/);
  const r = chooseIn(s, ['--from-command', 'build']);
  assert.equal(r.code, 0, r.out);
  assert.ok(hasRecord(s.cwd));
  const rec = readRecord(s.cwd);
  assert.equal(rec.caps.length, 1);
  assert.equal(rec.caps[0].need, 'kubernetes operator reconciler');
  assert.equal(rec.caps[0].recommendation, 'build');
  assert.match(rec.caps[0].why, /nothing exists that matches/);
  assert.deepEqual(rec.ids, [], 'no hits, no module candidates');
});

test('the actions exposed to the AI contain no choose action, and a call by the model is refused', () => {
  // 1. the exposed list, parsed from the plugin files
  const exposed = listAiExposedActions(ADAPTER);
  assert.ok(exposed.length >= 1);
  for (const a of exposed) {
    assert.ok(!/choose/i.test(a.name), `${a.kind} ${a.name} is a choose action`);
    assert.ok(!a.text.includes('choose.js'), `${a.name} tells the AI to run choose.js`);
    assert.ok(!/(run|execute|invoke|call)[^\n]{0,40}\/never-twice:choose/i.test(a.text), `${a.name} tells the AI to run the choose command`);
  }
  // 2. the choose command exists but is not model-invocable, and runs by inline shell expansion
  const cmd = fs.readFileSync(path.join(ADAPTER, 'commands', 'choose.md'), 'utf8');
  assert.equal(frontmatter(cmd)['disable-model-invocation'], 'true');
  assert.equal(frontmatter(cmd)['argument-hint'], 'reuse|adapt|build <n>');
  assert.ok(cmd.split('\n').includes('!`sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" choose --from-command $ARGUMENTS`'));
  assert.ok(!listAiExposedActions(ADAPTER).some((a) => a.kind === 'command' && a.name === 'choose'));
  // 3. the model's Bash path is denied by the hook
  const cfg = JSON.parse(fs.readFileSync(path.join(ADAPTER, 'hooks', 'hooks.json'), 'utf8'));
  const pre = cfg.hooks.PreToolUse;
  assert.equal(pre.length, 1);
  assert.equal(pre[0].matcher, 'Bash|Edit|Write|MultiEdit|NotebookEdit|Read');
  // exec form (the documented command + args): sh runs the launcher file, whose extension agrees with the interpreter
  assert.equal(pre[0].hooks[0].command, 'sh');
  assert.deepEqual(pre[0].hooks[0].args, ['${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh', 'deny-choose']);
  for (const launcher of ['sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" choose --from-command reuse 1', "sh  bin/run.sh   'cho'ose build", 'sh bin/run.sh\tshare', 'sh bin/run.sh optin counters on',
    // the old launcher name stays refused
    'sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run" choose --from-command reuse 1', "sh  bin/run   'cho'ose build", 'sh bin/run\tshare', 'sh bin/run optin counters on'])
    assert.equal(hook(launcher).status, 2, launcher);
  assert.equal(hook('sh bin/run.sh check "x"').status, 0);
  assert.equal(hook('sh bin/run check "x"').status, 0);
  assert.equal(hook('sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" end --feature-id a-b').status, 0);
  assert.equal(hook('sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run" end --feature-id a-b').status, 0);
  const denied = hook(`node ${ADAPTER}/bin/choose.js --from-command reuse 1`);
  assert.equal(denied.status, 2);
  const out = JSON.parse(denied.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /developer only/);
  const allowed = hook('node bin/check.js "rate limiter"');
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stdout, '');
  // 4. calling the action without the developer's command is refused and writes nothing
  const s = runCheckFor(NEED);
  const before = readRecord(s.cwd).text; // the start step already wrote the record, every choice pending
  assert.match(before, /recommendation: pending/);
  const bare = chooseIn(s, ['reuse', '1']);
  assert.notEqual(bare.code, 0);
  assert.match(bare.out, /^Refused/);
  const proc = spawnSync(process.execPath, [path.join(ADAPTER, 'bin', 'choose.js'), 'reuse', '1'], { cwd: s.cwd, env: { ...process.env, CLAUDE_PLUGIN_DATA: s.dataDir }, encoding: 'utf8' });
  assert.notEqual(proc.status, 0);
  assert.equal(readRecord(s.cwd).text, before, 'a refused call changes nothing');
});
