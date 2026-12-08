import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCheck, renderCheck, buildCost, nameLicence, licenceFor, main, loadConfig } from '../../plugin/lib/check/index.js';
import { makeEnv, NOW, PLUGIN_ROOT, ADAPTER } from './env.js';
import { tmpDir, write, stubNetwork } from '../search/helpers.js';
import { setupCommand } from '../../plugin/lib/contract/index.js';

test('buildCost: ceil(bytes / 4) labelled estimate; unknown size is "not measured", never a guess', () => {
  assert.deepEqual(buildCost(4200), { tokens: 1050, label: 'estimate', method: 'size in bytes / 4' });
  assert.equal(buildCost(1).tokens, 1);
  assert.equal(buildCost(5).tokens, 2);
  for (const bad of [null, undefined, 0, -3, NaN, 'x']) assert.deepEqual(buildCost(bad), { tokens: null, label: 'not measured', method: 'size unknown' });
});

test('hits are ordered exact first, own and shelf mixed by kind then score', () => {
  const { config, dataDir } = makeEnv();
  const r = runCheck({ need: 'retry with exponential backoff', config, dataDir, now: NOW });
  const kinds = r.hits.map((h) => h.kind);
  assert.deepEqual([...kinds].sort(), kinds, 'exact before keyword');
  assert.ok(r.hits.every((h) => h.buildCost && h.what));
});

test('licence: found in a parent folder inside the root, unknown otherwise, never above the root', () => {
  const root = tmpDir('nt-own');
  write(root, 'a/b/c.ts', 'x');
  write(root, 'a/LICENSE', 'Apache License\nVersion 2.0, January 2004');
  assert.equal(licenceFor(path.join(root, 'a/b/c.ts'), [root]), 'Apache-2.0');
  const outer = tmpDir('nt-outer');
  write(outer, 'LICENSE', 'MIT License');
  write(outer, 'inner/x.ts', 'x');
  assert.equal(licenceFor(path.join(outer, 'inner/x.ts'), [path.join(outer, 'inner')]), 'unknown', 'license above the configured root is not read');
  assert.equal(licenceFor('/elsewhere/x.ts', [root]), 'unknown');
  assert.equal(nameLicence('some custom terms'), 'unknown');
  assert.equal(nameLicence('GNU LESSER GENERAL PUBLIC LICENSE'), 'LGPL');
  assert.equal(nameLicence('GNU GENERAL PUBLIC LICENSE'), 'GPL');
  assert.equal(nameLicence('This is free and unencumbered software'), 'Unlicense');
});

test('own hit without a LICENSE file shows licence unknown', () => {
  const { config, dataDir } = makeEnv({ license: false });
  const r = runCheck({ need: 'exponential backoff', config, dataDir, now: NOW });
  assert.equal(r.hits.find((h) => h.source === 'own').licence, 'unknown');
});

test('a broken shelf copy: ShelfError is caught and its message is shown in the check output; own hits still listed', () => {
  const { config, dataDir } = makeEnv();
  fs.writeFileSync(path.join(dataDir, 'shelf.json'), '{broken');
  const r = runCheck({ need: 'exponential backoff', config, dataDir, now: NOW });
  assert.equal(r.shelf.status, 'error');
  const text = renderCheck(r);
  assert.match(text, /Shelf problem: shelf copy .*shelf\.json is unusable: shelf copy is not valid JSON/);
  assert.ok(text.includes('backoff.ts'));
  assert.equal(r.nothingFound, false);
});

test('no shelf copy yet is stated; own work still searched', () => {
  const { config, dataDir } = makeEnv({ shelf: false });
  const r = runCheck({ need: 'exponential backoff', config, dataDir, now: NOW });
  assert.equal(r.shelf.status, 'none');
  assert.match(renderCheck(r), /free shelf \(no shelf copy yet\)/);
  assert.ok(r.hits.length >= 1);
});

test('shelf age is shown in the output', () => {
  const { config, dataDir } = makeEnv();
  assert.match(renderCheck(runCheck({ need: 'csv', config, dataDir, now: NOW })), /last copied 3 days ago/);
});

test('empty, blank and oversize needs', () => {
  const { config, dataDir } = makeEnv();
  for (const n of ['', '   ', null, undefined, 5]) {
    const r = runCheck({ need: n, config, dataDir, now: NOW });
    assert.ok(r.error);
    assert.deepEqual(r.hits, []);
    assert.equal(r.nothingFound, false, 'an empty need is not "nothing found"');
    assert.match(renderCheck(r), /no need given/);
  }
  const t0 = Date.now();
  const r = runCheck({ need: 'x '.repeat(50000) + 'retry', config, dataDir, now: NOW });
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(r.need.length <= 1000, true);
});

test('own work not set up and not indexed are stated, not hidden', () => {
  const dataDir = tmpDir('nt-data');
  const r = runCheck({ need: 'anything', config: {}, dataDir, now: NOW });
  assert.equal(r.own.status, 'not-set-up');
  assert.match(renderCheck(r), /no folders to search yet/);
  assert.equal(r.nothingFound, true);
});

test('at most 3 own and 3 shelf hits', () => {
  const root = tmpDir('nt-own');
  for (let i = 0; i < 8; i++) write(root, `f${i}.md`, 'cache layer for sessions');
  const dataDir = tmpDir('nt-data');
  write(dataDir, 'shelf.json', JSON.stringify({ version: 1, fetchedAt: new Date(NOW).toISOString(), modules: Array.from({ length: 8 }, (_, i) => ({ name: `cache ${i}`, what: 'cache layer for sessions' })) }));
  const main1 = setupCommand(['--from-command', root], { env: { CLAUDE_PLUGIN_DATA: dataDir } });
  assert.equal(main1.code, 0);
  const out = main(['cache layer for sessions'], { env: { CLAUDE_PLUGIN_DATA: dataDir }, cwd: tmpDir('nt-project'), now: NOW });
  assert.equal((out.out.match(/^\d+\. /gm) || []).length, 6);
});

test('CLI: no config prints the no-folders result (no question); setup writes config; bad folder saves nothing', () => {
  const dataDir = tmpDir('nt-data');
  const env = { CLAUDE_PLUGIN_DATA: dataDir };
  const none = main(['retry'], { env });
  assert.equal(none.code, 0);
  assert.match(none.out, /type \/never-twice:setup to choose what is read/);
  assert.equal(main(['--setup', 'x'], { env }).code, 2, 'the check script no longer sets folders: setup is the person\'s command');
  const bad = setupCommand(['--from-command', path.join(dataDir, 'missing')], { env });
  assert.equal(bad.code, 1);
  assert.equal(loadConfig(dataDir), null);
  const root = tmpDir('nt-own');
  const ok = setupCommand(['--from-command', root], { env });
  assert.equal(ok.code, 0);
  assert.deepEqual(loadConfig(dataDir), { folders: [root] });
  assert.equal(main([], { env }).code, 2);
  assert.equal(setupCommand(['--from-command', 'a', 'b'], { env }).code, 2);
});

test('CLI process: prints the check, exit 0; with no config prints setup help, exit 0; default data folder is under home', () => {
  const { dataDir } = makeEnv();
  const bin = path.join(ADAPTER, 'bin', 'check.js');
  const a = spawnSync(process.execPath, [bin, 'rate limiter'], { cwd: tmpDir('nt-project'), env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir }, encoding: 'utf8' });
  assert.equal(a.status, 0);
  assert.match(a.stdout, /Rate limiter/);
  assert.match(a.stdout, /Feature id: rate-limiter-\d{4}-\d{2}-\d{2}/);
  const b = spawnSync(process.execPath, [bin, 'rate limiter'], { cwd: tmpDir('nt-project'), env: { ...process.env, CLAUDE_PLUGIN_DATA: tmpDir('nt-empty') }, encoding: 'utf8' });
  assert.equal(b.status, 0);
  assert.match(b.stdout, /type \/never-twice:setup to choose what is read/);
});

test('CLI makes no network call and the check library source has no network or model module', () => {
  const net = stubNetwork();
  try {
    const { dataDir } = makeEnv();
    main(['rate limiter'], { env: { CLAUDE_PLUGIN_DATA: dataDir }, cwd: tmpDir('nt-project'), now: NOW });
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
  for (const f of ['adapters/claude-code/bin/check.js', ...fs.readdirSync(path.join(PLUGIN_ROOT, 'lib', 'check')).map((n) => `lib/check/${n}`)]) {
    const src = fs.readFileSync(path.join(PLUGIN_ROOT, f), 'utf8');
    for (const bad of ['node:http', 'node:https', 'node:net', 'node:dns', 'node:child_process', 'fetch(', 'fetchFn', 'refreshShelf', 'XMLHttpRequest', 'WebSocket'])
      assert.ok(!src.includes(bad), `${f} contains ${bad}`);
  }
});

test('an earlier feature decision is listed first, as an earlier feature, with its recommendation', async () => {
  const { buildIndex } = await import('../../plugin/lib/search/indexer.js');
  const { config, dataDir, root } = makeEnv();
  write(root, 'proj/.never-twice/decisions/backoff-feature.reuse.yaml', 'feature_id: backoff-feature\ncapabilities:\n  - id: c1\n    need: retry with exponential backoff\n    recommendation: build\n');
  buildIndex({ folders: config.folders, dataDir });
  const r = runCheck({ need: 'retry with exponential backoff', config, dataDir, now: NOW });
  assert.equal(r.hits[0].kind, 'feature');
  assert.match(r.hits[0].name, /Earlier feature backoff-feature/);
  assert.match(r.hits[0].what, /\(decided: build\)/);
  assert.match(renderCheck(r), /\[your own work, earlier feature\]/);
  assert.equal(r.hits[0].buildCost.label, 'not measured');
});

test('plugin layout: skill at skills/<name>/SKILL.md with name and description', () => {
  const p = path.join(ADAPTER, 'skills', 'never-twice-check', 'SKILL.md');
  const head = fs.readFileSync(p, 'utf8').split('\n---\n')[0];
  assert.match(head, /^---\nname: never-twice-check\ndescription: /);
});
