// Acceptance checks of the check shown first, its seven fields and the nothing-found text. Test names start with the AC id; tests/acceptance.sh prints PASS/FAIL per id.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCheck, renderCheck } from '../../plugin/lib/check/index.js';
import { makeEnv, snapshot, NOW, ADAPTER } from './env.js';
import { tmpDir, stubNetwork } from '../search/helpers.js';

const SEVEN = ['What it does:', 'Tested:', 'Maintained by:', 'Licence:', 'Author:', 'Reuse count:', 'Cost to build it yourself:'];

test('a fixture hit renders all seven fields; a missing field shows unknown, never a guess', () => {
  const { config, dataDir } = makeEnv();
  const r = runCheck({ need: 'rate limiter', config, dataDir, now: NOW });
  const text = renderCheck(r);
  const full = r.hits.find((h) => h.name === 'Rate limiter');
  assert.ok(full, 'shelf hit present');
  const block = text.split('\n\n').find((b) => b.includes('Rate limiter'));
  for (const f of SEVEN) assert.ok(block.includes(f), `field ${f}`);
  assert.match(block, /Tested: tested/);
  assert.match(block, /Maintained by: dev-a/);
  assert.match(block, /Licence: MIT/);
  assert.match(block, /Author: dev-a/);
  assert.match(block, /Reuse count: 12/);
  assert.match(block, /about 1050 tokens \(estimate: rule reference, 4200 bytes \/ 4\)/); // ceil(4200 / 4), same rule as the receipt

  // the shelf entry with missing fields, and an own-work hit
  const r2 = runCheck({ need: 'exponential backoff', config, dataDir, now: NOW });
  const t2 = renderCheck(r2);
  const shelfBlock = t2.split('\n\n').find((b) => b.includes('Retry helper'));
  for (const f of SEVEN) assert.ok(shelfBlock.includes(f), `field ${f}`);
  assert.match(shelfBlock, /Tested: unknown/);
  assert.match(shelfBlock, /Maintained by: unknown/);
  assert.match(shelfBlock, /Licence: unknown/);
  assert.match(shelfBlock, /Author: unknown/);
  assert.match(shelfBlock, /Reuse count: unknown/);
  assert.match(shelfBlock, /Cost to build it yourself: not measured/);
  const own = r2.hits.find((h) => h.source === 'own');
  assert.equal(own.name, 'backoff.ts');
  assert.equal(own.maintainer, 'you');
  assert.equal(own.author, 'you');
  assert.equal(own.tested, 'unknown');
  assert.equal(own.reuseCount, 'unknown');
  assert.equal(own.licence, 'MIT');
  assert.equal(own.buildCost.label, 'estimate');
  assert.equal(own.buildCost.tokens, Math.ceil(fs.statSync(own.ref).size / 4));
});

test('a fixture with no match shows "nothing exists that matches" and offers build', () => {
  const { config, dataDir } = makeEnv();
  const r = runCheck({ need: 'kubernetes operator reconciler', config, dataDir, now: NOW });
  assert.equal(r.nothingFound, true);
  assert.deepEqual(r.hits, []);
  const text = renderCheck(r);
  assert.ok(text.includes('nothing exists that matches'));
  assert.ok(text.includes('/never-twice:choose build'));
  assert.ok(!text.includes('/never-twice:choose reuse'));
  assert.ok(!text.includes('/never-twice:choose adapt'));
  assert.equal(r.choice, null); // saving the outcome 'build' is the next ticket (decision record); nothing is written here
});

test('the check returns candidates with no decision recorded and no file written until the developer chooses', () => {
  const { config, dataDir, root } = makeEnv();
  const before = { data: snapshot(dataDir), own: snapshot(root) };
  const r = runCheck({ need: 'retry with exponential backoff', config, dataDir, now: NOW });
  renderCheck(r);
  assert.ok(r.hits.length >= 2);
  assert.equal(r.choice, null);
  for (const h of r.hits) assert.ok(!('choice' in h) && !('chosen' in h) && !('decision' in h));
  assert.deepEqual(snapshot(dataDir), before.data, 'data folder unchanged');
  assert.deepEqual(snapshot(root), before.own, 'own folders unchanged');
  const text = renderCheck(r);
  assert.match(text, /You decide, not the AI/);
  for (const c of ['/never-twice:choose reuse <n>', '/never-twice:choose adapt <n>', '/never-twice:choose build']) assert.ok(text.includes(c), c);
});

test('a scripted session that starts a feature shows the check result before the first file is written', () => {
  // 1. the skill tells the AI to run the check first and write nothing until the developer chooses
  const skill = fs.readFileSync(path.join(ADAPTER, 'skills', 'never-twice-check', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: never-twice-check\ndescription: ".+"\n---/);
  const iRun = skill.indexOf('bin/run.sh" check');
  const iShow = skill.indexOf('Show the output exactly as printed');
  const iWrite = skill.indexOf('Only after the developer has typed their choice');
  assert.ok(iRun > 0 && iRun < iShow && iShow < iWrite, 'order: run check, show it, only then design or code');
  assert.match(skill, /BEFORE any design or code|before you design it, plan it, write code, or create any file/);
  assert.match(skill, /must not choose for the developer/);

  // 2. play the session: the project folder is empty; run the check from it; the check writes only the reuse record
  //    (changed on purpose in T13: the start step now creates the pending record); then the first file of the feature is written
  const { dataDir } = makeEnv();
  const feature = tmpDir('nt-feature');
  const events = [];
  const run = spawnSync(process.execPath, [path.join(ADAPTER, 'bin', 'check.js'), 'retry with exponential backoff'], { cwd: feature, env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir }, encoding: 'utf8' });
  const files = () => fs.readdirSync(feature, { recursive: true }).filter((f) => fs.statSync(path.join(feature, f)).isFile());
  events.push({ at: 'check-output', files: files() });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /NeverTwice check for: "retry with exponential backoff"/);
  assert.match(run.stdout, /backoff\.ts/);
  fs.writeFileSync(path.join(feature, 'retry.ts'), '// first file of the feature\n');
  events.push({ at: 'first-file', files: files().length });
  assert.equal(events[0].files.length, 1, 'only the reuse record exists when the check output arrives');
  assert.match(events[0].files[0], /^\.never-twice\/decisions\/retry-with-exponential-backoff-\d{4}-\d{2}-\d{2}\.reuse\.yaml$/);
  assert.equal(events[1].files, 2);
});

test('the check makes no network call and no model call', () => {
  const { config, dataDir } = makeEnv();
  const net = stubNetwork();
  try {
    renderCheck(runCheck({ need: 'retry with exponential backoff', config, dataDir, now: NOW }));
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
});
