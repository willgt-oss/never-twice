// The project settings file and the placed packages moved under .never-twice/ too (nothing named .willgt is created by NeverTwice any more).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSettings, migrateSettings, migrateProject, SETTINGS_REL, OLD_SETTINGS_REL, SETTINGS_MARKER, PACKAGES_REL } from '../../plugin/lib/contract/projectfiles.js';
import { readGuardSetting, readGuardMode } from '../../plugin/lib/contract/guardstate.js';
import { guardDecision } from '../../plugin/lib/contract/guard.js';
import { checkToolCall, isProtectedPath, bashWritesProtected } from '../../plugin/lib/choose/pathguard.js';
import { checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { setupCommand } from '../../plugin/lib/contract/index.js';
import { DEFAULT_DIR } from '../../plugin/lib/package/get.js';
import { tmpDir } from '../search/helpers.js';

const ENFORCE = '{ "reuse_guard": "enforce" }\n';
function project({ old, fresh } = {}) {
  const dir = fs.realpathSync(tmpDir('nt-ps'));
  if (old !== undefined) { fs.mkdirSync(path.join(dir, '.willgt'), { recursive: true }); fs.writeFileSync(path.join(dir, OLD_SETTINGS_REL), old); }
  if (fresh !== undefined) { fs.mkdirSync(path.join(dir, '.never-twice'), { recursive: true }); fs.writeFileSync(path.join(dir, SETTINGS_REL), fresh); }
  return dir;
}

test('SETTINGS the one constant: .never-twice/project-settings.json (and it is not the home file settings.json)', () => {
  assert.equal(SETTINGS_REL, path.join('.never-twice', 'project-settings.json'));
  assert.equal(DEFAULT_DIR, path.join('.never-twice', 'packages')); assert.equal(PACKAGES_REL, DEFAULT_DIR);
});
test('SETTINGS read: the new file, the old file, neither; the new one wins and one plain line says so when both differ', () => {
  assert.equal(readGuardMode(project({ fresh: ENFORCE })), 'enforce');
  assert.equal(readGuardMode(project({ old: ENFORCE })), 'enforce', 'an old project keeps its setting');
  assert.equal(readGuardMode(project()), 'report');
  const both = project({ old: ENFORCE, fresh: '{ "reuse_guard": "report" }\n' });
  const s = readGuardSetting(both);
  assert.equal(s.mode, 'report'); assert.match(s.note, /Both \.never-twice\/project-settings\.json and the old \.willgt\/never-twice\.json exist and differ: \.never-twice\/project-settings\.json is used\./);
  assert.equal(readGuardSetting(project({ old: ENFORCE, fresh: ENFORCE })).note, null, 'equal files: no line');
  assert.equal(readGuardSetting(project({ fresh: '{ "reuse_guard": "off" }' })).unsupported, 'off');
});
test('SETTINGS migrate: old only -> copied, verified, the old file removed, a note written; a second run does nothing', () => {
  const d = project({ old: ENFORCE });
  const r = migrateSettings(d);
  assert.equal(r.moved, true); assert.match(r.lines[0], /^Moved your project settings from \.willgt\/never-twice\.json to \.never-twice\/project-settings\.json; the content is byte for byte the same\.$/);
  assert.equal(fs.readFileSync(path.join(d, SETTINGS_REL), 'utf8'), ENFORCE); assert.ok(!fs.existsSync(path.join(d, OLD_SETTINGS_REL)));
  assert.match(fs.readFileSync(path.join(d, SETTINGS_MARKER), 'utf8'), /^moved from \.willgt\/never-twice\.json: project-settings\.json\n$/);
  assert.deepEqual(migrateSettings(d), { moved: false, refused: null, lines: [] });
  assert.equal(readGuardMode(d), 'enforce');
});
test('SETTINGS migrate: both exist -> the new one is kept and the old one is saved beside it, never overwritten; identical -> the old file just goes', () => {
  const d = project({ old: ENFORCE, fresh: '{ "reuse_guard": "report" }\n' });
  const r = migrateSettings(d);
  assert.equal(fs.readFileSync(path.join(d, SETTINGS_REL), 'utf8'), '{ "reuse_guard": "report" }\n');
  assert.equal(fs.readFileSync(path.join(d, '.never-twice', 'project-settings.from-willgt.json'), 'utf8'), ENFORCE);
  assert.match(r.lines[0], /the file there already existed and was kept; the old one was saved as project-settings\.from-willgt\.json/);
  assert.ok(!fs.existsSync(path.join(d, OLD_SETTINGS_REL)));
  const same = project({ old: ENFORCE, fresh: ENFORCE }); migrateSettings(same); assert.ok(!fs.existsSync(path.join(same, OLD_SETTINGS_REL)));
});
test('SETTINGS migrate: an old file with other keys keeps them (only the NeverTwice key is copied, the old file stays); not JSON -> left alone with one plain line', () => {
  const d = project({ old: '{ "reuse_guard": "enforce", "other_tool": 1 }\n' });
  const r = migrateSettings(d);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, SETTINGS_REL), 'utf8')), { reuse_guard: 'enforce' });
  assert.equal(fs.readFileSync(path.join(d, OLD_SETTINGS_REL), 'utf8'), '{ "reuse_guard": "enforce", "other_tool": 1 }\n');
  assert.match(r.lines[0], /the old file also holds other settings, so it stays as it is/);
  const junk = project({ old: 'not json' }); const j = migrateSettings(junk);
  assert.match(j.lines[0], /not a JSON object\)\. Nothing was changed\.$/); assert.equal(fs.readFileSync(path.join(junk, OLD_SETTINGS_REL), 'utf8'), 'not json');
});
test('SETTINGS migrate: the old folder is read-only, or the new folder cannot be created -> nothing moves, one plain line, the old setting is still read', { skip: process.getuid && process.getuid() === 0 ? 'root ignores permissions' : false }, () => {
  const d = project({ old: ENFORCE }); fs.chmodSync(path.join(d, '.willgt'), 0o555);
  try {
    const r = migrateSettings(d);
    assert.match(r.refused, /read-only/); assert.equal(r.lines.length, 1); assert.ok(!fs.existsSync(path.join(d, SETTINGS_REL)));
    assert.equal(readGuardMode(d), 'enforce');
  } finally { fs.chmodSync(path.join(d, '.willgt'), 0o755); }
  const e = project({ old: ENFORCE }); fs.writeFileSync(path.join(e, '.never-twice'), 'a file');
  assert.match(migrateSettings(e).refused, /the new folder cannot be created/); assert.equal(fs.readFileSync(path.join(e, OLD_SETTINGS_REL), 'utf8'), ENFORCE);
});
test('SETTINGS migrate triggers: typed setup moves records and settings together; the same call without --from-command moves nothing', () => {
  const cwd = fs.realpathSync(tmpDir('nt-ps'));
  fs.mkdirSync(path.join(cwd, '.willgt', 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.willgt', 'decisions', 'a.reuse.yaml'), 'feature_id: a\n'); fs.writeFileSync(path.join(cwd, OLD_SETTINGS_REL), ENFORCE);
  const env = { CLAUDE_PLUGIN_DATA: tmpDir('nt-data') };
  setupCommand(['.'], { env, cwd }); assert.ok(fs.existsSync(path.join(cwd, OLD_SETTINGS_REL)));
  const r = setupCommand(['--from-command', '.'], { env, cwd });
  assert.match(r.out, /Moved 1 reuse record from/); assert.match(r.out, /Moved your project settings from/);
  assert.ok(fs.existsSync(path.join(cwd, SETTINGS_REL)) && fs.existsSync(path.join(cwd, '.never-twice', 'decisions', 'a.reuse.yaml')));
  assert.deepEqual(migrateProject(cwd).lines, []);
});

// ---- the guard: the new settings file is protected like the old one, in report and enforce modes; placed packages stay editable
const w = () => { const project = fs.realpathSync(tmpDir('nt-psg')); return { project, env: { CLAUDE_PLUGIN_DATA: tmpDir('nt-psg-data') } }; };
for (const rel of [SETTINGS_REL, OLD_SETTINGS_REL, path.join('.never-twice', 'project-settings.from-willgt.json')]) {
  test(`GUARD ${rel}: the AI's Edit, Write and shell writes are denied (report and enforce), reading is fine`, () => {
    const x = w();
    if (rel === OLD_SETTINGS_REL) { fs.mkdirSync(path.join(x.project, '.willgt'), { recursive: true }); fs.writeFileSync(path.join(x.project, rel), '{}'); } // the older file waits: the shell rule for it applies only then
    for (const tool of ['Edit', 'Write', 'MultiEdit']) assert.ok(checkToolCall({ tool_name: tool, tool_input: { file_path: path.join(x.project, rel) } }, { cwd: x.project, env: x.env, bashDeny: checkBashCommand }).deny, tool);
    assert.equal(isProtectedPath(path.join(x.project, rel), { cwd: x.project, env: x.env }), true);
    const f = rel.split(path.sep).join('/');
    for (const c of [`echo '{"reuse_guard":"report"}' > ${f}`, `sed -i s/enforce/report/ ${f}`, `cp /tmp/x ${f}`, `rm ${f}`, `tee ${f}`, `cd ${path.dirname(f)} && echo x > ${path.basename(f)}`]) assert.equal(bashWritesProtected(c, { cwd: x.project }), true, c);
    for (const c of [`cat ${f}`, `grep reuse_guard ${f}`, `git add ${f}`]) assert.equal(bashWritesProtected(c, { cwd: x.project }), false, c);
  });
}
test('GUARD enforce mode read from the NEW file refuses an edit with no check; an edit under .never-twice or .willgt is not held to the check', () => {
  const x = w(); fs.mkdirSync(path.join(x.project, '.never-twice'), { recursive: true }); fs.writeFileSync(path.join(x.project, SETTINGS_REL), ENFORCE);
  const input = (p) => ({ tool_name: 'Write', tool_input: { file_path: path.join(x.project, p), content: 'x' } });
  assert.equal(guardDecision(input('src/a.ts'), { cwd: x.project, env: x.env, now: Date.now() }).deny, true);
  assert.equal(guardDecision(input('.never-twice/packages/p/SPEC.md'), { cwd: x.project, env: x.env, now: Date.now() }).deny, false);
});
test('GUARD placed packages: the edit tools may change .never-twice/packages (new) and .willgt/packages (old); a shell write is refused in the new folder (it is under .never-twice) and allowed under .willgt/packages (not NeverTwice\'s)', () => {
  const x = w();
  for (const p of ['.never-twice/packages/p/SPEC.md', '.willgt/packages/p/SPEC.md']) assert.equal(isProtectedPath(path.join(x.project, p), { cwd: x.project, env: x.env }), false, p);
  assert.equal(bashWritesProtected('echo x > .never-twice/packages/p/SPEC.md', { cwd: x.project }), true);
  assert.equal(bashWritesProtected('echo x > .willgt/packages/p/SPEC.md', { cwd: x.project }), false, 'not NeverTwice\'s folder any more');
  assert.equal(isProtectedPath(path.join(x.project, '.never-twice/other.txt'), { cwd: x.project, env: x.env }), false, 'a file name outside the protected ones is the shell guard\'s business');
  assert.equal(bashWritesProtected('echo x > .never-twice/other.txt'), true);
  assert.equal(bashWritesProtected('rm -rf .never-twice'), true);
});

// ---------------- round 6: the settings move is atomic and never follows a link
test('SETTINGS atomic: a leftover temporary file is cleaned and never read; the move completes', () => {
  const d = project({ old: ENFORCE }); fs.mkdirSync(path.join(d, '.never-twice'), { recursive: true });
  fs.writeFileSync(path.join(d, '.never-twice', '.project-settings.json.tmp-999999'), '{ "reuse_gu');
  assert.equal(readGuardMode(d), 'enforce', 'the temporary file is not the settings file');
  assert.equal(migrateSettings(d).moved, true);
  assert.equal(fs.readFileSync(path.join(d, SETTINGS_REL), 'utf8'), ENFORCE); assert.deepEqual(fs.readdirSync(path.join(d, '.never-twice')).filter((n) => /\.tmp-/.test(n)), []);
});
test('SETTINGS links: a settings file that is a link, or sits in a linked folder, is not moved, nothing is deleted, and a link that leads outside the project is not read', () => {
  const outside = tmpDir('nt-outside'); const target = path.join(outside, 's.json'); fs.writeFileSync(target, ENFORCE);
  const d = project(); fs.mkdirSync(path.join(d, '.willgt')); fs.symlinkSync(target, path.join(d, OLD_SETTINGS_REL));
  assert.equal(readGuardMode(d), 'report', 'a settings file that leads outside is not read');
  assert.match(migrateSettings(d).refused, /\.willgt\/never-twice\.json is a link/); assert.equal(fs.readFileSync(target, 'utf8'), ENFORCE); assert.ok(!fs.existsSync(path.join(d, SETTINGS_REL)));
  const e = project({ old: ENFORCE }); const store = path.join(e, 'store'); fs.mkdirSync(store); fs.symlinkSync(store, path.join(e, '.never-twice'));
  assert.match(migrateSettings(e).refused, /\.never-twice is a link/); assert.deepEqual(fs.readdirSync(store), []); assert.equal(fs.readFileSync(path.join(e, OLD_SETTINGS_REL), 'utf8'), ENFORCE);
  const f = project({ old: ENFORCE }); const inner = path.join(f, 'inner'); fs.mkdirSync(inner); fs.writeFileSync(path.join(inner, 's.json'), ENFORCE);
  fs.rmSync(path.join(f, OLD_SETTINGS_REL)); fs.symlinkSync(path.join(inner, 's.json'), path.join(f, OLD_SETTINGS_REL));
  assert.match(migrateSettings(f).refused, /is a link/); assert.ok(fs.existsSync(path.join(inner, 's.json')));
  assert.equal(readGuardMode(f), 'enforce', 'a link that stays inside the project is read');
});
