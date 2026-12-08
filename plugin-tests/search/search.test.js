import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildIndex, loadIndex, search, tokenize, isSecretName } from '../../plugin/lib/search/index.js';
import { MAX_FILE_BYTES } from '../../plugin/lib/search/indexer.js';
import { tmpDir, write, stubNetwork, here } from './helpers.js';
import { readShard } from '../../plugin/lib/search/store.js';

const names = (res) => res.map((r) => path.basename(r.path));

test('exact phrase beats a file with more keyword hits', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'a.md', 'the quick brown fox jumps');
  write(root, 'b.md', 'quick quick quick brown brown brown fox fox fox fox');
  buildIndex({ folders: [root], dataDir: data });
  const res = search('quick brown fox', { dataDir: data });
  assert.deepEqual(names(res), ['a.md', 'b.md']);
  assert.deepEqual(res.map((r) => r.kind), ['exact', 'keyword']);
  assert.ok(res[0].score > res[1].score);
});

test('exact match is case-insensitive and also matches the file name', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'Rate-Limiter.ts', 'export const x = 1;');
  write(root, 'other.md', 'The RATE limiter lives elsewhere');
  buildIndex({ folders: [root], dataDir: data });
  const res = search('rate-limiter', { dataDir: data });
  assert.equal(res[0].kind, 'exact');
  assert.equal(path.basename(res[0].path), 'Rate-Limiter.ts');
  const res2 = search('RATE LIMITER', { dataDir: data });
  // "RATE LIMITER" is a whole phrase in other.md (case-insensitive); the file name only matches by keyword
  assert.deepEqual(names(res2), ['other.md', 'Rate-Limiter.ts']);
  assert.deepEqual(res2.map((r) => r.kind), ['exact', 'keyword']);
});

test('name match is boosted over a content-only match', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'pagination.md', 'notes about lists');
  write(root, 'misc.md', 'a pagination mention');
  buildIndex({ folders: [root], dataDir: data });
  // "pagination cursor": no exact phrase anywhere, keyword ranking only
  const res = search('pagination cursor', { dataDir: data });
  assert.deepEqual(names(res), ['pagination.md', 'misc.md']);
  assert.ok(res.every((r) => r.kind === 'keyword'));
});

test('rarer token outweighs a common token (idf)', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  for (let i = 0; i < 8; i++) write(root, `c${i}.md`, 'common common common');
  write(root, 'rare.md', 'zebrafish');
  write(root, 'both.md', 'common');
  buildIndex({ folders: [root], dataDir: data });
  const res = search('common zebrafish', { dataDir: data, limit: 3 });
  assert.equal(names(res)[0], 'rare.md');
});

test('results are sorted exact first, then keyword, and limited', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'k.md', 'alpha beta beta beta beta beta');
  write(root, 'e.md', 'alpha beta');
  buildIndex({ folders: [root], dataDir: data });
  const res = search('alpha beta', { dataDir: data });
  assert.deepEqual(res.map((r) => r.kind), ['exact', 'exact']);
  const one = search('alpha beta', { dataDir: data, limit: 1 });
  assert.equal(one.length, 1);
});

test('no match returns []', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'a.md', 'hello world');
  buildIndex({ folders: [root], dataDir: data });
  assert.deepEqual(search('kubernetes operator', { dataDir: data }), []);
});

test('empty, blank, punctuation-only and non-string queries return []', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'a.md', 'hello world ++ --');
  buildIndex({ folders: [root], dataDir: data });
  for (const q of ['', '   ', '\n\t', '++ --', '?', null, undefined, 42]) {
    assert.deepEqual(search(q, { dataDir: data }), [], JSON.stringify(q));
  }
  // and with no index at all
  assert.deepEqual(search('hello', { dataDir: tmpDir('nt-empty') }), []);
});

test('incremental rebuild skips unchanged files and picks up changes', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'a.md', 'alpha one');
  write(root, 'b.md', 'beta two');
  const first = buildIndex({ folders: [root], dataDir: data });
  assert.equal(first.stats.added, 2);
  assert.equal(first.stats.unchanged, 0);

  const second = buildIndex({ folders: [root], dataDir: data });
  assert.equal(second.stats.unchanged, 2, 'nothing re-indexed');
  assert.equal(second.stats.added + second.stats.updated, 0);
  // unchanged entries are reused as-is, not recomputed
  const idx1 = loadIndex(data);
  assert.equal(idx1.files[path.join(root, 'a.md')].sha256, first.index.files[path.join(root, 'a.md')].sha256);

  write(root, 'b.md', 'beta changed gamma');
  write(root, 'c.md', 'new file delta');
  fs.rmSync(path.join(root, 'a.md'));
  const third = buildIndex({ folders: [root], dataDir: data });
  assert.deepEqual(
    { added: third.stats.added, updated: third.stats.updated, unchanged: third.stats.unchanged, removed: third.stats.removed },
    { added: 1, updated: 1, unchanged: 0, removed: 1 },
  );
  assert.deepEqual(names(search('gamma', { dataDir: data })), ['b.md']);
  assert.deepEqual(search('alpha', { dataDir: data }), []);
});

test('same content touched (mtime only) stays unchanged: decided by sha256', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  const p = write(root, 'a.md', 'alpha one');
  buildIndex({ folders: [root], dataDir: data });
  const future = new Date(Date.now() + 60000);
  fs.utimesSync(p, future, future);
  assert.equal(buildIndex({ folders: [root], dataDir: data }).stats.unchanged, 1);
});

test('index entry holds path, size, sha256, token counts and first 300 chars', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  const p = write(root, 'a.md', 'x'.repeat(10) + ' alpha alpha beta ' + 'y'.repeat(400));
  buildIndex({ folders: [root], dataDir: data });
  // contract change (index format 2): the file table is in the manifest; token counts are in the shard; heads in the heads file
  const e = loadIndex(data).files[p];
  assert.equal(e.path, p);
  assert.equal(e.size, fs.statSync(p).size);
  assert.equal(e.mtimeMs, fs.statSync(p).mtimeMs);
  assert.match(e.sha256, /^[0-9a-f]{64}$/);
  const shard = readShard(data, e.shard);
  assert.deepEqual(shard.tokens.alpha, [e.id, 2]);
  assert.deepEqual(shard.tokens.beta, [e.id, 1]);
  const heads = JSON.parse(fs.readFileSync(path.join(data, 'index', `shard-${e.shard}.heads.json`), 'utf8'));
  assert.equal(heads[e.id].length, 300);
});

test('secret files and skipped folders are never indexed or read', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  const HONEYVALUE = 'supersecretvalue9271';
  write(root, 'ok.md', 'visible note about deploy');
  write(root, '.env', `${'API' + '_KEY'}=${HONEYVALUE}`);
  write(root, '.env.local', `${'API' + '_KEY'}=${HONEYVALUE}`);
  write(root, 'prod.env', `${'API' + '_KEY'}=${HONEYVALUE}`);
  write(root, 'server.key', HONEYVALUE);
  write(root, 'cert.pem', HONEYVALUE);
  write(root, 'id_rsa', HONEYVALUE);
  write(root, 'credentials.json', `{"k":"${HONEYVALUE}"}`);
  write(root, 'my-secrets.yaml', `k: ${HONEYVALUE}`);
  write(root, 'node_modules/pkg/index.js', `// ${HONEYVALUE}`);
  write(root, '.git/config.txt', HONEYVALUE);
  write(root, 'big/.env', HONEYVALUE);
  const { index, stats } = buildIndex({ folders: [root], dataDir: data });
  assert.deepEqual(Object.keys(index.files).map((p) => path.basename(p)), ['ok.md']);
  assert.ok(stats.skippedSecret >= 7);
  assert.deepEqual(search(HONEYVALUE, { dataDir: data }), []);
  const all = fs.readdirSync(path.join(data, 'index')).map((f) => fs.readFileSync(path.join(data, 'index', f), 'utf8')).join('\n');
  assert.ok(!all.includes(HONEYVALUE), 'no index file holds the secret value');
});

test('isSecretName table', () => {
  for (const n of ['.env', '.env.production', 'a.env', 'x.pem', 'k.key', 'id_rsa', 'id_ed25519.pub', 'secrets.json', 'Credentials.md', '.npmrc', 'a.p12'])
    assert.equal(isSecretName(n), true, n);
  for (const n of ['readme.md', 'env.ts', 'keyboard.ts', 'environment.md', 'index.js'])
    assert.equal(isSecretName(n), false, n);
});

test('only listed extensions are indexed; binary and symlinks are skipped', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  for (const f of ['a.md', 'a.txt', 'a.ts', 'a.tsx', 'a.js', 'a.kt', 'a.py', 'a.yaml', 'a.json']) write(root, f, 'word');
  write(root, 'a.png', 'word');
  write(root, 'a.rb', 'word'); // not a listed extension (a.sh is listed since the file-types change)
  write(root, 'bin.md', 'abc\0def');
  fs.symlinkSync(path.join(root, 'a.md'), path.join(root, 'link.md'));
  const { index, stats } = buildIndex({ folders: [root], dataDir: data });
  assert.deepEqual(Object.keys(index.files).map((p) => path.basename(p)).sort(), ['a.js', 'a.json', 'a.kt', 'a.md', 'a.py', 'a.ts', 'a.tsx', 'a.txt', 'a.yaml']);
  assert.equal(stats.skippedBinary, 1);
});

test('files over 1 MB are skipped, 1 MB exactly is kept', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'edge.md', 'a'.repeat(MAX_FILE_BYTES));
  write(root, 'over.md', 'a'.repeat(MAX_FILE_BYTES + 1));
  const { index, stats } = buildIndex({ folders: [root], dataDir: data });
  assert.deepEqual(Object.keys(index.files).map((p) => path.basename(p)), ['edge.md']);
  assert.equal(stats.skippedLarge, 1);
});

test('a stale or corrupt index file is treated as empty and rebuilt', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'a.md', 'alpha');
  fs.writeFileSync(path.join(data, 'index.json'), '{not json');
  assert.deepEqual(search('alpha', { dataDir: data }), []);
  buildIndex({ folders: [root], dataDir: data });
  assert.equal(search('alpha', { dataDir: data }).length, 1);
});

test('a file edited after indexing is not matched on stale content for exact', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  const p = write(root, 'a.md', 'x '.repeat(300) + 'alpha beta');
  buildIndex({ folders: [root], dataDir: data });
  fs.writeFileSync(p, 'x '.repeat(300) + 'beta alpha');
  const res = search('alpha beta', { dataDir: data });
  assert.equal(res[0].kind, 'keyword');
});

test('tokenizer: camelCase, digits, case, short tokens', () => {
  assert.deepEqual(tokenize('retryWithBackoff v2_http-Client a'), ['retry', 'with', 'backoff', 'v2', 'http', 'client']);
});

test('keys like constructor / __proto__ in a query do not break lookup', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'a.md', 'hello world');
  buildIndex({ folders: [root], dataDir: data });
  assert.deepEqual(search('constructor __proto__ toString hasOwnProperty', { dataDir: data }), []);
});

test('library source imports no network, process or model module', () => {
  const dir = path.join(here, '..', '..', 'plugin', 'lib', 'search');
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const bad of ['node:http', 'node:https', 'node:net', 'node:dns', 'node:tls', 'node:child_process', 'node:worker_threads', 'fetch(', 'XMLHttpRequest', 'WebSocket', "from 'http'", "from 'https'", "from 'net'"])
      assert.ok(!src.includes(bad), `${f} contains ${bad}`);
  }
});

test('build and search make zero network calls (stubbed fetch/http/https/net)', () => {
  const net = stubNetwork();
  try {
    const root = tmpDir('nt-root');
    const data = tmpDir('nt-data');
    write(root, 'a.md', 'alpha beta');
    buildIndex({ folders: [root], dataDir: data });
    search('alpha', { dataDir: data });
    search('', { dataDir: data });
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
});

test('buildIndex rejects a bad config', () => {
  assert.throws(() => buildIndex({}), TypeError);
  assert.throws(() => buildIndex(null), TypeError);
});
