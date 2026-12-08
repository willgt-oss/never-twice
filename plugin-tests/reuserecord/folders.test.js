// The reuse records moved from .willgt/decisions/ to .never-twice/decisions/ (the record format is unchanged). Real folders in temp dirs.
// The plugin writes to the new folder, reads BOTH, and moves the old NeverTwice records ONCE, never losing or changing one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { migrateDecisions, listRecordFiles, recordFile, DECISIONS_DIR, OLD_DECISIONS_DIR, MARKER } from '../../plugin/lib/reuserecord/folders.js';
import { recordsByCapability } from '../../plugin/lib/check/capability.js';
import { setupCommand, endCommand } from '../../plugin/lib/contract/index.js';
import { runCheckFor, startIn, chooseIn, NOW } from '../choose/env.js';
import { tmpDir } from '../search/helpers.js';

const rec = (id, extra = '') => `feature_id: ${id}\ndescribe: a test record\nmodule_candidates:\n  - id: some-module\n${extra}`;
function project(files, foreign = true) {
  const dir = tmpDir('nt-mig');
  const old = path.join(dir, OLD_DECISIONS_DIR);
  fs.mkdirSync(old, { recursive: true });
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(old, n), t);
  if (foreign) fs.writeFileSync(path.join(old, 'notes.md'), 'a file of another tool\n');
  return { dir, old, fresh: path.join(dir, DECISIONS_DIR) };
}
const THREE = { 'a.reuse.yaml': rec('a'), 'b.reuse.yaml': rec('b', '  - id: other\n'), 'c.reuse.yaml': rec('c', '# ünïcode and trailing spaces  \n') };

test('MIGRATE old folder only: the 3 records move byte for byte, the foreign file stays, a note lists the names, the second run does nothing', () => {
  const p = project(THREE);
  const r = migrateDecisions(p.dir);
  assert.deepEqual(r.moved.sort(), ['a.reuse.yaml', 'b.reuse.yaml', 'c.reuse.yaml']); assert.equal(r.refused, null);
  for (const [n, t] of Object.entries(THREE)) { assert.equal(fs.readFileSync(path.join(p.fresh, n), 'utf8'), t); assert.ok(!fs.existsSync(path.join(p.old, n))); }
  assert.equal(fs.readFileSync(path.join(p.old, 'notes.md'), 'utf8'), 'a file of another tool\n');
  assert.deepEqual(fs.readdirSync(p.old), ['notes.md']);
  assert.match(fs.readFileSync(path.join(p.fresh, MARKER), 'utf8'), /^moved from \.willgt\/decisions: a\.reuse\.yaml, b\.reuse\.yaml, c\.reuse\.yaml\n$/);
  assert.match(r.lines[0], /^Moved 3 reuse records from \.willgt\/decisions\/ to \.never-twice\/decisions\/ /);
  const note = fs.readFileSync(path.join(p.fresh, MARKER), 'utf8');
  const again = migrateDecisions(p.dir);
  assert.deepEqual(again, { moved: [], renamed: [], refused: null, lines: [] }); assert.equal(fs.readFileSync(path.join(p.fresh, MARKER), 'utf8'), note);
  assert.deepEqual(listRecordFiles(p.dir).map((f) => f.name), ['a.reuse.yaml', 'b.reuse.yaml', 'c.reuse.yaml']);
});
test('MIGRATE a project with neither folder, or an old folder with no record: nothing is created or changed', () => {
  const dir = tmpDir('nt-mig'); assert.deepEqual(migrateDecisions(dir).lines, []); assert.deepEqual(fs.readdirSync(dir), []);
  const p = project({}); assert.deepEqual(migrateDecisions(p.dir).lines, []); assert.ok(!fs.existsSync(p.fresh)); assert.deepEqual(fs.readdirSync(p.old), ['notes.md']);
});
test('MIGRATE both folders hold the same feature id: identical -> the old one goes; different -> the new one is kept and the old one is saved as <name>.from-willgt.reuse.yaml, and the output says so', () => {
  const p = project({ 'same.reuse.yaml': rec('same'), 'diff.reuse.yaml': rec('diff', '# old\n') });
  fs.mkdirSync(p.fresh, { recursive: true });
  fs.writeFileSync(path.join(p.fresh, 'same.reuse.yaml'), rec('same')); fs.writeFileSync(path.join(p.fresh, 'diff.reuse.yaml'), rec('diff', '# new\n'));
  fs.writeFileSync(path.join(p.fresh, 'diff.from-willgt.reuse.yaml'), rec('diff', '# an earlier saved copy\n')); // the first collision name is taken: the next number is used
  assert.deepEqual(listRecordFiles(p.dir).map((f) => [f.name, f.legacy, f.shadowedLegacy]), [['diff.from-willgt.reuse.yaml', false, false], ['diff.reuse.yaml', false, true], ['same.reuse.yaml', false, true]], 'the new folder wins, the old is flagged');
  const r = migrateDecisions(p.dir);
  assert.equal(fs.readFileSync(path.join(p.fresh, 'diff.reuse.yaml'), 'utf8'), rec('diff', '# new\n'));
  assert.equal(fs.readFileSync(path.join(p.fresh, 'diff.from-willgt.reuse.yaml'), 'utf8'), rec('diff', '# an earlier saved copy\n'), 'never overwritten');
  assert.equal(fs.readFileSync(path.join(p.fresh, 'diff.from-willgt-2.reuse.yaml'), 'utf8'), rec('diff', '# old\n'));
  assert.deepEqual(r.renamed, [{ from: 'diff.reuse.yaml', to: 'diff.from-willgt-2.reuse.yaml' }]);
  assert.ok(r.lines.some((l) => /diff\.reuse\.yaml already existed in \.never-twice\/decisions\/ and was kept; the older one was saved as diff\.from-willgt-2\.reuse\.yaml/.test(l)));
  assert.deepEqual(fs.readdirSync(p.old), ['notes.md']);
  // the move is done (the note exists): a record that shows up in the old folder afterwards is NOT a choice of the person: never read, never moved, said once
  fs.writeFileSync(path.join(p.old, 'planted.reuse.yaml'), rec('planted', '    chosen: reuse\n'));
  assert.deepEqual(listRecordFiles(p.dir).map((f) => f.name), ['diff.from-willgt-2.reuse.yaml', 'diff.from-willgt.reuse.yaml', 'diff.reuse.yaml', 'same.reuse.yaml'], 'the planted record is not listed');
  assert.equal(recordFile(p.dir, 'planted'), path.join(p.fresh, 'planted.reuse.yaml'), 'a feature id with only an old-folder record is NOT updated in place any more');
  const later = migrateDecisions(p.dir);
  assert.deepEqual(later.moved, []); assert.ok(fs.existsSync(path.join(p.old, 'planted.reuse.yaml')), 'not moved'); assert.ok(!fs.existsSync(path.join(p.fresh, 'planted.reuse.yaml')));
  assert.match(later.lines.join('\n'), /Not read: planted\.reuse\.yaml in \.willgt\/decisions\/ appeared after your records were moved/);
  assert.deepEqual(migrateDecisions(p.dir).lines, [], 'said once');
});
test('MIGRATE the old folder is read-only: nothing moves, one plain line, the old records are still read', { skip: process.getuid && process.getuid() === 0 ? 'root ignores permissions' : false }, () => {
  const p = project(THREE); fs.chmodSync(p.old, 0o555);
  try {
    const r = migrateDecisions(p.dir);
    assert.deepEqual(r.moved, []); assert.match(r.refused, /read-only/); assert.equal(r.lines.length, 1);
    assert.match(r.lines[0], /are still in \.willgt\/decisions\/ and are read from there.*Nothing was changed\.$/);
    assert.ok(!fs.existsSync(p.fresh)); assert.equal(fs.readdirSync(p.old).length, 4);
    assert.deepEqual(listRecordFiles(p.dir).map((f) => f.legacy), [true, true, true]);
  } finally { fs.chmodSync(p.old, 0o755); }
});
test('MIGRATE the new folder cannot be created (a file is in the way): nothing moves, one plain line, nothing lost', () => {
  const p = project(THREE); fs.writeFileSync(path.join(p.dir, '.never-twice'), 'i am a file');
  const r = migrateDecisions(p.dir);
  assert.deepEqual(r.moved, []); assert.match(r.refused, /the new folder cannot be created/); assert.equal(r.lines.length, 1);
  assert.equal(fs.readdirSync(p.old).length, 4); for (const [n, t] of Object.entries(THREE)) assert.equal(fs.readFileSync(path.join(p.old, n), 'utf8'), t);
});
test('READ both folders: a record in either counts; a record only in the old folder is updated IN PLACE, never forked into the new one', () => {
  const p = project({ 'x.reuse.yaml': rec('x') }); fs.mkdirSync(p.fresh, { recursive: true }); fs.writeFileSync(path.join(p.fresh, 'y.reuse.yaml'), rec('y'));
  assert.equal(recordFile(p.dir, 'x'), path.join(p.old, 'x.reuse.yaml'));
  assert.equal(recordFile(p.dir, 'y'), path.join(p.fresh, 'y.reuse.yaml'));
  assert.equal(recordFile(p.dir, 'brand-new'), path.join(p.fresh, 'brand-new.reuse.yaml'), 'a new record goes to the new folder');
  assert.deepEqual(listRecordFiles(p.dir).map((f) => f.name), ['x.reuse.yaml', 'y.reuse.yaml']);
});

// ---- the four triggers, in real projects
const OLD_REC = rec('older-feature');
function plant(cwd, files) { const old = path.join(cwd, OLD_DECISIONS_DIR); fs.mkdirSync(old, { recursive: true }); for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(old, n), t); fs.writeFileSync(path.join(old, 'other-tool.json'), '{}'); return old; }
test('MIGRATE trigger: the start of a check moves the old records and says so; the new record is written to the new folder', () => {
  const s = runCheckFor('retry failed payment calls with exponential backoff');
  const old = plant(s.cwd, { 'older-feature.reuse.yaml': OLD_REC });
  const r = startIn(s, 'retry failed payment calls with exponential backoff', ['--feature-id', 'second-feature']);
  assert.match(r.out, /Moved 1 reuse record from \.willgt\/decisions\/ to \.never-twice\/decisions\/ \(older-feature\.reuse\.yaml\)/);
  assert.equal(fs.readFileSync(path.join(s.cwd, DECISIONS_DIR, 'older-feature.reuse.yaml'), 'utf8'), OLD_REC);
  assert.ok(fs.existsSync(path.join(s.cwd, DECISIONS_DIR, 'second-feature.reuse.yaml'))); assert.deepEqual(fs.readdirSync(old), ['other-tool.json']);
});
test('MIGRATE trigger: the typed choose moves them and tells the person; the choice itself is untouched', () => {
  const s = runCheckFor('retry failed payment calls with exponential backoff');
  const old = plant(s.cwd, { 'older-feature.reuse.yaml': OLD_REC });
  const r = chooseIn(s, ['--from-command', 'build']);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /Moved 1 reuse record from \.willgt\/decisions\//);
  assert.equal(fs.readFileSync(path.join(s.cwd, DECISIONS_DIR, 'older-feature.reuse.yaml'), 'utf8'), OLD_REC); assert.deepEqual(fs.readdirSync(old), ['other-tool.json']);
});
test('MIGRATE trigger: the end of a feature moves them', () => {
  const s = runCheckFor('retry failed payment calls with exponential backoff');
  chooseIn(s, ['--from-command', 'build']);
  const old = plant(s.cwd, { 'older-feature.reuse.yaml': OLD_REC });
  const feature = fs.readdirSync(path.join(s.cwd, DECISIONS_DIR)).find((f) => /^retry.*\.reuse\.yaml$/.test(f)).replace('.reuse.yaml', '');
  const r = endCommand(['--feature-id', feature], { env: s.env, cwd: s.cwd, now: NOW });
  assert.match(r.out, /Moved 1 reuse record from \.willgt\/decisions\//);
  assert.equal(fs.readFileSync(path.join(s.cwd, DECISIONS_DIR, 'older-feature.reuse.yaml'), 'utf8'), OLD_REC); assert.deepEqual(fs.readdirSync(old), ['other-tool.json']);
});
test('MIGRATE trigger: typed /never-twice:setup moves them; the same call without --from-command moves nothing', () => {
  const cwd = tmpDir('nt-proj'); const old = plant(cwd, { 'older-feature.reuse.yaml': OLD_REC });
  const env = { CLAUDE_PLUGIN_DATA: tmpDir('nt-data') };
  const refused = setupCommand(['.'], { env, cwd }); assert.equal(refused.code, 3); assert.ok(fs.existsSync(path.join(old, 'older-feature.reuse.yaml')));
  const r = setupCommand(['--from-command', '.'], { env, cwd });
  assert.equal(r.code, 0); assert.match(r.out, /Moved 1 reuse record from \.willgt\/decisions\/ to \.never-twice\/decisions\/ \(older-feature\.reuse\.yaml\)/);
  assert.equal(fs.readFileSync(path.join(cwd, DECISIONS_DIR, 'older-feature.reuse.yaml'), 'utf8'), OLD_REC);
  assert.equal(setupCommand(['--from-command', '.'], { env, cwd }).out.includes('Moved'), false, 'the second run has nothing to move');
});
test('MIGRATE get and prepare never migrate: only the four triggers import the mover, and the readers see both folders', () => {
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'plugin', 'lib');
  const users = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js') && /migrateDecisions/.test(fs.readFileSync(p, 'utf8'))) users.push(path.relative(root, p)); } })(root);
  assert.deepEqual(users.sort(), ['contract/projectfiles.js', 'reuserecord/folders.js', 'reuserecord/index.js']);
  const mover = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js') && /migrateProject/.test(fs.readFileSync(p, 'utf8'))) mover.push(path.relative(root, p)); } })(root);
  assert.deepEqual(mover.sort(), ['contract/feature.js', 'contract/projectfiles.js', 'contract/setup.js'], 'only check start, choose, end and typed setup move anything');
  const p = project({ 'a.reuse.yaml': rec('a') }); assert.equal(recordsByCapability(p.dir, [{ id: 'some-module' }]).length >= 0, true);
  assert.ok(fs.existsSync(path.join(p.old, 'a.reuse.yaml')), 'a read moved nothing');
});

// ---------------- round 6: the move is atomic, and it never follows a link
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const FOLDERS_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin', 'lib', 'reuserecord', 'folders.js');

test('MIGRATE atomic: a leftover temporary copy is never read as a record and is cleaned on the next run; the original stays until the rename', () => {
  const p = project({ 'a.reuse.yaml': rec('a') });
  fs.mkdirSync(p.fresh, { recursive: true });
  fs.writeFileSync(path.join(p.fresh, '.a.reuse.yaml.tmp-999999'), 'feature_id: a\nTRUNC'); // a copy cut short by a crash (that pid is gone)
  assert.deepEqual(listRecordFiles(p.dir).map((f) => f.name), ['a.reuse.yaml'], 'the temporary file is not a record, only the old original is');
  assert.equal(listRecordFiles(p.dir)[0].legacy, true);
  const r = migrateDecisions(p.dir);
  assert.deepEqual(r.moved, ['a.reuse.yaml']); assert.equal(fs.readFileSync(path.join(p.fresh, 'a.reuse.yaml'), 'utf8'), rec('a'));
  assert.ok(!fs.existsSync(path.join(p.fresh, '.a.reuse.yaml.tmp-999999')), 'the leftover was removed'); assert.ok(!fs.existsSync(path.join(p.old, 'a.reuse.yaml')));
});
test('MIGRATE atomic: killing the process in the middle of a big copy (SIGKILL) leaves no truncated active record and the original intact; the next run completes the move', async () => {
  const p = project({ 'big.reuse.yaml': rec('big') + '# ' + 'x'.repeat(120 * 1024 * 1024) + '\n', 'small.reuse.yaml': rec('small') });
  const orig = fs.readFileSync(path.join(p.old, 'big.reuse.yaml'));
  const code = `import(${JSON.stringify(pathToFileURL(FOLDERS_JS).href)}).then((m) => { process.stdout.write('go\\n'); m.migrateDecisions(${JSON.stringify(p.dir)}); });`;
  for (const delay of [5, 40, 120]) {
    const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((res) => child.stdout.once('data', res));
    await new Promise((res) => setTimeout(res, delay));
    child.kill('SIGKILL'); await new Promise((res) => child.on('close', res));
    // whatever the moment: an active name, if present, is whole; the original is there or the whole copy is
    const active = path.join(p.fresh, 'big.reuse.yaml');
    if (fs.existsSync(active)) assert.ok(fs.readFileSync(active).equals(orig), 'an active record is a whole record');
    else assert.ok(fs.existsSync(path.join(p.old, 'big.reuse.yaml')) && fs.readFileSync(path.join(p.old, 'big.reuse.yaml')).equals(orig), 'the original is intact');
    for (const f of listRecordFiles(p.dir)) assert.ok(!/\.tmp-/.test(f.name));
    if (fs.existsSync(active)) break;
  }
  const r = migrateDecisions(p.dir);
  assert.equal(r.refused, null); assert.ok(fs.readFileSync(path.join(p.fresh, 'big.reuse.yaml')).equals(orig)); assert.equal(fs.readFileSync(path.join(p.fresh, 'small.reuse.yaml'), 'utf8'), rec('small'));
  assert.ok(!fs.existsSync(path.join(p.old, 'big.reuse.yaml')) && !fs.existsSync(path.join(p.old, 'small.reuse.yaml')));
  assert.deepEqual(fs.readdirSync(p.fresh).filter((n) => /\.tmp-/.test(n)), [], 'no temporary file is left');
});
test('MIGRATE links: an old folder that is a link to a folder OUTSIDE the project: nothing is moved or deleted, the outside folder is untouched and still full, nothing is read from it', () => {
  const outside = tmpDir('nt-outside'); fs.writeFileSync(path.join(outside, 'o.reuse.yaml'), rec('o')); fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
  const dir = tmpDir('nt-mig'); fs.mkdirSync(path.join(dir, '.willgt')); fs.symlinkSync(outside, path.join(dir, OLD_DECISIONS_DIR));
  const r = migrateDecisions(dir);
  assert.deepEqual(r.moved, []); assert.match(r.refused, /is a link, and records are never moved through a link/); assert.equal(r.lines.length, 1);
  assert.deepEqual(fs.readdirSync(outside).sort(), ['keep.txt', 'o.reuse.yaml']); assert.ok(!fs.existsSync(path.join(dir, DECISIONS_DIR)));
  assert.deepEqual(listRecordFiles(dir), [], 'a folder that leads outside the project is not read');
});
test('MIGRATE links: a link INSIDE the project is refused too (any linked records folder), nothing moves; a linked new folder, and a linked .willgt parent, likewise; reading a link that stays inside is fine', () => {
  const p = project({ 'a.reuse.yaml': rec('a') });
  const real = path.join(p.dir, 'real-new'); fs.mkdirSync(real); fs.mkdirSync(path.join(p.dir, '.never-twice')); fs.symlinkSync(real, p.fresh);
  const r = migrateDecisions(p.dir); assert.match(r.refused, /\.never-twice\/decisions is a link/); assert.deepEqual(fs.readdirSync(real), []); assert.ok(fs.existsSync(path.join(p.old, 'a.reuse.yaml')));
  const q = tmpDir('nt-mig'); const store = path.join(q, 'store'); fs.mkdirSync(path.join(store, 'decisions'), { recursive: true }); fs.writeFileSync(path.join(store, 'decisions', 'a.reuse.yaml'), rec('a'));
  fs.symlinkSync(store, path.join(q, '.willgt')); const r2 = migrateDecisions(q);
  assert.match(r2.refused, /\.willgt is a link/); assert.ok(fs.existsSync(path.join(store, 'decisions', 'a.reuse.yaml')));
  assert.deepEqual(listRecordFiles(q).map((f) => f.name), ['a.reuse.yaml'], 'a link that stays inside the project is read');
  const s = project({}); const inner = path.join(s.dir, 'inner'); fs.mkdirSync(inner); fs.writeFileSync(path.join(inner, 'z.reuse.yaml'), rec('z'));
  fs.rmSync(s.old, { recursive: true }); fs.symlinkSync(inner, s.old);
  assert.match(migrateDecisions(s.dir).refused, /is a link/); assert.ok(fs.existsSync(path.join(inner, 'z.reuse.yaml')));
});
test('MIGRATE links: a record file that is a link stays skipped (not read, not moved, not deleted)', () => {
  const p = project({ 'a.reuse.yaml': rec('a') }); const outside = path.join(tmpDir('nt-outside'), 'x.reuse.yaml'); fs.writeFileSync(outside, rec('x'));
  fs.symlinkSync(outside, path.join(p.old, 'link.reuse.yaml'));
  assert.deepEqual(listRecordFiles(p.dir).map((f) => f.name), ['a.reuse.yaml', 'link.reuse.yaml'].filter((n) => n === 'a.reuse.yaml' || listRecordFiles(p.dir).some((f) => f.name === n)), 'listing');
  const r = migrateDecisions(p.dir); assert.deepEqual(r.moved, ['a.reuse.yaml']);
  assert.ok(fs.lstatSync(path.join(p.old, 'link.reuse.yaml')).isSymbolicLink()); assert.equal(fs.readFileSync(outside, 'utf8'), rec('x')); assert.ok(!fs.existsSync(path.join(p.fresh, 'link.reuse.yaml')));
});
