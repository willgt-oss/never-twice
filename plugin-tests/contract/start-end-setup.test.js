// The start and end calls with their events, the record for the hub, setup, and the headless call. Names carry the requirement id.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startFeature, applyChoice, endFeature, endCommand, setupCommand, startCommand, listAiExposedActions } from '../../plugin/lib/contract/index.js';
import { readEvents } from '../../plugin/lib/events/index.js';
import { loadConfig } from '../../plugin/lib/check/index.js';
import { loadCounters } from '../../plugin/lib/counters/counters.js';
import { summarize } from '../../plugin/lib/counters/counters.js';
import { checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { PLUGIN_ROOT, ADAPTER, NOW } from '../check/env.js';
import { tmpDir, write, stubNetwork } from '../search/helpers.js';
import { saveConfig } from '../../plugin/lib/check/index.js';
import { buildIndex } from '../../plugin/lib/search/indexer.js';

const NEED = 'retry failed payment calls with exponential backoff';
const mod = (id, what, extra = {}) => ({ id, name: id, what, tested: 'tested', maintainer: 'someone', licence: 'Apache-2.0', author: 'someone', reuseReported: 3, sizeBytes: null, version: '1.0.0', capabilities: [], ...extra });
const SHELF = {
  status: 'ok', ageText: 'last copied today', ageDays: 2,
  modules: [mod('retry-kit', 'a small http wrapper', { capabilities: ['retry-with-backoff'], checks: 4, reference: true, files: [{ path: 'reference/src/a.js', size: 4000 }, { path: 'SPEC.md', size: 100 }] }), mod('by-keyword', 'failed payment calls exponential helper')],
};
const decisions = (dir) => path.join(dir, '.never-twice', 'decisions');

function world({ folders = true } = {}) {
  const root = tmpDir('nt-own');
  write(root, 'notes/unrelated.md', 'quarterly gardening notes about tomatoes');
  write(root, 'lib/payments.ts', '// retry failed payment calls with exponential backoff\nexport function retryPayment() {}\n');
  const dataDir = tmpDir('nt-data');
  const projectDir = tmpDir('nt-project');
  if (folders) {
    saveConfig(dataDir, [root]);
    buildIndex({ folders: [root], dataDir });
  }
  return { root, dataDir, projectDir };
}

/** The hub's reuse-record reader, as the spec describes it: ids under module_candidates; only `covered_by: none` is a new module. */
function hubReader(text) {
  const entries = [];
  let inBlock = false;
  let cur = null;
  for (const line of text.split('\n')) {
    if (!inBlock) {
      if (line === 'module_candidates:') inBlock = true;
      continue;
    }
    if (line.length && line[0] !== ' ' && line[0] !== '#') break;
    const t = line.trim();
    if (t.startsWith('- id:')) {
      cur = { id: t.slice(5).trim().split(' ')[0] };
      entries.push(cur);
    } else if (cur && t.startsWith('covered_by:')) cur.covered_by = t.slice(11).trim();
  }
  return { ids: entries.map((e) => e.id), covered: entries.map((e) => e.covered_by), newModules: entries.filter((e) => e.covered_by === 'none').map((e) => e.id) };
}
const kinds = (dataDir) => readEvents(dataDir).map((e) => e.kind);
const start = (w, extra = {}) => startFeature({ description: NEED, projectDir: w.projectDir, dataDir: w.dataDir, now: NOW, shelf: SHELF, featureId: 'feat-one', ...extra });

test('the check result comes back before any feature file exists: only the reuse record is written', () => {
  const w = world();
  const r = start(w);
  assert.equal(r.ok, true);
  assert.match(r.text, /NeverTwice check for:/);
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.relative(w.projectDir, path.join(d, e.name))));
  })(w.projectDir);
  assert.deepEqual(files, [path.join('.never-twice', 'decisions', 'feat-one.reuse.yaml')]);
});

test('the record has one module_candidates entry per hit with covered_by equal to the hit id and capabilities; the hub reader counts none as new', () => {
  const w = world();
  const r = start(w);
  const text = fs.readFileSync(r.recordPath, 'utf8');
  const hub = hubReader(text);
  assert.ok(hub.ids.length >= 2);
  assert.deepEqual(hub.covered, hub.ids, 'covered_by is that hit\'s id');
  assert.deepEqual(hub.newModules, []);
  assert.match(text, /- id: retry-kit\n(.*\n)*?\s+capabilities: \[retry-with-backoff\]/);
  // the choice is recorded in the same file, and the reader still returns the same ids
  assert.equal(applyChoice({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, outcome: 'reuse', index: 1, now: NOW }).ok, true);
  const after = fs.readFileSync(r.recordPath, 'utf8');
  assert.deepEqual(hubReader(after).ids, hub.ids);
  assert.match(after, /recommendation: adopt/);
  // an entry with covered_by: none is a new module to the reader
  assert.deepEqual(hubReader(`${after}  - id: brand-new\n    covered_by: none\n`).newModules, ['brand-new']);
});

test('nothing found: the check says "nothing exists that matches" and the saved row has outcome build', () => {
  const w = world();
  const r = startFeature({ description: 'zzqx unrelated frobnicator', projectDir: w.projectDir, dataDir: w.dataDir, now: NOW, shelf: { status: 'ok', ageText: 'x', ageDays: 0, modules: [] }, featureId: 'feat-none' });
  assert.equal(r.nothingFound, true);
  assert.match(r.text, /nothing exists that matches/);
  const text = fs.readFileSync(r.recordPath, 'utf8');
  assert.match(text, /^ {4}outcome: build$/m);
  assert.match(text, /module_candidates: \[\]/);
  assert.equal(kinds(w.dataDir).filter((k) => k === 'reuse_check.completed').length, 1, 'a zero-hit check still writes its event');
  assert.equal(readEvents(w.dataDir)[0].payload.hit_count, 0);
  assert.equal(readEvents(w.dataDir)[0].payload.top_tier, 'none');
});

test('the contract called directly: the hits, exactly one record with no choice, exactly one reuse_check.completed line', () => {
  const w = world();
  const net = stubNetwork();
  let r;
  try {
    r = start(w, { capabilityIds: ['retry-with-backoff'] });
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
  assert.equal(r.hits[0].name, 'retry-kit');
  assert.equal(fs.readdirSync(decisions(w.projectDir)).length, 1);
  assert.match(fs.readFileSync(r.recordPath, 'utf8'), /^ {4}choice: pending$/m);
  const ev = readEvents(w.dataDir);
  assert.deepEqual(ev.map((e) => e.kind), ['reuse_check.completed']);
  assert.deepEqual(Object.keys(ev[0].payload).sort(), ['capability_ids', 'hit_count', 'need_key', 'shelf_age_days', 'top_tier']);
  assert.equal(ev[0].payload.top_tier, 'capability');
  assert.equal(ev[0].payload.shelf_age_days, 2);
  assert.deepEqual(ev[0].payload.capability_ids, ['retry-with-backoff']);
  // the same feature again: still one record and one line
  start(w, { capabilityIds: ['retry-with-backoff'] });
  assert.equal(readEvents(w.dataDir).length, 1);
  assert.equal(fs.readdirSync(decisions(w.projectDir)).length, 1);
  // an id that is not on the list is refused, naming it, and nothing is written
  const bad = start(w, { featureId: 'feat-two', capabilityIds: ['made-up-id'] });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /made-up-id/);
  assert.equal(fs.readdirSync(decisions(w.projectDir)).length, 1);
});

test('the end call: pending refuses with no receipt and no event; after the person\'s choice it updates the same record, labels the receipt, appends one feature_ended, records no publish', () => {
  const w = world();
  start(w);
  const before = readEvents(w.dataDir).length;
  const refused = endFeature({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, now: NOW });
  assert.equal(refused.ok, false);
  assert.equal(refused.receipt, undefined);
  assert.equal(readEvents(w.dataDir).length, before);
  assert.equal(applyChoice({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, outcome: 'reuse', index: 1, now: NOW }).ok, true);
  assert.deepEqual(kinds(w.dataDir), ['reuse_check.completed', 'reuse_check.choice_recorded', 'module.reused']);
  // a different outcome argument is ignored: the outcome is read from the record
  const r = endFeature({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, now: NOW, outcome: 'build' });
  assert.equal(r.ok, true);
  assert.equal(r.outcome, 'reuse');
  assert.match(r.text, /Label: estimate/);
  assert.match(r.text, /package retry-kit, rule reference/);
  assert.match(fs.readFileSync(r.recordPath, 'utf8'), /^ {4}outcome: reuse$/m);
  const ended = readEvents(w.dataDir).filter((e) => e.kind === 'reuse_check.feature_ended');
  assert.equal(ended.length, 1);
  assert.equal(ended[0].payload.receipt_kind, 'estimate');
  assert.ok(!kinds(w.dataDir).includes('module.publish_prepared'), 'no publish action');
  assert.equal(r.publishOffer, null);
  // a second end call writes no second line
  endFeature({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, now: NOW });
  assert.equal(readEvents(w.dataDir).filter((e) => e.kind === 'reuse_check.feature_ended').length, 1);
  // the counters are read from the log
  assert.deepEqual(summarize(loadCounters(w.dataDir)).n2, { reused: 1, finds: 1 });
});

test('end after build writes a feature_ended line with no receipt', () => {
  const w = world();
  start(w);
  assert.equal(applyChoice({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, outcome: 'build', now: NOW }).ok, true);
  const r = endFeature({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, now: NOW });
  assert.equal(r.outcome, 'build');
  const ended = readEvents(w.dataDir).find((e) => e.kind === 'reuse_check.feature_ended');
  assert.deepEqual([ended.payload.outcome, ended.payload.receipt_kind, ended.payload.tokens], ['build', 'not_measured', null]);
  assert.ok(!kinds(w.dataDir).includes('module.reused'));
});

test('setup is not an AI action; with no argument it prints the folder, the counts and the skips and saves the folder; a folder argument saves that one', () => {
  const exposed = listAiExposedActions(path.join(PLUGIN_ROOT, 'adapters', 'claude-code'));
  for (const a of exposed) assert.ok(!/setup|override|choose|prepare|^get$|publish/.test(a.name), `AI action ${a.name}`);
  const md = fs.readFileSync(path.join(ADAPTER, 'commands', 'setup.md'), 'utf8');
  assert.match(md, /^disable-model-invocation: true$/m);
  assert.match(md, /--from-command/);
  const project = tmpDir('nt-project');
  write(project, 'src/a.ts', 'export const a = 1;');
  write(project, 'src/b.ts', 'export const b = 2;');
  write(project, 'notes.md', '# n');
  write(project, '.env', 'SE' + 'CRET=1');
  write(project, 'node_modules/x/index.js', 'x');
  write(project, 'image.png', 'x');
  const outside = tmpDir('nt-outside');
  write(outside, 'private.ts', 'not read');
  fs.symlinkSync(outside, path.join(project, 'linked'));
  const dataDir = tmpDir('nt-data');
  const env = { CLAUDE_PLUGIN_DATA: dataDir };
  assert.equal(setupCommand(['x'], { env, cwd: project }).code, 3, 'without --from-command it refuses');
  assert.equal(loadConfig(dataDir), null);
  const r = setupCommand(['--from-command'], { env, cwd: project });
  assert.equal(r.code, 0);
  assert.ok(r.out.includes(project));
  assert.match(r.out, /\.ts 2/);
  assert.match(r.out, /\.md 1/);
  assert.match(r.out, /secret-like name[^\n]*: 1 here/);
  assert.match(r.out, /node_modules/);
  assert.match(r.out, /symbolic links/);
  assert.ok(!r.out.includes('private.ts') && !/\.ts 3/.test(r.out), 'nothing outside the folder is read');
  assert.deepEqual(loadConfig(dataDir), { folders: [project] });
  const other = tmpDir('nt-other');
  assert.equal(setupCommand(['--from-command', other], { env, cwd: project }).code, 0);
  assert.deepEqual(loadConfig(dataDir), { folders: [other] });
  assert.equal(setupCommand(['--from-command', path.join(other, 'missing')], { env, cwd: project }).code, 1);
  assert.deepEqual(loadConfig(dataDir), { folders: [other] }, 'a bad folder saves nothing');
});

test('with no folders set the check returns the no-folders result naming the current folder, asks nothing, searches nothing; after setup it runs', () => {
  const w = world({ folders: false });
  const env = { CLAUDE_PLUGIN_DATA: w.dataDir };
  const r = startCommand(['retry failed calls'], { env, cwd: w.projectDir, now: NOW });
  assert.equal(r.code, 0);
  assert.ok(r.out.includes(w.projectDir));
  assert.ok(r.out.includes('type /never-twice:setup to choose what is read'));
  assert.ok(!r.out.includes('?'), 'no question');
  const direct = startFeature({ description: 'retry failed calls', projectDir: w.projectDir, dataDir: w.dataDir, now: NOW });
  assert.deepEqual([direct.ok, direct.error], [false, 'not set up']);
  assert.ok(direct.text.includes(w.projectDir) && direct.text.includes('type /never-twice:setup to choose what is read'));
  assert.deepEqual(fs.readdirSync(w.dataDir), [], 'no index, no record, no event: no search happened');
  assert.ok(!fs.existsSync(path.join(w.projectDir, '.willgt')));
  const own = tmpDir('nt-own');
  write(own, 'retry.ts', '// retry failed calls with backoff\nexport function retry() {}\n');
  assert.equal(setupCommand(['--from-command', own], { env, cwd: w.projectDir }).code, 0);
  const again = startCommand(['retry failed calls with backoff'], { env, cwd: w.projectDir, now: NOW });
  assert.match(again.out, /retry\.ts/);
  assert.equal(kinds(w.dataDir).filter((k) => k === 'reuse_check.completed').length, 1);
});

test('a plain Node script outside any AI client calls the start contract with an execution folder and an epic id; exit 0; the hub reader reads the ids', () => {
  const w = world();
  const exec = tmpDir('nt-exec');
  const script = `import { startFeature } from ${JSON.stringify(new URL('../../plugin/lib/contract/index.js', import.meta.url).href)};
const r = startFeature({ description: ${JSON.stringify(NEED)}, projectDir: ${JSON.stringify(exec)}, dataDir: ${JSON.stringify(w.dataDir)}, featureId: 'epic-42' });
process.exit(r.ok ? 0 : 1);`;
  const file = path.join(tmpDir('nt-script'), 'call.mjs');
  fs.writeFileSync(file, script);
  const res = spawnSync(process.execPath, [file], { env: { ...process.env, CLAUDE_PLUGIN_DATA: w.dataDir }, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const rec = path.join(decisions(exec), 'epic-42.reuse.yaml');
  assert.ok(fs.existsSync(rec));
  assert.ok(hubReader(fs.readFileSync(rec, 'utf8')).ids.length >= 1, 'the own-work hit is read by the hub reader');
  // the adapter form the delivery process calls: working folder = project folder
  const cli = spawnSync(process.execPath, [path.join(ADAPTER, 'bin', 'check.js'), NEED, '--feature-id', 'epic-43'], { cwd: exec, env: { ...process.env, CLAUDE_PLUGIN_DATA: w.dataDir }, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(fs.existsSync(path.join(decisions(exec), 'epic-43.reuse.yaml')));
  assert.match(cli.stdout, /Feature id: epic-43/);
});

test('no publish or choose action is exposed to the AI, and its shell path to the person-only commands is refused', () => {
  const exposed = listAiExposedActions(path.join(PLUGIN_ROOT, 'adapters', 'claude-code'));
  assert.deepEqual(exposed.map((a) => a.name).sort(), ['never-twice-check']);
  for (const cmd of ['sh "$P/bin/run" choose reuse 1', 'node bin/choose.js reuse 1', 'node bin/setup.js /x', 'sh bin/run setup /x', 'sh "$P/adapters/claude-code/bin/run" override why', 'node bin/override.js x', 'node bin/prepare.js pkg', 'sh bin/run prepare pkg', 'node bin/get.js id', 'sh bin/run get id', '/never-twice:override because', 'cd bin && sh run get x', 'cd adapters/claude-code/bin && node setup.js .', 'node override.js x', 'node get.js a-b', 'node prepare.js pkg']) {
    assert.equal(checkBashCommand(cmd).deny, true, cmd);
  }
  for (const ok of ['npm run get-data', 'node target.js', 'node widget.js', 'git status', 'sh "$P/adapters/claude-code/bin/run" check "retry"', 'sh "$P/adapters/claude-code/bin/run" end --feature-id a-b', 'cat setup.md']) {
    assert.equal(checkBashCommand(ok).deny, false, ok);
  }
});

test('the whole start, choose, end, setup path makes no network call', () => {
  const w = world();
  const net = stubNetwork();
  try {
    start(w);
    applyChoice({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, outcome: 'adapt', index: 1, why: 'x', now: NOW });
    endFeature({ featureId: 'feat-one', projectDir: w.projectDir, dataDir: w.dataDir, now: NOW });
    setupCommand(['--from-command', w.root], { env: { CLAUDE_PLUGIN_DATA: w.dataDir }, cwd: w.projectDir });
    endCommand(['--feature-id', 'feat-one'], { env: { CLAUDE_PLUGIN_DATA: w.dataDir }, cwd: w.projectDir });
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
});
