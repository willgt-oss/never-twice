// Review fixes: no quadratic scan anywhere in the redactor, the guard and the readers; more shell write forms and more ways to
// reach the user-only scripts are refused; the shelf refresh is a user-only command; own-work paths are shown relative.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { redact } from '../../lib/search/redact.js';
import { typed } from '../nonce.js';
import { buildIndex } from '../../lib/search/indexer.js';
import { checkBashCommand } from '../../lib/choose/guard.js';
import { bashWritesProtected } from '../../lib/choose/pathguard.js';
import { locateCapabilities, moduleCandidateIds, parseEntries } from '../../lib/reuserecord/index.js';
import { parseReuseRecord } from '../../lib/search/features.js';
import { refreshCommand, startFeature } from '../../lib/contract/index.js';
import { DEFAULT_SHELF_ADDRESS } from '../../lib/shelf/index.js';
import { ADAPTER } from '../check/env.js';
import { makeEnv, NOW } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';

const MB = 1024 * 1024;
// The limits are absolute times on a normal machine. A quadratic loop would take minutes on 8 MB, so a multiplier keeps the
// proof meaningful on a slow or loaded machine (a CI runner, a container): NT_TIME_SCALE (default 1) multiplies every limit.
const TIME_SCALE = Number(process.env.NT_TIME_SCALE) > 0 ? Number(process.env.NT_TIME_SCALE) : 1;
const timed = (label, fn, baseLimitMs) => {
  const limitMs = baseLimitMs * TIME_SCALE;
  const t0 = Date.now();
  const out = fn();
  const ms = Date.now() - t0;
  assert.ok(ms < limitMs, `${label} took ${ms} ms (limit ${limitMs} ms)`);
  return out;
};
const repeat = (s, bytes) => s.repeat(Math.ceil(bytes / s.length));

test('redact: every scan loop is linear (a stress input per loop, sizes up to 8 MB)', () => {
  const BEGIN = '-----BEGIN ' + 'PRIVATE KEY ';
  timed('BEGIN markers, no END, 1 MB', () => redact(repeat(BEGIN, MB)), 500);
  timed('BEGIN markers, no END, 8 MB', () => redact(repeat(BEGIN, 8 * MB)), 2000);
  timed('BEGIN markers on separate lines, 8 MB', () => redact(repeat(`${BEGIN}\n`, 8 * MB)), 2000);
  timed('BEGIN markers before one far END, 4 MB', () => redact(`${repeat(BEGIN, 4 * MB)}-----END PRIVATE KEY-----`), 2000);
  timed('BEGIN with END every time, 4 MB', () => redact(repeat('-----BEGIN ' + 'PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n', 4 * MB)), 2000);
  timed('BEGIN markers that are not private keys, 8 MB', () => redact(repeat('-----BEGIN CERTIFICATE ', 8 * MB)), 2000);
  timed('pwd: repeated, 8 MB', () => redact(repeat('pwd:', 8 * MB)), 1000);
  timed('key=@ repeated (a short key word with a value that does not look like a key), 8 MB', () => redact(repeat('key=@', 8 * MB)), 1500);
  timed('pass: repeated, 8 MB', () => redact(repeat('pass: ', 8 * MB)), 1500);
  timed('passphrase: repeated (rest-of-line values), 8 MB', () => redact(repeat('passphrase: a b c\n', 8 * MB)), 1500);
  timed('URL separators, 8 MB', () => redact(repeat('://', 8 * MB)), 1500);
  timed('URL users without a password, 8 MB', () => redact(repeat('x://u:', 8 * MB)), 1500);
  timed('one key word followed by 8 MB of spaces', () => redact(`password${' '.repeat(8 * MB)}=x`), 1500);
  timed('token-shaped runs, 8 MB', () => redact(repeat('AKIA', 8 * MB)), 1500);
  timed('a single 8 MB word', () => redact('a'.repeat(8 * MB)), 1500);
  timed('ordinary text, 8 MB', () => redact(repeat('ordinary words about a retry helper and a bucket. ', 8 * MB)), 1500);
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
  timed('one 8 MB token', () => bashWritesProtected(`echo ${'a'.repeat(8 * MB)}`), 1500);
  timed('8 MB of chained commands', () => bashWritesProtected(repeat('echo a; ', 8 * MB)), 3000);
  timed('8 MB of redirects', () => bashWritesProtected(repeat('> x ', 8 * MB)), 3000);
  timed('8 MB of command substitutions', () => bashWritesProtected(`${repeat('echo $(a) ', 8 * MB)}> .willgt/decisions/x.reuse.yaml`), 3000);
  timed('the text guard on 8 MB', () => checkBashCommand(repeat('ls -la; ', 8 * MB)), 1500);
  for (const [name, fn] of [['locateCapabilities', locateCapabilities], ['moduleCandidateIds', moduleCandidateIds], ['parseEntries', parseEntries], ['parseReuseRecord', parseReuseRecord]]) {
    const big = repeat('# padding line for the size test\n', 8 * MB);
    const t0 = Date.now();
    assert.throws(() => fn(`feature_id: x\ncapabilities:\n${big}`));
    assert.ok(Date.now() - t0 < 1500 * TIME_SCALE, `${name} took ${Date.now() - t0} ms`);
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

test('more shell write forms on the record, the data folder and the .willgt folder are refused; reading and git add stay allowed', () => {
  const rec = '.willgt/decisions/f.reuse.yaml';
  const denied = [
    `find .willgt -name '*.reuse.yaml' -exec sh -c 'echo > {}' \\;`, 'find .willgt -delete', `find . -name "*.reuse.yaml" -exec rm {} +`,
    'tar -xf a.tar -C .willgt/decisions', 'tar xf a.tar --directory=.willgt/decisions', 'unzip -d .willgt/decisions a.zip', 'unzip a.zip -d .willgt',
    'mv .willgt .wg', 'mv .willgt/ .wg', 'rm -rf .willgt', 'rm -r .willgt/', `chmod 000 ${rec}`, 'chmod -R 777 .willgt', 'chown root .willgt', 'rmdir .willgt/decisions',
    `vim ${rec}`, `vi ${rec}`, `ed ${rec}`, `ex ${rec}`, `nano ${rec}`, `emacs ${rec}`, `code ${rec}`, `open ${rec}`,
    `ls .willgt/decisions | xargs -I{} cp x {}`, `echo ${rec} | xargs tee`, `find .willgt -type f | xargs sed -i s/a/b/`,
    `/usr/bin/env python3 x.py ${rec}`, `env -i python3 x.py ${rec}`, `env FOO=1 node -e "x('${rec}')"`, `nohup tee ${rec}`, `command tee ${rec}`,
    `echo x > "$(echo ${rec})"`, `echo x > \`echo ${rec}\``, `F=${rec}; echo x > $F`, `echo x > $TARGET; TARGET=${rec}`,
    `git apply patch.diff ${rec}`, `git stash -- .willgt`, `git checkout -- .willgt`, `git restore .willgt/decisions`, `git am ${rec}`,
    `cp ${rec} /tmp/copy`, // any program outside the read-only list is refused when a protected name is on the line
    'rm -rf ~/.never-twice', 'mv ~/.never-twice /tmp/x', 'chmod 000 ~/.never-twice',
  ];
  for (const c of denied) assert.equal(bashWritesProtected(c), true, c);
  const ok = [
    `cat ${rec}`, `grep recommendation ${rec}`, 'git add .willgt', 'git add .willgt/decisions', `git diff -- ${rec}`, 'git diff -- .willgt', 'git commit -m "x"', 'git status', 'git log -- .willgt',
    'ls .willgt', 'ls -la .willgt/decisions', `wc -l ${rec}`, `head ${rec}`, 'find . -name "*.ts" -exec grep x {} \\;', 'tar -czf x.tgz src', 'unzip a.zip -d out',
    'ls | xargs echo', 'echo hi > out.txt', 'chmod +x script.sh', 'open https://example.com', 'vim notes.md', 'mv a b', 'rm -rf node_modules', 'echo $(date) > stamp.txt',
  ];
  for (const c of ok) assert.equal(bashWritesProtected(c), false, c);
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
  assert.ok(cmd.includes('!`sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run" refresh --from-command $ARGUMENTS`'));
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: tmpDir('nt-data') };
  const run = (...a) => spawnSync('/bin/sh', [path.join(ADAPTER, 'bin', 'run'), 'refresh', ...a], { env, encoding: 'utf8', timeout: 20000 });
  const refused = run('http://127.0.0.1:1/shelf.json');
  assert.equal(refused.status, 3);
  assert.match(refused.stdout, /^Refused/);
  typed(env.CLAUDE_PLUGIN_DATA, 'refresh');
  const off = run('--from-command', 'http://127.0.0.1:1/shelf.json');
  assert.equal(off.status, 1);
  assert.match(off.stdout, /offline/);
  assert.match(off.stdout, /no shelf copy on this machine yet/);
  // the hook refuses the model's Bash path to it
  const hook = spawnSync('/bin/sh', [path.join(ADAPTER, 'bin', 'run'), 'deny-choose'], { env, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'sh bin/run refresh --from-command https://x.example/s.json' } }), encoding: 'utf8' });
  assert.equal(hook.status, 2);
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
