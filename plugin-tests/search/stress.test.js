// Stress: hostile input sizes with wall-clock and memory asserts. Bounds are loose
// enough for a slow laptop and tight enough to catch quadratic or unbounded work.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildIndex, search } from '../../plugin/lib/search/index.js';
import { tokenize } from '../../plugin/lib/search/tokenize.js';
import { tmpDir, write } from './helpers.js';

function measure(fn) {
  if (global.gc) global.gc();
  const rss0 = process.memoryUsage().rss;
  const t0 = process.hrtime.bigint();
  let peak = rss0;
  const out = fn(() => { peak = Math.max(peak, process.memoryUsage().rss); });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  peak = Math.max(peak, process.memoryUsage().rss);
  return { out, ms, rssMB: (peak - rss0) / (1024 * 1024) };
}

const report = (label, m) => console.log(`# stress ${label}: ${m.ms.toFixed(0)} ms, rss +${m.rssMB.toFixed(0)} MB`);

test('a 20,000-character single line (words, no newline) indexes and searches fast', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  const line = Array.from({ length: 4000 }, (_, i) => `word${i % 50}`).join(' ').slice(0, 20000) + ' needle phrase';
  assert.ok(line.length >= 20000);
  write(root, 'long.md', line);
  const m = measure(() => {
    buildIndex({ folders: [root], dataDir: data });
    return search('needle phrase', { dataDir: data });
  });
  report('20k-char line', m);
  assert.equal(m.out[0].kind, 'exact');
  assert.ok(m.ms < 2000, `took ${m.ms} ms`);
  assert.ok(m.rssMB < 150, `rss +${m.rssMB} MB`);
});

test('a 20,000-character line with no separators, and with only separators, stays linear', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'nosep.md', 'a'.repeat(20000));
  write(root, 'seps.md', '-'.repeat(20000));
  write(root, 'camel.md', 'aB'.repeat(10000));
  write(root, 'spaces.md', ' '.repeat(20000) + 'tail');
  const m = measure(() => {
    buildIndex({ folders: [root], dataDir: data });
    return [search('tail', { dataDir: data }), search('a'.repeat(20000), { dataDir: data }), search(' '.repeat(20000), { dataDir: data })];
  });
  report('20k pathological lines', m);
  assert.equal(path.basename(m.out[0][0].path), 'spaces.md');
  assert.deepEqual(m.out[2], []);
  assert.ok(m.ms < 2000, `took ${m.ms} ms`);
});

test('an 8 MB file is skipped without being tokenized; an 8 MB query is truncated', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'huge.md', 'needle '.repeat(Math.ceil((8 * 1024 * 1024) / 7)));
  write(root, 'small.md', 'needle here');
  const m = measure(() => {
    const built = buildIndex({ folders: [root], dataDir: data });
    const r1 = search('needle', { dataDir: data });
    const r2 = search('needle '.repeat(Math.ceil((8 * 1024 * 1024) / 7)), { dataDir: data });
    return { built, r1, r2 };
  });
  report('8MB file + 8MB query', m);
  assert.equal(m.out.built.stats.skippedLarge, 1);
  assert.deepEqual(m.out.r1.map((r) => path.basename(r.path)), ['small.md']);
  assert.ok(Array.isArray(m.out.r2));
  assert.ok(m.ms < 3000, `took ${m.ms} ms`);
  assert.ok(m.rssMB < 200, `rss +${m.rssMB} MB`);
});

test('8 MB spread over many 1 MB-or-less files is indexed within the budget', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  // 8 files of just under 1 MB, many distinct tokens each (worst case for the token map)
  for (let f = 0; f < 8; f++) {
    const parts = [];
    for (let i = 0; i < 90000; i++) parts.push(`tok${f}x${i}`);
    write(root, `f${f}.md`, parts.join(' ').slice(0, 1024 * 1024 - 1));
  }
  const m = measure(() => {
    const built = buildIndex({ folders: [root], dataDir: data });
    const res = search('tok3x777', { dataDir: data });
    return { built, res };
  });
  report('8 x ~1MB distinct tokens', m);
  assert.equal(m.out.built.stats.added, 8);
  assert.equal(m.out.res.length, 1);
  assert.ok(m.ms < 8000, `took ${m.ms} ms`);
  assert.ok(m.rssMB < 400, `rss +${m.rssMB} MB`);
  // stored tokens per file are capped, so the index file stays small
  const size = JSON.stringify(m.out.built.index).length;
  assert.ok(size < 4 * 1024 * 1024, `index ${size} bytes`);
});

test('the tokenizer honours its token budget on huge input', () => {
  const text = 'ab '.repeat(5_000_000);
  const m = measure(() => tokenize(text, { maxTokens: 1000 }));
  assert.equal(m.out.length, 1000);
  assert.ok(m.ms < 200, `took ${m.ms} ms`);
});

test('a query is capped at 32 tokens', () => {
  const root = tmpDir('nt-root');
  const data = tmpDir('nt-data');
  write(root, 'a.md', 'tail99 only here');
  buildIndex({ folders: [root], dataDir: data });
  const q = Array.from({ length: 100 }, (_, i) => `a${i}`).join(' ') + ' tail99'; // about 400 chars, under the char cap
  assert.deepEqual(search(q, { dataDir: data }), []); // tail99 is past the cap
});
