// One data folder: Claude Code gives the hooks CLAUDE_PLUGIN_DATA (under ~/.claude/plugins/data/) but not the shell of a typed
// command or the AI's shell. Every script and hook must still use the same folder (~/.never-twice).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ADAPTER } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { defaultDataDir, isManagedDataDir } from '../../plugin/lib/contract/env.js';
import { isProtectedPath } from '../../plugin/lib/choose/pathguard.js';
import { saveConfig } from '../../plugin/lib/check/index.js';

const BIN = path.join(ADAPTER, 'bin');
const HOOKS = path.join(ADAPTER, 'hooks');

function world(mode) {
  const root = fs.realpathSync(tmpDir('nt-one'));
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  const own = path.join(root, 'own');
  for (const d of [home, project, own]) fs.mkdirSync(d, { recursive: true });
  write(project, 'src/a.ts', 'export const a = 1;\n');
  write(own, 'retry.ts', '// retry failed calls with backoff\nexport const r = 1;\n');
  if (mode) write(project, '.willgt/never-twice.json', JSON.stringify({ reuse_guard: mode }));
  const managed = path.join(home, '.claude', 'plugins', 'data', 'never-twice-x');
  const base = { ...process.env, HOME: home, USERPROFILE: home, NEVER_TWICE_PROOF_DIR: path.join(root, 'proof') };
  delete base.CLAUDE_PLUGIN_DATA;
  const shellEnv = { ...base }; // the typed command and the AI's shell: no plugin data variable
  const hookEnv = { ...base, CLAUDE_PLUGIN_DATA: managed }; // the hooks: the managed folder
  const script = (name, args) => spawnSync(process.execPath, [path.join(BIN, name), ...args], { cwd: project, env: shellEnv, encoding: 'utf8' });
  const hook = (name, input) => spawnSync(process.execPath, [path.join(HOOKS, name)], { cwd: project, env: hookEnv, input: JSON.stringify(input), encoding: 'utf8' });
  const write_ = () => hook('deny-choose.js', { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(project, 'src', 'a.ts'), content: 'x' } });
  const prompt = (text) => hook('issue-nonce.js', { hook_event_name: 'UserPromptSubmit', prompt: text });
  const dflt = path.join(home, '.never-twice');
  return { root, home, project, own, managed, dflt, script, hook, write: write_, prompt };
}

test('the real hook with the managed CLAUDE_PLUGIN_DATA, after a check run WITHOUT it: enforce allows, report adds no no-check line', () => {
  for (const mode of ['enforce', 'report']) {
    const w = world(mode);
    saveConfig(w.dflt, [w.own]);
    const chk = w.script('check.js', ['retry failed calls with backoff', '--feature-id', 'feat-one']);
    assert.equal(chk.status, 0, chk.stdout + chk.stderr);
    const r = w.write();
    assert.equal(r.status, 0, `${mode}: ${r.stderr}`);
    assert.equal(r.stdout, '', `${mode}: no reminder after a check`);
    assert.ok(!fs.existsSync(path.join(w.dflt, 'reuse-guard.log')), `${mode}: no no-check line`);
    assert.ok(!fs.existsSync(w.managed), 'nothing in the managed folder');
  }
});

test('the real hook with the managed CLAUDE_PLUGIN_DATA and NO check: enforce refuses (REUSE_REFUSED), report allows and logs REUSE_WOULD_REFUSE in ~/.never-twice', () => {
  const e = world('enforce');
  const r = e.write();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /REUSE_REFUSED reason=no-check/);
  assert.match(fs.readFileSync(path.join(e.dflt, 'reuse-guard.log'), 'utf8'), /REUSE_REFUSED/);
  const p = world('report');
  const q = p.write();
  assert.equal(q.status, 0);
  assert.match(JSON.parse(q.stdout).hookSpecificOutput.additionalContext, /REUSE_WOULD_REFUSE/);
  assert.match(fs.readFileSync(path.join(p.dflt, 'reuse-guard.log'), 'utf8'), /REUSE_WOULD_REFUSE reason=no-check/);
  assert.ok(!fs.existsSync(p.managed));
});

test('end to end with the environment Claude Code really gives (hooks: managed variable; typed commands and the AI shell: none): everything lands in ~/.never-twice', () => {
  const w = world('enforce');
  assert.equal(w.prompt('/never-twice:setup').status, 0);
  const setup = w.script('setup.js', ['--from-command', w.own]);
  assert.equal(setup.status, 0, setup.stdout + setup.stderr);
  assert.equal(w.write().status, 2, 'enforce refuses before the check');
  const chk = w.script('check.js', ['retry failed calls with backoff', '--feature-id', 'feat-e2e']);
  assert.equal(chk.status, 0, chk.stdout + chk.stderr);
  assert.match(chk.stdout, /Feature id: feat-e2e/);
  assert.equal(w.write().status, 0, 'enforce allows after the check');
  assert.equal(w.prompt('/never-twice:choose build').status, 0);
  const choose = w.script('choose.js', ['--from-command', 'build']);
  assert.equal(choose.status, 0, choose.stdout + choose.stderr);
  const end = w.script('end.js', ['--feature-id', 'feat-e2e']);
  assert.equal(end.status, 0, end.stdout + end.stderr);
  const names = fs.readdirSync(w.dflt);
  for (const f of ['config.json', 'events.jsonl', 'guard-state.json', 'reuse-guard.log']) assert.ok(names.includes(f), `${f} in ~/.never-twice: ${names.join(' ')}`);
  assert.ok(!fs.existsSync(path.join(w.home, '.claude')), 'nothing was written under ~/.claude');
  assert.ok(fs.existsSync(path.join(w.project, '.never-twice', 'decisions', 'feat-e2e.reuse.yaml')));
});

test('defaultDataDir: a managed path (also with a trailing slash, or ../ back into it) is ignored; another path is honoured; unset gives ~/.never-twice', () => {
  const home = fs.realpathSync(tmpDir('nt-home'));
  const dflt = path.join(home, '.never-twice');
  const managed = path.join(home, '.claude', 'plugins', 'data', 'never-twice-x');
  const cases = [
    managed, `${managed}/`, `${managed}//`, path.join(home, '.claude', 'plugins', 'data'), path.join(home, '.claude', 'plugins', 'data') + '/',
    path.join(home, 'x', '..', '.claude', 'plugins', 'data', 'never-twice-y'), `${managed}/sub/../..//never-twice-z`, `${home}/.claude/plugins/data/./never-twice-x`,
  ];
  for (const c of cases) {
    assert.equal(defaultDataDir({ HOME: home, CLAUDE_PLUGIN_DATA: c }), dflt, c);
    assert.equal(isManagedDataDir(c, { HOME: home }), true, c);
  }
  for (const ok of [path.join(home, 'elsewhere', 'data'), '/tmp/some-test-data', path.join(home, '.claude', 'plugins', 'other'), `${path.join(home, '.claude', 'plugins', 'database')}`, path.join(home, '.claude', 'plugins', 'data', '..', 'cache')]) {
    assert.equal(defaultDataDir({ HOME: home, CLAUDE_PLUGIN_DATA: ok }), ok, ok);
    assert.equal(isManagedDataDir(ok, { HOME: home }), false, ok);
  }
  assert.equal(defaultDataDir({ HOME: home }), dflt);
  assert.equal(defaultDataDir({ HOME: home, CLAUDE_PLUGIN_DATA: '' }), dflt);
  assert.equal(defaultDataDir({}), path.join(os.homedir(), '.never-twice'));
});

test('the path guard protects both the effective data folder and the managed folder named by CLAUDE_PLUGIN_DATA', () => {
  const w = world('enforce');
  const env = { ...w.shellEnvDummy, HOME: w.home, CLAUDE_PLUGIN_DATA: w.managed };
  for (const p of [path.join(w.dflt, 'reuse-guard.log'), path.join(w.dflt, 'guard-state.json'), path.join(w.managed, 'reuse-guard.log'), path.join(w.managed, 'guard-state.json')]) {
    assert.equal(isProtectedPath(p, { cwd: w.project, env }), true, p);
  }
  assert.equal(isProtectedPath(path.join(w.project, 'src', 'a.ts'), { cwd: w.project, env }), false);
  // through the real hook
  for (const p of [path.join(w.dflt, 'reuse-guard.log'), path.join(w.managed, 'guard-state.json')]) {
    const r = w.hook('deny-choose.js', { tool_name: 'Write', tool_input: { file_path: p, content: 'x' } });
    assert.equal(r.status, 2, p);
  }
});
