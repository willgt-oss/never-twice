// The local event log: the writer, the schema, the cap, idempotency, the counters derived from it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeEvent, readEvents, KINDS, SCHEMA, validateLine, validate, needKey, eventFiles, MAX_FILE_BYTES } from '../../plugin/lib/events/index.js';
import { deriveCounters } from '../../plugin/lib/counters/derive.js';
import { loadCounters, summarize } from '../../plugin/lib/counters/counters.js';
import { FIXTURE, clone, dataDir, eventsFile, lines, scriptedPath, T0, DAY, KEY_A, KEY_B, KEY_C } from './env.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.join(here, '..', '..', 'plugin');
const SEVEN = ['reuse_check.completed', 'reuse_check.choice_recorded', 'module.reused', 'reuse_check.feature_ended', 'shelf.refreshed', 'module.fetched', 'module.publish_prepared'];
const wr = (d, kind, payload, i = 0, extra = {}) => writeEvent(kind, payload, Object.assign({ dataDir: d, now: T0 + i * 1000, idempotencyKey: `t:${kind}:${i}:${Math.random()}` }, extra));

test('the writer accepts each of the seven kinds', () => {
  assert.deepEqual([...KINDS], SEVEN);
  for (const kind of SEVEN) {
    const d = dataDir();
    const r = wr(d, kind, FIXTURE[kind]);
    assert.equal(r.ok, true, `${kind}: ${JSON.stringify(r.errors)}`);
    assert.equal(r.written, true);
    assert.equal(lines(d).length, 1);
  }
});

test('the writer refuses receipt.shown, Reuse.Done and an invented kind; nothing is written', () => {
  const d = dataDir();
  for (const kind of ['receipt.shown', 'Reuse.Done', 'reuse_check.invented', 'completed', 'reuse_check.completed.twice', '', undefined, 7, 'REUSE_CHECK.COMPLETED']) {
    const r = writeEvent(kind, FIXTURE['reuse_check.completed'], { dataDir: d, now: T0, idempotencyKey: 'x' });
    assert.equal(r.ok, false, String(kind));
    assert.equal(r.refused, true);
  }
  assert.ok(!fs.existsSync(eventsFile(d)), 'a refusal never creates the file');
});

test('the seven names equal the names in the catalogue section "NeverTwice local events"', (t) => {
  const file = path.join(PLUGIN, '..', '..', '..', 'spec', 'shared-contracts', 'EVENT-CATALOGUE.md');
  if (!fs.existsSync(file)) return t.skip('the catalogue is not part of this export');
  const md = fs.readFileSync(file, 'utf8');
  const from = md.indexOf('## NeverTwice local events');
  assert.ok(from >= 0);
  const rest = md.slice(from + 5);
  const section = md.slice(from, from + 5 + (rest.search(/\n## /) < 0 ? rest.length : rest.search(/\n## /)));
  const table = section.slice(section.indexOf('### The seven kinds'), section.indexOf('### Relation'));
  const rows = table.split('\n').filter((l) => /^\| `[a-z_.]+` \|/.test(l));
  assert.deepEqual(rows.map((l) => /^\| `([a-z_.]+)`/.exec(l)[1]), SEVEN);
  // the payload keys of each row equal the keys of the schema
  for (const l of rows) {
    const kind = /^\| `([a-z_.]+)`/.exec(l)[1];
    const cells = l.split('|');
    const keys = [...cells[cells.length - 2].matchAll(/`([a-z_]+)`(?: \(|;|$)/g)].map((m) => m[1]);
    const want = Object.keys(SCHEMA.$defs[kind].properties.payload.properties);
    for (const k of want) assert.ok(cells[cells.length - 2].includes(`\`${k}\``), `${kind}: ${k} is not in the catalogue row`);
    assert.ok(keys.length >= want.length - 1, `${kind}: catalogue row read`);
  }
});

test('a line with a wrong type, a wrong enum value or a missing field is refused, for every kind', () => {
  for (const kind of SEVEN) {
    const d = dataDir();
    const base = FIXTURE[kind];
    for (const key of Object.keys(base)) {
      const missing = clone(base);
      delete missing[key];
      assert.equal(wr(d, kind, missing).refused, true, `${kind} missing ${key}`);
      const wrongType = clone(base);
      wrongType[key] = { x: 1 };
      assert.equal(wr(d, kind, wrongType).refused, true, `${kind} wrong type ${key}`);
      if (SCHEMA.$defs[kind].properties.payload.properties[key].enum) {
        const wrongEnum = clone(base);
        wrongEnum[key] = 'not-allowed';
        assert.equal(wr(d, kind, wrongEnum).refused, true, `${kind} wrong enum ${key}`);
      }
    }
    assert.equal(wr(d, kind, Object.assign(clone(base), { extra_key: 'x' })).refused, true, `${kind} extra key`);
    assert.ok(!fs.existsSync(eventsFile(d)), `${kind}: nothing written`);
  }
  // the envelope: a bad actor type and a wrong family are refused
  const line = JSON.parse(lines((() => { const d = dataDir(); wr(d, SEVEN[0], FIXTURE[SEVEN[0]]); return d; })())[0]);
  assert.deepEqual(validateLine(line), []);
  for (const [k, v] of [['family', 'platform'], ['actor_type', 'bot'], ['source', 'other'], ['occurred_at', 'yesterday'], ['id', 5]]) assert.ok(validateLine(Object.assign({}, line, { [k]: v })).length > 0, k);
  for (const k of ['id', 'kind', 'family', 'actor_type', 'actor_id', 'occurred_at', 'source', 'idempotency_key', 'payload']) {
    const cut = Object.assign({}, line);
    delete cut[k];
    assert.ok(validateLine(cut).length > 0, `missing ${k}`);
  }
  assert.ok(validateLine(Object.assign({}, line, { trace_id: 'x' })).length > 0, 'a platform field is not allowed');
  // a bad actor type through the writer
  assert.equal(wr(dataDir(), SEVEN[0], FIXTURE[SEVEN[0]], 0, { actorType: 'robot' }).refused, true);
});

test('the schema files in schemas/ equal the per-kind forms of event.schema.json', () => {
  assert.deepEqual(fs.readdirSync(path.join(PLUGIN, 'schemas')).sort(), SEVEN.map((k) => `${k}.schema.json`).sort());
  for (const kind of SEVEN) {
    const one = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'schemas', `${kind}.schema.json`), 'utf8'));
    for (const meta of ['$schema', '$id', 'title']) delete one[meta];
    assert.deepEqual(one, SCHEMA.$defs[kind], kind);
  }
  assert.equal(SCHEMA.$schema, 'https://json-schema.org/draft/2020-12/schema');
  for (const kind of SEVEN) {
    assert.equal(SCHEMA.$defs[kind].additionalProperties, false);
    assert.equal(SCHEMA.$defs[kind].properties.payload.additionalProperties, false);
  }
});

test('every line of the scripted five-minute path validates against the schema file of its kind and against event.schema.json', () => {
  const d = dataDir();
  const results = scriptedPath(d);
  assert.ok(results.every((r) => r.written));
  const ls = lines(d);
  assert.equal(ls.length, 7);
  ls.forEach((l, i) => {
    const o = JSON.parse(l);
    const own = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'schemas', `${o.kind}.schema.json`), 'utf8'));
    assert.deepEqual(validate(own, o), [], o.kind);
    assert.deepEqual(validate(SCHEMA, o), [], o.kind);
    assert.equal(o.kind, SEVEN[i]);
    assert.equal(o.family, 'local');
    assert.equal(o.source, 'never-twice');
    assert.match(o.actor_id, /^m-[0-9a-f]{16}$/);
    assert.deepEqual(Object.keys(o.payload), Object.keys(FIXTURE[o.kind]), 'payload keys are exactly those of the catalogue');
  });
  assert.equal(new Set(ls.map((l) => JSON.parse(l).actor_id)).size, 1, 'one actor id per machine');
});

test('the file holds none of the paths, file names or need text of the run; the need is only its 16-hex key', () => {
  const d = dataDir();
  const need = 'retry the invoices call with secret-token-xyz';
  const secrets = ['/home/me/proj/invoices/backoff.ts', 'backoff.ts', 'invoices', 'secret-token-xyz', 'retry the'];
  wr(d, 'reuse_check.completed', { need_key: needKey(need), hit_count: 1, top_tier: 'keyword', shelf_age_days: null, capability_ids: [] });
  // anything that would carry a path or text is refused
  assert.equal(wr(d, 'reuse_check.completed', { need_key: need, hit_count: 1, top_tier: 'keyword', shelf_age_days: null, capability_ids: [] }).refused, true);
  assert.equal(wr(d, 'module.reused', { need_key: needKey(need), source: 'own', package_id: '/home/me/proj/invoices/backoff.ts', version: null }).refused, true);
  assert.equal(wr(d, 'module.reused', { need_key: needKey(need), source: 'own', package_id: 'C:\\proj\\x', version: null }).refused, true);
  assert.equal(wr(d, 'reuse_check.completed', { need_key: needKey(need), hit_count: 1, top_tier: 'keyword', shelf_age_days: null, capability_ids: ['/etc/passwd'] }).refused, true);
  assert.equal(wr(d, 'reuse_check.completed', Object.assign(clone(FIXTURE['reuse_check.completed']), { need: need })).refused, true, 'an extra payload key fails');
  const text = fs.readFileSync(eventsFile(d), 'utf8');
  for (const s of secrets) assert.ok(!text.includes(s), `the file contains ${s}`);
  assert.equal(lines(d).length, 1);
  assert.equal(needKey(need).length, 16);
  assert.equal(needKey('  Retry   WITH backoff '), needKey('retry with backoff'));
});

test('a fixture file past 5 MB is closed as events-<n>.jsonl and a new file starts; the four numbers equal those of one big file', () => {
  const d = dataDir();
  const one = dataDir();
  // fill events.jsonl with valid lines to just past 5 MB
  const filler = JSON.stringify({ id: 'evt-0000000000000000', kind: 'shelf.refreshed', family: 'local', actor_type: 'human', actor_id: 'm-0000000000000000', occurred_at: '2026-11-20T10:00:00.000Z', source: 'never-twice', idempotency_key: 'f', payload: { result: 'ok', index_version: null, package_count: null } });
  const lineOf = (i) => JSON.stringify(Object.assign(JSON.parse(filler), { idempotency_key: `f${i}` })) + '\n';
  const chunk = lineOf(1).repeat(Math.ceil((MAX_FILE_BYTES + 1000) / lineOf(1).length));
  fs.writeFileSync(eventsFile(d), chunk);
  assert.ok(fs.statSync(eventsFile(d)).size > MAX_FILE_BYTES);
  const before = fs.readFileSync(eventsFile(d));
  const script = (dir, i0) => {
    wr(dir, 'reuse_check.completed', Object.assign(clone(FIXTURE['reuse_check.completed']), { need_key: KEY_A, hit_count: 2 }), i0 + 0);
    wr(dir, 'module.reused', { need_key: KEY_A, source: 'shelf', package_id: 'rate-limiter', version: null }, i0 + 1);
    wr(dir, 'reuse_check.completed', Object.assign(clone(FIXTURE['reuse_check.completed']), { need_key: KEY_C, hit_count: 0 }), i0 + 2);
    wr(dir, 'module.publish_prepared', FIXTURE['module.publish_prepared'], i0 + 3);
  };
  script(d, 0);
  assert.deepEqual(eventFiles(d), ['events-1.jsonl', 'events.jsonl']);
  assert.ok(fs.readFileSync(path.join(d, 'events-1.jsonl')).equals(before), 'the closed file is byte-identical to what was there');
  assert.equal(lines(d).length, 4, 'the new file holds the new lines');
  script(one, 0); // the same four lines in one file
  assert.deepEqual(eventFiles(one), ['events.jsonl']);
  const big = deriveCounters(readEvents(one));
  assert.deepEqual(deriveCounters(readEvents(d)), big, 'rotated and one file give the same four numbers');
  assert.equal(big.n1.runs, 2);
});

test('rotation numbers go up: events-1, events-2; a small cap rotates the same way', () => {
  const d = dataDir();
  for (let i = 0; i < 6; i += 1) wr(d, 'shelf.refreshed', FIXTURE['shelf.refreshed'], i, { maxBytes: 700 });
  const files = eventFiles(d);
  assert.ok(files.length >= 3 && files[files.length - 1] === 'events.jsonl' && files[0] === 'events-1.jsonl' && files[1] === 'events-2.jsonl', files.join());
  assert.equal(readEvents(d).length, 6);
  for (const f of files) assert.ok(fs.statSync(path.join(d, f)).size <= 700 + 10);
});

test('writing the same event twice leaves one line; a different key writes a second line', () => {
  const d = dataDir();
  const a = writeEvent('module.fetched', FIXTURE['module.fetched'], { dataDir: d, now: T0, idempotencyKey: 'feature-1:fetch' });
  const b = writeEvent('module.fetched', FIXTURE['module.fetched'], { dataDir: d, now: T0 + 5000, idempotencyKey: 'feature-1:fetch' });
  assert.equal(a.written, true);
  assert.deepEqual([b.ok, b.written, b.duplicate], [true, false, true]);
  assert.equal(lines(d).length, 1);
  writeEvent('module.fetched', FIXTURE['module.fetched'], { dataDir: d, now: T0, idempotencyKey: 'feature-1:fetch-2' });
  assert.equal(lines(d).length, 2);
  // the key is found in a closed file too
  const e = dataDir();
  writeEvent('shelf.refreshed', FIXTURE['shelf.refreshed'], { dataDir: e, now: T0, idempotencyKey: 'k1', maxBytes: 100 });
  writeEvent('shelf.refreshed', FIXTURE['shelf.refreshed'], { dataDir: e, now: T0, idempotencyKey: 'k2', maxBytes: 100 });
  assert.equal(writeEvent('shelf.refreshed', FIXTURE['shelf.refreshed'], { dataDir: e, now: T0, idempotencyKey: 'k1', maxBytes: 100 }).duplicate, true);
  assert.equal(readEvents(e).length, 2);
});

test('after two scripted runs the first run\'s lines are byte-identical at the start of the file; the file is only appended to', () => {
  const d = dataDir();
  scriptedPath(d, T0);
  const first = fs.readFileSync(eventsFile(d));
  scriptedPath(d, T0 + DAY);
  const both = fs.readFileSync(eventsFile(d));
  assert.ok(both.length > first.length);
  assert.ok(both.slice(0, first.length).equals(first));
  assert.equal(lines(d).length, 14);
});

test('a failed write never blocks the check: no throw, ok false, with an unusable or read-only data folder', (t) => {
  const d = dataDir();
  const blocker = path.join(d, 'a-file');
  fs.writeFileSync(blocker, 'x');
  const r = writeEvent('shelf.refreshed', FIXTURE['shelf.refreshed'], { dataDir: path.join(blocker, 'sub'), now: T0, idempotencyKey: 'k' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'write-failed');
  assert.deepEqual(readEvents(path.join(blocker, 'sub')), []);
  assert.deepEqual(readEvents(path.join(d, 'nothing-here')), []);
  if (typeof process.getuid === 'function' && process.getuid() === 0) return t.skip('running as root: the read-only folder case is not testable here (CI runs the suite as an unprivileged user)');
  const ro = dataDir();
  scriptedPath(ro);
  const before = fs.readFileSync(eventsFile(ro));
  fs.chmodSync(eventsFile(ro), 0o444);
  fs.chmodSync(ro, 0o555);
  try {
    const w = writeEvent('shelf.refreshed', FIXTURE['shelf.refreshed'], { dataDir: ro, now: T0, idempotencyKey: 'new-key' });
    assert.equal(w.ok, false);
    assert.ok(fs.readFileSync(eventsFile(ro)).equals(before));
  } finally {
    fs.chmodSync(ro, 0o755);
    fs.chmodSync(eventsFile(ro), 0o644);
  }
});

test('a scripted run of check, choose (reuse), end, refresh, get and prepare appends exactly seven lines, one of each kind, in order', () => {
  const d = dataDir();
  const rs = scriptedPath(d);
  assert.ok(rs.every((r) => r.ok && r.written));
  assert.deepEqual(readEvents(d).map((e) => e.kind), SEVEN);
  assert.equal(lines(d).length, 7);
  // run again with the same keys: nothing more is written (each action writes its event once)
  scriptedPath(d);
  assert.equal(lines(d).length, 7);
});

test('a check with zero hits appends one reuse_check.completed with hit_count 0', () => {
  const d = dataDir();
  const r = writeEvent('reuse_check.completed', { need_key: KEY_C, hit_count: 0, top_tier: 'none', shelf_age_days: null, capability_ids: [] }, { dataDir: d, now: T0, idempotencyKey: 'f1:completed' });
  assert.equal(r.written, true);
  const ev = readEvents(d);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].payload.hit_count, 0);
});

test('a after a scripted run of 3 searches (2 find, 1 reused) and 1 prepared publish the counters show N1=2 of 3, N2=1 of 2, N4=1', () => {
  const d = dataDir();
  const comp = (key, hits, i) => wr(d, 'reuse_check.completed', { need_key: key, hit_count: hits, top_tier: hits ? 'keyword' : 'none', shelf_age_days: null, capability_ids: [] }, i);
  comp(KEY_A, 2, 0);
  wr(d, 'module.reused', { need_key: KEY_A, source: 'shelf', package_id: 'rate-limiter', version: null }, 1);
  wr(d, 'module.reused', { need_key: KEY_A, source: 'shelf', package_id: 'rate-limiter', version: null }, 2); // choosing again is not a second reuse
  comp(KEY_B, 1, 3);
  comp(KEY_C, 0, 4);
  wr(d, 'module.publish_prepared', FIXTURE['module.publish_prepared'], 5);
  wr(d, 'module.publish_prepared', Object.assign(clone(FIXTURE['module.publish_prepared']), { result: 'refused', finding_count: 2 }), 6); // refused is not prepared
  const s = deriveCounters(readEvents(d));
  assert.deepEqual(s.n1, { finds: 2, runs: 3 });
  assert.deepEqual(s.n2, { reused: 1, finds: 2 });
  assert.deepEqual(s.n4, { publishes: 1 });
  assert.deepEqual(summarize(loadCounters(d)), s);
});

test('a N3: the first search day, and a return 1 to 7 days later', () => {
  const d = dataDir();
  const comp = (i, dayOffset) => wr(d, 'reuse_check.completed', { need_key: KEY_A, hit_count: 1, top_tier: 'exact', shelf_age_days: null, capability_ids: [] }, i, { now: T0 + dayOffset * DAY });
  comp(0, 0);
  assert.deepEqual(deriveCounters(readEvents(d)).n3, { firstRunDay: '2026-11-23', returnedWithinWeek: false });
  comp(1, 0);
  assert.equal(deriveCounters(readEvents(d)).n3.returnedWithinWeek, false, 'the same day is not a return');
  comp(2, 9);
  assert.equal(deriveCounters(readEvents(d)).n3.returnedWithinWeek, false, 'day 9 is not within a week');
  comp(3, 7);
  assert.equal(deriveCounters(readEvents(d)).n3.returnedWithinWeek, true);
});

test('b after the scripted run, delete counters.json: the next read rebuilds it from events.jsonl and the four numbers are the same', () => {
  const d = dataDir();
  const comp = (key, hits, i) => wr(d, 'reuse_check.completed', { need_key: key, hit_count: hits, top_tier: 'none', shelf_age_days: null, capability_ids: [] }, i);
  comp(KEY_A, 2, 0);
  wr(d, 'module.reused', { need_key: KEY_A, source: 'shelf', package_id: 'rate-limiter', version: null }, 1);
  comp(KEY_B, 1, 2);
  comp(KEY_C, 0, 3);
  wr(d, 'module.publish_prepared', FIXTURE['module.publish_prepared'], 4);
  const cache = path.join(d, 'counters.json');
  const first = summarize(loadCounters(d));
  assert.ok(fs.existsSync(cache), 'the read writes the cache');
  const text = fs.readFileSync(cache, 'utf8');
  fs.unlinkSync(cache);
  const again = summarize(loadCounters(d));
  assert.deepEqual(again, first);
  assert.ok(fs.existsSync(cache), 'rebuilt');
  assert.equal(fs.readFileSync(cache, 'utf8'), text);
  // a stale cache is not believed: the log wins
  fs.writeFileSync(cache, JSON.stringify({ version: 1, runs: 99, finds: 99, reused: 99, publishes: 99, firstRunDay: '2020-01-01', runDays: [], reusedKeys: [] }));
  assert.deepEqual(summarize(loadCounters(d)), first);
  assert.deepEqual(first.n1, { finds: 2, runs: 3 });
});

test('readEvents skips a torn or foreign line and keeps the rest', () => {
  const d = dataDir();
  scriptedPath(d);
  fs.appendFileSync(eventsFile(d), '{"kind":"receipt.shown"}\nnot json\n{"kind":"module.fetched"');
  assert.deepEqual(readEvents(d).map((e) => e.kind), SEVEN);
});

test('the events and counters code imports no network or model module and the writer has no other write call than append', () => {
  for (const f of ['lib/events/log.js', 'lib/events/validate.js', 'lib/events/index.js', 'lib/counters/derive.js']) {
    const src = fs.readFileSync(path.join(PLUGIN, f), 'utf8');
    for (const bad of ['node:http', 'node:https', 'node:net', 'node:dns', 'node:child_process', 'fetch(', 'WebSocket', 'sendBeacon']) assert.ok(!src.includes(bad), `${f} contains ${bad}`);
  }
  const log = fs.readFileSync(path.join(PLUGIN, 'lib/events/log.js'), 'utf8');
  assert.ok(!/writeFileSync\([^)]*EVENTS_FILE/.test(log));
  assert.equal((log.match(/appendFileSync/g) || []).length, 1, 'one append call');
});
