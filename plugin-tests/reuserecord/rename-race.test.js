// 0.2.1: two writers that put a record onto the SAME name never overwrite each other: the first one stays, the second is refused (EEXIST), one intact record is left.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { copyAtomic } from '../../plugin/lib/reuserecord/folders.js';
import { tmpDir } from '../search/helpers.js';

test('RENAME RACE a second copy onto an existing record name is refused with EEXIST and the first record stays byte for byte', () => {
  const d = tmpDir('nt-race'); const a = path.join(d, 'a.src'); const b = path.join(d, 'b.src'); fs.writeFileSync(a, 'first\n'); fs.writeFileSync(b, 'second\n');
  copyAtomic(a, d, 'x.reuse.yaml', Buffer.from('first\n'));
  assert.throws(() => copyAtomic(b, d, 'x.reuse.yaml', Buffer.from('second\n')), (e) => e.code === 'EEXIST');
  assert.equal(fs.readFileSync(path.join(d, 'x.reuse.yaml'), 'utf8'), 'first\n');
  assert.deepEqual(fs.readdirSync(d).filter((n) => /tmp-\d+$/.test(n)), [], 'no temp file is left');
});
test('RENAME RACE eight processes copy different records onto one name at once: exactly one wins, the file is that one intact, nothing is lost or mixed', async () => {
  const d = tmpDir('nt-race'); const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../plugin/lib/reuserecord/folders.js');
  const payload = (i) => `writer ${i}\n${String(i).repeat(200000)}\n`;
  for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(d, `src${i}`), payload(i));
  const run = (i) => new Promise((resolve) => {
    const code = `const { copyAtomic } = await import(${JSON.stringify(mod)}); const fs = await import('node:fs'); const src = ${JSON.stringify(path.join(d, 'src' + i))}; try { copyAtomic(src, ${JSON.stringify(d)}, 'x.reuse.yaml', fs.readFileSync(src)); console.log('won'); } catch (e) { console.log(e.code || 'error'); }`;
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { PATH: process.env.PATH } });
    let out = ''; c.stdout.on('data', (x) => { out += x; }); c.on('close', () => resolve(out.trim()));
  });
  const results = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(run));
  assert.equal(results.filter((r) => r === 'won').length, 1, results.join(','));
  assert.ok(results.filter((r) => r !== 'won').every((r) => r === 'EEXIST'), results.join(','));
  const text = fs.readFileSync(path.join(d, 'x.reuse.yaml'), 'utf8');
  assert.ok([0, 1, 2, 3, 4, 5, 6, 7].some((i) => text === payload(i)), 'the record is one writer\'s, intact');
  assert.deepEqual(fs.readdirSync(d).filter((n) => /tmp-\d+$/.test(n)), [], 'no temp file is left');
});
