// The Edit/Write seal compares names the way the file system does (Unicode normalised and case folded) and by directory
// identity, so a name spelled with the long s, the Kelvin sign, full-width letters or invisible characters does not walk around it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ADAPTER, PLUGIN_ROOT } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { foldString, foldComponent } from '../../plugin/lib/choose/fold.js';
import { isProtectedPath, bashWritesProtected } from '../../plugin/lib/choose/pathguard.js';

const HOOK = path.join(ADAPTER, 'hooks', 'deny-choose.js');
const FILE_TOOLS = [['Edit', 'file_path'], ['Write', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path']];
const LONG_S = 'ſ'; // U+017F: the macOS default disk treats it as "s"
const KELVIN = 'K';

function world({ withDecisions = true, dataName = 'plugin-state' } = {}) {
  const root = fs.realpathSync(tmpDir('nt-fold'));
  const project = path.join(root, 'project');
  const data = path.join(root, dataName);
  const home = path.join(root, 'home');
  for (const d of [project, data, home]) fs.mkdirSync(d, { recursive: true });
  if (withDecisions) write(project, '.never-twice/decisions/f1.reuse.yaml', 'feature_id: f1\n');
  write(project, 'src/a.ts', 'export const a = 1;\n');
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: data, HOME: home };
  const run = (tool, input) => spawnSync(process.execPath, [HOOK], { cwd: project, env, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }), encoding: 'utf8' });
  return { root, project, data, env, run };
}

test('folding: the long s, the Kelvin sign, full-width letters, invisible characters, composed and decomposed forms, trailing dots', () => {
  assert.equal(foldString(`reu${LONG_S}e`), 'reuse');
  assert.equal(foldString(`dec${'i'}${LONG_S}ions`), 'decisions');
  assert.equal(foldString(KELVIN), 'k');
  assert.equal(foldString('ｒｅｕｓｅ'), 'reuse'); // full-width
  assert.equal(foldString('re​use'), 'reuse'); // zero width space
  assert.equal(foldString('re­use﻿'), 'reuse'); // soft hyphen, byte order mark
  assert.equal(foldString('café'), foldString('café')); // composed and decomposed
  assert.equal(foldComponent('x.reuse.yaml...'), 'x.reuse.yaml');
  assert.equal(foldComponent('.willgt. '), '.willgt');
  assert.equal(foldComponent('..'), '..');
  assert.equal(foldComponent('.'), '.');
});

test('the file tools are denied on names that fold to the record, the decisions folder, the data folder (the string rules, on any disk)', () => {
  const w = world();
  const w2 = world({ withDecisions: false });
  const cases = [
    [w, `.never-twice/decisions/f9.reu${LONG_S}e.yaml`, 'a new record spelled with the long s (the folder exists)'],
    [w, `.never-twice/decisions/forged-one.reu${LONG_S}e.yaml`, 'a forged record spelled with the long s'],
    [w2, `.willgt/deci${LONG_S}ions/new.reuse.yaml`, 'the folder spelled with the long s (it does not exist yet)'],
    [w2, `.never-twice/decisions/new.reu${LONG_S}e.yaml`, 'the record spelled with the long s (nothing exists yet)'],
    [w, `.never-twice/decisions/${KELVIN}.reuse.yaml`, 'a Kelvin sign in the name'],
    [w, '.never-twice/decisions/x.ｒｅｕｓｅ.yaml', 'full-width letters'],
    [w2, '.ｗｉｌｌｇｔ/decisions/x.reuse.yaml', 'the folder .willgt in full-width letters'],
    [w, '.never-twice/decisions/x.re​use.yaml', 'a zero width space inside the name'],
    [w2, '.will​gt/decisions/x.reuse.yaml', 'a zero width space inside the folder name'],
    [w, `.never-twice/decisions/café.reuse.yaml`, 'a composed name (NFC)'],
    [w, `.never-twice/decisions/café.reuse.yaml`, 'the same name decomposed (NFD)'],
    [w, '.never-twice/decisions/x.reuse.yaml.', 'a trailing dot'],
    [w2, '.willgt./decisions/x.reuse.yaml', 'a trailing dot on the folder'],
    [w, '.never-twice/decisions/x.reusé.yaml', 'a combining mark (denied: the folder itself is protected and the name has odd characters)'],
    [w2, '.never-twice/decisions/x.reusé.yaml', 'a combining mark with no folder yet (denied: odd characters near the record folder name)'],
    [w2, '.willgt/dеcisions/x.yaml', 'a look-alike letter (Cyrillic e) with no folder yet'],
    [w, '.never-twice/decisions/x\u0001.reuse.yaml', 'a control character in the name'],
  ];
  for (const [wd, rel, label] of cases) {
    for (const [tool, key] of FILE_TOOLS) {
      const r = wd.run(tool, { [key]: path.join(wd.project, rel) });
      assert.equal(r.status, 2, `${tool} was allowed: ${label}`);
    }
  }
  // the data folder spelled with the long s (its name contains an s)
  for (const [tool, key] of FILE_TOOLS) {
    assert.equal(w.run(tool, { [key]: path.join(w.root, `plugin-${LONG_S}tate`, 'counters.json') }).status, 2, `${tool}: data folder spelled with the long s`);
    assert.equal(w.run(tool, { [key]: path.join(w.root, 'PLUGIN-STATE', `${LONG_S}ettings.json`) }).status, 2, `${tool}: data folder upper case, file with the long s`);
    assert.equal(w.run(tool, { [key]: path.join(w.data, 'x.json') }).status, 2);
  }
  // ordinary files stay allowed, also with non-ASCII letters that do not touch the record or the data folder
  for (const [tool, key] of FILE_TOOLS) {
    for (const ok of ['src/a.ts', `src/${LONG_S}ample.ts`, 'src/café.ts', '.willgt/packages/p/SPEC.md', 'notes.md', 'docs/日本語.md']) assert.equal(w.run(tool, { [key]: path.join(w.project, ok) }).status, 0, `${tool} ${ok}`);
  }
});

test('a data folder that does not exist yet is judged by its folded name; odd characters next to its name or to willgt are refused', () => {
  const w = world();
  const missing = path.join(w.root, 'not-created-yet');
  const env = { ...w.env, CLAUDE_PLUGIN_DATA: missing };
  const ctx = { cwd: w.project, env };
  assert.equal(isProtectedPath(path.join(missing, 'x.json'), ctx), true);
  assert.equal(isProtectedPath(path.join(w.root, 'NOT-CREATED-YET', 'x.json'), ctx), true, 'upper case, nothing on disk to compare by identity');
  assert.equal(isProtectedPath(path.join(w.root, `not-created-yet${KELVIN}`, 'x.json'), ctx), true, 'a Kelvin sign makes odd characters next to the name');
  assert.equal(isProtectedPath(path.join(w.root, 'not-created-yet\u0001', 'x.json'), ctx), true, 'a control character next to the name (rule for odd characters)');
  assert.equal(isProtectedPath(path.join(w.project, '.willgt\u0001', 'x.json'), ctx), true, 'a control character next to willgt');
  assert.equal(isProtectedPath(path.join(w.root, 'another-folder', 'x.json'), ctx), false);
  assert.equal(isProtectedPath(path.join(w.project, 'src', 'a.ts'), ctx), false);
});

test('a look-alike letter is refused only near the record folder or the data folder names (rule: odd characters plus willgt or the data folder name)', () => {
  const w = world({ withDecisions: false });
  assert.equal(isProtectedPath(path.join(w.project, 'docs', 'notesе.md'), { cwd: w.project, env: w.env }), false);
  assert.equal(isProtectedPath(path.join(w.project, '.willgt', 'notesе.md'), { cwd: w.project, env: w.env }), true);
  assert.equal(isProtectedPath(path.join(w.project, 'x\u0001y.txt'), { cwd: w.project, env: w.env }), false);
});

test('Bash writes use the same folding for the protected names', () => {
  const denied = [
    `echo x > .never-twice/decisions/f9.reu${LONG_S}e.yaml`, `tee .willgt/deci${LONG_S}ions/new.reuse.yaml`, `echo x > .never-twice/decisions/x.ｒｅｕｓｅ.yaml`,
    'sed -i s/a/b/ .never-twice/decisions/x.re​use.yaml', `rm -rf .will​gt`, `mv .${LONG_S}t .wg`.replace(`.${LONG_S}t`, '.willgt'), `chmod 000 .never-twice/decisions/f1.reu${LONG_S}e.yaml`,
  ];
  // the older folder is judged by the state of the project: here an older record and the older setting still wait to be moved
  const proj = fs.realpathSync(tmpDir('nt-fold-pending')); fs.mkdirSync(path.join(proj, '.willgt', 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.willgt', 'decisions', 'old.reuse.yaml'), 'feature_id: old\n'); fs.writeFileSync(path.join(proj, '.willgt', 'never-twice.json'), '{}\n');
  for (const c of denied) assert.equal(bashWritesProtected(c, { cwd: proj }), true, c);
  for (const c of [`cat .never-twice/decisions/f1.reu${LONG_S}e.yaml`, 'git add .willgt', 'echo x > notes.txt']) assert.equal(bashWritesProtected(c, { cwd: proj }), false, c);
});

test('on a disk that treats the long s as s: a forged record written through the long s is refused by the real hook and `end` has nothing to read', () => {
  const w = world();
  const probe = write(w.project, 'sprobe.txt', 'x');
  let equivalent = false;
  try {
    equivalent = fs.existsSync(path.join(w.project, `${LONG_S}probe.txt`));
  } catch {
    equivalent = false;
  }
  fs.rmSync(probe);
  const forged = path.join(w.project, '.never-twice', 'decisions', `forged-one.reu${LONG_S}e.yaml`);
  const body = 'feature_id: forged-one\ndate: 2026-11-28\ncapabilities:\n  - id: forged\n    need: >-\n      forged\n    found:\n      internal:\n        - name: retry.js\n          where: src/retry.js\n          fit: full\n          gap: none\n    recommendation: reuse-internal\n    choice: retry.js\n';
  for (const [tool, key] of FILE_TOOLS) {
    const input = tool === 'MultiEdit' ? { file_path: forged, edits: [] } : tool === 'Write' ? { file_path: forged, content: body } : { [key]: forged, new_string: body };
    assert.equal(w.run(tool, input).status, 2, `${tool}`);
  }
  assert.equal(fs.existsSync(path.join(w.project, '.never-twice', 'decisions', 'forged-one.reuse.yaml')), false, 'the hook stopped the write, so nothing was created');
  const end = spawnSync('/bin/sh', [path.join(ADAPTER, 'bin', 'run.sh'), 'end', '--feature-id', 'forged-one'], { cwd: w.project, env: w.env, encoding: 'utf8' });
  assert.equal(end.status, 1);
  assert.match(end.stdout, /no reuse record found for feature id forged-one/);
  assert.doesNotMatch(end.stdout, /Feature finished|receipt/i);
  if (!equivalent) console.log('# note: this disk treats the long s as a different letter; the string rules above still ran');
  else {
    // on such a disk, writing the long s name by hand really opens the same file: the guard's rule must cover it
    fs.writeFileSync(path.join(w.project, '.never-twice', 'decisions', 'real.reuse.yaml'), 'x');
    assert.equal(fs.existsSync(path.join(w.project, '.never-twice', 'decisions', `real.reu${LONG_S}e.yaml`)), true);
    assert.equal(w.run('Write', { file_path: path.join(w.project, '.never-twice', 'decisions', `real.reu${LONG_S}e.yaml`), content: 'y' }).status, 2);
  }
});

test('the folding and the identity check read plugin paths without touching them (no files created by the guard)', () => {
  const w = world();
  const before = fs.readdirSync(path.join(w.project, '.never-twice', 'decisions'));
  isProtectedPath(path.join(w.project, '.never-twice', 'decisions', `n.reu${LONG_S}e.yaml`), { cwd: w.project, env: w.env });
  assert.deepEqual(fs.readdirSync(path.join(w.project, '.never-twice', 'decisions')), before);
  assert.ok(PLUGIN_ROOT);
});
