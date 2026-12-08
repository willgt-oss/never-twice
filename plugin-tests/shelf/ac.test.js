// Acceptance check of the local shelf copy. Test names start with the AC id; tests/acceptance.sh prints PASS/FAIL per id.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadShelf, refreshShelf } from '../../plugin/lib/shelf/index.js';
import { tmpDir, stubNetwork, here } from '../search/helpers.js';

const FIXTURE = path.join(here, '..', 'shelf', 'fixtures', 'shelf.json');
const NOW = Date.parse('2026-11-23T10:00:00.000Z'); // fixture copy is 3 days old

function seedCopy() {
  const dataDir = tmpDir('nt-shelf');
  fs.copyFileSync(FIXTURE, path.join(dataDir, 'shelf.json'));
  return dataDir;
}

test('with the network blocked the check lists shelf items from the last copy and says how old it is', async () => {
  const dataDir = seedCopy();
  const before = fs.readFileSync(path.join(dataDir, 'shelf.json'));
  const net = stubNetwork();
  try {
    const throwingFetch = async () => { throw new TypeError('fetch failed: getaddrinfo ENOTFOUND unreachable.invalid'); };
    const r = await refreshShelf({ dataDir, source: 'https://unreachable.invalid/shelf.json', fetch: throwingFetch, now: NOW });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'offline');
    assert.match(r.message, /^offline/);
    const shelf = loadShelf({ dataDir, now: NOW });
    assert.equal(shelf.status, 'ok');
    assert.deepEqual(shelf.modules.map((m) => m.name), ['Rate limiter', 'CSV export', 'Retry helper']);
    assert.equal(shelf.ageDays, 3);
    assert.equal(shelf.ageText, 'last copied 3 days ago');
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, [], 'listing and a blocked refresh used no other network path');
  assert.ok(before.equals(fs.readFileSync(path.join(dataDir, 'shelf.json'))), 'the copy is unchanged');
});

test('an unreachable host (real default fetch, closed local port) reports offline and keeps the copy', async () => {
  const dataDir = seedCopy();
  const before = fs.readFileSync(path.join(dataDir, 'shelf.json'));
  const r = await refreshShelf({ dataDir, source: 'http://127.0.0.1:1/shelf.json', now: NOW, timeoutMs: 3000 });
  assert.equal(r.status, 'offline');
  assert.ok(before.equals(fs.readFileSync(path.join(dataDir, 'shelf.json'))));
  assert.equal(loadShelf({ dataDir, now: NOW }).ageText, 'last copied 3 days ago');
});
