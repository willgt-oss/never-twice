// The stdin cap of the old-Node hook: the README says what the code does (the cap in run.sh and the number in the README are the same).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADAPTER } from '../check/env.js';

test('OLD NODE docs: the README names the exact cap run.sh uses (head -c 67108865, count > 67108864 = refused), and run.sh uses no other cap', () => {
  const run = fs.readFileSync(path.join(ADAPTER, 'bin', 'run.sh'), 'utf8');
  const readme = fs.readFileSync(path.join(ADAPTER, '..', '..', 'README.md'), 'utf8');
  const caps = [...run.matchAll(/head -c (\d+)\b/g)].map((m) => Number(m[1]));
  assert.ok(caps.includes(64 * 1024 * 1024 + 1), 'run.sh reads 64 MB');
  assert.ok(!/\bdd bs=|count=1024/.test(run.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')), 'no dd cap is left in the code');
  assert.ok(readme.includes('head -c 67108865') && /at most 64 MB/.test(readme), 'the README states the cap');
  assert.ok(!/(^|[^0-9])4 MB/.test(readme), 'the old 4 MB number is gone from the README');
});
