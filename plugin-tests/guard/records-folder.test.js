// The reuse records live in .never-twice/decisions/ now; the legacy .willgt/decisions/ records stay protected until they are moved.
// The AI may not write either folder with Edit/Write or the shell; reading and `git add` stay fine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bashWritesProtected, isProtectedPath, checkToolCall } from '../../plugin/lib/choose/pathguard.js';
import { checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { tmpDir } from '../search/helpers.js';

function world() {
  const project = fs.realpathSync(tmpDir('nt-rf'));
  // the new folder and the old one (legacy, until moved)
  for (const d of ['.never-twice/decisions', '.willgt/decisions']) fs.mkdirSync(path.join(project, d), { recursive: true }); // the old folder is the legacy one, until moved
  // an older record and the older setting file still waiting to be moved (no migration notes): the older files are protected, and so is deleting or moving their folders
  fs.writeFileSync(path.join(project, '.willgt', 'decisions', 'old.reuse.yaml'), 'feature_id: old\n'); fs.writeFileSync(path.join(project, '.willgt', 'never-twice.json'), '{}\n');
  return { project, env: { CLAUDE_PLUGIN_DATA: tmpDir('nt-rf-data') } };
}
const FOLDERS = ['.never-twice/decisions', '.willgt/decisions']; // the new folder, and the old one (legacy, until moved)

for (const folder of FOLDERS) {
  test(`GUARD ${folder}: Edit, Write, MultiEdit and NotebookEdit of a record, of a new file in the folder, and by relative or spliced path are denied`, () => {
    const w = world();
    const paths = [path.join(w.project, folder, 'f.reuse.yaml'), path.join(w.project, folder, 'new.reuse.yaml'), path.join(w.project, folder, '..', '..', folder, 'f.reuse.yaml'), path.join(w.project, '.', folder, 'F.REUSE.YAML')];
    for (const tool of ['Edit', 'Write', 'MultiEdit']) for (const p of paths) {
      const v = checkToolCall({ tool_name: tool, tool_input: { file_path: p } }, { cwd: w.project, env: w.env, bashDeny: checkBashCommand });
      assert.ok(v.deny, `${tool} ${p}`);
    }
    assert.ok(checkToolCall({ tool_name: 'Write', tool_input: { file_path: `${folder}/rel.reuse.yaml` } }, { cwd: w.project, env: w.env, bashDeny: checkBashCommand }).deny, 'relative path from the project');
    assert.ok(checkToolCall({ tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(w.project, folder, 'n.reuse.yaml') } }, { cwd: w.project, env: w.env, bashDeny: checkBashCommand }).deny);
    assert.equal(isProtectedPath(path.join(w.project, folder, 'x.reuse.yaml'), { cwd: w.project, env: w.env }), true);
  });
  test(`GUARD ${folder}: shell writes are denied plain, spliced, relative and after cd; reads and git add are allowed`, () => {
    const w = world();
    const [a, b] = folder.split('/');
    const deny = [
      `echo x > ${folder}/f.reuse.yaml`, `echo x >> ./${folder}/f.reuse.yaml`, `tee ${folder}/f.reuse.yaml`, `cp /tmp/x ${folder}/f.reuse.yaml`, `mv /tmp/x ${folder}/f.reuse.yaml`, `rm ${folder}/f.reuse.yaml`, `sed -i s/a/b/ ${folder}/f.reuse.yaml`,
      `echo x > ${a}/${b}/f.reuse.yaml`, `echo x > "${a}"/'${b}'/f.reuse.yaml`, `echo x > ${a.slice(0, 3)}${a.slice(3)}/${b}/f.reuse.yaml`.replace(a.slice(0, 3), a.slice(0, 3)), `echo x > .\\/${folder}/f.reuse.yaml`.replace('\\/', '/'),
      `cd ${a} && echo x > ${b}/f.reuse.yaml`, `cd ${folder} && echo x > f.reuse.yaml`, `cd ${folder}; rm *.yaml`, `rm -rf ${a}`, `mv ${a} /tmp/x`, `python3 -c "open('${folder}/f.reuse.yaml','w')"`, `echo x > ${a}/${b}/${'$'}{F}.reuse.yaml`,
    ];
    for (const c of deny) assert.equal(bashWritesProtected(c, { cwd: w.project }), true, c);
    const ok = [`cat ${folder}/f.reuse.yaml`, `grep recommendation ${folder}/f.reuse.yaml`, `git add ${folder}`, `git add ${folder}/f.reuse.yaml`, `ls ${folder}`, `git diff -- ${folder}/f.reuse.yaml`, `wc -l ${folder}/f.reuse.yaml`];
    for (const c of ok) assert.equal(bashWritesProtected(c, { cwd: w.project }), false, c);
  });
}
test('GUARD the new record folder is protected as a whole: the migration note and any other file in it, but NOT the rest of .never-twice outside decisions that is not ours to protect twice', () => {
  const w = world();
  assert.equal(isProtectedPath(path.join(w.project, '.never-twice/decisions/.migrated-from-willgt'), { cwd: w.project, env: w.env }), true);
  assert.equal(isProtectedPath(path.join(w.project, '.never-twice/decisions/notes.md'), { cwd: w.project, env: w.env }), true);
  assert.equal(isProtectedPath(path.join(w.project, 'src/a.ts'), { cwd: w.project, env: w.env }), false);
});
