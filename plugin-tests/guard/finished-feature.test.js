// After a feature is finished, a new check for the SAME need the same day must start a feature the guard accepts; a start for a
// feature still in progress stays idempotent; a start with an explicit feature id (the delivery process) keeps its record.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ADAPTER, NOW } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { startFeature, applyChoice, endFeature } from '../../plugin/lib/contract/index.js';
import { readEvents } from '../../plugin/lib/events/index.js';
import { saveConfig } from '../../plugin/lib/check/index.js';

const HOOK = path.join(ADAPTER, 'hooks', 'deny-choose.js');
const NEED = 'retry failed calls with backoff';

function world(mode, { ownIsProject = false } = {}) {
  const root = fs.realpathSync(tmpDir('nt-fin'));
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  const own = ownIsProject ? project : path.join(root, 'own');
  for (const d of [home, project, own]) fs.mkdirSync(d, { recursive: true });
  write(project, 'src/a.ts', 'export const a = 1;\n');
  write(own, 'retry.ts', '// retry failed calls with backoff\nexport const r = 1;\n');
  if (mode) write(project, '.willgt/never-twice.json', JSON.stringify({ reuse_guard: mode }));
  const dataDir = path.join(home, '.never-twice');
  saveConfig(dataDir, [own]);
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.CLAUDE_PLUGIN_DATA;
  delete env.CLAUDE_CONFIG_DIR;
  const hookWrite = () => spawnSync(process.execPath, [HOOK], { cwd: project, env, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(project, 'src', 'a.ts'), content: 'x' } }), encoding: 'utf8' });
  const start = (extra = {}) => startFeature({ description: NEED, projectDir: project, dataDir, now: NOW, ...extra });
  const finish = (id) => {
    assert.equal(applyChoice({ featureId: id, projectDir: project, dataDir, outcome: 'build', now: NOW }).ok, true);
    assert.equal(endFeature({ featureId: id, projectDir: project, dataDir, now: NOW }).ok, true);
  };
  return { root, home, project, own, dataDir, env, hookWrite, start, finish };
}

test('enforce: after end, a new check for the same need the same day gives a feature id the guard accepts', () => {
  const w = world('enforce');
  const first = w.start();
  assert.equal(w.hookWrite().status, 0, 'allowed after the first check');
  w.finish(first.featureId);
  assert.equal(w.hookWrite().status, 2, 'the finished feature needs a new check');
  const second = w.start(); // same need, same day
  assert.equal(second.ok, true);
  assert.notEqual(second.featureId, first.featureId, 'a new feature id');
  assert.equal(second.featureId, `${first.featureId}-2`);
  const r = w.hookWrite();
  assert.equal(r.status, 0, r.stderr);
  // the first record is untouched and the second one is a fresh pending record
  assert.match(fs.readFileSync(first.recordPath, 'utf8'), /^ {4}outcome: build$/m);
  assert.match(fs.readFileSync(second.recordPath, 'utf8'), /^ {4}choice: pending$/m);
  // and the cycle repeats: a third round
  w.finish(second.featureId);
  assert.equal(w.hookWrite().status, 2);
  assert.equal(w.start().featureId, `${first.featureId}-3`);
  assert.equal(w.hookWrite().status, 0);
});

test('report: after end, a new check for the same need leaves no no-check line', () => {
  const w = world('report');
  const first = w.start();
  w.finish(first.featureId);
  w.start();
  const r = w.hookWrite();
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '', 'no reminder');
  assert.ok(!fs.existsSync(path.join(w.dataDir, 'reuse-guard.log')), 'no no-check line');
});

test('a start for a feature still in progress stays idempotent: same id, one record, one event', () => {
  const w = world('enforce');
  const a = w.start();
  const b = w.start();
  assert.equal(b.featureId, a.featureId);
  assert.equal(fs.readdirSync(path.join(w.project, '.never-twice', 'decisions')).length, 1);
  assert.equal(readEvents(w.dataDir).filter((e) => e.kind === 'reuse_check.completed').length, 1);
  // a choice already recorded (not yet ended) is kept by a second check
  assert.equal(applyChoice({ featureId: a.featureId, projectDir: w.project, dataDir: w.dataDir, outcome: 'build', now: NOW }).ok, true);
  const c = w.start();
  assert.equal(c.featureId, a.featureId);
  assert.match(c.text, /a choice is already recorded/);
});

test('a start with an explicit feature id (the delivery process) keeps that id and its finished record', () => {
  const w = world('enforce');
  const a = w.start({ featureId: 'epic-7' });
  w.finish('epic-7');
  const before = fs.readFileSync(a.recordPath, 'utf8');
  const b = w.start({ featureId: 'epic-7' });
  assert.equal(b.featureId, 'epic-7');
  assert.equal(fs.readFileSync(b.recordPath, 'utf8'), before, 'the finished record is not rewritten');
  assert.deepEqual(fs.readdirSync(path.join(w.project, '.never-twice', 'decisions')), ['epic-7.reuse.yaml']);
});

test('a re-run does not list the record of the CURRENT feature as a hit; an earlier finished feature is still listed', () => {
  const w = world('enforce', { ownIsProject: true });
  const a = w.start();
  const again = w.start();
  assert.equal(again.featureId, a.featureId);
  assert.ok(!again.hits.some((h) => h.name === `Earlier feature ${a.featureId}`), again.hits.map((h) => h.name).join(' | '));
  w.finish(a.featureId);
  const next = w.start();
  assert.equal(next.featureId, `${a.featureId}-2`);
  assert.ok(next.hits.some((h) => h.name === `Earlier feature ${a.featureId}`), 'the finished earlier feature is a legitimate hit');
  assert.ok(!next.hits.some((h) => h.name === `Earlier feature ${next.featureId}`), 'but not the current one');
});
