// Acceptance checks of the counters and the opt-in kinds. Test names start with the AC id; tests/acceptance.sh prints PASS/FAIL per id.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { session, NOW } from '../receipt/env.js';
import { loadCounters, summarize, recordPublish } from '../../plugin/lib/counters/counters.js';
import { buildPayload, preview, outbox } from '../../plugin/lib/counters/payload.js';
import { loadSettings } from '../../plugin/lib/counters/settings.js';
import { main as optin } from '../../plugin/lib/counters/cli.js';
import { main as share } from '../../plugin/lib/receipt/cli.js';
import { setupCommand as setup } from '../../plugin/lib/contract/index.js';
import { writeEvent } from '../../plugin/lib/events/index.js';
import { stubNetwork } from '../search/helpers.js';

const on = (s, ...a) => optin(['--from-command', ...a], { env: s.env });

test('after 3 searches (2 find, 1 reused) and 1 prepared publish the counter file shows N1=2 of 3, N2=1 of 2, N4=1', () => {
  const s = session();
  s.check('retry with exponential backoff'); // finds
  assert.equal(s.choose('reuse', String(s.hitNo('shelf'))).code, 0); // reused
  s.check('rate limiter'); // finds
  s.check('kubernetes operator reconciler'); // finds nothing
  // a prepared publish is one module.publish_prepared event; the counter file is a cache rebuilt from the log
  writeEvent('module.publish_prepared', { package_id: 'rate-limiter', version: '1.0.0', result: 'ready', finding_count: 0 }, { dataDir: s.dataDir, now: NOW });
  loadCounters(s.dataDir);
  const file = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'counters.json'), 'utf8'));
  assert.deepEqual([file.runs, file.finds, file.reused, file.publishes], [3, 2, 1, 1]);
  const sum = summarize(loadCounters(s.dataDir));
  assert.deepEqual(sum.n1, { finds: 2, runs: 3 });
  assert.deepEqual(sum.n2, { reused: 1, finds: 2 });
  assert.equal(sum.n4.publishes, 1);
  assert.equal(sum.n3.firstRunDay, '2026-11-23');
});

test('a default install run through the five-minute path sends zero bytes to any host', async () => {
  const s = session();
  const net = stubNetwork();
  try {
    assert.equal(setup(['--from-command', s.root], { env: s.env }).code, 0);
    assert.match(s.check('retry with exponential backoff').out, /NeverTwice check/);
    assert.equal(s.choose('reuse', String(s.hitNo('shelf'))).code, 0);
    assert.equal(s.end().code, 0);
    assert.equal(share(['--from-command'], { env: s.env }).code, 0);
    assert.equal(on(s, 'status').code, 0);
    assert.equal(on(s, 'preview', 'counters').code, 0);
    assert.equal(on(s, 'preview', 'reports').code, 0);
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, [], 'no network call of any kind');
  // opt-in is off by default and the outbox is empty
  assert.deepEqual(loadSettings(s.dataDir).optIn, { counters: false, reuseReports: false });
  assert.deepEqual(outbox({ dataDir: s.dataDir, event: 'reuse' }), []);
});

test('after opt-in the captured payload equals the text shown first, and holds no path, file name or code', () => {
  const s = session();
  s.check('rate limiter');
  s.chooseAndEnd('reuse', String(s.hitNo('shelf', 'Rate limiter')));
  on(s, 'counters', 'on');
  on(s, 'reports', 'on');
  const shown = {
    counters: on(s, 'preview', 'counters').out,
    reuseReports: on(s, 'preview', 'reports').out,
  };
  const out = outbox({ dataDir: s.dataDir, event: 'reuse' });
  assert.deepEqual(out.map((p) => p.kind).sort(), ['counters', 'reuseReports']);
  for (const p of out) {
    assert.ok(shown[p.kind].endsWith(p.text), `${p.kind}: the previewed text ends with exactly the payload`);
    assert.equal(p.text, buildPayload(p.kind, { dataDir: s.dataDir }).text);
    JSON.parse(p.text);
    for (const secret of [s.root, 'backoff.ts', 'backoff', 'invoices', 'proj', '/', '\\', '.ts', '.js', 'function', 'import ']) assert.ok(!p.text.includes(secret), `${p.kind} payload contains ${JSON.stringify(secret)}`);
  }
  assert.deepEqual(JSON.parse(out.find((p) => p.kind === 'reuseReports').text), { kind: 'reuseReport', version: 1, module: 'rate-limiter', date: '2026-11-23' });
  assert.deepEqual(Object.keys(JSON.parse(out.find((p) => p.kind === 'counters').text)).sort(), ['kind', 'n1', 'n2', 'n3', 'n4', 'version']);
});

test('with only counters on a reuse sends no report; after turning counters off nothing is sent', () => {
  const s = session();
  s.check('rate limiter');
  const shelfNo = s.hitNo('shelf', 'Rate limiter');
  assert.match(on(s, 'counters', 'on').out, /other setting was not changed/);
  assert.deepEqual(loadSettings(s.dataDir).optIn, { counters: true, reuseReports: false });
  const r = s.chooseAndEnd('reuse', String(shelfNo));
  assert.match(r.out, /sending does not exist in this version: nothing was sent/);
  const only = outbox({ dataDir: s.dataDir, event: 'reuse' });
  assert.deepEqual(only.map((p) => p.kind), ['counters']);
  on(s, 'counters', 'off');
  assert.deepEqual(outbox({ dataDir: s.dataDir, event: 'reuse' }), []);
  assert.doesNotMatch(s.chooseAndEnd('reuse', String(shelfNo)).out, /sending does not exist/);

  // the other kind alone: reports on, counters stay off
  on(s, 'reports', 'on');
  assert.deepEqual(loadSettings(s.dataDir).optIn, { counters: false, reuseReports: true });
  assert.deepEqual(outbox({ dataDir: s.dataDir, event: 'reuse' }).map((p) => p.kind), ['reuseReports']);
  assert.deepEqual(outbox({ dataDir: s.dataDir, event: 'check' }), [], 'a plain check reports nothing');
  on(s, 'reports', 'off');
  assert.deepEqual(outbox({ dataDir: s.dataDir, event: 'reuse' }), []);
});
