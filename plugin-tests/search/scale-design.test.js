// Tests of the year-scale index design: stat-first rebuild, sharded lazy search, feature records, format migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildIndex, loadIndex, search } from '../../plugin/lib/search/index.js';
import { readBloom, bloomHas, readShard, readManifest, MAX_SHARD_FILES, BLOOM_BITS } from '../../plugin/lib/search/store.js';
import { parseReuseRecord, parseFlatScan, parseFeatureFile } from '../../plugin/lib/search/features.js';
import { tmpDir, write } from './helpers.js';

const setup = () => ({ root: tmpDir('nt-root'), data: tmpDir('nt-data') });
const hubRecord = (id, need, rec = 'reuse-internal', found = 'Rate limiter') =>
  `feature_id: ${id}\ndate: 2026-11-01\nby: implementer\ncapabilities:\n  - id: cap-one\n    need: >-\n      ${need}\n    ac_ids: [AC-1]\n    found:\n      internal:\n        - name: ${found}\n          where: lib/x\n          fit: full\n          gap: none\n      oss: []\n      service: []\n    search_terms: [rate]\n    recommendation: ${rec}\n    why: >-\n      because\nintegrations: []\nmodule_candidates: []\n`;

test('rebuild stats first: unchanged files are not read; only a changed file is hashed', () => {
  const { root, data } = setup();
  for (let i = 0; i < 20; i++) write(root, `d${i % 4}/f${i}.md`, `file number ${i} about topic${i}`);
  const old = new Date(Date.now() - 60000);
  for (const f of fs.readdirSync(root, { recursive: true })) if (f.endsWith('.md')) fs.utimesSync(path.join(root, f), old, old);
  const first = buildIndex({ folders: [root], dataDir: data });
  assert.equal(first.stats.hashed, 20);
  const second = buildIndex({ folders: [root], dataDir: data });
  assert.equal(second.stats.hashed, 0, 'nothing read when size and time match');
  assert.equal(second.stats.unchanged, 20);
  assert.equal(second.stats.shardsRewritten, 0);
  write(root, 'd1/f1.md', 'file number 1 now about newtopic');
  const third = buildIndex({ folders: [root], dataDir: data });
  assert.equal(third.stats.hashed, 1);
  assert.equal(third.stats.updated, 1);
  assert.equal(third.stats.shardsRewritten, 1, 'only the folder shard with the change is rewritten');
  assert.equal(search('newtopic', { dataDir: data }).length, 1);
  assert.deepEqual(search('topic1', { dataDir: data }).map((r) => path.basename(r.path)), [], 'old postings of the changed file are gone');
});

test('a same-size edit made right after indexing is still noticed (racy window)', () => {
  const { root, data } = setup();
  const p = write(root, 'a.md', 'alpha one');
  const t = new Date(Math.floor(Date.now() / 1000) * 1000); // a whole-millisecond time, so it can be restored exactly
  fs.utimesSync(p, t, t);
  buildIndex({ folders: [root], dataDir: data });
  fs.writeFileSync(p, 'beta  two'); // same size
  fs.utimesSync(p, t, t); // same modified time too
  assert.equal(fs.statSync(p).mtimeMs, t.getTime());
  const r = buildIndex({ folders: [root], dataDir: data });
  assert.equal(r.stats.updated, 1);
  assert.equal(search('beta', { dataDir: data }).length, 1);
  assert.deepEqual(search('alpha', { dataDir: data }), []);
});

test('removed files leave no postings, names or shard behind; an emptied shard file is deleted', () => {
  const { root, data } = setup();
  write(root, 'one/a.md', 'zebrafish only here');
  write(root, 'two/b.md', 'other words');
  buildIndex({ folders: [root], dataDir: data });
  const m0 = readManifest(data);
  assert.equal(Object.keys(m0.shards).length, 2);
  fs.rmSync(path.join(root, 'one'), { recursive: true });
  const r = buildIndex({ folders: [root], dataDir: data });
  assert.equal(r.stats.removed, 1);
  assert.deepEqual(search('zebrafish', { dataDir: data }), []);
  const m1 = readManifest(data);
  assert.equal(Object.keys(m1.shards).length, 1);
  assert.deepEqual(fs.readdirSync(path.join(data, 'index')).filter((f) => f.startsWith('shard-')).length, 3, 'one shard: .dat, .bloom, .heads.json');
  assert.ok(!('a' in m1.names));
});

test('search opens only shards whose filter may hold a query token', () => {
  const { root, data } = setup();
  write(root, 'one/a.md', 'zebrafish alone');
  write(root, 'two/b.md', 'giraffe alone');
  write(root, 'three/c.md', 'otter alone');
  buildIndex({ folders: [root], dataDir: data });
  const m = readManifest(data);
  const ids = Object.keys(m.shards);
  const holders = ids.filter((id) => bloomHas(readBloom(data, id), 'zebrafish'));
  assert.equal(holders.length, 1, 'only one shard may hold the token');
  assert.equal(readBloom(data, ids[0]).length, BLOOM_BITS / 8);
  const opened = [];
  const realOpen = fs.openSync;
  fs.openSync = (p, ...rest) => {
    if (String(p).endsWith('.dat')) opened.push(path.basename(String(p)));
    return realOpen(p, ...rest);
  };
  try {
    assert.deepEqual(search('zebrafish', { dataDir: data }).map((r) => path.basename(r.path)), ['a.md']);
  } finally {
    fs.openSync = realOpen;
  }
  assert.equal(opened.length, 1, `shard files opened: ${opened.join(', ')}`);
});

test('a folder with more than MAX_SHARD_FILES files is split into several shards and still searched whole', () => {
  const { root, data } = setup();
  for (let i = 0; i < MAX_SHARD_FILES + 50; i++) write(root, `big/f${String(i).padStart(5, '0')}.txt`, `common word${i % 7}`);
  write(root, 'big/needle-holder.txt', 'singular uniquetokenhere');
  buildIndex({ folders: [root], dataDir: data });
  assert.equal(Object.keys(readManifest(data).shards).length, 2);
  assert.deepEqual(search('uniquetokenhere', { dataDir: data }).map((r) => path.basename(r.path)), ['needle-holder.txt']);
});

test('format migration: a version-1 index.json is ignored, rebuilt and removed', () => {
  const { root, data } = setup();
  write(root, 'a.md', 'alpha text');
  fs.writeFileSync(path.join(data, 'index.json'), JSON.stringify({ version: 1, builtAt: null, files: { '/x/a.md': { path: '/x/a.md', size: 1, sha256: 'x', tokens: { alpha: 1 }, head: 'alpha' } } }));
  assert.deepEqual(search('alpha', { dataDir: data }), [], 'an old-format index is not read');
  assert.deepEqual(Object.keys(loadIndex(data).files), []);
  const r = buildIndex({ folders: [root], dataDir: data });
  assert.equal(r.stats.migrated, true);
  assert.equal(fs.existsSync(path.join(data, 'index.json')), false);
  assert.equal(search('alpha', { dataDir: data }).length, 1);
  // a manifest of another version is rebuilt too
  const mf = path.join(data, 'index', 'manifest.json');
  fs.writeFileSync(mf, JSON.stringify({ ...JSON.parse(fs.readFileSync(mf, 'utf8')), version: 99 }));
  const again = buildIndex({ folders: [root], dataDir: data });
  assert.equal(again.stats.added, 1);
  assert.equal(readManifest(data).version, 3); // 3: file entries carry their token count (length normalisation)
});

test('feature records: a reuse record is searched first and returned as kind feature, ahead of file hits', () => {
  const { root, data } = setup();
  write(root, 'proj/.never-twice/decisions/rate-limits.reuse.yaml', hubRecord('rate-limits', 'limit requests per api key with a token bucket'));
  write(root, 'proj/src/limiter.ts', 'limit requests per api key with a token bucket');
  buildIndex({ folders: [root], dataDir: data });
  const res = search('limit requests per api key', { dataDir: data });
  assert.equal(res[0].kind, 'feature');
  assert.equal(res[0].featureId, 'rate-limits');
  assert.equal(res[0].recommendation, 'reuse-internal');
  assert.match(res[0].snippet, /^limit requests per api key with a token bucket$/);
  assert.equal(res[1].kind, 'exact');
  assert.equal(path.basename(res[1].path), 'limiter.ts');
  assert.ok(!res.slice(1).some((r) => r.path.endsWith('.reuse.yaml')), 'the record file is not also a plain file hit');
  // found names are searchable
  assert.equal(search('Rate limiter', { dataDir: data })[0].kind, 'feature');
});

test('feature records: exact before keyword within features; at most 3; flat scan tolerated', () => {
  const { root, data } = setup();
  for (let i = 0; i < 5; i++) write(root, `p${i}/.never-twice/decisions/f${i}.reuse.yaml`, hubRecord(`f${i}`, i === 2 ? 'export csv with correct quoting' : `csv export idea number ${i}`));
  write(root, 'old/.never-twice/reuse-scan.yaml', 'version: 1\nrows:\n  - capability: "export csv with correct quoting"\n    candidate: "x"\n    decision: "reuse"\n    reason: "r"\n    decidedAt: "t"\n');
  buildIndex({ folders: [root], dataDir: data });
  const res = search('export csv with correct quoting', { dataDir: data }).filter((r) => r.kind === 'feature');
  assert.equal(res.length, 3);
  assert.equal(res[0].score >= 1000 && res[1].score >= 1000, true, 'the two exact records come first');
  assert.ok(res.some((r) => r.path.endsWith('reuse-scan.yaml') || r.featureId === 'f2'));
});

test('feature records: an unreadable record is skipped and reported, never guessed; others still work', () => {
  const { root, data } = setup();
  write(root, 'a/x.reuse.yaml', 'capabilities:\n  - id: c\n    need: no feature id here\n');
  write(root, 'b/y.reuse.yaml', 'feature_id: y\ncapabilities:\n');
  write(root, 'c/z.reuse.yaml', `${hubRecord('z', 'a need that is fine')}\tstray: tab indented line\n`);
  assert.throws(() => parseReuseRecord(`${hubRecord('z', 'n')}\tstray: x\n`), /tab in its indent/);
  write(root, 'd/ok.reuse.yaml', hubRecord('ok', 'a sound need'));
  const r = buildIndex({ folders: [root], dataDir: data });
  assert.equal(r.stats.features, 1);
  assert.equal(r.stats.featureErrors, 3);
  assert.equal(search('sound need', { dataDir: data })[0].featureId, 'ok');
  const again = buildIndex({ folders: [root], dataDir: data });
  assert.equal(again.stats.features, 1);
  assert.equal(again.stats.featureErrors, 3, 'errors stay reported on later builds');
});

test('reuse record reader: shapes and limits', () => {
  const rec = parseReuseRecord(hubRecord('abc', 'first need line\n      second line'));
  assert.equal(rec.featureId, 'abc');
  assert.equal(rec.date, '2026-11-01');
  assert.equal(rec.describe, 'first need line second line');
  assert.deepEqual(rec.caps[0].found, ['Rate limiter']);
  assert.equal(rec.caps[0].recommendation, 'reuse-internal');
  const quoted = parseReuseRecord('feature_id: "q"\ncapabilities:\n  - id: a\n    need: "quoted need"\n  - id: b\n    need: plain need\n');
  assert.deepEqual(quoted.caps.map((c) => c.need), ['quoted need', 'plain need']);
  assert.throws(() => parseReuseRecord('feature_id: x\ncapabilities: [oops]\n'), /not a list/);
  assert.throws(() => parseReuseRecord('feature_id: x\ncapabilities:\n  - id: a\n'), /no capability has a need/);
  assert.throws(() => parseReuseRecord(`feature_id: x\ncapabilities:\n${Array.from({ length: 60 }, (_, i) => `  - id: c${i}\n    need: n`).join('\n')}\n`), /too many capabilities/);
  assert.throws(() => parseFeatureFile('/x/a.reuse.yaml', ''), /no feature_id/);
  assert.equal(parseFlatScan('rows:\n  - capability: "n"\n    decision: "adapt"\n', '/p/feat/.never-twice/reuse-scan.yaml').featureId, 'feat');
});

test('reuse record reader stays linear: a 20,000-character line is refused, an 8 MB input is bounded', () => {
  const longLine = `feature_id: x\ncapabilities:\n  - id: a\n    need: ${'w '.repeat(10001)}\n`;
  let t0 = Date.now();
  assert.throws(() => parseReuseRecord(longLine), /too long/);
  assert.ok(Date.now() - t0 < 500);
  const big = `feature_id: x\ncapabilities:\n  - id: a\n    need: n\n${'# comment line to pad the input\n'.repeat(Math.ceil((8 * 1024 * 1024) / 32))}`;
  assert.ok(big.length >= 8 * 1024 * 1024);
  t0 = Date.now();
  assert.throws(() => parseReuseRecord(big), /too many lines/);
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  // 19,999 characters in one line is read, in linear time, and clipped
  const ok = parseReuseRecord(`feature_id: x\ncapabilities:\n  - id: a\n    need: ${'n'.repeat(19000)}\n`);
  assert.equal(ok.caps[0].need.length, 2000);
  const pathological = `feature_id: x\ncapabilities:\n  - id: a\n    need: >-\n${'      ' + ':'.repeat(15000) + '\n'}`;
  t0 = Date.now();
  parseReuseRecord(pathological);
  assert.ok(Date.now() - t0 < 500);
});

test('shard postings round-trip through the bucket file', () => {
  const { root, data } = setup();
  write(root, 'a/one.md', 'alpha alpha beta');
  write(root, 'a/two.md', 'alpha gamma');
  buildIndex({ folders: [root], dataDir: data });
  const id = Object.keys(readManifest(data).shards)[0];
  const s = readShard(data, id);
  assert.deepEqual(s.tokens.alpha, [0, 2, 1, 1]);
  assert.deepEqual(s.tokens.gamma, [1, 1]);
});
