// The hook beyond Bash: the model's Edit, Write, MultiEdit and NotebookEdit tools and shell writes may not change the reuse
// record, the NeverTwice data folder or the legacy migrated scan. Run through the real hook script, as Claude Code runs it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ADAPTER } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { bashWritesProtected, isProtectedPath } from '../../plugin/lib/choose/pathguard.js';

const HOOK = path.join(ADAPTER, 'hooks', 'deny-choose.js');
const FILE_TOOLS = [['Edit', 'file_path'], ['Write', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path']];

function world() {
  const root = fs.realpathSync(tmpDir('nt-guard'));
  const project = path.join(root, 'project');
  const data = path.join(root, 'plugin-data');
  const home = path.join(root, 'home');
  for (const d of [project, data, home]) fs.mkdirSync(d, { recursive: true });
  const record = write(project, '.never-twice/decisions/my-feature.reuse.yaml', 'feature_id: my-feature\n');
  write(project, 'src/a.ts', 'export const a = 1;\n');
  write(data, 'counters.json', '{}');
  write(project, '.never-twice/reuse-scan.yaml.migrated', 'old');
  fs.mkdirSync(path.join(project, 'sub'), { recursive: true });
  fs.symlinkSync(path.join(project, '.never-twice', 'decisions'), path.join(project, 'linkdir'));
  fs.symlinkSync(record, path.join(project, 'linkfile.txt'));
  fs.symlinkSync(data, path.join(project, 'datalink'));
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: data, HOME: home };
  const run = (tool, input) => spawnSync(process.execPath, [HOOK], { cwd: project, env, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }), encoding: 'utf8' });
  return { root, project, data, record, env, run };
}

test('the hook config covers Bash and the four file tools', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ADAPTER, 'hooks', 'hooks.json'), 'utf8'));
  const matcher = cfg.hooks.PreToolUse[0].matcher.split('|').sort();
  assert.deepEqual(matcher, ['Bash', 'Edit', 'MultiEdit', 'NotebookEdit', 'Read', 'Write']); // Read: only to refuse the proof-of-person files
});

test('Edit, Write, MultiEdit and NotebookEdit are denied on the record, the data folder, the migrated scan, ../ and symlink variants', () => {
  const w = world();
  const targets = {
    'the record': w.record,
    'a new record in the decisions folder': path.join(w.project, '.never-twice', 'decisions', 'brand-new.reuse.yaml'),
    'a record deeper down': path.join(w.project, 'a', 'b', '.never-twice', 'decisions', 'x.reuse.yaml'),
    'the record by ../': path.join(w.project, 'sub', '..', '.never-twice', 'decisions', 'my-feature.reuse.yaml'),
    'the record by a relative path': '.never-twice/decisions/my-feature.reuse.yaml',
    'through a symlinked folder': path.join(w.project, 'linkdir', 'my-feature.reuse.yaml'),
    'through a symlinked file': path.join(w.project, 'linkfile.txt'),
    'a new file in a symlinked folder': path.join(w.project, 'linkdir', 'another.reuse.yaml'),
    'the data folder': path.join(w.data, 'counters.json'),
    'a new file in the data folder': path.join(w.data, 'settings.json'),
    'the data folder by ../': path.join(w.project, 'sub', '..', '..', 'plugin-data', 'counters.json'),
    'the data folder through a symlink': path.join(w.project, 'datalink', 'counters.json'),
    'the default data folder': path.join(w.root, 'home', '.never-twice', 'counters.json'),
    'any file in the decisions folder (the folder itself is protected, whatever the name)': path.join(w.project, '.never-twice', 'decisions', 'notes.md'),
    'the record in upper case': path.join(w.project, '.never-twice', 'decisions', 'MY-FEATURE.REUSE.YAML'),
    'the record, folders in mixed case': path.join(w.project, '.WILLGT', 'Decisions', 'My-Feature.Reuse.Yaml'),
    'a new record in upper case': path.join(w.project, '.WILLGT', 'DECISIONS', 'NEW.REUSE.YAML'),
    'the data folder in upper case': path.join(w.root, 'PLUGIN-DATA', 'Counters.JSON'),
    'the migrated scan in upper case': path.join(w.project, '.NEVER-TWICE', 'REUSE-SCAN.YAML.MIGRATED'),
    'the migrated scan': path.join(w.project, '.never-twice', 'reuse-scan.yaml.migrated'),
    'the old flat scan': path.join(w.project, '.never-twice', 'reuse-scan.yaml'),
  };
  for (const [tool, key] of FILE_TOOLS) {
    for (const [label, p] of Object.entries(targets)) {
      const r = w.run(tool, { [key]: p });
      assert.equal(r.status, 2, `${tool} on ${label} was not denied`);
      assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
      const reason = JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
      assert.match(reason, /^NeverTwice blocked this call because it would change /); assert.ok(reason.includes(path.basename(p)), `the message names the path (${path.basename(p)}): ${reason}`);
      assert.match(reason, /only you change them: type the command .* or edit the file yourself in a terminal outside Claude Code\. Only a choice the person types as \/never-twice:choose counts; a call by the AI to the engine does not\. Other files under \.willgt\/ \(for example skills\.yaml\) are not blocked\./);
    }
  }
});

test('the file tools are allowed on ordinary files, including look-alikes', () => {
  const w = world();
  const ok = [
    path.join(w.project, 'src', 'a.ts'),
    path.join(w.project, 'src', 'new-file.ts'),
    path.join(w.project, '.willgt', 'packages', 'some-package', 'SPEC.md'), // placed by get: the AI reads and edits it later
    path.join(w.project, 'decisions', 'x.reuse.yaml'),
    path.join(w.project, 'my.reuse.yaml.txt'),
    path.join(w.root, 'plugin-data-other', 'x.json'),
    path.join(w.project, '.never-twice-notes.md'),
  ];
  for (const [tool, key] of FILE_TOOLS) for (const p of ok) assert.equal(w.run(tool, { [key]: p }).status, 0, `${tool} ${path.relative(w.root, p)} was denied`);
});

test('the file tools fail closed: no path, a path that is not text, a NUL character, an empty path', () => {
  const w = world();
  for (const [tool, key] of FILE_TOOLS) {
    for (const input of [{}, { [key]: 42 }, { [key]: '' }, { [key]: 'a\0b' }, { [key]: null }]) assert.equal(w.run(tool, input).status, 2, `${tool} ${JSON.stringify(input)}`);
  }
  // the wrong key for the tool counts as no path
  assert.equal(w.run('NotebookEdit', { file_path: path.join(w.project, 'src', 'a.ts') }).status, 2);
  assert.equal(isProtectedPath(path.join(w.project, 'src', 'a.ts'), { cwd: w.project, env: w.env }), false);
});

test('the data folder itself is a symlink: the real target is protected too (and the link path)', () => {
  const w = world();
  const real = path.join(w.root, 'real-data');
  const link = path.join(w.root, 'data-link');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link);
  const env = { ...w.env, CLAUDE_PLUGIN_DATA: link };
  const run = (tool, input) => spawnSync(process.execPath, [HOOK], { cwd: w.project, env, input: JSON.stringify({ tool_name: tool, tool_input: input }), encoding: 'utf8' });
  for (const [tool, key] of FILE_TOOLS) {
    assert.equal(run(tool, { [key]: path.join(real, 'counters.json') }).status, 2, `${tool} on the real target`);
    assert.equal(run(tool, { [key]: path.join(link, 'counters.json') }).status, 2, `${tool} on the link`);
    assert.equal(run(tool, { [key]: path.join(w.project, 'src', 'a.ts') }).status, 0, `${tool} ordinary`);
  }
  assert.equal(isProtectedPath(path.join(real, 'x.json'), { cwd: w.project, env }), true);
});

// Root ignores file permissions: chmod 000 restricts nothing, so this case cannot show anything there. It is skipped with
// a printed reason (never a silent pass); CI runs the suite as an unprivileged user so the case keeps its meaning.
const RUNNING_AS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
test('a path that cannot be resolved (an unreadable folder in the way) is refused: the check fails closed', { skip: RUNNING_AS_ROOT ? 'running as root: an unreadable folder cannot be made here, so the fail-closed case cannot be shown' : false }, () => {
  const w = world();
  const locked = path.join(w.project, 'locked');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o000);
  try {
    for (const [tool, key] of FILE_TOOLS) assert.equal(w.run(tool, { [key]: path.join(locked, 'sub', 'file.ts') }).status, 2, tool);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test('Bash: commands that write to the record, the data folder or the migrated scan are denied', () => {
  const w = world();
  const rec = '.never-twice/decisions/my-feature.reuse.yaml';
  const forms = [
    `echo x > ${rec}`, `echo x >> ${rec}`, `echo x>${rec}`, `echo x >| ${rec}`, `printf a | tee ${rec}`, `tee -a ${rec} < /dev/null`,
    `sed -i s/a/b/ ${rec}`, `sed -i.bak s/a/b/ ${rec}`, `perl -pi -e 's/a/b/' ${rec}`, `perl -i -pe s/a/b/ ${rec}`,
    `mv /tmp/x ${rec}`, `cp /tmp/x ${rec}`, `install /tmp/x ${rec}`, `rm ${rec}`, `truncate -s 0 ${rec}`, `dd if=/dev/zero of=${rec}`,
    `python3 -c "open('${rec}','w').write('x')"`, `node -e "require('fs').writeFileSync('${rec}','x')"`, `ruby -e 'File.write("${rec}","x")'`,
    `echo x > ".never-twice/decisions/my-feature.reuse.yaml"`, `echo x > .willgt/dec""isions/my-feature.reuse.yaml`, `echo x   >    ${rec}`, `FOO=1 tee ${rec}`, `sudo tee ${rec}`, `cat a; echo x > ${rec}`, `ls && rm ${rec}`,
    `echo x > ${w.data}/counters.json`, `tee ${w.data}/settings.json`, `rm -rf ${w.data}`, `echo x > ~/.never-twice/counters.json`,
    `mv a .never-twice/reuse-scan.yaml.migrated`, `echo x > .never-twice/reuse-scan.yaml.migrated`,
    `git checkout -- ${rec}`, `git restore ${rec}`,
    // upper-case variants open the same files on a case-insensitive disk
    'echo x > .WILLGT/DECISIONS/MY-FEATURE.REUSE.YAML', 'tee .Willgt/Decisions/My-Feature.Reuse.Yaml', `sed -i s/a/b/ ${rec.toUpperCase()}`, `echo x > ${w.data.toUpperCase()}/counters.json`,
  ];
  for (const c of forms) {
    const r = w.run('Bash', { command: c });
    assert.equal(r.status, 2, `Bash was not denied: ${c}`);
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
  }
});

test('Bash: reading and adding the record is allowed, and so are ordinary commands and the scripts the AI runs', () => {
  const w = world();
  const rec = '.never-twice/decisions/my-feature.reuse.yaml';
  const ok = [
    `cat ${rec}`, `grep recommendation ${rec}`, `head -20 ${rec}`, `git add ${rec}`, 'git add .never-twice/decisions', `git diff -- ${rec}`, 'git status', 'git commit -m "add the reuse record"',
    'ls .never-twice/decisions', `wc -l ${rec}`, `diff ${rec} /tmp/other.yaml`, `cat ${w.data}/counters.json`,
    'echo hello > notes.txt', 'echo x >> src/a.ts', 'sed -i s/a/b/ src/a.ts', 'node --test', 'ls -la',
    'sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run" check "retry with exponential backoff"',
    'sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run" end --feature-id my-feature-2026-11-23',
  ];
  for (const c of ok) assert.equal(w.run('Bash', { command: c }).status, 0, `Bash was denied: ${c}`);
  // a Bash call with no command, and a tool the hook does not handle
  assert.equal(w.run('Bash', {}).status, 0);
  assert.equal(w.run('Read', { file_path: w.record }).status, 0, 'reading with the Read tool is fine');
});

test('the shell tokeniser is linear: a 20,000-character command and 5,000 chained commands', () => {
  const t0 = Date.now();
  assert.equal(bashWritesProtected(`echo ${'a'.repeat(20000)} > ${'b'.repeat(20000)}`), false);
  assert.equal(bashWritesProtected(`${'x ; '.repeat(5000)} echo y > .never-twice/decisions/z.reuse.yaml`), true);
  assert.equal(bashWritesProtected('> '.repeat(10000)), false);
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
});

test('the hook still denies the developer-only scripts and exits with the same code and message format', () => {
  const w = world();
  const r = w.run('Bash', { command: 'sh bin/run choose --from-command reuse 1' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /developer only/);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(spawnSync(process.execPath, [HOOK], { cwd: w.project, env: w.env, input: 'not json', encoding: 'utf8' }).status, 2);
});
