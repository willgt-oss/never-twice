// Packaging: the plugin manifest, the local marketplace folder, licence files and the Node launcher. Local only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PLUGIN_ROOT, ADAPTER } from '../check/env.js';
import { tmpDir } from '../search/helpers.js';

const PRODUCT = path.dirname(PLUGIN_ROOT);
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const RUN = path.join(ADAPTER, 'bin', 'run.sh');

test('plugin.json: valid, named, versioned, licensed; component paths start with ./ and exist', () => {
  const m = readJson(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'));
  assert.equal(m.name, 'never-twice');
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
  assert.equal(m.license, 'Apache-2.0');
  assert.ok(m.description && m.description.length > 20);
  assert.equal(m.author.name, 'WillGT');
  assert.ok(Array.isArray(m.keywords) && m.keywords.length >= 3);
  for (const key of ['commands', 'skills', 'hooks']) {
    assert.ok(typeof m[key] === 'string' && m[key].startsWith('./') && !m[key].includes('..'), `${key} is a relative ./ path`);
    assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, m[key])), `${key} path exists: ${m[key]}`);
    assert.ok(m[key].startsWith('./adapters/claude-code/'), `${key} points into the adapter`);
  }
  assert.deepEqual(fs.readdirSync(path.join(PLUGIN_ROOT, m.commands)).sort(), ['choose.md', 'get.md', 'optin.md', 'override.md', 'prepare.md', 'receipt.md', 'refresh.md', 'setup.md', 'share.md']);
  assert.deepEqual(fs.readdirSync(path.join(PLUGIN_ROOT, m.skills)), ['never-twice-check']);
  const hooks = readJson(path.join(PLUGIN_ROOT, m.hooks));
  assert.equal(hooks.hooks.PreToolUse[0].matcher, 'Bash|Edit|Write|MultiEdit|NotebookEdit|Read');
});

test('marketplace.json: the local marketplace folder (the future repository root) lists the plugin from ./plugin', () => {
  const mk = readJson(path.join(PRODUCT, '.claude-plugin', 'marketplace.json'));
  assert.equal(mk.name, 'never-twice');
  assert.equal(mk.owner.name, 'WillGT');
  assert.equal(mk.plugins.length, 1);
  const p = mk.plugins[0];
  assert.deepEqual([p.name, p.source], ['never-twice', './plugin']);
  const pj = readJson(path.join(PRODUCT, p.source, '.claude-plugin', 'plugin.json'));
  assert.equal(pj.name, p.name);
  assert.ok(!JSON.stringify(mk).includes('http'), 'no remote address in the local marketplace file');
});

test('licence files: Apache-2.0 text, NOTICE, DCO and no CLA, a security note', () => {
  for (const f of [path.join(PRODUCT, 'LICENSE'), path.join(PLUGIN_ROOT, 'LICENSE')]) {
    const t = fs.readFileSync(f, 'utf8');
    assert.match(t, /Apache License\s+Version 2\.0, January 2004/);
    assert.match(t, /END OF TERMS AND CONDITIONS/);
  }
  assert.match(fs.readFileSync(path.join(PRODUCT, 'NOTICE'), 'utf8'), /Apache License, Version 2\.0/);
  const c = fs.readFileSync(path.join(PRODUCT, 'CONTRIBUTING.md'), 'utf8');
  assert.match(c, /Signed-off-by/);
  assert.match(c, /Developer Certificate of Origin/);
  assert.match(c, /no CLA/i);
  assert.doesNotMatch(c, /Contributor License Agreement/i);
  const sec = fs.readFileSync(path.join(PRODUCT, 'SECURITY.md'), 'utf8');
  assert.match(sec, /private vulnerability reporting/i);
  assert.match(sec, /Report a vulnerability/);
  assert.match(sec, /security\/advisories\/new/, 'the private form comes first');
  const mails = sec.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/g) || [];
  assert.equal(mails.length, 1, 'SECURITY.md names the one fallback address, once');
  assert.ok(mails[0].endsWith('@willgt.com'));
  assert.ok(fs.existsSync(path.join(PRODUCT, 'PRIVACY.md')), 'PRIVACY.md is at the repository root');
});

test('product README: the one-command install, the two-step install, and what exists at release (no "not published yet")', () => {
  const r = fs.readFileSync(path.join(PRODUCT, 'README.md'), 'utf8');
  assert.ok(r.includes('/plugin install never-twice --marketplace willgt-oss/never-twice'));
  assert.ok(r.includes('/plugin marketplace add willgt-oss/never-twice'));
  assert.ok(r.includes('/plugin install never-twice@never-twice'));
  // The product README is the single source of the public repository README: at release it names what exists
  // (the repository, the page and the shelf repository) and no longer says that nothing is published.
  assert.doesNotMatch(r, /Nothing is published yet|not published yet/i);
  assert.ok(r.includes('https://willgt-oss.github.io/never-twice/'));
  assert.ok(r.includes('https://github.com/willgt-oss/never-twice-shelf'));
  assert.ok(r.includes('PRIVACY.md') && r.includes('SECURITY.md'));
  assert.ok(fs.readFileSync(path.join(PLUGIN_ROOT, 'README.md'), 'utf8').includes('/plugin install never-twice --marketplace willgt-oss/never-twice'));
});

test('no dependency on the first-proof work items anywhere in the product folder', () => {
  const pattern = new RegExp(`ME-0${'[1-6]'}`);
  const hits = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (fs.statSync(p).size < 2 * 1024 * 1024 && pattern.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(PRODUCT, p));
    }
  })(PRODUCT);
  assert.deepEqual(hits, []);
});

test('every command, the hook and the skill start scripts through the launcher, never a bare node', () => {
  const files = [
    ...fs.readdirSync(path.join(ADAPTER, 'commands')).map((f) => path.join(ADAPTER, 'commands', f)),
    path.join(ADAPTER, 'hooks', 'hooks.json'),
    path.join(ADAPTER, 'skills', 'never-twice-check', 'SKILL.md'),
  ];
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    assert.ok(t.includes('adapters/claude-code/bin/run'), `${path.basename(f)} uses the launcher`);
    assert.doesNotMatch(t, /!`node|"command": "node/, `${path.basename(f)} has no bare node command`);
    if (f.endsWith('.md') && !f.includes('skills')) assert.match(t, /\$\{CLAUDE_PLUGIN_ROOT\}/);
  }
});

const MSG = 'NeverTwice needs Node 22 or newer: install it from nodejs.org';

test('launcher: no node on the path gives the clear message and exit 1', () => {
  const empty = tmpDir('nt-nopath');
  const r = spawnSync('/bin/sh', [RUN, 'check', 'x'], { env: { PATH: empty, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), MSG);
});

test('launcher: a Node older than 22 gives the same message (the real node reporting 12.22)', () => {
  const dir = tmpDir('nt-oldnode');
  const stub = path.join(dir, 'stub.cjs');
  fs.writeFileSync(stub, "Object.defineProperty(process, 'versions', { value: Object.assign({}, process.versions, { node: '12.22.0' }) });\n");
  fs.writeFileSync(path.join(dir, 'node'), `#!/bin/sh\nexec "${process.execPath}" --require "${stub}" "$@"\n`, { mode: 0o755 });
  const r = spawnSync('/bin/sh', [RUN, 'check', 'x'], { env: { PATH: dir, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), MSG);
});

test('launcher: runs each script with its arguments; unknown names are refused; a folder with spaces works', () => {
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: tmpDir('nt-data') };
  const usage = spawnSync('/bin/sh', [RUN], { env, encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stdout, /Usage: run\.sh </);
  for (const bad of ['rm', '../x', 'check.js', '']) assert.equal(spawnSync('/bin/sh', [RUN, bad], { env, encoding: 'utf8' }).status, 2, bad);
  assert.match(spawnSync('/bin/sh', [RUN, 'end'], { env, encoding: 'utf8' }).stdout, /Usage: end\.js --feature-id/);
  assert.match(spawnSync('/bin/sh', [RUN, 'choose', 'reuse', '1'], { env, encoding: 'utf8' }).stdout, /^Refused/);
  assert.match(spawnSync('/bin/sh', [RUN, 'check', '--help'], { env, encoding: 'utf8' }).stdout, /Usage: check\.js/);
  // the hook through the launcher: denies a choose attempt, allows an ordinary command
  const hook = (command) => spawnSync('/bin/sh', [RUN, 'deny-choose'], { env, input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8' });
  assert.equal(hook('sh bin/run choose build').status, 2);
  assert.equal(hook('sh bin/run.sh choose build').status, 2);
  assert.equal(hook('ls').status, 0);
  // a plugin folder whose path has a space
  const copy = path.join(tmpDir('nt-space'), 'a folder');
  fs.mkdirSync(copy);
  fs.cpSync(path.join(PLUGIN_ROOT, 'lib'), path.join(copy, 'lib'), { recursive: true });
  fs.cpSync(path.join(PLUGIN_ROOT, 'adapters'), path.join(copy, 'adapters'), { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'package.json'), path.join(copy, 'package.json'));
  const r = spawnSync('/bin/sh', [path.join(copy, 'adapters', 'claude-code', 'bin', 'run.sh'), 'check', '--help'], { env: { ...env, CLAUDE_PLUGIN_ROOT: copy }, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage: check\.js/);
});

test('the four user commands may run only the launcher (narrow allowed-tools), not any sh command', () => {
  for (const c of ['choose', 'share', 'optin', 'refresh']) {
    const text = fs.readFileSync(path.join(ADAPTER, 'commands', `${c}.md`), 'utf8');
    // plain front matter: the value is in double quotes (it holds quotes, a colon and brackets), inner quotes escaped
    assert.match(text, /^allowed-tools: "Bash\(sh \\"\$\{CLAUDE_PLUGIN_ROOT\}\/adapters\/claude-code\/bin\/run\.sh\\":\*\)"$/m, c);
    assert.ok(!/Bash\(sh:\*\)/.test(text), `${c} still allows every sh command`);
    assert.ok(text.includes(`!\`sh "\${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" ${c} --from-command`), `${c} inline line is the exact allowed form`);
  }
});
