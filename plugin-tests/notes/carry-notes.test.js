// 0.2.1 carry-over QA notes: NB-6 (a read-only record folder: one plain line), NB-7 (the collision file is not a search record),
// NB-15 (four processes migrating the same records at once: all arrive once, no false alarm).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { migrateDecisions, listRecordFiles, DECISIONS_DIR, OLD_DECISIONS_DIR } from '../../plugin/lib/reuserecord/folders.js';
import { recordChoice } from '../../plugin/lib/choose/record.js';
import { createRecord } from '../../plugin/lib/reuserecord/index.js';
import { tmpDir } from '../search/helpers.js';

const rec = (id, extra = '') => `feature_id: ${id}\ndescribe: a test record\nmodule_candidates:\n  - id: some-module\n${extra}`;
const NOROOT = process.getuid && process.getuid() === 0 ? 'root ignores permissions' : false;
function project(files) {
  const dir = tmpDir('nt-carry'); const old = path.join(dir, OLD_DECISIONS_DIR); fs.mkdirSync(old, { recursive: true });
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(old, n), t);
  return { dir, old, fresh: path.join(dir, DECISIONS_DIR) };
}

test('NB-6 a read-only old record folder: writing a choice into a record that lives there fails with ONE plain line (no EACCES stack), and the record is unchanged', { skip: NOROOT }, () => {
  const NEED = 'retry failed payment calls'; const NOW = Date.parse('2026-12-01T00:00:00Z');
  const seed = tmpDir('nt-carry-seed'); const made = createRecord({ projectDir: seed, featureId: 'feat', need: NEED, hits: [], now: NOW });
  const p = project({ 'feat.reuse.yaml': fs.readFileSync(made.path, 'utf8') }); fs.chmodSync(p.old, 0o555);
  try {
    const before = fs.readFileSync(path.join(p.old, 'feat.reuse.yaml'), 'utf8');
    assert.ok(migrateDecisions(p.dir).refused, 'the move refuses');
    let err = null;
    try { recordChoice({ projectDir: p.dir, need: NEED, hits: [], choice: 'build', featureId: 'feat', now: NOW }); } catch (e) { err = e; }
    assert.ok(err, 'the write fails');
    assert.equal(err.constructor.name, 'ChooseError', `${err.constructor.name}: ${err.stack}`);
    assert.ok(!/\n|\sat \S+ \(/.test(err.message), err.message);
    assert.match(err.message, /^the reuse record cannot be written \(EACCES\)/);
    assert.equal(fs.readFileSync(path.join(p.old, 'feat.reuse.yaml'), 'utf8'), before);
    assert.deepEqual(fs.readdirSync(p.old), ['feat.reuse.yaml'], 'no temp file is left');
  } finally { fs.chmodSync(p.old, 0o755); }
});

test('NB-7 the collision file <id>.from-willgt.reuse.yaml (and -2, -3 ...) never appears in the record list that searches read; the normal record does', () => {
  const dir = tmpDir('nt-carry'); const fresh = path.join(dir, DECISIONS_DIR); fs.mkdirSync(fresh, { recursive: true });
  for (const n of ['a.reuse.yaml', 'a.from-willgt.reuse.yaml', 'a.from-willgt-2.reuse.yaml', 'b.reuse.yaml', 'c.from-willgt-note.reuse.yaml']) fs.writeFileSync(path.join(fresh, n), rec(n));
  assert.deepEqual(listRecordFiles(dir).map((f) => f.name), ['a.reuse.yaml', 'b.reuse.yaml', 'c.from-willgt-note.reuse.yaml']);
});

test('NB-15 four processes migrating the same records at once: every record arrives once, byte for byte, and no process prints a false alarm', async () => {
  const files = {}; for (let i = 0; i < 60; i++) files[`r${String(i).padStart(2, '0')}.reuse.yaml`] = rec(`r${i}`, `# ${'x'.repeat(2000 + i)}\n`);
  const p = project(files);
  const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../plugin/lib/reuserecord/folders.js');
  const code = `const { migrateDecisions } = await import(${JSON.stringify(mod)}); const r = migrateDecisions(${JSON.stringify(p.dir)}); console.log(JSON.stringify({ refused: r.refused, lines: r.lines }));`;
  const run = () => new Promise((resolve) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { PATH: process.env.PATH } });
    let out = ''; let err = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; }); c.on('close', (status) => resolve({ status, out, err }));
  });
  const rs = await Promise.all([run(), run(), run(), run()]);
  for (const r of rs) {
    assert.equal(r.status, 0, r.err); const j = JSON.parse(r.out.trim());
    assert.equal(j.refused, null, JSON.stringify(j)); assert.ok(!/could not be moved|ENOENT/.test(j.lines.join('\n')), j.lines.join('\n'));
  }
  for (const [n, t] of Object.entries(files)) { assert.equal(fs.readFileSync(path.join(p.fresh, n), 'utf8'), t, n); assert.ok(!fs.existsSync(path.join(p.old, n)), n); }
  assert.deepEqual(fs.readdirSync(p.fresh).filter((n) => n.endsWith('.reuse.yaml')).length, 60);
  assert.deepEqual(fs.readdirSync(p.fresh).filter((n) => /tmp-\d+$/.test(n)), [], 'no temp file is left');
});

test('NB-15 a peer process that moves a record between our steps (the source vanishes before the read, or before the remove) is "done", not an ENOENT alarm', () => {
  const p = project({ 'a.reuse.yaml': rec('a'), 'b.reuse.yaml': rec('b'), 'c.reuse.yaml': rec('c') });
  const real = { read: fs.readFileSync, unlink: fs.unlinkSync };
  const peerMoves = (name) => { fs.mkdirSync(p.fresh, { recursive: true }); fs.copyFileSync(path.join(p.old, name), path.join(p.fresh, name)); real.unlink(path.join(p.old, name)); };
  let readHit = false; let unlinkHit = false;
  fs.readFileSync = function (f, ...a) { if (!readHit && String(f).endsWith(path.join(OLD_DECISIONS_DIR, 'b.reuse.yaml'))) { readHit = true; peerMoves('b.reuse.yaml'); } return real.read.call(this, f, ...a); };
  fs.unlinkSync = function (f, ...a) { if (!unlinkHit && String(f).endsWith(path.join(OLD_DECISIONS_DIR, 'c.reuse.yaml'))) { unlinkHit = true; real.unlink(f); } return real.unlink.call(this, f, ...a); };
  let r;
  try { r = migrateDecisions(p.dir); } finally { fs.readFileSync = real.read; fs.unlinkSync = real.unlink; }
  assert.ok(readHit && unlinkHit, 'both races were simulated');
  assert.equal(r.refused, null, JSON.stringify(r)); assert.ok(!/could not be moved|ENOENT/.test(r.lines.join('\n')), r.lines.join('\n'));
  for (const n of ['a', 'b', 'c']) { assert.equal(fs.readFileSync(path.join(p.fresh, `${n}.reuse.yaml`), 'utf8'), rec(n)); assert.ok(!fs.existsSync(path.join(p.old, `${n}.reuse.yaml`))); }
});
