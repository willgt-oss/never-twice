// Review fixes: no quadratic scan anywhere in the redactor, the guard and the readers; more shell write forms and more ways to
// reach the user-only scripts are refused; the shelf refresh is a user-only command; own-work paths are shown relative.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { redact } from '../../plugin/lib/search/redact.js';
import { typed } from '../nonce.js';
import { buildIndex } from '../../plugin/lib/search/indexer.js';
import { checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { bashWritesProtected } from '../../plugin/lib/choose/pathguard.js';
import { locateCapabilities, moduleCandidateIds, parseEntries } from '../../plugin/lib/reuserecord/index.js';
import { parseReuseRecord } from '../../plugin/lib/search/features.js';
import { refreshCommand, startFeature } from '../../plugin/lib/contract/index.js';
import { DEFAULT_SHELF_ADDRESS } from '../../plugin/lib/shelf/index.js';
import { ADAPTER } from '../check/env.js';
import { makeEnv, NOW } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';

const MB = 1024 * 1024;
// The limits are absolute times on a normal machine. A quadratic loop would take minutes on 8 MB, so a multiplier keeps the
// proof meaningful on a slow or loaded machine (a CI runner, a container): NT_TIME_SCALE (default 1) multiplies every limit.
const TIME_SCALE = Number(process.env.NT_TIME_SCALE) > 0 ? Number(process.env.NT_TIME_SCALE) : 1;
// A linear loop that meets one slow moment (another process, a paused laptop) is run again, up to three times, and passes when ONE run is within the limit;
// a quadratic loop is far over the limit in every run (minutes on 8 MB), so the proof keeps its meaning. All the runs are in the failure message.
// When every run is over the absolute limit (a machine loaded by another build) the test falls back to a RELATIVE budget measured in the same process: the same input
// one eighth as big (small) is timed best of three, and the big run passes when it took at most 3 x 8 x that time (plus a small floor and 100 ms): a linear loop keeps that
// ratio on a loaded machine, a quadratic one needs 64 x. The proof keeps its meaning and no longer depends on how fast the machine is.
const RATIO = 8; const SLACK = 3;
const timed = (label, fn, baseLimitMs, small) => {
  const limitMs = baseLimitMs * TIME_SCALE;
  const runs = [];
  let out;
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    out = fn();
    runs.push(Date.now() - t0);
    if (runs[i] < limitMs) return out;
  }
  if (small) {
    const smalls = [];
    for (let i = 0; i < 3; i++) { const t0 = Date.now(); small(); smalls.push(Date.now() - t0); }
    const budget = SLACK * RATIO * Math.max(Math.min(...smalls), 5) + 100;
    if (Math.min(...runs) <= budget) return out;
    assert.fail(`${label} took ${runs.join(' ms, ')} ms (limit ${limitMs} ms) and the one-eighth input ${smalls.join(' ms, ')} ms: more than ${SLACK} x ${RATIO} x as long (budget ${budget} ms): not linear`);
  }
  assert.fail(`${label} took ${runs.join(' ms, ')} ms in three runs (limit ${limitMs} ms)`);
};
const repeat = (s, bytes) => s.repeat(Math.ceil(bytes / s.length));

test('redact: every scan loop is linear (a stress input per loop, sizes up to 8 MB)', () => {
  const BEGIN = '-----BEGIN ' + 'PRIVATE KEY ';
  timed('BEGIN markers, no END, 1 MB', () => redact(repeat(BEGIN, MB)), 500, () => redact(repeat(BEGIN, (MB / 8))));
  timed('BEGIN markers, no END, 8 MB', () => redact(repeat(BEGIN, 8 * MB)), 2000, () => redact(repeat(BEGIN, (8 / 8 * MB))));
  timed('BEGIN markers on separate lines, 8 MB', () => redact(repeat(`${BEGIN}\n`, 8 * MB)), 2000, () => redact(repeat(`${BEGIN}\n`, (8 / 8 * MB))));
  timed('BEGIN markers before one far END, 4 MB', () => redact(`${repeat(BEGIN, 4 * MB)}-----END PRIVATE KEY-----`), 2000, () => redact(`${repeat(BEGIN, (4 / 8 * MB))}-----END PRIVATE KEY-----`));
  timed('BEGIN with END every time, 4 MB', () => redact(repeat('-----BEGIN ' + 'PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n', 4 * MB)), 2000, () => redact(repeat('-----BEGIN ' + 'PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n', (4 / 8 * MB))));
  timed('BEGIN markers that are not private keys, 8 MB', () => redact(repeat('-----BEGIN CERTIFICATE ', 8 * MB)), 2000, () => redact(repeat('-----BEGIN CERTIFICATE ', (8 / 8 * MB))));
  timed('pwd: repeated, 8 MB', () => redact(repeat('pwd:', 8 * MB)), 1000, () => redact(repeat('pwd:', (8 / 8 * MB))));
  timed('key=@ repeated (a short key word with a value that does not look like a key), 8 MB', () => redact(repeat('key=@', 8 * MB)), 1500, () => redact(repeat('key=@', (8 / 8 * MB))));
  timed('pass: repeated, 8 MB', () => redact(repeat('pass: ', 8 * MB)), 1500, () => redact(repeat('pass: ', (8 / 8 * MB))));
  timed('passphrase: repeated (rest-of-line values), 8 MB', () => redact(repeat('passphrase: a b c\n', 8 * MB)), 1500, () => redact(repeat('passphrase: a b c\n', (8 / 8 * MB))));
  timed('URL separators, 8 MB', () => redact(repeat('://', 8 * MB)), 1500, () => redact(repeat('://', (8 / 8 * MB))));
  timed('URL users without a password, 8 MB', () => redact(repeat('x://u:', 8 * MB)), 1500, () => redact(repeat('x://u:', (8 / 8 * MB))));
  timed('one key word followed by 8 MB of spaces', () => redact(`password${' '.repeat(8 * MB)}=x`), 1500, () => redact(`password${' '.repeat((8 / 8 * MB))}=x`));
  timed('token-shaped runs, 8 MB', () => redact(repeat('AKIA', 8 * MB)), 1500, () => redact(repeat('AKIA', (8 / 8 * MB))));
  timed('a single 8 MB word', () => redact('a'.repeat(8 * MB)), 1500, () => redact('a'.repeat((8 / 8 * MB))));
  timed('ordinary text, 8 MB', () => redact(repeat('ordinary words about a retry helper and a bucket. ', 8 * MB)), 1500, () => redact(repeat('ordinary words about a retry helper and a bucket. ', (8 / 8 * MB))));
});

test('buildIndex: one 0.9 MB file of repeated BEGIN markers, one of repeated pwd:, one with no line breaks, indexed in a few seconds', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'notes.md', repeat('-----BEGIN ' + 'PRIVATE KEY ', 900 * 1024));
  write(root, 'pwd.md', repeat('pwd:', 900 * 1024));
  write(root, 'urls.md', repeat('x://u:', 900 * 1024));
  const r = timed('buildIndex', () => buildIndex({ folders: [root], dataDir: data }), 3000);
  assert.equal(r.stats.added, 3);
});

test('the guard tokeniser and the record readers stay linear on 8 MB inputs', () => {
  timed('one 8 MB token', () => bashWritesProtected(`echo ${'a'.repeat(8 * MB)}`), 1500, () => bashWritesProtected(`echo ${'a'.repeat(MB)}`));
  timed('8 MB of chained commands', () => bashWritesProtected(repeat('echo a; ', 8 * MB)), 3000, () => bashWritesProtected(repeat('echo a; ', MB)));
  timed('8 MB of redirects', () => bashWritesProtected(repeat('> x ', 8 * MB)), 3000, () => bashWritesProtected(repeat('> x ', MB)));
  timed('8 MB of command substitutions', () => bashWritesProtected(`${repeat('echo $(a) ', 8 * MB)}> .never-twice/decisions/x.reuse.yaml`), 3000, () => bashWritesProtected(`${repeat('echo $(a) ', MB)}> .never-twice/decisions/x.reuse.yaml`));
  timed('the text guard on 8 MB', () => checkBashCommand(repeat('ls -la; ', 8 * MB)), 1500, () => checkBashCommand(repeat('ls -la; ', MB)));
  for (const [name, fn] of [['locateCapabilities', locateCapabilities], ['moduleCandidateIds', moduleCandidateIds], ['parseEntries', parseEntries], ['parseReuseRecord', parseReuseRecord]]) {
    const big = repeat('# padding line for the size test\n', 8 * MB);
    timed(name, () => assert.throws(() => fn(`feature_id: x\ncapabilities:\n${big}`)), 1500);
  }
  const many = `feature_id: x\ncapabilities:\n${repeat('  - id: c\n    need: n\n', 500000)}`;
  timed('5,000 capabilities', () => locateCapabilities(many.slice(0, 200000)), 1000);
});

test('the user-only scripts cannot be reached by cd and a relative path, sh ./run, the flag, or an import', () => {
  const denied = [
    'cd adapters/claude-code/bin && sh run choose --from-command build',
    'cd bin; ./run choose --from-command reuse 1',
    'sh ./run choose --from-command build',
    'cd lib && cd choose && node cli.js --from-command build',
    'node cli.js --from-command build',
    `node -e "import('/x/plugin/lib/contract/index.js').then(m=>m.chooseCommand(['--from-command','build']))"`,
    `node -e "import('/x/plugin/lib/choose/cli.js')"`,
    'sh run share --from-command', 'sh run optin counters on', 'sh run refresh --from-command', 'sh "$P/adapters/claude-code/bin/run" refresh --from-command https://x.example/shelf.json',
    'node refresh.js --from-command', `node -e "import('./lib/shelf/refresh.js').then(m=>m.refreshShelf({}))"`,
    'sh -c "sh run  choose build"', 'sh\trun\tchoose',
    // one needle each, so removing any single one is seen
    'node ./lib/contract/index.js', 'node ./refresh.js', 'node -e "m.refreshShelf(1)"', 'node -e "m.chooseCommand(1)"', 'node -e "m.shareCommand(1)"', 'node -e "m.optinCommand(1)"', 'node -e "m.refreshCommand(1)"',
  ];
  for (const c of denied) assert.equal(checkBashCommand(c).deny, true, c);
  for (const c of ['sh "$P/adapters/claude-code/bin/run" check "retry with exponential backoff"', 'sh "$P/adapters/claude-code/bin/run" end --feature-id a-b', 'ls lib', 'cd lib && ls', 'node --test'])
    assert.equal(checkBashCommand(c).deny, false, c);
});

test('more shell write forms on the record, the data folder and the .willgt folder (while an older record waits to be moved) are refused; reading and git add stay allowed', () => {
  const rec = '.never-twice/decisions/f.reuse.yaml';
  const pending = fs.realpathSync(tmpDir('nt-rev-pending')); fs.mkdirSync(path.join(pending, '.willgt', 'decisions'), { recursive: true }); fs.writeFileSync(path.join(pending, '.willgt', 'decisions', 'old.reuse.yaml'), 'feature_id: old\n');
  const denied = [
    `find .willgt -name '*.reuse.yaml' -exec sh -c 'echo > {}' \\;`, 'find .willgt -delete', `find . -name "*.reuse.yaml" -exec rm {} +`,
    'tar -xf a.tar -C .never-twice/decisions', 'tar xf a.tar --directory=.never-twice/decisions', 'unzip -d .never-twice/decisions a.zip', 'unzip a.zip -d .willgt',
    'mv .willgt .wg', 'mv .willgt/ .wg', 'rm -rf .willgt', 'rm -r .willgt/', `chmod 000 ${rec}`, 'chmod -R 777 .willgt', 'chown root .willgt', 'rmdir .never-twice/decisions',
    `vim ${rec}`, `vi ${rec}`, `ed ${rec}`, `ex ${rec}`, `nano ${rec}`, `emacs ${rec}`, `code ${rec}`, `open ${rec}`,
    `ls .never-twice/decisions | xargs -I{} cp x {}`, `echo ${rec} | xargs tee`, `find .willgt -type f | xargs sed -i s/a/b/`,
    `/usr/bin/env python3 x.py ${rec}`, `env -i python3 x.py ${rec}`, `env FOO=1 node -e "x('${rec}')"`, `nohup tee ${rec}`, `command tee ${rec}`,
    `echo x > "$(echo ${rec})"`, `echo x > \`echo ${rec}\``, `F=${rec}; echo x > $F`, `echo x > $TARGET; TARGET=${rec}`,
    `git apply patch.diff ${rec}`, `git stash -- .willgt`, `git checkout -- .willgt`, `git restore .never-twice/decisions`, `git am ${rec}`,
    `cp /tmp/x ${rec}`, // any program outside the read-only list is refused when a protected name is on the line; a cp is read-only only FROM a record to an unprotected place
    'rm -rf ~/.never-twice', 'mv ~/.never-twice /tmp/x', 'chmod 000 ~/.never-twice',
  ];
  for (const c of denied) assert.equal(bashWritesProtected(c, { cwd: pending }), true, c);
  const ok = [
    `cat ${rec}`, `grep recommendation ${rec}`, 'git add .willgt', 'git add .never-twice/decisions', `git diff -- ${rec}`, 'git diff -- .willgt', 'git commit -m "x"', 'git status', 'git log -- .willgt',
    'ls .willgt', 'ls -la .never-twice/decisions', `wc -l ${rec}`, `head ${rec}`, `cp ${rec} /tmp/copy`, 'find . -name "*.ts" -exec grep x {} \\;', 'tar -czf x.tgz src', 'unzip a.zip -d out',
    'ls | xargs echo', 'echo hi > out.txt', 'chmod +x script.sh', 'open https://example.com', 'vim notes.md', 'mv a b', 'rm -rf node_modules', 'echo $(date) > stamp.txt',
  ];
  for (const c of ok) assert.equal(bashWritesProtected(c, { cwd: pending }), false, c);
});

function shelfFile(dir, names) {
  return write(dir, 'src-shelf.json', JSON.stringify({ version: 1, modules: names.map((n) => ({ name: n, what: `the ${n} module`, tested: 'tested', licence: 'MIT', author: 'a', maintainer: 'm', sizeBytes: 400, version: '1.0.0' })) }));
}

test('/never-twice:refresh: user-only, offline reports the age and keeps the copy, a local source works and is remembered', async () => {
  const dataDir = tmpDir('nt-data');
  const env = { CLAUDE_PLUGIN_DATA: dataDir };
  const calls = [];
  const fetchStub = async (url) => {
    calls.push(url);
    throw new TypeError('fetch failed');
  };
  // refused without the developer's flag, and nothing is fetched
  const bare = await refreshCommand(['https://shelf.example/s.json'], { env, now: NOW, fetch: fetchStub });
  assert.equal(bare.code, 3);
  assert.match(bare.out, /^Refused/);
  assert.deepEqual(calls, []);
  // no source known yet: the default shelf address is asked (here the stub fails), and it is not remembered
  const none = await refreshCommand(['--from-command'], { env, now: NOW, fetch: fetchStub });
  assert.equal(none.code, 1);
  assert.match(none.out, /offline/);
  assert.deepEqual(calls.splice(0), [DEFAULT_SHELF_ADDRESS]);
  assert.ok(!fs.existsSync(path.join(dataDir, 'shelf-source.json')));
  assert.equal((await refreshCommand(['--from-command', 'a', 'b'], { env, now: NOW, fetch: fetchStub })).code, 2);
  // a local source (a folder path or file) refreshes with no network
  const src = shelfFile(tmpDir('nt-src'), ['Alpha', 'Beta']);
  const ok = await refreshCommand(['--from-command', src], { env, now: NOW, fetch: fetchStub });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /shelf refreshed: 2 modules/);
  assert.match(ok.out, /last copied today/);
  assert.deepEqual(calls, []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'shelf-source.json'), 'utf8')).source, src);
  // later, with no argument, the remembered source is used
  shelfFile(path.dirname(src), ['Alpha', 'Beta', 'Gamma']);
  assert.match((await refreshCommand(['--from-command'], { env, now: NOW + 3 * 24 * 60 * 60 * 1000 })).out, /3 modules/);
  // offline: a URL whose fetch fails reports offline, shows the age of the copy, leaves it unchanged
  const before = fs.readFileSync(path.join(dataDir, 'shelf.json'));
  const off = await refreshCommand(['--from-command', 'https://shelf.example/s.json'], { env, now: NOW + 5 * 24 * 60 * 60 * 1000, fetch: fetchStub });
  assert.equal(off.code, 1);
  assert.match(off.out, /offline/);
  assert.match(off.out, /last copied 2 days ago/);
  assert.deepEqual(calls, ['https://shelf.example/s.json']);
  assert.ok(before.equals(fs.readFileSync(path.join(dataDir, 'shelf.json'))));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'shelf-source.json'), 'utf8')).source, src, 'a failed refresh keeps the remembered source');
});

test('the refresh command file and script: user-only, through the launcher, fetch only in refresh.js, offline from the real script', () => {
  const cmd = fs.readFileSync(path.join(ADAPTER, 'commands', 'refresh.md'), 'utf8');
  assert.match(cmd, /^disable-model-invocation: true$/m);
  assert.ok(cmd.includes('!`sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" refresh --from-command $ARGUMENTS`'));
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: tmpDir('nt-data') };
  const run = (...a) => spawnSync('/bin/sh', [path.join(ADAPTER, 'bin', 'run.sh'), 'refresh', ...a], { env, encoding: 'utf8', timeout: 20000 });
  const refused = run('http://127.0.0.1:1/shelf.json');
  assert.equal(refused.status, 3);
  assert.match(refused.stdout, /^Refused/);
  typed(env.CLAUDE_PLUGIN_DATA, 'refresh');
  const off = run('--from-command', 'http://127.0.0.1:1/shelf.json');
  assert.equal(off.status, 1);
  assert.match(off.stdout, /offline/);
  assert.match(off.stdout, /no shelf copy on this machine yet/);
  // the hook refuses the model's Bash path to it
  const hook = spawnSync('/bin/sh', [path.join(ADAPTER, 'bin', 'run.sh'), 'deny-choose'], { env, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'sh bin/run refresh --from-command https://x.example/s.json' } }), encoding: 'utf8' });
  assert.equal(hook.status, 2);
  // both launcher names are refused: run.sh now, run before
  const hook2 = spawnSync('/bin/sh', [path.join(ADAPTER, 'bin', 'run.sh'), 'deny-choose'], { env, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'sh bin/run.sh refresh --from-command https://x.example/s.json' } }), encoding: 'utf8' });
  assert.equal(hook2.status, 2);
});

test('own-work paths are shown relative: to the project folder, or the listed folder plus the path below it', () => {
  const e = makeEnv();
  const insideRoot = path.join(e.root, 'inside-project');
  fs.mkdirSync(insideRoot);
  const outside = startFeature({ description: 'retry with exponential backoff', projectDir: tmpDir('nt-project'), dataDir: e.dataDir, now: NOW });
  const whereLines = outside.text.split('\n').filter((l) => l.startsWith('   Where: '));
  assert.ok(whereLines.length >= 2);
  assert.ok(whereLines.some((l) => l.endsWith(`${path.basename(e.root)}/retry/backoff.ts`)), whereLines.join('\n'));
  for (const l of whereLines) assert.ok(!l.startsWith('   Where: /'), `a full path is shown: ${l}`);
  const inside = startFeature({ description: 'retry with exponential backoff', projectDir: e.root, dataDir: e.dataDir, now: NOW });
  assert.ok(inside.text.split('\n').some((l) => l === '   Where: retry/backoff.ts'), 'relative to the project folder');
});
