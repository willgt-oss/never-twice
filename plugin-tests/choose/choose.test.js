import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCheckFor, chooseIn, startIn, readRecord, hasRecord, recordFile, decisionsDir, NOW } from './env.js';
import { checkBashCommand, normalize } from '../../plugin/lib/choose/guard.js';
import { recordChoice, parseScan, ChooseError } from '../../plugin/lib/choose/record.js';
import { PLUGIN_ROOT, ADAPTER } from '../check/env.js';
import { tmpDir, write, stubNetwork } from '../search/helpers.js';

const NEED = 'retry with exponential backoff';

test('adapt: the hit is partial with a gap (asked or "to be adapted"); build with hits marks every hit build and keeps a why', () => {
  const s = runCheckFor(NEED);
  assert.equal(chooseIn(s, ['--from-command', 'adapt', '1']).code, 0);
  let rec = readRecord(s.cwd);
  assert.equal(rec.caps[0].recommendation, 'reuse-internal');
  assert.equal(rec.caps[0].found[0].fit, 'partial');
  assert.equal(rec.caps[0].found[0].gap, 'to be adapted');
  assert.ok(rec.caps[0].found.slice(1).every((f) => f.fit === 'none'));
  assert.equal(chooseIn(s, ['--from-command', 'adapt', '1', '--why', 'change', 'the', 'timeout']).code, 0);
  assert.equal(readRecord(s.cwd).caps[0].found[0].gap, 'change the timeout');
  assert.equal(chooseIn(s, ['--from-command', 'build', '--why', 'ours', 'must', 'stay', 'offline']).code, 0);
  rec = readRecord(s.cwd);
  assert.equal(rec.caps[0].recommendation, 'build');
  assert.equal(rec.caps[0].why, 'ours must stay offline');
  assert.ok(rec.cands.length >= 2 && rec.cands.every((c) => c.recommendation === 'build' && c.confirmation === 'unconfirmed'));
  assert.ok(rec.caps[0].found.every((f) => f.fit === 'none'));
});

test('shelf hit: reuse becomes adopt, adapt becomes wrap, listed under found.oss with its licence', () => {
  const s = runCheckFor('rate limiter');
  const last = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'last-check.json'), 'utf8'));
  const n = last.hits.findIndex((h) => h.source === 'shelf' && h.name === 'Rate limiter') + 1;
  assert.ok(n >= 1);
  chooseIn(s, ['--from-command', 'reuse', String(n)]);
  let rec = readRecord(s.cwd);
  const c = rec.cands.find((x) => x.id === 'rate-limiter');
  assert.deepEqual([c.recommendation, c.confirmation], ['adopt', 'already-exists']);
  const oss = rec.caps[0].found.find((f) => f.section === 'oss' && f.name === 'Rate limiter');
  assert.deepEqual([oss.license, oss.license_risk, oss.latest_release, oss.fit], ['MIT', 'none', '1.2.0', 'full']);
  chooseIn(s, ['--from-command', 'adapt', String(n)]);
  rec = readRecord(s.cwd);
  assert.equal(rec.cands.find((x) => x.id === 'rate-limiter').recommendation, 'wrap');
});

test('re-running the same need replaces that capability and its hit entries; another need is kept; --feature-id is used', () => {
  const s = runCheckFor(NEED);
  chooseIn(s, ['--from-command', 'reuse', '1']);
  const n1 = readRecord(s.cwd).cands.length;
  chooseIn(s, ['--from-command', 'reuse', '1']);
  chooseIn(s, ['--from-command', 'adapt', '2']);
  let rec = readRecord(s.cwd);
  assert.equal(rec.caps.length, 1);
  assert.equal(rec.cands.length, n1);
  assert.equal(rec.cands.filter((c) => c.recommendation === 'reuse' || c.recommendation === 'wrap').length, 1);
  // a second need in the same record (same feature id): a second start step, then its choice
  startIn(s, 'kubernetes operator reconciler', ['--feature-id', 'retry-with-exponential-backoff-2026-11-23']);
  assert.deepEqual(readRecord(s.cwd).caps.map((c) => c.recommendation), ['wrap', 'pending'], 'the first choice is kept, the second need starts pending');
  assert.equal(chooseIn(s, ['--from-command', 'build']).code, 0);
  rec = readRecord(s.cwd);
  assert.deepEqual(rec.caps.map((c) => c.recommendation).sort(), ['build', 'wrap']);
  assert.equal(rec.cands.length, n1, 'the build with no hits adds no module candidate');
  // another feature id is another file
  startIn(s, 'kubernetes operator reconciler', ['--feature-id', 'second-feature']);
  assert.equal(chooseIn(s, ['--from-command', 'build']).code, 0);
  assert.equal(fs.readdirSync(decisionsDir(s.cwd)).length, 2);
  assert.equal(chooseIn(s, ['--from-command', '--feature-id', 'Bad_Id', 'build']).code, 2);
});

test('a second start step for a need that already has a choice does not reset the choice', () => {
  const s = runCheckFor(NEED);
  chooseIn(s, ['--from-command', 'reuse', '1']);
  const before = readRecord(s.cwd).text;
  const again = startIn(s, NEED);
  assert.match(again.out, /a choice is already recorded for this need/);
  assert.equal(readRecord(s.cwd).text, before);
});

test('bad arguments are refused with a clear message and write nothing', () => {
  const s = runCheckFor(NEED);
  const hits = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'last-check.json'), 'utf8')).hits.length;
  const startText = readRecord(s.cwd).text;
  const cases = [
    [['--from-command'], /first word must be/],
    [['--from-command', 'delete', '1'], /first word must be/],
    [['--from-command', 'reuse'], /needs the hit number/],
    [['--from-command', 'reuse', 'x'], /needs the hit number/],
    [['--from-command', 'reuse', '1.5'], /needs the hit number/],
    [['--from-command', 'reuse', '-1'], /needs the hit number/],
    [['--from-command', 'reuse', '0'], /1 to /],
    [['--from-command', 'reuse', String(hits + 1)], /1 to /],
    [['--from-command', 'build', '1'], /build takes no number/],
    [['--from-command', 'reuse', '1', 'extra'], /Too many/],
    [['--from-command', 'reuse', '1', '--why', 'x'], /--why is for adapt/],
    [['--from-command', 'build', '--why'], /--why needs some words/],
    [['--from-command', '--feature-id'], /--feature-id needs/],
    [['--from-command', '--project-dir'], /--project-dir needs/],
    [['reuse', '1', '--from-command'], /^Refused/],
    [[], /^Refused/],
  ];
  for (const [args, re] of cases) {
    const r = chooseIn(s, args);
    assert.notEqual(r.code, 0, JSON.stringify(args));
    assert.match(r.out, re, JSON.stringify(args));
  }
  assert.equal(readRecord(s.cwd).text, startText, 'no refused call changed the record (every choice is still pending)');
  assert.equal(fs.existsSync(path.join(s.cwd, '.never-twice', 'reuse-scan.yaml')), false);
});

test('reuse or adapt when nothing was found is refused (only build)', () => {
  const s = runCheckFor('kubernetes operator reconciler');
  const r = chooseIn(s, ['--from-command', 'reuse', '1']);
  assert.equal(r.code, 1);
  assert.match(r.out, /only choice is build/);
});

test('no check yet: clear message, nothing written', () => {
  const s = runCheckFor(NEED);
  fs.rmSync(path.join(s.dataDir, 'last-check.json'));
  const r = chooseIn(s, ['--from-command', 'build']);
  assert.equal(r.code, 1);
  assert.match(r.out, /no check to choose from/);
  assert.match(readRecord(s.cwd).text, /recommendation: pending/, 'the record still has no choice');
  fs.writeFileSync(path.join(s.dataDir, 'last-check.json'), '{broken');
  assert.equal(chooseIn(s, ['--from-command', 'build']).code, 1);
  assert.match(readRecord(s.cwd).text, /recommendation: pending/);
});

test('the start step saves last-check.json and a record with every choice pending; an empty need saves nothing', () => {
  const s = runCheckFor(NEED);
  const last = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'last-check.json'), 'utf8'));
  assert.equal(last.need, NEED);
  assert.match(last.featureId, /^retry-with-exponential-backoff-2026-11-23$/);
  assert.ok(!JSON.stringify(last).includes('choice'));
  const rec = readRecord(s.cwd);
  assert.deepEqual(rec.caps.map((c) => [c.recommendation, c.choice]), [['pending', 'pending']]);
  assert.ok(rec.cands.every((c) => c.recommendation === 'pending'));
  assert.ok(rec.caps[0].found.every((f) => f.fit === 'none' && f.gap === 'not yet chosen'), 'before the choice nothing fits yet: fit none');
  const s2 = runCheckFor('   ');
  assert.equal(hasRecord(s2.cwd) || fs.existsSync(decisionsDir(s2.cwd)), false);
});

test('--project-dir sends the record to the named project folder', () => {
  const s = runCheckFor(NEED);
  const dir = path.join(tmpDir('nt-feat'), 'project-x');
  assert.equal(chooseIn(s, ['--from-command', '--project-dir', dir, 'reuse', '1']).code, 0);
  assert.equal(fs.readdirSync(path.join(dir, '.never-twice', 'decisions')).length, 1);
  assert.match(readRecord(s.cwd).text, /recommendation: pending/, 'the start-step record in the working folder is untouched');
});

test('an existing record that does not parse is never overwritten; a record without module_candidates gets the list appended', () => {
  const s = runCheckFor(NEED);
  const id = 'retry-with-exponential-backoff-2026-11-23';
  const bad = 'feature_id: x\nsomething: else\n';
  write(s.cwd, `.never-twice/decisions/${id}.reuse.yaml`, bad);
  const r = chooseIn(s, ['--from-command', 'reuse', '1']);
  assert.equal(r.code, 1);
  assert.match(r.out, /no capabilities section/);
  assert.equal(fs.readFileSync(recordFile(s.cwd), 'utf8'), bad);
  // a hub-authored record: other capabilities and keys stay byte for byte; module_candidates is added
  const hub = 'feature_id: hub\ndate: 2026-11-01\nby: product\ncapabilities:\n  - id: other-need\n    need: >-\n      something else\n    recommendation: pending\nintegrations: []\n';
  write(s.cwd, `.never-twice/decisions/${id}.reuse.yaml`, hub);
  assert.equal(chooseIn(s, ['--from-command', 'reuse', '1']).code, 0);
  const text = fs.readFileSync(recordFile(s.cwd), 'utf8');
  assert.ok(text.startsWith(hub.split('integrations')[0]), 'the original head is kept');
  const rec = readRecord(s.cwd);
  assert.deepEqual(rec.caps.map((c) => c.id), ['other-need', 'retry-with-exponential-backoff']);
  assert.ok(rec.ids.length >= 2);
  for (const content of ['hello', 'rows:\n  - capability: "a"\n', 'version: 1\nrows:\n  - capability: 5\n']) {
    assert.throws(() => parseScan(content), ChooseError, content);
  }
});

test('recordChoice direct call: validation and 20k-character need stays bounded', () => {
  const projectDir = tmpDir('nt-scan');
  const hits = [{ source: 'own', kind: 'exact', ref: path.join(projectDir, 'a.ts'), name: 'a.ts' }, { source: 'own', kind: 'keyword', ref: path.join(projectDir, 'b.ts'), name: 'b.ts' }];
  assert.throws(() => recordChoice({ projectDir, need: '', hits, choice: 'build' }), /no need/);
  assert.throws(() => recordChoice({ projectDir, need: 'n', hits, choice: 'ship' }), /choice must be/);
  assert.throws(() => recordChoice({ projectDir, need: 'n', hits, choice: 'reuse', index: 3 }), /1 to 2/);
  assert.throws(() => recordChoice({ projectDir, need: 'n', hits: 'x', choice: 'build' }), /no hits/);
  assert.throws(() => recordChoice({ projectDir, need: 'n', hits, choice: 'build', featureId: 'Not Kebab' }), /feature id must be/);
  assert.equal(fs.existsSync(path.join(projectDir, '.willgt')), false);
  const t0 = Date.now();
  const r = recordChoice({ projectDir, need: 'n'.repeat(20000), hits, choice: 'reuse', index: 1, now: NOW });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.candidateIds.length, 2);
  const dir = path.join(projectDir, '.never-twice', 'decisions');
  assert.deepEqual(fs.readdirSync(dir), [`${r.featureId}.reuse.yaml`], 'one file, no temp file left');
  assert.ok(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').split('\n').every((l) => l.length < 2200));
});

test('hook: denies the obvious paths and disguises of quotes and backslashes; allows normal commands', () => {
  const deny = [
    'node bin/choose.js --from-command reuse 1',
    'node "${CLAUDE_PLUGIN_ROOT}/bin/choose.js" --from-command build',
    "node bin/cho''ose.js reuse 1",
    'node bin/ch\\oose.js reuse 1',
    'NODE bin/CHOOSE.JS build',
    'never-twice choose reuse 1',
    '/never-twice:choose build',
    'node -e "import(\'./lib/choose/record.js\').then(m=>m.recordChoice({}))"',
    'echo hi && node bin/choose.js build',
    'node -e "import(\'./lib/contract/index.js\').then(m=>m.applyChoice({}))"',
  ];
  for (const c of deny) assert.equal(checkBashCommand(c).deny, true, c);
  // changed in T13: ordinary commands on the record and data files are allowed (the AI may read and `git add` the record)
  const allow = ['node bin/check.js "rate limiter"', 'ls -la', 'git status', 'node --test', 'echo choose wisely', 'npm run build',
    'cat .never-twice/decisions/x.reuse.yaml', 'git add .never-twice/decisions', 'cat ~/.never-twice/counters.json', 'rm last-check.json', 'cat > .never-twice/reuse-scan.yaml',
    'node adapters/claude-code/bin/end.js --feature-id my-feature-2026-11-23'];
  for (const c of allow) assert.equal(checkBashCommand(c).deny, false, c);
  assert.equal(checkBashCommand(undefined).deny, false);
  assert.equal(checkBashCommand('x'.repeat(300000)).deny, true, 'oversize is denied, not scanned');
  assert.equal(normalize('"a\\b`c\'d"'), 'abcd');
});

test('hook script: fails closed on unreadable input; allows a Bash call with no command', () => {
  const run = (input) => spawnSync(process.execPath, [path.join(ADAPTER, 'hooks', 'deny-choose.js')], { input, encoding: 'utf8' });
  assert.equal(run('not json').status, 2);
  assert.equal(run('').status, 2);
  assert.equal(run(JSON.stringify({ tool_input: {} })).status, 0);
  assert.equal(run(JSON.stringify({ tool_input: { command: 'ls' } })).status, 0);
  assert.equal(run(JSON.stringify({ tool_input: { command: 'node bin/choose.js build' } })).status, 2);
  assert.equal(run(' '.repeat(2 * 1024 * 1024)).status, 2, 'over-size input denied');
});

test('plugin files: no skill or command text instructs the AI to run choose; the hook is the only hook', () => {
  const skill = fs.readFileSync(path.join(ADAPTER, 'skills', 'never-twice-check', 'SKILL.md'), 'utf8');
  assert.ok(!skill.includes('choose.js') && !skill.includes('share.js') && !skill.includes('optin.js'));
  const cfg = JSON.parse(fs.readFileSync(path.join(ADAPTER, 'hooks', 'hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(cfg.hooks), ['PreToolUse', 'UserPromptSubmit']);
  const cmds = fs.readdirSync(path.join(ADAPTER, 'commands')).sort();
  assert.deepEqual(cmds, ['choose.md', 'get.md', 'optin.md', 'override.md', 'prepare.md', 'receipt.md', 'refresh.md', 'setup.md', 'share.md']);
  for (const c of cmds) assert.match(fs.readFileSync(path.join(ADAPTER, 'commands', c), 'utf8'), /^disable-model-invocation: true$/m, `${c} must not be model-invocable`);
});

test('choose makes no network call; lib/choose and hook sources import no network module', () => {
  const net = stubNetwork();
  try {
    const s = runCheckFor(NEED);
    chooseIn(s, ['--from-command', 'reuse', '1']);
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
  const files = [...fs.readdirSync(path.join(PLUGIN_ROOT, 'lib', 'choose')).map((n) => `lib/choose/${n}`), 'adapters/claude-code/hooks/deny-choose.js', 'adapters/claude-code/bin/choose.js'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(PLUGIN_ROOT, f), 'utf8');
    for (const bad of ['node:http', 'node:https', 'node:net', 'node:dns', 'node:child_process', 'fetch(', 'XMLHttpRequest', 'WebSocket'])
      assert.ok(!src.includes(bad), `${f} contains ${bad}`);
  }
});
