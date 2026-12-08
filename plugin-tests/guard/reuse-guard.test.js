// The reuse guard (off, report, enforce), the override, the event log under the hook, and the new person-only commands.
// Run through the real hook script, as Claude Code runs it. Names carry the requirement id.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ADAPTER, NOW } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { startFeature, endFeature, applyChoice, overrideCommand, guardDecision, readGuardMode } from '../../plugin/lib/contract/index.js';
import { saveConfig } from '../../plugin/lib/check/index.js';
import { buildIndex } from '../../plugin/lib/search/indexer.js';

const HOOK = path.join(ADAPTER, 'hooks', 'deny-choose.js');
const LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z (REUSE_WOULD_REFUSE|REUSE_REFUSED) reason=[a-z-]+ feature=\S+$/;

function world(mode) {
  const root = fs.realpathSync(tmpDir('nt-rg'));
  const project = path.join(root, 'project');
  const data = path.join(root, 'plugin-data');
  const own = path.join(root, 'own');
  for (const d of [project, data, own]) fs.mkdirSync(d, { recursive: true });
  write(project, 'src/a.ts', 'export const a = 1;\n');
  write(own, 'retry.ts', '// retry failed calls with backoff\nexport const r = 1;\n');
  saveConfig(data, [own]);
  buildIndex({ folders: [own], dataDir: data });
  if (mode) write(project, '.willgt/never-twice.json', JSON.stringify({ reuse_guard: mode }));
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: data, HOME: path.join(root, 'home'), NEVER_TWICE_NOW: '2026-11-29T12:00:00Z' };
  const run = (tool, input, cwd = project) => spawnSync(process.execPath, [HOOK], { cwd, env, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }), encoding: 'utf8' });
  const edit = (file = 'src/a.ts') => run('Edit', { file_path: path.join(project, file), old_string: 'a', new_string: 'b' });
  const log = () => (fs.existsSync(path.join(data, 'reuse-guard.log')) ? fs.readFileSync(path.join(data, 'reuse-guard.log'), 'utf8').trim().split('\n') : []);
  const start = (id = 'feat-g') => startFeature({ description: 'retry failed calls with backoff', projectDir: project, dataDir: data, now: NOW, featureId: id });
  return { root, project, data, env, run, edit, log, start };
}

test('off is not built: it behaves as report, and the check prints one line saying so', () => {
  const w = world('off');
  const r = w.edit();
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /REUSE_WOULD_REFUSE/);
  assert.equal(w.log().length, 1);
  const text = w.start().text;
  assert.equal(text.split('\n').filter((l) => l.includes('reuse_guard:')).length, 1);
  assert.ok(text.includes('reuse_guard: off is not available yet (the default, report, is used)'));
  // report and the default print no such line
  for (const mode of ['report', 'enforce', null]) assert.ok(!world(mode).start().text.includes('reuse_guard:'), String(mode));
  assert.equal(readGuardMode(world('off').project), 'report');
});

test('report (also the default and any unknown value): the edit is allowed with a reminder, and REUSE_WOULD_REFUSE is printed and logged', () => {
  for (const mode of ['report', null, 'nonsense']) {
    const w = world(mode);
    const r = w.edit();
    assert.equal(r.status, 0, String(mode));
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.permissionDecision, undefined, 'the hook does not decide: it only adds the reminder');
    assert.match(out.hookSpecificOutput.additionalContext, /no reuse check has run/);
    assert.match(out.hookSpecificOutput.additionalContext, /2026-11-29T12:00:00Z REUSE_WOULD_REFUSE reason=no-check feature=none/);
    assert.equal(w.log().length, 1);
    assert.match(w.log()[0], LINE);
    assert.ok(w.log()[0].includes('REUSE_WOULD_REFUSE'));
  }
});

test('enforce: the edit is denied with a reason and REUSE_REFUSED is logged; a check lets it through; finishing the feature closes it again', () => {
  const w = world('enforce');
  for (const [tool, key] of [['Edit', 'file_path'], ['Write', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path']]) {
    const r = w.run(tool, { [key]: path.join(w.project, 'src/a.ts') });
    assert.equal(r.status, 2, tool);
    assert.match(r.stderr, /no reuse check has run/);
    assert.match(r.stderr, /REUSE_REFUSED reason=no-check feature=none/);
  }
  assert.match(w.log()[0], LINE);
  // a check ran for the current feature: allowed, no text
  assert.equal(w.start().ok, true);
  const ok = w.edit();
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, '');
  // a file outside the project is not the feature's file
  assert.equal(w.run('Write', { file_path: path.join(w.root, 'elsewhere.txt') }).status, 0);
  // the feature ends: the next one needs its own check
  assert.equal(applyChoice({ featureId: 'feat-g', projectDir: w.project, dataDir: w.data, outcome: 'build', now: NOW }).ok, true);
  assert.equal(endFeature({ featureId: 'feat-g', projectDir: w.project, dataDir: w.data, now: NOW }).ok, true);
  assert.equal(w.edit().status, 2);
});

test('enforce: after the person-typed override the edit is allowed and the reason is in the reuse record; the AI\'s call is refused and the edit stays denied', () => {
  const w = world('enforce');
  const ai = overrideCommand(['because the AI says so'], { env: { CLAUDE_PLUGIN_DATA: w.data }, cwd: w.project, now: NOW });
  assert.equal(ai.code, 3, 'without --from-command the call is refused');
  assert.equal(w.edit().status, 2);
  assert.ok(!fs.existsSync(path.join(w.project, '.never-twice', 'decisions')), 'nothing was written');
  for (const cmd of ['sh "$CLAUDE_PLUGIN_ROOT/adapters/claude-code/bin/run" override --from-command because', 'node adapters/claude-code/bin/override.js --from-command x']) {
    const r = w.run('Bash', { command: cmd });
    assert.equal(r.status, 2, cmd);
  }
  const person = overrideCommand(['--from-command', 'spike', 'for', 'the', 'demo'], { env: { CLAUDE_PLUGIN_DATA: w.data }, cwd: w.project, now: NOW });
  assert.equal(person.code, 0);
  const recs = fs.readdirSync(path.join(w.project, '.never-twice', 'decisions'));
  assert.equal(recs.length, 1);
  const text = fs.readFileSync(path.join(w.project, '.never-twice', 'decisions', recs[0]), 'utf8');
  assert.match(text, /^override:\n {2}by: person\n {2}at: 2026-11-23\n {2}reason: "spike for the demo"$/m);
  assert.equal(w.edit().status, 0, 'allowed after the typed override');
  assert.equal(w.edit().stdout, '');
  // the same feature with a check, then an override: the reason goes into that record
  const w2 = world('enforce');
  w2.start('feat-h');
  overrideCommand(['--from-command', 'second', 'reason'], { env: { CLAUDE_PLUGIN_DATA: w2.data }, cwd: w2.project, now: NOW });
  assert.match(fs.readFileSync(path.join(w2.project, '.never-twice', 'decisions', 'feat-h.reuse.yaml'), 'utf8'), /reason: "second reason"/);
});

test('the setting file and the guard state are not the AI\'s to edit', () => {
  const w = world('enforce');
  assert.equal(w.edit('.willgt/never-twice.json').status, 2);
  assert.equal(w.run('Write', { file_path: path.join(w.data, 'guard-state.json') }).status, 2);
  assert.equal(w.run('Bash', { command: 'echo {} > .willgt/never-twice.json' }).status, 2);
});

test('the hook refuses an edit, a write and a shell redirect on events.jsonl and its closed files', () => {
  const w = world('off');
  write(w.data, 'events.jsonl', '');
  write(w.data, 'events-1.jsonl', '');
  const ev = path.join(w.data, 'events.jsonl');
  assert.equal(w.run('Edit', { file_path: ev, old_string: 'a', new_string: 'b' }).status, 2);
  assert.equal(w.run('Write', { file_path: ev, content: '{}' }).status, 2);
  assert.equal(w.run('MultiEdit', { file_path: path.join(w.data, 'events-1.jsonl') }).status, 2);
  assert.equal(w.run('Bash', { command: `echo '{}' >> "${ev}"` }).status, 2);
  assert.equal(w.run('Bash', { command: 'echo x > events.jsonl' }).status, 2);
  assert.equal(w.run('Bash', { command: 'rm events-1.jsonl' }).status, 2);
  assert.equal(w.run('Write', { file_path: path.join(w.project, 'copied', 'events.jsonl') }).status, 2, 'a file of that name anywhere');
  assert.equal(w.run('Bash', { command: `cat "${ev}"` }).status, 0, 'reading it is allowed');
});

test('the hook denies the model\'s path to choose, get, setup, prepare and override, and allows ordinary commands and the person\'s own flow', () => {
  const w = world('off');
  const denied = ['sh "$P/bin/run" setup --from-command /x', 'sh "$P/bin/run" get some-package', 'node adapters/claude-code/bin/get.js a', 'sh "$P/bin/run" prepare pkg', 'sh "$P/bin/run" override --from-command r', 'node bin/setup.js --from-command .', 'sh "$P/bin/run" choose --from-command build'];
  for (const c of denied) assert.equal(w.run('Bash', { command: c }).status, 2, c);
  const allowed = ['sh "$P/adapters/claude-code/bin/run" check "retry"', 'sh "$P/adapters/claude-code/bin/run" end --feature-id feat-g', 'npm test', 'git status'];
  for (const c of allowed) assert.equal(w.run('Bash', { command: c }).status, 0, c);
});

test('guardDecision: a project without the setting file uses report; only edit tools are looked at', () => {
  const w = world(null);
  assert.equal(guardDecision({ tool_name: 'Bash', tool_input: { command: 'echo x > src/a.ts' } }, { cwd: w.project, env: w.env, now: NOW }).deny, false);
  const d = guardDecision({ tool_name: 'Edit', tool_input: { file_path: path.join(w.project, 'src/a.ts') } }, { cwd: w.project, env: w.env, now: NOW });
  assert.equal(d.deny, false);
  assert.match(d.context, /REUSE_WOULD_REFUSE/);
});
