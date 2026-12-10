// 0.2.1: the keyword search ignores stop words. A need made only of stop words has no keyword hit; stop words never change the rank.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildIndex, search } from '../../plugin/lib/search/index.js';
import { meaningful, STOP_WORDS } from '../../plugin/lib/search/stopwords.js';
import { tmpDir, write } from './helpers.js';

const names = (res) => res.map((r) => path.basename(r.path));

test('STOPWORDS a need made only of stop words returns no keyword hits, even when files are full of those words', () => {
  const root = tmpDir('nt-root'); const data = tmpDir('nt-data');
  write(root, 'a.md', 'the cat and the dog went to the park for a walk, and it was the best of days');
  write(root, 'b.md', 'to be or not to be, that is the question');
  buildIndex({ folders: [root], dataDir: data });
  for (const need of ['the and of to', 'to be or', 'the', 'what is it for']) {
    const res = search(need, { dataDir: data });
    assert.deepEqual(res.filter((r) => r.kind === 'keyword'), [], need);
  }
  assert.deepEqual(meaningful(['the', 'and']), []);
});
test('STOPWORDS stop words never raise the rank: the same files, the same scores, with or without them in the need', () => {
  const root = tmpDir('nt-root'); const data = tmpDir('nt-data');
  write(root, 'a.md', 'we retry a failed call with backoff and a limit on the number of retries'); // many stop words
  write(root, 'b.md', 'backoff retry');
  write(root, 'c.md', 'the and of to for a an the the the retry');
  buildIndex({ folders: [root], dataDir: data });
  const plain = search('retry backoff', { dataDir: data });
  const padded = search('retry the backoff and of to a', { dataDir: data });
  assert.ok(plain.length >= 2 && plain.every((r) => r.kind === 'keyword'), JSON.stringify(plain.map((r) => [r.path, r.kind])));
  assert.deepEqual(names(padded), names(plain));
  assert.deepEqual(padded.map((r) => r.score), plain.map((r) => r.score));
  assert.ok(STOP_WORDS.has('the') && STOP_WORDS.has('and') && STOP_WORDS.has('of') && STOP_WORDS.has('to'));
});
test('STOPWORDS the order stays capability, exact, keyword: an exact phrase made of stop words and a word still ranks first', () => {
  const root = tmpDir('nt-root'); const data = tmpDir('nt-data');
  write(root, 'a.md', 'note on the retry of failed calls'); write(root, 'b.md', 'retry failed calls everywhere');
  buildIndex({ folders: [root], dataDir: data });
  const res = search('the retry of failed calls', { dataDir: data });
  assert.equal(path.basename(res[0].path), 'a.md'); assert.equal(res[0].kind, 'exact');
});
