// Node floor 14.17: the scripts and the launcher refuse an older or missing Node with one fixed line. The product code
// must not use syntax or APIs newer than Node 14.17. Local only; stubs process.versions and PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PLUGIN_ROOT, ADAPTER } from '../check/env.js';
import { tmpDir } from '../search/helpers.js';

const BIN = path.join(ADAPTER, 'bin');
const RUN = path.join(BIN, 'run');
const MSG = 'NeverTwice needs Node 14.17 or newer: install it from nodejs.org';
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
function launcherWith(nodeBody) {
  const dir = tmpDir('nt-stubnode');
  fs.writeFileSync(path.join(dir, 'node'), nodeBody, { mode: 0o755 });
  return spawnSync('/bin/sh', [RUN, 'check', 'x'], { env: { PATH: dir }, encoding: 'utf8' });
}

test('package.json engines says >=14.17', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.engines.node, '>=14.17');
  assert.deepEqual(pkg.dependencies || {}, {});
});

test('lib/ and adapters/ use no API or syntax newer than Node 14.17', () => {
  const banned = [
    [/\.at\(/, '.at('], [/replaceAll/, 'replaceAll'], [/Object\.hasOwn\b/, 'Object.hasOwn'], [/structuredClone/, 'structuredClone'],
    [/\?\?=|\|\|=|&&=/, 'logical assignment'], [/fs\.promises\.rm\b/, 'fs.promises.rm'],
    [/(^|[^.\w])fetch\(/, 'bare fetch('], [/AbortController/, 'AbortController'],
    [/\.findLast\(|\.findLastIndex\(/, 'findLast'], [/\.toSorted\(|\.toReversed\(/, 'toSorted'], [/\bArray\.fromAsync\b/, 'Array.fromAsync'],
  ];
  const hits = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|mjs|cjs)$/.test(e.name)) {
        const lines = fs.readFileSync(p, 'utf8').split('\n');
        lines.forEach((line, i) => {
          if (/^\s*(\/\/|\*)/.test(line)) return;
          if (line.includes("typeof globalThis.AbortController === 'function'")) return; // used only when present
          for (const [re, name] of banned) if (re.test(line)) hits.push(`${path.relative(PLUGIN_ROOT, p)}:${i + 1} ${name}`);
        });
      }
    }
  };
  walk(path.join(PLUGIN_ROOT, 'lib'));
  walk(path.join(PLUGIN_ROOT, 'adapters'));
  // Hits are listed so the failure names them. A hit guarded by a typeof check or a fallback belongs in ALLOWED.
  // The shelf refresh and the package fetch read through lib/shelf/transport.js, which guards AbortController (see above).
  const ALLOWED = [];
  const unexpected = hits.filter((h) => !ALLOWED.some((a) => a.test(h)));
  assert.deepEqual(unexpected, [], `APIs newer than Node 14.17 found:\n${unexpected.join('\n')}`);
});

for (const [version, refused] of [['12.22.0', true], ['14.16.1', true], ['14.0.0', true], ['14.17.0', false], ['14.17.1', false], ['16.20.2', false], ['20.10.0', false]]) {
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

test('launcher with a stub node reporting 12 or 14.16 prints the fixed line and exits 1; 14.17 passes', () => {
  const stub = (v) => `#!/bin/sh\nif [ "$1" = "-e" ]; then V=${v}; MAJ=\${V%%.*}; REST=\${V#*.}; MIN=\${REST%%.*}; [ "$MAJ" -gt 14 ] && exit 0; [ "$MAJ" -eq 14 ] && [ "$MIN" -ge 17 ] && exit 0; exit 1; fi\necho ran\n`;
  for (const v of ['12.0.0', '14.16.1']) {
    const r = launcherWith(stub(v));
    assert.equal(r.status, 1, v);
    assert.equal(r.stdout.trim(), MSG, v);
  }
  const ok = launcherWith(stub('14.17.0'));
  assert.doesNotMatch(ok.stdout, /needs Node/);
});

test('launcher probe really tests major and minor (run with the real node in the probe)', () => {
  const probe = fs.readFileSync(RUN, 'utf8').match(/node -e '([^']+)'/)[1];
  const verdict = (v) => spawnSync(process.execPath, ['-e', probe.replace('process.versions.node', JSON.stringify(v))]).status;
  assert.equal(verdict('12.22.0'), 1);
  assert.equal(verdict('14.16.1'), 1);
  assert.equal(verdict('14.17.0'), 0);
  assert.equal(verdict('14.21.3'), 0);
  assert.equal(verdict('16.0.0'), 0);
  assert.equal(verdict('20.10.0'), 0);
});

test('launcher with no node on the path prints the fixed line and exits 1', () => {
  const r = spawnSync('/bin/sh', [RUN, 'check', 'x'], { env: { PATH: tmpDir('nt-nopath') }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), MSG);
});

test('no file in the plugin or the product README names Node 18 as the floor; the skill says 14.17', () => {
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'runtime') continue; // this folder holds the search regex itself
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/Node(\.js)? 18|node 18|>=\s?18\b/i.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(PLUGIN_ROOT, p));
    }
  };
  walk(PLUGIN_ROOT);
  assert.deepEqual(offenders, []);
  assert.match(fs.readFileSync(path.join(PLUGIN_ROOT, 'adapters', 'claude-code', 'skills', 'never-twice-check', 'SKILL.md'), 'utf8'), /Node 14\.17/);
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
