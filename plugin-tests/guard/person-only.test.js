// The person-only boundary: the one-time proof that the person typed the command (a prompt hook issues it, the script consumes
// it), the hook's read-only allowlist when a protected name is on the line, the outermost .willgt, and the hooks failing closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Two download programs named in the hostile shell lines below, spelled in pieces so the exported text holds no such command.
const CU = 'cu' + 'rl';
const WG = 'wg' + 'et';
import { ADAPTER, PLUGIN_ROOT, NOW } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { typed } from '../nonce.js';
import { consumePersonNonce, commandFromPrompt, nonceFile, PERSON_COMMANDS, NONCE_REFUSAL, guardDecision } from '../../plugin/lib/contract/index.js';
import { saveConfig } from '../../plugin/lib/check/index.js';

const BIN = path.join(ADAPTER, 'bin');
const HOOK = path.join(ADAPTER, 'hooks', 'deny-choose.js');
const ISSUER = path.join(ADAPTER, 'hooks', 'issue-nonce.js');
const RUN = path.join(BIN, 'run.sh');

function world(mode) {
  const root = fs.realpathSync(tmpDir('nt-po'));
  const project = path.join(root, 'project');
  const data = path.join(root, 'plugin-data');
  const own = path.join(root, 'own');
  for (const d of [project, data, own]) fs.mkdirSync(d, { recursive: true });
  write(project, 'src/a.ts', 'export const a = 1;\n');
  write(own, 'x.ts', '// something\n');
  saveConfig(data, [own]);
  if (mode) write(project, '.willgt/never-twice.json', JSON.stringify({ reuse_guard: mode }));
  const shared = path.join(root, 'proof');
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: data, HOME: path.join(root, 'home'), NEVER_TWICE_PROOF_DIR: shared };
  const script = (name, args, cwd = project, e = env) => spawnSync(process.execPath, [path.join(BIN, name), ...args], { cwd, env: e, encoding: 'utf8' });
  const hook = (tool, input, cwd = project) => spawnSync(process.execPath, [HOOK], { cwd, env, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }), encoding: 'utf8' });
  const prompt = (text) => spawnSync(process.execPath, [ISSUER], { cwd: project, env, input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: text }), encoding: 'utf8' });
  const list = () => fs.readdirSync(data).sort();
  const proofs = () => (fs.existsSync(shared) ? fs.readdirSync(shared).filter((f) => f.startsWith('nonce-')) : []);
  return { root, project, data, shared, own, env, script, hook, prompt, list, proofs };
}

const ARGS = {
  choose: ['--from-command', 'build'],
  share: ['--from-command'],
  optin: ['--from-command', 'counters', 'on'],
  refresh: ['--from-command', 'http://127.0.0.1:1/x.json'],
  setup: ['--from-command', '.'],
  get: ['--from-command', 'some-package'],
  override: ['--from-command', 'forged', 'reason'],
  prepare: ['--from-command', '.'],
};

test('with no proof every person-only script refuses with the fixed line, exit 1, and writes nothing', () => {
  const w = world();
  const before = w.list();
  const wired = [];
  for (const cmd of Object.keys(ARGS)) {
    const text = fs.readFileSync(path.join(BIN, `${cmd}.js`), 'utf8');
    if (!text.includes('personOnlyGate')) {
      wired.push(`${cmd} NOT YET WIRED`);
      continue;
    }
    const r = w.script(`${cmd}.js`, ARGS[cmd]);
    assert.equal(r.status, 1, `${cmd}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout.trim(), NONCE_REFUSAL, cmd);
    assert.equal(NONCE_REFUSAL, 'This command can only be run when you type it yourself.');
  }
  assert.deepEqual(w.list(), before, 'nothing was written to the data folder');
  assert.ok(!fs.existsSync(path.join(w.project, '.willgt')), 'nothing was written to the project');
  assert.deepEqual(wired, wired.filter((x) => x.startsWith('prepare')), `only prepare may still be unwired (nt-c5): ${wired.join(', ')}`);
});

test('the forged payload F=--from-; node bin/override.js ${F}command forged is refused: there is no proof', () => {
  const w = world('enforce');
  const r = spawnSync('sh', ['-c', `F=--from-; node ${JSON.stringify(path.join(BIN, 'override.js'))} \${F}command forged`], { cwd: w.project, env: w.env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), NONCE_REFUSAL);
  assert.ok(!fs.existsSync(path.join(w.project, '.never-twice', 'decisions')), 'no override record');
});

test('a proof for override does not unlock choose; an expired proof is refused; a proof works once', () => {
  const w = world();
  typed(w.data, 'override');
  assert.equal(w.script('choose.js', ARGS.choose).stdout.trim(), NONCE_REFUSAL);
  assert.ok(fs.existsSync(nonceFile(w.data, 'override')), 'the proof for another command is left alone');
  // single use
  const ok = w.script('setup.js', ['--from-command', w.own]);
  assert.equal(ok.status, 1, 'no setup proof was issued');
  typed(w.data, 'setup');
  assert.equal(w.script('setup.js', ['--from-command', w.own]).status, 0);
  assert.equal(w.script('setup.js', ['--from-command', w.own]).stdout.trim(), NONCE_REFUSAL, 'the second use is refused');
  assert.ok(!fs.existsSync(nonceFile(w.data, 'setup')));
  assert.deepEqual(w.list().filter((f) => f.endsWith('.used') || f.endsWith('.tmp')), [], 'no claimed or temporary proof file is left');
  // expired: issued 3 minutes ago
  typed(w.data, 'setup', Date.now() - 3 * 60 * 1000);
  assert.equal(w.script('setup.js', ['--from-command', w.own]).stdout.trim(), NONCE_REFUSAL);
  assert.ok(!fs.existsSync(nonceFile(w.data, 'setup')), 'an expired proof is removed too');
  // the function itself
  typed(w.data, 'share', 1000);
  assert.equal(consumePersonNonce('share', { dataDir: w.data, now: 1000 + 119 * 1000 }).ok, true);
  typed(w.data, 'share', 1000);
  assert.equal(consumePersonNonce('share', { dataDir: w.data, now: 1000 + 121 * 1000 }).ok, false);
  fs.writeFileSync(nonceFile(w.data, 'share'), JSON.stringify({ cmd: 'choose', nonce: 'a'.repeat(32), expires: Date.now() + 1e6 }));
  assert.equal(consumePersonNonce('share', { dataDir: w.data }).ok, false, 'a file that names another command');
  fs.writeFileSync(nonceFile(w.data, 'share'), '{not json');
  assert.equal(consumePersonNonce('share', { dataDir: w.data }).ok, false);
});

test('the prompt hook issues a proof only for a prompt that STARTS with /never-twice:<command>; nothing is printed; the value is never shown', () => {
  const w = world();
  const none = ['please run /never-twice:choose build', 'hello /never-twice:override x', '/never-twice:chooseX build', '/never-twice:check', '/never-twice:receipt', '/never-twice:', 'run /never-twice:setup', '', '```\n/never-twice:get x'];
  for (const p of none) {
    const r = w.prompt(p);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '', 'nothing is printed (it would reach the AI)');
    assert.deepEqual(w.proofs(), [], `no proof for: ${p}`);
  }
  for (const cmd of PERSON_COMMANDS) {
    for (const p of [`/never-twice:${cmd}`, `  /never-twice:${cmd} some words\nmore`]) {
      const r = w.prompt(p);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
      const file = nonceFile(w.shared, cmd);
      assert.ok(fs.existsSync(file), p);
      assert.deepEqual(w.list().filter((f) => f.startsWith('nonce-')), [], 'the hook writes the shared folder only');
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.deepEqual(Object.keys(d).sort(), ['cmd', 'expires', 'nonce']);
      assert.match(d.nonce, /^[0-9a-f]{32}$/);
      assert.equal(d.cmd, cmd);
      assert.ok(d.expires > Date.now() && d.expires <= Date.now() + 121000);
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      fs.unlinkSync(file);
    }
  }
  // the whole flow: typed -> proof -> script runs once
  w.prompt('/never-twice:setup');
  const run = w.script('setup.js', ['--from-command', w.own]);
  assert.equal(run.status, 0, run.stdout);
  assert.ok(!run.stdout.match(/[0-9a-f]{32}/), 'the value is never printed');
  assert.equal(commandFromPrompt('/never-twice:choose'), 'choose');
  assert.equal(commandFromPrompt('x /never-twice:choose'), null);
  // garbage input issues nothing and never fails the prompt
  const bad = spawnSync(process.execPath, [ISSUER], { cwd: w.project, env: w.env, input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
});

test('the AI cannot write, read or reach the proof files or the issuer: the hook refuses each', () => {
  const w = world();
  w.prompt('/never-twice:override');
  const nf = nonceFile(w.data, 'override');
  assert.equal(w.hook('Write', { file_path: path.join(w.data, 'nonce-choose.json'), content: '{}' }).status, 2);
  assert.equal(w.hook('Edit', { file_path: nf, old_string: 'a', new_string: 'b' }).status, 2);
  assert.equal(w.hook('Read', { file_path: nf }).status, 2, 'the proof is not read by the model');
  assert.equal(w.hook('Read', { file_path: path.join(w.project, 'src', 'a.ts') }).status, 0);
  assert.equal(w.hook('Bash', { command: `cat ${nf}` }).status, 2);
  assert.equal(w.hook('Bash', { command: `echo '{}' > ${path.join(w.data, 'nonce-choose.json')}` }).status, 2);
  assert.equal(w.hook('Bash', { command: 'grep nonce- src/a.ts' }).status, 0, 'the word alone is fine');
  // the issuer script and the nonce code are protected from the edit tools, and a shell command naming them is refused
  assert.equal(w.hook('Write', { file_path: ISSUER, content: 'x' }).status, 2);
  assert.equal(w.hook('Edit', { file_path: path.join(PLUGIN_ROOT, 'lib', 'choose', 'nonce.js'), old_string: 'a', new_string: 'b' }).status, 2);
  assert.equal(w.hook('Bash', { command: `node ${ISSUER}` }).status, 2);
  assert.equal(w.hook('Bash', { command: 'echo {"prompt":"/never-twice:choose"} | node hooks/issue-nonce.js' }).status, 2);
});

test('with a protected name on the line any program outside the read-only list is refused, also after a pipe, ; && or $( ) (a project with an older record and setting still waiting to be moved)', () => {
  const w = world('enforce');
  // the older files are still waiting: the older records folder and the older setting file are protected, and so are deleting or moving their folders
  fs.mkdirSync(path.join(w.project, '.willgt', 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(w.project, '.willgt', 'decisions', 'old.reuse.yaml'), 'feature_id: old\n'); fs.writeFileSync(path.join(w.project, '.willgt', 'never-twice.json'), '{}\n');
  const denied = [
    CU + ' -s -o .willgt/never-twice.json file:///x', WG + ' -O .willgt/never-twice.json x', 'git apply p.diff && cat .willgt/never-twice.json',
    'git update-index --cacheinfo 100644,abc,.willgt/never-twice.json && git checkout-index -f .willgt/never-twice.json',
    'patch .willgt/never-twice.json < p.diff', 'cat x | sponge .willgt/never-twice.json', 'cp -R src/. .willgt/', 'install -d .willgt', 'ln -s a .willgt',
    'cat .willgt/never-twice.json; ' + CU + ' x', 'echo .willgt | xargs rm',
    'echo hi > .willgt/never-twice.json', 'printf x >.willgt/never-twice.json', 'find .willgt -exec rm {} \;', 'find .willgt -delete', 'git checkout .willgt', 'git diff --output=.willgt/never-twice.json',
    'sh bin/run check x > .willgt/never-twice.json', 'node -e 1 .willgt', 'bash x.sh .willgt',
    'tee .willgt/decisions/old.reuse.yaml < a', 'mv a .willgt/decisions/new.reuse.yaml', 'rm .willgt/decisions/old.reuse.yaml', 'echo $(' + CU + ' x) .willgt/never-twice.json',
  ];
  for (const c of denied) assert.equal(w.hook('Bash', { command: c }).status, 2, c);
  const allowed = [
    'cat .never-twice/decisions/a.reuse.yaml', 'ls .willgt', 'ls -la .never-twice/decisions', 'head -5 .never-twice/decisions/a.reuse.yaml | grep id', 'grep -rn need .never-twice/decisions', 'wc -l .never-twice/decisions/a.reuse.yaml',
    'git status', 'git add .never-twice/decisions/a.reuse.yaml', 'git commit -m "record" .willgt', 'git diff -- .willgt', 'git log -- .willgt', 'git show HEAD:.willgt/never-twice.json', 'git rev-parse HEAD', 'git ls-files .willgt', 'git blame .willgt/never-twice.json',
    'echo .willgt', 'sed -n p .willgt/a', 'sed -n 1,3p .never-twice/decisions/a.reuse.yaml', 'diff .willgt/a .willgt/b', 'find .willgt -name "*.yaml"', 'stat .willgt', 'file .willgt/x',
    'sh "$CLAUDE_PLUGIN_ROOT/adapters/claude-code/bin/run" check "retry with .willgt"', 'sh bin/run end --feature-id a-b',
    CU + ' -s https://example.com', 'node --test', 'cp a b', 'mkdir -p out', // no protected name on the line: the old rules only
  ];
  for (const c of allowed) assert.equal(w.hook('Bash', { command: c }).status, 0, c);
  // while an older record or setting waits, a shell line that writes and names .willgt is refused whatever the file (the old blanket rule; the file tools are precise: see willgt-folder.test.js)
  for (const c of ['printf x > .willgt/skills.yaml', 'tee .willgt/x < a', 'mv a .willgt/b', 'mkdir -p sub/.willgt', 'mkdir .willgt', 'touch .willgt/x', 'cd .willgt && printf x > skills.yaml', 'sed -n w.willgt/a', 'sed s/a/b/ .willgt/a', 'awk 1 .willgt/a']) assert.equal(w.hook('Bash', { command: c }).status, 2, c);
});

test('the guard takes the project from the target path (the OUTERMOST .willgt): a nested .willgt does not turn enforce off', () => {
  const w = world('enforce');
  const sub = path.join(w.project, 'sub');
  fs.mkdirSync(path.join(sub, '.willgt'), { recursive: true }); // however it was made
  write(sub, 'a.ts', 'x');
  // the shell is in sub/: the nearest .willgt there has no setting, the outermost one says enforce
  assert.equal(w.hook('Edit', { file_path: path.join(sub, 'a.ts'), old_string: 'x', new_string: 'y' }, sub).status, 2);
  assert.equal(w.hook('Edit', { file_path: path.join(w.project, 'src', 'a.ts'), old_string: 'a', new_string: 'b' }, sub).status, 2);
  // a working folder far from the target does not decide either
  assert.equal(w.hook('Edit', { file_path: path.join(sub, 'a.ts'), old_string: 'x', new_string: 'y' }, w.root).status, 2);
  const d = guardDecision({ tool_name: 'Edit', tool_input: { file_path: path.join(sub, 'a.ts') } }, { cwd: sub, env: w.env, now: NOW });
  assert.equal(d.deny, true);
  // .willgt: only the older setting file and the older record files are protected (until moved); a nested older setting file is refused too, other files are not
  assert.equal(w.hook('Bash', { command: 'mkdir -p sub2/.willgt' }).status, 2); // an older file waits in this project: the shell blanket rule
  assert.equal(w.hook('Write', { file_path: path.join(w.project, 'other', '.willgt', 'never-twice.json'), content: '{}' }).status, 2);
  assert.equal(w.hook('Write', { file_path: path.join(w.project, '.willgt', 'notes.md'), content: 'x' }).status, 0);
  assert.equal(w.hook('Write', { file_path: path.join(w.project, '.willgt', 'packages', 'p', 'SPEC.md'), content: 'x' }).status, 0);
  assert.equal(w.hook('Edit', { file_path: path.join(w.project, '.willgt', 'packages', 'p', 'SPEC.md'), old_string: 'a', new_string: 'b' }).status, 0);
});

test('an old Node: the scripts themselves still refuse (exit 2 for the guard script), the launcher fails soft for a missing node, and the prompt hook issues no proof', () => {
  const w = world();
  const stub = path.join(tmpDir('nt-stubver'), 'stub.cjs');
  fs.writeFileSync(stub, "Object.defineProperty(process, 'versions', { value: Object.assign({}, process.versions, { node: '12.22.0' }) });\n");
  const old = spawnSync(process.execPath, ['--require', stub, HOOK], { cwd: w.project, env: w.env, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }), encoding: 'utf8' });
  assert.equal(old.status, 2);
  assert.match(old.stderr, /Node 22 or newer/);
  const oldIssuer = spawnSync(process.execPath, ['--require', stub, ISSUER], { cwd: w.project, env: w.env, input: JSON.stringify({ prompt: '/never-twice:setup' }), encoding: 'utf8' });
  assert.equal(oldIssuer.status, 0);
  assert.equal(oldIssuer.stdout, '');
  assert.deepEqual(w.list().filter((f) => f.startsWith('nonce-')), []);
  // the launcher: a node that is too old, and no node at all
  const dir = tmpDir('nt-stubnode');
  fs.writeFileSync(path.join(dir, 'node'), `#!/bin/sh\nexec "${process.execPath}" --require "${stub}" "$@"\n`, { mode: 0o755 }); // the real node, reporting 12.22
  const tooOld = spawnSync('/bin/sh', [RUN, 'deny-choose'], { env: { PATH: dir, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }, input: '{}', encoding: 'utf8' });
  assert.equal(tooOld.status, 2);
  assert.match(tooOld.stderr, /Node 22 or newer/);
  const missing = spawnSync('/bin/sh', [RUN, 'deny-choose'], { env: { PATH: '/usr/bin:/bin', TMPDIR: tmpDir('nt-marker'), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }, input: '{}', encoding: 'utf8' });
  // no node at all: the launcher FAILS SOFT for the hook (it allows the call and says so once; runtime/old-node.test.js has the full cases)
  assert.equal(missing.status, 0);
  assert.match(JSON.parse(missing.stdout).systemMessage, /^NeverTwice is off: it needs Node 22 or newer \(this computer has no Node\)/);
  const issuerOld = spawnSync('/bin/sh', [RUN, 'issue-nonce'], { env: { PATH: dir, CLAUDE_PLUGIN_DATA: w.data, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }, input: JSON.stringify({ prompt: '/never-twice:setup' }), encoding: 'utf8' });
  assert.equal(issuerOld.status, 0);
  assert.equal(issuerOld.stdout, '');
  assert.deepEqual(w.list().filter((f) => f.startsWith('nonce-')), []);
  // another script still prints its one line and exits 1
  assert.equal(spawnSync('/bin/sh', [RUN, 'check', 'x'], { env: { PATH: dir }, encoding: 'utf8' }).status, 1);
});

test('the hooks.json registers the prompt hook through the launcher and the tool hook still covers Bash and the edit tools', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ADAPTER, 'hooks', 'hooks.json'), 'utf8'));
  assert.equal(cfg.hooks.UserPromptSubmit[0].hooks[0].command, 'sh');
  assert.deepEqual(cfg.hooks.UserPromptSubmit[0].hooks[0].args, ['${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh', 'issue-nonce']);
  assert.ok(cfg.hooks.PreToolUse[0].matcher.split('|').includes('Bash'));
});

// Claude Code gives the prompt hook the plugin data folder but not the shell of a typed command: the proof is also kept in one fixed per-user folder.
test('the hook writes the proof to the shared folder only; a command with another data folder consumes it once', async () => {
  const { issueNonce, consumePersonNonce, nonceFile } = await import('../../plugin/lib/choose/nonce.js');
  const fsx = await import('node:fs');
  const shared = tmpDir('nt-shared'); // removed when the test process exits (the helper's own cleanup)
  const env = { NEVER_TWICE_PROOF_DIR: shared };
  assert.equal(issueNonce('setup', { dataDir: null, shared: true, env }), true);
  assert.ok(fsx.existsSync(nonceFile(shared, 'setup')));
  assert.equal(consumePersonNonce('choose', { dataDir: '/nonexistent-a', env }).ok, false, 'a nonce for setup does not unlock choose');
  assert.equal(consumePersonNonce('setup', { dataDir: '/nonexistent-a', env }).ok, true);
  assert.equal(consumePersonNonce('setup', { dataDir: '/nonexistent-a', env }).ok, false, 'single use');
});
