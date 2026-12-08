// With CLAUDE_CONFIG_DIR set, Claude Code gives the hooks CLAUDE_PLUGIN_DATA = <CLAUDE_CONFIG_DIR>/plugins/data/<plugin>.
// That value is ignored like the one under ~/.claude/plugins/data: every script and hook uses ~/.never-twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ADAPTER } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { defaultDataDir, isManagedDataDir, managedDataRoots } from '../../plugin/lib/contract/env.js';
import { isProtectedPath } from '../../plugin/lib/choose/pathguard.js';
import { saveConfig } from '../../plugin/lib/check/index.js';

const BIN = path.join(ADAPTER, 'bin');
const HOOKS = path.join(ADAPTER, 'hooks');

function world(mode) {
  const root = fs.realpathSync(tmpDir('nt-cfg'));
  const home = path.join(root, 'home');
  const cfg = path.join(root, 'elsewhere', 'claude-config'); // NOT under the home folder
  const project = path.join(root, 'project');
  const own = path.join(root, 'own');
  for (const d of [home, cfg, project, own]) fs.mkdirSync(d, { recursive: true });
  write(project, 'src/a.ts', 'export const a = 1;\n');
  write(own, 'retry.ts', '// retry failed calls with backoff\nexport const r = 1;\n');
  if (mode) write(project, '.willgt/never-twice.json', JSON.stringify({ reuse_guard: mode }));
  const managed = path.join(cfg, 'plugins', 'data', 'never-twice-never-twice');
  const base = { ...process.env, HOME: home, USERPROFILE: home, NEVER_TWICE_PROOF_DIR: path.join(root, 'proof') };
  delete base.CLAUDE_PLUGIN_DATA;
  delete base.CLAUDE_CONFIG_DIR;
  const shellEnv = { ...base }; // a typed command or the AI's shell: no plugin data variable
  const hookEnv = { ...base, CLAUDE_CONFIG_DIR: cfg, CLAUDE_PLUGIN_DATA: managed };
  const script = (name, args) => spawnSync(process.execPath, [path.join(BIN, name), ...args], { cwd: project, env: shellEnv, encoding: 'utf8' });
  const hook = (name, input) => spawnSync(process.execPath, [path.join(HOOKS, name)], { cwd: project, env: hookEnv, input: JSON.stringify(input), encoding: 'utf8' });
  const writeFile = () => hook('deny-choose.js', { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(project, 'src', 'a.ts'), content: 'x' } });
  const prompt = (text) => hook('issue-nonce.js', { hook_event_name: 'UserPromptSubmit', prompt: text });
  return { root, home, cfg, project, own, managed, dflt: path.join(home, '.never-twice'), script, hook, write: writeFile, prompt, hookEnv };
}

test('defaultDataDir ignores a CLAUDE_PLUGIN_DATA under <CLAUDE_CONFIG_DIR>/plugins/data: outside the home folder, trailing slash, .., relative; unset config dir honours it', () => {
  const home = fs.realpathSync(tmpDir('nt-home'));
  const cfgRoot = fs.realpathSync(tmpDir('nt-cfgroot'));
  const cfg = path.join(cfgRoot, 'cfg');
  const dflt = path.join(home, '.never-twice');
  const managed = path.join(cfg, 'plugins', 'data', 'never-twice-never-twice');
  const env = (extra) => ({ HOME: home, CLAUDE_CONFIG_DIR: cfg, ...extra });
  const managedCases = [managed, `${managed}/`, path.join(cfg, 'plugins', 'data'), `${path.join(cfg, 'plugins', 'data')}/`, `${cfg}/plugins/data/x/../never-twice-never-twice`, `${cfg}/x/../plugins/data/never-twice-never-twice`, `${cfg}/./plugins/data/p`];
  for (const c of managedCases) {
    assert.equal(defaultDataDir(env({ CLAUDE_PLUGIN_DATA: c })), dflt, c);
    assert.equal(isManagedDataDir(c, env()), true, c);
  }
  // the config dir itself with a trailing slash or a .. inside
  for (const spelled of [`${cfg}/`, `${cfg}//`, `${cfgRoot}/x/../cfg`, `${cfgRoot}/cfg/./`]) assert.equal(isManagedDataDir(managed, { HOME: home, CLAUDE_CONFIG_DIR: spelled }), true, spelled);
  // a relative CLAUDE_CONFIG_DIR is resolved against the working folder
  const rel = path.relative(process.cwd(), cfg);
  assert.equal(isManagedDataDir(managed, { HOME: home, CLAUDE_CONFIG_DIR: rel }), true, rel);
  // not managed: no config dir set, a sibling, a lookalike, a path outside both roots
  assert.equal(isManagedDataDir(managed, { HOME: home }), false, 'without CLAUDE_CONFIG_DIR a path elsewhere is the person\'s own choice');
  assert.equal(defaultDataDir({ HOME: home, CLAUDE_PLUGIN_DATA: managed }), managed);
  for (const ok of [path.join(cfg, 'plugins', 'database'), path.join(cfg, 'plugins', 'cache'), path.join(cfg, 'plugins', 'data', '..', 'cache'), path.join(cfgRoot, 'plugins', 'data', 'x'), path.join(cfgRoot, 'my-test-data'), path.join(cfg, 'data')]) {
    assert.equal(defaultDataDir(env({ CLAUDE_PLUGIN_DATA: ok })), ok, ok);
  }
  // the home form still works, and both roots are listed
  assert.equal(defaultDataDir(env({ CLAUDE_PLUGIN_DATA: path.join(home, '.claude', 'plugins', 'data', 'never-twice-x') })), dflt);
  const roots = managedDataRoots(env());
  assert.ok(roots.includes(path.join(cfg, 'plugins', 'data')) && roots.includes(path.join(home, '.claude', 'plugins', 'data')));
});

test('the real hook with CLAUDE_CONFIG_DIR and its managed CLAUDE_PLUGIN_DATA, after a real check: enforce allows, report adds no no-check line; without a check enforce refuses and report logs', () => {
  for (const mode of ['enforce', 'report']) {
    const w = world(mode);
    saveConfig(w.dflt, [w.own]);
    // no check yet
    const before = w.write();
    if (mode === 'enforce') {
      assert.equal(before.status, 2, before.stderr);
      assert.match(before.stderr, /REUSE_REFUSED reason=no-check/);
    } else {
      assert.equal(before.status, 0);
      assert.match(JSON.parse(before.stdout).hookSpecificOutput.additionalContext, /REUSE_WOULD_REFUSE/);
    }
    fs.rmSync(path.join(w.dflt, 'reuse-guard.log'), { force: true });
    const chk = w.script('check.js', ['retry failed calls with backoff', '--feature-id', 'feat-one']);
    assert.equal(chk.status, 0, chk.stdout + chk.stderr);
    const r = w.write();
    assert.equal(r.status, 0, `${mode}: ${r.stderr}`);
    assert.equal(r.stdout, '', `${mode}: no reminder after a check`);
    assert.ok(!fs.existsSync(path.join(w.dflt, 'reuse-guard.log')), `${mode}: no no-check line`);
    assert.ok(!fs.existsSync(w.managed), 'nothing in the managed folder');
  }
});

test('end to end with a CLAUDE_CONFIG_DIR outside the home folder: everything lands in ~/.never-twice, nothing in the config dir', () => {
  const w = world('enforce');
  assert.equal(w.prompt('/never-twice:setup').status, 0);
  const setup = w.script('setup.js', ['--from-command', w.own]);
  assert.equal(setup.status, 0, setup.stdout + setup.stderr);
  assert.equal(w.write().status, 2, 'enforce refuses before the check');
  const chk = w.script('check.js', ['retry failed calls with backoff', '--feature-id', 'feat-cfg']);
  assert.equal(chk.status, 0, chk.stdout + chk.stderr);
  assert.equal(w.write().status, 0, 'enforce allows after the check');
  assert.equal(w.prompt('/never-twice:choose build').status, 0);
  assert.equal(w.script('choose.js', ['--from-command', 'build']).status, 0);
  assert.equal(w.script('end.js', ['--feature-id', 'feat-cfg']).status, 0);
  const names = fs.readdirSync(w.dflt);
  for (const f of ['config.json', 'events.jsonl', 'guard-state.json', 'reuse-guard.log']) assert.ok(names.includes(f), `${f} in ~/.never-twice: ${names.join(' ')}`);
  assert.deepEqual(fs.readdirSync(w.cfg), [], 'nothing was written under the config dir');
});

test('the path guard protects the effective data folder and the managed folder under CLAUDE_CONFIG_DIR', () => {
  const w = world('enforce');
  for (const p of [path.join(w.dflt, 'reuse-guard.log'), path.join(w.managed, 'reuse-guard.log'), path.join(w.managed, 'guard-state.json')]) {
    assert.equal(isProtectedPath(p, { cwd: w.project, env: w.hookEnv }), true, p);
    assert.equal(w.hook('deny-choose.js', { tool_name: 'Write', tool_input: { file_path: p, content: 'x' } }).status, 2, p);
  }
});
