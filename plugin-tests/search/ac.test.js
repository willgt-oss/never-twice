// Acceptance check of searching your own past work. Test names start with the AC id; tests/acceptance.sh prints PASS/FAIL per id.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildIndex, search } from '../../plugin/lib/search/index.js';
import { FIXTURE, tmpDir, stubNetwork } from './helpers.js';

const QUERY = 'retry with exponential backoff';

test('fixture with one matching and one non-matching module returns the match first', () => {
  const dataDir = tmpDir('nt-data');
  buildIndex({ folders: [FIXTURE], dataDir });
  const res = search(QUERY, { dataDir });
  assert.ok(res.length >= 1, 'at least one result');
  assert.equal(path.basename(res[0].path), 'backoff.ts');
  assert.ok(res[0].snippet.length > 0);
  const inv = res.find((r) => path.basename(r.path) === 'total.ts');
  assert.equal(inv, undefined, 'the non-matching module is not returned');
});

test('no network and no model call were made for this step', () => {
  const net = stubNetwork();
  try {
    const dataDir = tmpDir('nt-data');
    buildIndex({ folders: [FIXTURE], dataDir });
    const res = search(QUERY, { dataDir });
    assert.equal(path.basename(res[0].path), 'backoff.ts');
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
});
