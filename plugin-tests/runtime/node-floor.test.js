// Node floor 22: the scripts and the launcher refuse an older or missing Node with one fixed line (a user on an older Node sees it, exit 1;
// the guard exits 2). Local only; stubs process.versions and PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PLUGIN_ROOT, ADAPTER } from '../check/env.js';
import { tmpDir } from '../search/helpers.js';

const BIN = path.join(ADAPTER, 'bin');
const RUN = path.join(BIN, 'run.sh');
const MSG = 'NeverTwice needs Node 22 or newer: install it from nodejs.org';
const SCRIPTS = fs.readdirSync(BIN).filter((f) => f.endsWith('.js'));

// A preload that makes process.versions.node report the given version, then marks anything that runs after the check.
function preload(version) {
  const dir = tmpDir('nt-stubver');
  const f = path.join(dir, 'stub.cjs');
  fs.writeFileSync(f, `Object.defineProperty(process, 'versions', { value: Object.assign({}, process.versions, { node: ${JSON.stringify(version)} }) });\n`);
  return f;
}
function runStubbed(script, version, args = []) {
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: tmpDir('nt-data') };
  return spawnSync(process.execPath, ['--require', preload(version), path.join(BIN, script), ...args], { env, encoding: 'utf8' });
}
// The launcher with a `node` on the path that reports the given version (the real node, started with the version preload).
function launcherWith(version, args = ['check', 'x']) {
  const dir = tmpDir('nt-stubnode');
  fs.writeFileSync(path.join(dir, 'node'), `#!/bin/sh\nexec "${process.execPath}" --require "${preload(version)}" "$@"\n`, { mode: 0o755 });
  return spawnSync('/bin/sh', [RUN, ...args], { env: { PATH: dir, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, CLAUDE_PLUGIN_DATA: tmpDir('nt-data') }, encoding: 'utf8' });
}

test('package.json engines says >=22', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.engines.node, '>=22');
  assert.deepEqual(pkg.dependencies || {}, {});
});

for (const [version, refused] of [['12.22.0', true], ['14.17.0', true], ['20.19.5', true], ['21.7.3', true], ['22.0.0', false], ['22.23.5', false], ['24.23.0', false], ['26.14.0', false]]) {
  for (const script of SCRIPTS) {
    test(`${script} on stubbed Node ${version} ${refused ? 'prints the one fixed line, exits 1, runs nothing else' : 'passes the version check'}`, () => {
      const r = runStubbed(script, version, ['--help']);
      if (refused) {
        assert.equal(r.status, 1);
        assert.equal(r.stdout.trim(), MSG);
        assert.equal(r.stderr, '');
      } else {
        assert.doesNotMatch(r.stdout, /needs Node/);
        assert.doesNotMatch(r.stderr, /SyntaxError/);
      }
    });
  }
}

test('every script starts with the shared 4-line check, before any import', () => {
  const pattern = fs.readFileSync(path.join(BIN, 'NODE-CHECK.md'), 'utf8').match(/```js\n([\s\S]*?)```/)[1].trim();
  assert.equal(pattern.split('\n').length, 4);
  for (const script of SCRIPTS) {
    const src = fs.readFileSync(path.join(BIN, script), 'utf8');
    const at = src.indexOf(pattern);
    assert.ok(at >= 0, `${script} has the shared check`);
    const before = src.slice(0, at);
    assert.doesNotMatch(before, /\bimport\b\s*[\w{*(]|require\(/, `${script}: nothing is imported before the check`);
    assert.doesNotMatch(src, /^import /m, `${script}: no static import (it would run before the check)`);
  }
});

test('launcher with a stub node reporting 12, 14.17 or 20 prints the fixed line and exits 1; 22 passes', () => {
  for (const v of ['12.0.0', '14.17.0', '20.19.5']) {
    const r = launcherWith(v);
    assert.equal(r.status, 1, v);
    assert.equal(r.stdout.trim(), MSG, v);
  }
  const ok = launcherWith('22.0.0');
  assert.doesNotMatch(ok.stdout, /needs Node/);
});

test('the version check file (node-check.cjs) really tests major and minor, and fails the guard closed (exit 2) and the prompt hook silently', () => {
  const CHECK = path.join(BIN, 'node-check.cjs');
  const run = (v, name) => spawnSync(process.execPath, ['--require', preload(v), CHECK, name], { encoding: 'utf8' });
  for (const [v, ok] of [['12.22.0', false], ['14.21.3', false], ['20.19.5', false], ['21.9.0', false], ['22.0.0', true], ['22.5.1', true], ['24.23.0', true], ['26.14.0', true]]) {
    assert.equal(run(v, 'check').status, ok ? 0 : 1, v);
  }
  const guard = run('20.19.5', 'deny-choose');
  assert.equal(guard.status, 2);
  assert.equal(guard.stdout, '');
  assert.equal(guard.stderr.trim(), MSG);
  const prompt = run('12.0.0', 'issue-nonce');
  assert.equal(prompt.status, 1, 'the launcher turns this into exit 0');
  assert.equal(prompt.stdout + prompt.stderr, '');
  // and through the launcher: the guard blocks (2), the prompt hook issues nothing and exits 0, a command prints the line and exits 1
  assert.equal(launcherWith('20.19.5', ['deny-choose']).status, 2);
  const nonce = launcherWith('20.19.5', ['issue-nonce']);
  assert.equal(nonce.status, 0);
  assert.equal(nonce.stdout + nonce.stderr, '');
});

test('launcher with no node on the path prints the fixed line and exits 1 for a command (the two hooks fail soft: exit 0, see old-node.test.js)', () => {
  const env = { PATH: tmpDir('nt-nopath'), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT };
  const r = spawnSync('/bin/sh', [RUN, 'check', 'x'], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), MSG);
  assert.equal(spawnSync('/bin/sh', [RUN, 'deny-choose'], { env, input: '{}', encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync('/bin/sh', [RUN, 'issue-nonce'], { env, input: '{}', encoding: 'utf8' }).status, 0);
});

test('the launcher finds the plugin from its OWN path: it works with CLAUDE_PLUGIN_ROOT unset, set to garbage and set correctly, from another cwd, by a relative or an absolute path', () => {
  const other = fs.realpathSync(tmpDir('nt-cwd'));
  const rel = path.relative(other, fs.realpathSync(RUN));
  const cases = [
    ['unset', {}, other, RUN], ['garbage', { CLAUDE_PLUGIN_ROOT: '/nonexistent/garbage' }, other, RUN], ['empty', { CLAUDE_PLUGIN_ROOT: '' }, other, RUN],
    ['correct', { CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }, other, RUN], ['relative path from another cwd', {}, other, rel], ['cwd is the bin folder', {}, BIN, 'run.sh'],
  ];
  for (const [name, extra, cwd, run] of cases) {
    const env = { PATH: process.env.PATH, CLAUDE_PLUGIN_DATA: tmpDir('nt-data'), ...extra };
    const r = spawnSync('/bin/sh', [run, 'receipt'], { env, cwd, encoding: 'utf8' });
    assert.notEqual(r.status, 0, name);
    assert.match(r.stdout + r.stderr, /Refused: the receipt is for the developer only/, name);
    const g = spawnSync('/bin/sh', [run, 'deny-choose'], { env, cwd, input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: '/x' } }), encoding: 'utf8' });
    assert.notEqual(g.status, 127, name);
    assert.equal(spawnSync('/bin/sh', [run, 'issue-nonce'], { env, cwd, input: '{}', encoding: 'utf8' }).status, 0, name);
  }
});

test('the launcher never reads the plugin-root variable, and computes a path only from its own $0', () => {
  const src = fs.readFileSync(RUN, 'utf8');
  assert.ok(!src.includes('CLAUDE_PLUGIN_ROOT'), 'the name does not appear in the launcher, not even in a comment');
  const full = src.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  // the fail-soft branch (the two hooks on an old Node) is checked in old-node.test.js; the rest of the launcher is checked here
  const code = full.slice(0, full.indexOf('case "$1" in\n  deny-choose|issue-nonce)')) + full.slice(full.indexOf('if ! command -v node'));
  assert.doesNotMatch(code, /<</, 'no here-document');
  assert.doesNotMatch(code, new RegExp('\\b' + 'ev' + 'al\\b|\\bsource\\b|^\\s*\\.\\s|~/|\\{[^}]*,[^}]*\\}', 'm'), 'no dynamic evaluation, no source, no ~ path, no brace pattern');
  assert.equal((code.match(/\$\(/g) || []).length, 1, 'one substitution, the line that finds this file (cd and pwd are shell built-ins: no external program runs before the Node check)');
  assert.doesNotMatch(code, /\bdirname\b|\bbasename\b|\breadlink\b|\brealpath\b/, 'no external path program');
  assert.ok(code.includes('case "$0" in */*) HERE="${0%/*}" ;; *) HERE=. ;; esac\nHERE=$(cd "$HERE" 2>/dev/null && pwd) || HERE=""'), 'the one computed path: this file\'s folder from $0');
  const vars = [...code.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*|[0-9@])/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(vars)].sort(), ['0', '1', '@', 'HERE'].sort(), 'only $0, $1, "$@" and HERE');
  const launchers = ['np' + 'x', 'uv' + 'x', 'pi' + 'px', 'bu' + 'nx', 'pn' + 'pm', 'np' + 'm ', 'ya' + 'rn', 'uv ' + 'run', 'cu' + 'rl', 'wg' + 'et'];
  assert.ok(!launchers.some((w) => code.includes(w)), 'no package launcher or download');
  assert.ok(!['node ' + '-e', 'python ' + '-c', 'python3 ' + '-c'].some((w) => code.includes(w)), 'no inline program');
  const names = ['check', 'choose', 'end', 'share', 'optin', 'refresh', 'prepare', 'get', 'setup', 'override', 'receipt'];
  for (const n of names) {
    assert.ok(code.includes(`${n}) shift; node "$HERE/node-check.cjs" ${n} && exec node "$HERE/${n}.js" "$@"; exit 1 ;;`), n);
    assert.ok(fs.existsSync(path.join(BIN, `${n}.js`)), `${n}.js exists`);
  }
  assert.ok(code.includes('deny-choose) shift; node "$HERE/node-check.cjs" deny-choose && exec node "$HERE/../hooks/deny-choose.js" "$@"; exit 2 ;;'));
  assert.ok(code.includes('issue-nonce) shift; node "$HERE/node-check.cjs" issue-nonce && exec node "$HERE/../hooks/issue-nonce.js" "$@"; exit 0 ;;'));
  assert.ok(fs.existsSync(path.join(ADAPTER, 'hooks/deny-choose.js')) && fs.existsSync(path.join(ADAPTER, 'hooks/issue-nonce.js')));
  assert.ok(!fs.existsSync(path.join(BIN, 'run')), 'the old extension-less launcher is gone');
});

test('the guard and the nonce hook work with the plugin-root variable UNSET (run through the launcher exactly as hooks.json does)', () => {
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: tmpDir('nt-data') }; delete env.CLAUDE_PLUGIN_ROOT;
  const cwd = tmpDir('nt-cwd2');
  const deny = spawnSync('/bin/sh', [RUN, 'deny-choose'], { env, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'sh /x/adapters/claude-code/bin/run.sh setup' }, cwd }), cwd, encoding: 'utf8' });
  assert.equal(deny.status, 2, deny.stdout + deny.stderr);
  const ok = spawnSync('/bin/sh', [RUN, 'deny-choose'], { env, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd }), cwd, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(spawnSync('/bin/sh', [RUN, 'issue-nonce'], { env, cwd, input: JSON.stringify({ prompt: 'hello', session_id: 's' }), encoding: 'utf8' }).status, 0);
});

// spelled in pieces so that this file does not name an older Node itself
const OLD_NODE = new RegExp('Node(\\.js)?\\s' + '+(14|16|18|20)\\b', 'i');
test('no file in the plugin names an older Node as the floor; the skill says 22', () => {
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'runtime') continue; // this folder holds the search regex itself
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (OLD_NODE.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(PLUGIN_ROOT, p));
    }
  };
  walk(PLUGIN_ROOT);
  assert.deepEqual(offenders, []);
  assert.match(fs.readFileSync(path.join(PLUGIN_ROOT, 'adapters', 'claude-code', 'skills', 'never-twice-check', 'SKILL.md'), 'utf8'), /Node 22/);
});

test('the README has one fallback section with the four losses, "not locked" and "Windows: not verified"; the adapter has no code for it', () => {
  const readme = fs.readFileSync(path.join(PLUGIN_ROOT, 'README.md'), 'utf8');
  const parts = readme.split(/^## /m).filter((s) => s.startsWith('No Node'));
  assert.equal(parts.length, 1);
  const s = parts[0];
  assert.match(s, /fallback mode, not a supported tier/);
  assert.match(s, /person-only guard/);
  assert.match(s, /index and the ranking/);
  assert.match(s, /counters and the receipt/);
  assert.match(s, /hash checks/);
  assert.match(s, /choice is not locked/);
  assert.match(s, /Windows: not verified/);
  for (const f of fs.readdirSync(BIN)) {
    assert.doesNotMatch(fs.readFileSync(path.join(BIN, f), 'utf8'), /no-dependency|fallback mode|without node/i, `${f} has no code for the fallback mode`);
  }
});

test('install text and offline claims are unchanged (regression of the install and offline docs)', () => {
  const readme = fs.readFileSync(path.join(PLUGIN_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /\/plugin install never-twice --marketplace willgt-oss\/never-twice/);
  assert.match(readme, /\/plugin marketplace add willgt-oss\/never-twice/);
  assert.match(readme, /no network/);
});
