import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadShelf, searchShelf, refreshShelf, installSeed, ShelfError, parseShelf, ageText } from '../../plugin/lib/shelf/index.js';
import { tmpDir, write, stubNetwork, here } from '../search/helpers.js';

const FIXTURE = path.join(here, '..', 'shelf', 'fixtures', 'shelf.json');
const NOW = Date.parse('2026-11-23T10:00:00.000Z');
const fixtureText = () => fs.readFileSync(FIXTURE, 'utf8');
const shelfFile = (d) => path.join(d, 'shelf.json');
const okFetch = (body) => async () => ({ ok: true, status: 200, headers: new Map(), text: async () => body });

test('no copy: "no shelf copy yet"', () => {
  assert.deepEqual(loadShelf({ dataDir: tmpDir('nt-shelf'), now: NOW }), { status: 'none', message: 'no shelf copy yet' });
});

test('missing fields show as unknown (text) or null (numbers); name is required', () => {
  const d = tmpDir('nt-shelf');
  write(d, 'shelf.json', fixtureText());
  const m = loadShelf({ dataDir: d, now: NOW }).modules[2];
  assert.equal(m.name, 'Retry helper');
  assert.equal(m.id, 'Retry helper');
  for (const k of ['tested', 'maintainer', 'licence', 'author', 'version']) assert.equal(m[k], 'unknown', k);
  assert.equal(m.reuseReported, null);
  assert.equal(m.sizeBytes, null);
  assert.throws(() => parseShelf('{"version":1,"modules":[{"what":"x"}]}'), /module 1 has no name/);
});

test('bad tested value and negative or non-number counts are normalized', () => {
  const s = parseShelf(JSON.stringify({ version: 1, modules: [{ name: 'a', tested: 'yes', reuseReported: -4, sizeBytes: '12' }] }));
  assert.equal(s.modules[0].tested, 'unknown');
  assert.equal(s.modules[0].reuseReported, null);
  assert.equal(s.modules[0].sizeBytes, null);
  const blank = parseShelf(JSON.stringify({ version: 1, modules: [{ name: 'a', what: '   ', licence: '' }] }));
  assert.equal(blank.modules[0].what, 'unknown');
  assert.equal(blank.modules[0].licence, 'unknown');
});

test('corrupt, wrong-version and wrong-shape files give a clear error naming the file', () => {
  for (const [content, re] of [
    ['{not json', /not valid JSON/],
    ['[]', /must be a JSON object/],
    ['{"version":3,"modules":[]}', /unsupported shelf version 3/],
    ['{"version":2,"modules":[]}', /no "packages" list/],
    ['{"version":1}', /no "modules" list/],
    ['{"version":1,"modules":["x"]}', /module 1 is not an object/],
    ['{"version":1,"fetchedAt":"yesterday-ish","modules":[]}', /fetchedAt/],
  ]) {
    const d = tmpDir('nt-shelf');
    write(d, 'shelf.json', content);
    assert.throws(() => loadShelf({ dataDir: d, now: NOW }), (e) => e instanceof ShelfError && re.test(e.message) && e.message.includes('shelf.json') && /refresh/.test(e.message), content);
  }
});

test('age text: today, 1 day, n days, unknown date, clock in the past', () => {
  assert.equal(ageText(0), 'last copied today');
  assert.equal(ageText(1), 'last copied 1 day ago');
  assert.equal(ageText(3), 'last copied 3 days ago');
  assert.equal(ageText(null), 'last copy date unknown');
  const d = tmpDir('nt-shelf');
  write(d, 'shelf.json', fixtureText());
  assert.equal(loadShelf({ dataDir: d, now: Date.parse('2026-11-01T00:00:00Z') }).ageDays, 0);
});

test('searchShelf finds by name and by description, exact before keyword', () => {
  const d = tmpDir('nt-shelf');
  write(d, 'shelf.json', fixtureText());
  const shelf = loadShelf({ dataDir: d, now: NOW });
  const byName = searchShelf('csv export', shelf);
  assert.equal(byName[0].name, 'CSV export');
  assert.equal(byName[0].kind, 'exact');
  const byWhat = searchShelf('exponential backoff', shelf);
  assert.equal(byWhat[0].name, 'Retry helper');
  assert.equal(byWhat[0].kind, 'exact');
  const kw = searchShelf('limiting handlers token', shelf);
  assert.equal(kw[0].name, 'Rate limiter');
  assert.equal(kw[0].kind, 'keyword');
  const mixed = searchShelf('rate limiting', shelf);
  assert.equal(mixed[0].name, 'Rate limiter');
  assert.deepEqual(searchShelf('kubernetes', shelf), []);
  for (const q of ['', '  ', '++', null, 7]) assert.deepEqual(searchShelf(q, shelf), []);
  assert.deepEqual(searchShelf('x', { status: 'none' }), []);
});

test('searchShelf: exact phrase beats a module with more keyword hits; name is boosted', () => {
  const shelf = parseShelf(JSON.stringify({ version: 1, modules: [
    { name: 'Alpha', what: 'queue worker pool' },
    { name: 'Beta', what: 'pool pool pool worker worker worker queue queue' },
    { name: 'Worker pool', what: 'misc' },
  ] }));
  const r = searchShelf('worker pool', shelf);
  assert.deepEqual(r.map((x) => [x.name, x.kind]), [['Worker pool', 'exact'], ['Alpha', 'exact'], ['Beta', 'keyword']]);
  const kw = searchShelf('pool queue', shelf);
  assert.equal(kw[0].name, 'Beta'); // no exact phrase for either; more hits win
  const boost = parseShelf(JSON.stringify({ version: 1, modules: [
    { name: 'Other', what: 'a pagination mention' },
    { name: 'Pagination', what: 'lists' },
  ] }));
  assert.deepEqual(searchShelf('pagination cursor', boost).map((x) => x.name), ['Pagination', 'Other']);
});

test('refresh from a local path: replaces the copy atomically and resets the age', async () => {
  const d = tmpDir('nt-shelf');
  const src = write(tmpDir('nt-src'), 'new.json', JSON.stringify({ version: 1, modules: [{ name: 'Only one', what: 'fresh' }] }));
  const r = await refreshShelf({ dataDir: path.join(d, 'nested'), source: src, now: NOW });
  assert.equal(r.status, 'refreshed');
  assert.equal(r.modules, 1);
  const s = loadShelf({ dataDir: path.join(d, 'nested'), now: NOW });
  assert.equal(s.ageText, 'last copied today');
  assert.equal(s.modules[0].name, 'Only one');
  assert.deepEqual(fs.readdirSync(path.join(d, 'nested')), ['shelf.json'], 'no temp file left');
});

test('refresh from a URL with an injected fetch writes the copy; stored source has no query string', async () => {
  const d = tmpDir('nt-shelf');
  const calls = [];
  const f = async (url, o) => { calls.push(url); return okFetch(fixtureText())(url, o); };
  const r = await refreshShelf({ dataDir: d, source: 'https://example.invalid/shelf.json?to' + 'ken=abc', fetch: f, now: NOW });
  assert.equal(r.status, 'refreshed');
  assert.equal(calls.length, 1);
  const stored = JSON.parse(fs.readFileSync(shelfFile(d), 'utf8'));
  assert.equal(stored.source, 'https://example.invalid/shelf.json');
  assert.ok(!JSON.stringify(stored).includes('abc'));
  assert.equal(stored.modules.length, 3);
});

test('refresh failures keep the old copy byte for byte: http error, invalid payload, missing file, bad scheme, timeout', async () => {
  const d = tmpDir('nt-shelf');
  write(d, 'shelf.json', fixtureText());
  const before = fs.readFileSync(shelfFile(d));
  const cases = [
    [{ source: 'https://x.invalid/s.json', fetch: async () => ({ ok: false, status: 503, headers: new Map(), text: async () => '' }) }, 'offline'],
    [{ source: 'https://x.invalid/s.json', fetch: okFetch('<html>not json</html>') }, 'invalid'],
    [{ source: 'https://x.invalid/s.json', fetch: okFetch('{"version":1,"modules":[{}]}') }, 'invalid'],
    [{ source: '/no/such/file.json' }, 'offline'],
    [{ source: 'ftp://x.invalid/s.json' }, 'invalid'],
    [{ source: '' }, 'invalid'],
    [{ source: 'https://x.invalid/s.json', fetch: () => new Promise(() => {}), timeoutMs: 50 }, 'offline'],
    [{ source: 'https://x.invalid/s.json', fetch: async () => ({ ok: true, headers: new Map([['content-length', String(50 * 1024 * 1024)]]), text: async () => '{}' }) }, 'offline'],
  ];
  for (const [opts, status] of cases) {
    const r = await refreshShelf({ dataDir: d, now: NOW, ...opts });
    assert.equal(r.status, status, JSON.stringify(opts.source));
    assert.equal(r.ok, false);
    assert.ok(before.equals(fs.readFileSync(shelfFile(d))), `copy changed for ${opts.source}`);
  }
  assert.deepEqual(fs.readdirSync(d), ['shelf.json']);
});

test('refresh with no existing copy and a failed fetch leaves no file', async () => {
  const d = tmpDir('nt-shelf');
  const r = await refreshShelf({ dataDir: d, source: 'https://x.invalid/s.json', fetch: async () => { throw new Error('down'); }, now: NOW });
  assert.equal(r.status, 'offline');
  assert.equal(loadShelf({ dataDir: d, now: NOW }).status, 'none');
});

test('seed: a version 2 index listing exactly the starter package, installed only when no copy exists', () => {
  const seed = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'plugin', 'lib', 'shelf', 'seed', 'shelf.json'), 'utf8'));
  assert.equal(seed.version, 2);
  assert.deepEqual(seed.packages.map((p) => p.id), ['stale-result-guard']);
  const d = tmpDir('nt-shelf');
  assert.equal(installSeed({ dataDir: d, now: NOW }), true);
  const s = loadShelf({ dataDir: d, now: NOW });
  assert.equal(s.status, 'ok');
  assert.deepEqual(s.modules.map((m) => m.id), ['stale-result-guard']);
  assert.equal(installSeed({ dataDir: d, now: NOW }), false);
  const d2 = tmpDir('nt-shelf');
  write(d2, 'shelf.json', fixtureText());
  assert.equal(installSeed({ dataDir: d2, now: NOW }), false);
  assert.equal(loadShelf({ dataDir: d2, now: NOW }).modules.length, 3);
});

test('only refresh.js may use the network: static check of every other plugin source', () => {
  const root = path.join(here, '..', '..', 'plugin', 'lib');
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.js')) files.push(p);
    }
  })(root);
  assert.ok(files.length >= 8);
  const bad = ['node:http', 'node:https', 'node:net', 'node:dns', 'node:tls', 'node:child_process', 'node:worker_threads', 'XMLHttpRequest', 'WebSocket', "from 'http'", "from 'https'", "from 'net'"];
  // The network is read in one place (shelf/transport.js: global fetch, else http and https). Only the shelf refresh and the
  // package fetch call it, and they only pass the global fetch along.
  const READER = path.join('shelf', 'transport.js');
  const CALLERS = new Set([path.join('shelf', 'refresh.js'), path.join('package', 'get.js')]);
  for (const f of files) {
    const rel = path.relative(root, f);
    const src = fs.readFileSync(f, 'utf8');
    for (const b of bad) {
      if (rel === READER && (b === 'node:http' || b === 'node:https')) continue;
      if (rel === path.join('publish', 'git.js') && b === 'node:child_process') continue; // the one file that runs git (pinned by tests/publish)
      assert.ok(!src.includes(b), `${rel} contains ${b}`);
    }
    if (rel !== READER && !CALLERS.has(rel)) {
      for (const b of ['fetch(', 'globalThis.fetch', 'fetchFn', 'AbortController', 'readBytes']) assert.ok(!src.includes(b), `${rel} contains ${b}`);
    }
  }
  const refresh = fs.readFileSync(path.join(root, 'shelf', 'refresh.js'), 'utf8');
  assert.equal((refresh.match(/export (async )?function /g) || []).length, 2); // refreshShelf, installSeed
});

test('load, search and age use zero network calls even if refresh is never called', () => {
  const net = stubNetwork();
  try {
    const d = tmpDir('nt-shelf');
    write(d, 'shelf.json', fixtureText());
    installSeed({ dataDir: tmpDir('nt-shelf'), now: NOW });
    searchShelf('rate', loadShelf({ dataDir: d, now: NOW }));
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
});

test('shelf search reuses the search tokenizer (no second tokenizer in lib/shelf)', () => {
  for (const f of ['load.js', 'format.js', 'refresh.js']) {
    const src = fs.readFileSync(path.join(here, '..', '..', 'plugin', 'lib', 'shelf', f), 'utf8');
    assert.ok(!/charCodeAt/.test(src), `${f} has its own character loop`);
  }
  assert.ok(fs.readFileSync(path.join(here, '..', '..', 'plugin', 'lib', 'shelf', 'load.js'), 'utf8').includes("../search/tokenize.js"));
});

test('stress: 5000 modules with 700-char descriptions load and search fast; an over-5-MB file is refused', () => {
  const mods = Array.from({ length: 5000 }, (_, i) => ({ name: `module ${i}`, what: `word${i % 40} `.repeat(300).slice(0, 700) }));
  const d = tmpDir('nt-shelf');
  write(d, 'shelf.json', JSON.stringify({ version: 1, fetchedAt: new Date(NOW).toISOString(), modules: mods }));
  const t0 = Date.now();
  const s = loadShelf({ dataDir: d, now: NOW });
  const r = searchShelf('word7 module 4999', s);
  const ms = Date.now() - t0;
  console.log(`# stress shelf 5000 modules: ${ms} ms`);
  assert.equal(s.modules.length, 5000);
  assert.ok(r.length > 0);
  assert.ok(ms < 3000, `took ${ms} ms`);
  const huge = tmpDir('nt-shelf');
  write(huge, 'shelf.json', 'x'.repeat(5 * 1024 * 1024 + 1));
  assert.throws(() => loadShelf({ dataDir: huge, now: NOW }), /too large/);
  const over = JSON.stringify({ version: 1, modules: Array.from({ length: 5001 }, () => ({ name: 'a' })) });
  assert.throws(() => parseShelf(over), /more than 5000/);
});
