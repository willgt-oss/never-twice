import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { session } from '../receipt/env.js';
import { recordRun, recordReuse, recordPublish, loadCounters, summarize, renderCounters } from '../../plugin/lib/counters/counters.js';
import { loadSettings, setOptIn, kindFromWord } from '../../plugin/lib/counters/settings.js';
import { buildPayload, outbox, preview } from '../../plugin/lib/counters/payload.js';
import { main as optin } from '../../plugin/lib/counters/cli.js';
import { checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { ADAPTER } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { typed } from '../nonce.js';

const D = (n) => Date.parse(`2026-11-${String(n).padStart(2, '0')}T12:00:00Z`);

test('N3: returned 1 to 7 days after the first run; same day, day 8 and later do not count', () => {
  const dir = tmpDir('nt-c');
  recordRun({ dataDir: dir, found: true, now: D(1) });
  recordRun({ dataDir: dir, found: true, now: D(1) });
  assert.equal(summarize(loadCounters(dir)).n3.returnedWithinWeek, false);
  recordRun({ dataDir: dir, found: false, now: D(9) }); // 8 days later
  assert.equal(summarize(loadCounters(dir)).n3.returnedWithinWeek, false);
  recordRun({ dataDir: dir, found: false, now: D(8) }); // 7 days later
  const s = summarize(loadCounters(dir));
  assert.equal(s.n3.returnedWithinWeek, true);
  assert.equal(s.n3.firstRunDay, '2026-11-01');
  assert.deepEqual(s.n1, { finds: 2, runs: 4 });
});

test('N2 counts once per need: choosing again for the same need does not count twice', () => {
  const dir = tmpDir('nt-c');
  recordRun({ dataDir: dir, found: true, now: D(1) });
  recordReuse({ dataDir: dir, need: 'a need' });
  recordReuse({ dataDir: dir, need: 'a need' });
  recordReuse({ dataDir: dir, need: 'another' });
  assert.equal(loadCounters(dir).reused, 2);
});

test('counter file: missing, corrupt or wrong-shape starts again at zero and is repaired on the next write; never throws', () => {
  const dir = tmpDir('nt-c');
  assert.deepEqual(summarize(loadCounters(dir)).n1, { finds: 0, runs: 0 });
  for (const bad of ['{nope', '[]', '{"version":1,"runs":-1,"finds":0,"reused":0,"publishes":0,"runDays":[],"reusedKeys":[]}', '{"version":2}']) {
    write(dir, 'counters.json', bad);
    assert.equal(loadCounters(dir).runs, 0);
    assert.equal(recordRun({ dataDir: dir, found: true, now: D(1) }), true);
    assert.equal(loadCounters(dir).runs, 1);
  }
  // an unwritable data folder reports false, does not throw
  const blocker = write(tmpDir('nt-c'), 'file', 'x');
  assert.equal(recordRun({ dataDir: path.join(blocker, 'sub'), found: true }), false);
});

test('counters hold only numbers, a date and hashed keys: no need text, path or name', () => {
  const s = session();
  s.check('retry with exponential backoff');
  s.choose('reuse', '1');
  loadCounters(s.dataDir); // the file is a cache rebuilt from the event log
  const raw = fs.readFileSync(path.join(s.dataDir, 'counters.json'), 'utf8');
  for (const secret of ['retry', 'backoff', s.root, '.ts']) assert.ok(!raw.includes(secret), secret);
});

test('check with an error (empty need) is not counted as a run', () => {
  const s = session();
  s.check('   ');
  assert.equal(fs.existsSync(path.join(s.dataDir, 'counters.json')), false);
});

test('settings: off by default; only a literal true turns a kind on; corrupt means off; kinds are separate', () => {
  const dir = tmpDir('nt-s');
  assert.deepEqual(loadSettings(dir).optIn, { counters: false, reuseReports: false });
  for (const bad of ['{x', '{"version":1,"optIn":{"counters":"yes","reuseReports":1}}', '{"version":9,"optIn":{"counters":true}}', 'null']) {
    write(dir, 'settings.json', bad);
    assert.deepEqual(loadSettings(dir).optIn, { counters: false, reuseReports: false }, bad);
  }
  fs.rmSync(path.join(dir, 'settings.json'));
  setOptIn(dir, 'counters', true);
  assert.deepEqual(loadSettings(dir).optIn, { counters: true, reuseReports: false });
  setOptIn(dir, 'reuseReports', true);
  setOptIn(dir, 'counters', false);
  assert.deepEqual(loadSettings(dir).optIn, { counters: false, reuseReports: true });
  assert.throws(() => setOptIn(dir, 'everything', true), /unknown opt-in kind/);
  assert.equal(kindFromWord('reports'), 'reuseReports');
  assert.equal(kindFromWord('__proto__'), null);
  assert.equal(kindFromWord('toString'), null);
});

test('optin command: refuses without the developer flag, validates words, status shows both kinds and the counters', () => {
  const s = session();
  const run = (...a) => optin(a, { env: s.env });
  assert.equal(run('counters', 'on').code, 3);
  assert.equal(loadSettings(s.dataDir).optIn.counters, false, 'refused call changed nothing');
  for (const args of [[], ['counters'], ['counters', 'maybe'], ['everything', 'on'], ['preview'], ['preview', 'nope'], ['counters', 'on', 'extra'], ['status', 'x']]) {
    assert.equal(run('--from-command', ...args).code, 2, JSON.stringify(args));
  }
  const st = run('--from-command', 'status');
  assert.equal(st.code, 0);
  assert.match(st.out, /Share anonymous counters: off/);
  assert.match(st.out, /Report a reuse to the module page: off/);
  assert.match(st.out, /nothing leaves your machine/);
  assert.match(st.out, /N1 searches that found something: 0 of 0/);
});

test('preview works while a kind is off and says so; own-work reuse has nothing to report', () => {
  const s = session();
  s.check('retry with exponential backoff');
  const own = s.hitNo('own');
  s.choose('reuse', String(own));
  assert.match(preview('counters', { dataDir: s.dataDir }), /opt-in is OFF/);
  assert.equal(buildPayload('reuseReports', { dataDir: s.dataDir }), null);
  assert.match(preview('reuseReports', { dataDir: s.dataDir }), /Nothing to report/);
  setOptIn(s.dataDir, 'reuseReports', true);
  assert.deepEqual(outbox({ dataDir: s.dataDir, event: 'reuse' }), []);
  assert.throws(() => buildPayload('other', { dataDir: s.dataDir }), /unknown payload kind/);
});

test('renderCounters text', () => {
  const t = renderCounters(summarize(loadCounters(tmpDir('nt-c'))));
  assert.match(t, /N3 first run: not yet; came back within 1 to 7 days: no/);
});

test('hook denies the model\'s Bash path to the share and opt-in scripts; ordinary commands on counters and settings files are allowed (changed in T13)', () => {
  for (const c of [
    'node bin/share.js --from-command',
    'node bin/optin.js --from-command counters on',
    'sh -c "node bin/op\'\'tin.js --from-command reports on"',
    '/never-twice:optin counters on',
    'node -e "import(\'./lib/counters/settings.js\').then(m=>m.setOptIn(\'d\',\'counters\',true))"',
  ]) assert.equal(checkBashCommand(c).deny, true, c);
  for (const c of ['node bin/check.js "rate limiter"', 'git diff', 'cat package.json', 'cat .claude/settings.json', 'cat ~/.never-twice/counters.json', 'cat last-receipt.json']) assert.equal(checkBashCommand(c).deny, false, c);
  const r = spawnSync(process.execPath, [path.join(ADAPTER, 'hooks', 'deny-choose.js')], { input: JSON.stringify({ tool_input: { command: 'node bin/optin.js --from-command counters on' } }), encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('the five-minute path with the CLI processes: share and optin commands exit as the slash commands expect', () => {
  const s = session();
  s.check('rate limiter');
  s.chooseAndEnd('reuse', String(s.hitNo('shelf', 'Rate limiter')));
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: s.dataDir };
  typed(s.dataDir, 'share');
  const a = spawnSync(process.execPath, [path.join(ADAPTER, 'bin', 'share.js'), '--from-command'], { env, encoding: 'utf8' });
  assert.equal(a.status, 0);
  assert.match(a.stdout, /I reused rate-limiter/);
  const b = spawnSync(process.execPath, [path.join(ADAPTER, 'bin', 'optin.js'), 'counters', 'on'], { env, encoding: 'utf8' });
  assert.notEqual(b.status, 0, 'without --from-command it is refused');
  assert.equal(loadSettings(s.dataDir).optIn.counters, false);
  typed(s.dataDir, 'optin');
  const c = spawnSync(process.execPath, [path.join(ADAPTER, 'bin', 'optin.js'), '--from-command', 'counters', 'on'], { env, encoding: 'utf8' });
  assert.equal(c.status, 0);
  assert.equal(loadSettings(s.dataDir).optIn.counters, true);
});
