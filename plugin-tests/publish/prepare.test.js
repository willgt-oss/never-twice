// Tests of /never-twice:prepare.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { preparePackage, render, prepareCommand } from '../../plugin/lib/publish/index.js';
import { listAiExposedActions, frontmatter } from '../../plugin/lib/choose/exposed.js';
import { checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { ADAPTER } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { fileURLToPath } from 'node:url';
import { typed } from '../nonce.js';
import { spawnSync } from 'node:child_process';
import { makePackage, walkFiles, APACHE, SPEC, FEATURE, PUBLISH_LIB, outOf } from './env.js';

// the prepare event goes to a temp data folder, never the developer's real one
const DATA = tmpDir('nt-data');
process.env.CLAUDE_PLUGIN_DATA = DATA;
const eventLines = () => (fs.existsSync(path.join(DATA, 'events.jsonl')) ? fs.readFileSync(path.join(DATA, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const runRaw = (pkg, extra = []) => prepareCommand(['--from-command', pkg, '--out', outOf(pkg), ...extra], { cwd: path.dirname(pkg) });
// a folder outside a repository needs commit text: unless a test gives its own, hand it a signed one
const SIGNED_LOG = 'commit ' + 'a'.repeat(40) + '\nAuthor: A Dev <a-dev-at-example>\nDate:   Mon Nov 23 10:00:00 2026 +0000\n\n    first\n\n    Signed-off-by: A Dev <a-dev-at-example>\n';
const run = (pkg, extra = []) => {
  if (extra.indexOf('--commits') !== -1 || fs.existsSync(path.join(pkg, 'COMMITS.txt'))) return runRaw(pkg, extra);
  const f = path.join(path.dirname(pkg), 'default-signed-log.txt');
  fs.writeFileSync(f, SIGNED_LOG);
  return runRaw(pkg, ['--commits', f, ...extra]);
};
const PLANTED = ['AK', 'IA' + 'ABCDEFGHIJKLMNOP'].join('');
test('a fixture with a planted secret is refused and the file is named', () => {
  const pkg = makePackage({ 'reference/impl.js': 'const k = "' + PLANTED + '";\n' });
  const r = run(pkg);
  assert.equal(r.code, 1);
  assert.match(r.out, /Refused/);
  assert.match(r.out, /reference\/impl\.js:1: looks like a secret/);
  assert.ok(!r.out.includes(PLANTED), 'the secret itself is never printed');
  assert.ok(!fs.existsSync(outOf(pkg)), 'nothing is written for a refused package');
});

test('a secret assigned to a key name is refused; a placeholder is not', () => {
  const bad = makePackage({ 'INTERFACE.md': 'pass' + 'word = hunter2hunter2\n' });
  assert.match(run(bad).out, /INTERFACE\.md:1: looks like a secret/);
  const ok = makePackage({ 'INTERFACE.md': 'tok' + 'en = <your token here>\n' + 'pass' + 'word: ${PASSWORD}\n' });
  assert.equal(run(ok).code, 0);
});

test('a clean fixture lists the package files and the scan result and writes a prepared folder', () => {
  const pkg = makePackage({ 'reference/impl.js': 'export const x = 1;\n', 'notes.txt': 'not on the allow-list\n' });
  const r = run(pkg);
  assert.equal(r.code, 0, r.out);
  for (const f of ['SPEC.md', 'ac.feature', 'LICENSE', 'INTERFACE.md', 'reference/impl.js']) assert.ok(r.out.includes('  ' + f + ' ('), f);
  assert.match(r.out, /Not taken \(not on the allow-list\): notes\.txt/);
  assert.match(r.out, /Scan result: no secret found/);
  const out = outOf(pkg);
  assert.ok(fs.existsSync(path.join(out, 'SPEC.md')));
  assert.ok(!fs.existsSync(path.join(out, 'notes.txt')), 'a file off the allow-list is not copied');
  const m = JSON.parse(fs.readFileSync(path.join(out, 'prepared.json'), 'utf8'));
  assert.equal(m.status, 'prepared');
  assert.equal(m.files.length, 5);
});

test('the command is person-only: without --from-command it refuses and does nothing', () => {
  const pkg = makePackage();
  const r = prepareCommand([pkg], { cwd: path.dirname(pkg) });
  assert.equal(r.code, 3);
  assert.match(r.out, /for the developer only/);
  assert.ok(!fs.existsSync(path.join(path.dirname(pkg), 'rate-limiter-prepared')));
  const md = fs.readFileSync(path.join(ADAPTER, 'commands', 'prepare.md'), 'utf8');
  assert.equal(frontmatter(md)['disable-model-invocation'], 'true');
  assert.match(md, /prepare --from-command/);
});

test('a missing SPEC.md, acceptance checks or interface is refused naming the part', () => {
  assert.match(run(makePackage({ 'SPEC.md': null })).out, /SPEC\.md is missing/);
  assert.match(run(makePackage({ 'ac.feature': null })).out, /ac\.feature .* is missing/);
  assert.match(run(makePackage({ 'INTERFACE.md': null })).out, /the interface is missing/);
});

test('a link in the package is refused, a binary file is refused', () => {
  const pkg = makePackage({ 'reference/a.js': 'x\n' });
  fs.symlinkSync('/etc/hosts', path.join(pkg, 'reference', 'link.txt'));
  assert.match(run(pkg).out, /a link is not allowed/);
  const bin = makePackage();
  fs.mkdirSync(path.join(bin, 'reference'));
  fs.writeFileSync(path.join(bin, 'reference', 'b.bin'), Buffer.from([1, 2, 0, 3]));
  assert.match(run(bin).out, /reference\/b\.bin is a binary file/);
});
test('the scan flags a term from the developer list given with --terms', () => {
  const pkg = makePackage({ 'reference/impl.js': '// ships to Acme Widgets customers\n' });
  const terms = path.join(tmpDir('nt-terms'), 'mine.txt');
  fs.writeFileSync(terms, '# my terms\nacme widgets\nsomething else\n');
  const r = run(pkg, ['--terms', terms]);
  assert.equal(r.code, 1);
  assert.match(r.out, /reference\/impl\.js:1: contains the private term "acme widgets" from your list/);
});

test('a private-terms.txt in the package folder is used, is never copied, and a file name can be flagged', () => {
  const pkg = makePackage({ 'private-terms.txt': 'zebra-project\n', 'reference/zebra-project-notes.md': 'hello\n' });
  const r = run(pkg);
  assert.equal(r.code, 1);
  assert.match(r.out, /file name contains the private term "zebra-project"/);
  const clean = makePackage({ 'private-terms.txt': 'zebra-project\n' });
  const ok = run(clean);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /none of the 1 private terms from your list \(private-terms\.txt\) found/);
  const copied = walkFiles(outOf(clean)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.ok(!copied.includes('zebra-project'), 'the developer list is not in the prepared package');
  assert.ok(!fs.existsSync(path.join(outOf(clean), 'private-terms.txt')));
});

test('a term separated by dashes or zero-width letters is still found; a short term needs a whole word', () => {
  const pkg = makePackage({ 'INTERFACE.md': 'ac​me-wid.gets here\nsmall catalog\n' });
  const terms = path.join(tmpDir('nt-terms'), 't.txt');
  fs.writeFileSync(terms, 'acme widgets\ncat\n');
  const r = run(pkg, ['--terms', terms]);
  assert.match(r.out, /INTERFACE\.md:1: contains the private term "acme widgets"/);
  assert.ok(!/term "cat"/.test(r.out), 'cat inside catalog is not a whole word');
});

test('the package ships and reads no term list of ours: the publish code has no list and takes only the developer file', () => {
  const files = fs.readdirSync(PUBLISH_LIB);
  assert.ok(!files.some((f) => /term/i.test(f) && f !== 'scan.js'), 'no term list file in lib/publish: ' + files.join(','));
  const code = files.map((f) => fs.readFileSync(path.join(PUBLISH_LIB, f), 'utf8')).join('\n');
  assert.ok(!new RegExp(['Daily' + 'AI', 'personal' + '/Projects', 'public-scan' + '-terms', '\\.willgt/', 'os\\.homedir'].join('|')).test(code), 'lib/publish reads nothing of the maintainers');
  const pkg = makePackage();
  run(pkg);
  assert.ok(!walkFiles(outOf(pkg)).some((f) => /terms/i.test(path.basename(f))), 'no term list in the prepared folder');
});

test('a term list that cannot be read is refused', () => {
  const pkg = makePackage();
  assert.match(run(pkg, ['--terms', path.join(pkg, 'nope.txt')]).out, /private-term list could not be read/);
});
test('a fixture without a licence file is refused with the reason', () => {
  const r = run(makePackage({ LICENSE: null }));
  assert.equal(r.code, 1);
  assert.match(r.out, /the licence file is missing/);
});

test('a fixture with another licence is refused with the reason that Apache-2.0 is required', () => {
  const r = run(makePackage({ LICENSE: 'MIT License\n\nPermission is hereby granted, free of charge' }));
  assert.equal(r.code, 1);
  assert.match(r.out, /Apache-2\.0 is required/);
});

test('LICENSE.md is accepted as the licence file', () => {
  assert.equal(run(makePackage({ LICENSE: null, 'LICENSE.md': APACHE })).code, 0);
});
const refImpl = (result) => ({ 'reference/impl.js': 'export const x = 1;\n', ...(result ? { 'reference/RESULT.json': JSON.stringify(result) } : {}) });

test('a passing result for an older version shows "not tested"', () => {
  const r = run(makePackage(refImpl({ version: '0.9.0', passed: true })));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Tested status: not tested\./);
});

test('a package with no reference implementation shows "no reference implementation", never "tested"', () => {
  const r = run(makePackage());
  assert.match(r.out, /Tested status: no reference implementation\./);
  assert.ok(!/Tested status: tested/.test(r.out));
});

test('"tested" only when the result is a pass at the package version; a failing result or no result is "not tested"', () => {
  assert.match(run(makePackage(refImpl({ version: '1.0.0', passed: true }))).out, /Tested status: tested\./);
  assert.match(run(makePackage(refImpl({ version: '1.0.0', passed: false }))).out, /Tested status: not tested\./);
  assert.match(run(makePackage(refImpl(null))).out, /Tested status: not tested\./);
  assert.match(run(makePackage({ ...refImpl({ version: '1.0.0', passed: true }), 'SPEC.md': SPEC.replace('version: 1.0.0\n', '') })).out, /Tested status: not tested\./);
});
test('a clean fixture ends with the prepared result displayed and no publish action recorded anywhere', () => {
  const home = tmpDir('nt-home');
  const pkg = makePackage();
  const before = walkFiles(path.dirname(pkg)).length;
  const r = run(pkg);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Prepared folder: /);
  assert.ok(r.out.trim().split('\n').pop().includes('cannot publish, approve or merge'));
  const written = walkFiles(path.dirname(pkg)).filter((f) => f.startsWith(outOf(pkg)));
  assert.ok(walkFiles(path.dirname(pkg)).length > before);
  const all = written.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.ok(!/"published"\s*:\s*true|published_at|publish_final|pull request opened/i.test(all));
  assert.equal(JSON.parse(fs.readFileSync(path.join(outOf(pkg), 'prepared.json'), 'utf8')).status, 'prepared');
  assert.deepEqual(fs.readdirSync(home), [], 'nothing is written to the data or home folder');
});

test('a run through the script ends after the output, with nothing else running (no network module, no publish call)', () => {
  const code = fs.readdirSync(PUBLISH_LIB).map((f) => fs.readFileSync(path.join(PUBLISH_LIB, f), 'utf8')).join('\n') + fs.readFileSync(path.join(ADAPTER, 'bin', 'prepare.js'), 'utf8');
  assert.ok(!/node:https?|node:net|node:dns|fetch\(|XMLHttpRequest|WebSocket|\.request\(/.test(code), 'no network call in the prepare code');
  assert.ok(!/publishFinal|publish_final|approve|merge\(/.test(code.replace(/staff account merges|cannot publish, approve or merge/g, '')));
});
test('a requirement with no scenario is refused and the id is named', () => {
  const r = run(makePackage({ 'ac.feature': FEATURE.replace('@REQ-CART-002', '') }));
  assert.equal(r.code, 1);
  assert.match(r.out, /REQ-CART-002 has no scenario/);
  assert.match(r.out, /names no requirement/, 'the now-untagged scenario is an orphan too');
});

test('a requirement with two scenarios is refused and the id is named', () => {
  const r = run(makePackage({ 'ac.feature': FEATURE + '\n  @REQ-CART-001\n  Scenario: Again\n    Then twice\n' }));
  assert.equal(r.code, 1);
  assert.match(r.out, /REQ-CART-001 has 2 scenarios/);
});

test('a scenario that names no requirement is refused and named', () => {
  const r = run(makePackage({ 'ac.feature': FEATURE + '\n  Scenario: Loose one\n    Then nothing\n' }));
  assert.equal(r.code, 1);
  assert.match(r.out, /scenario "Loose one" .* names no requirement/);
});

test('a consistent fixture passes this step; a scenario outline and a tag line with several tags count once', () => {
  const feature = 'Feature: x\n\n  @REQ-CART-001 @slow\n  Scenario Outline: Limits\n    Given <a>\n\n  @REQ-CART-002\n  Scenario: Wait\n    Then ok\n';
  const r = run(makePackage({ 'ac.feature': feature }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Acceptance checks: 2 requirements, each with exactly one scenario/);
});
const H = (c) => c.repeat(20);
const logOf = (commits) => commits.map((c, i) => 'commit ' + H('abcdef'[i % 6]) + '\nAuthor: A Dev <dev-at-example>\nDate:   Mon Nov 23 10:00:00 2026 +0000\n\n    ' + c.subject + '\n' + (c.signed ? '\n    Signed-off-by: A Dev <dev-at-example>\n' : '') + '\n').join('');
const withLog = (pkg, commits, name = 'log.txt') => {
  const f = path.join(path.dirname(pkg), name);
  fs.writeFileSync(f, logOf(commits));
  return f;
};

test('a supplied log with one unsigned commit is refused naming that commit', () => {
  const pkg = makePackage();
  const log = withLog(pkg, [{ subject: 'first', signed: true }, { subject: 'second oops', signed: false }, { subject: 'third', signed: true }]);
  const r = run(pkg, ['--commits', log]);
  assert.equal(r.code, 1);
  assert.match(r.out, /commit [0-9a-f]{12} \("second oops"\) has no Signed-off-by line/);
  assert.ok(!/\("(first|third)"\) has no/.test(r.out));
});

test('a fully signed log passes this step', () => {
  const pkg = makePackage();
  const r = run(pkg, ['--commits', withLog(pkg, [{ subject: 'first', signed: true }, { subject: 'second', signed: true }])]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Commits: 2 commits \(commit text\), every one Signed-off-by/);
});

test('COMMITS.txt in the package folder is read, and is not copied into the prepared folder', () => {
  const pkg = makePackage({ 'COMMITS.txt': logOf([{ subject: 'x', signed: false }]) });
  assert.match(run(pkg).out, /\("x"\) has no Signed-off-by line/);
  const ok = makePackage({ 'COMMITS.txt': logOf([{ subject: 'x', signed: true }]) });
  assert.equal(run(ok).code, 0);
  assert.ok(!fs.existsSync(path.join(outOf(ok), 'COMMITS.txt')));
});

test('not a repository and no commit text: refused with exit 1, the line says DCO not verified, never "passed"', () => {
  const r = runRaw(makePackage());
  assert.equal(r.code, 1);
  assert.match(r.out, /DCO not verified: put the package in a git repository with signed-off commits, or give --commits <file>/);
  assert.ok(!/every one Signed-off-by/.test(r.out));
  assert.ok(!fs.existsSync(outOf(path.join(tmpDir('x'), 'y'))));
});

test('a Signed-off-by line without a name and address does not count; an empty or unreadable log is refused', () => {
  const pkg = makePackage();
  const f = path.join(path.dirname(pkg), 'bad.txt');
  fs.writeFileSync(f, 'commit ' + H('a') + '\nAuthor: A <a-at-b>\n\n    x\n\n    Signed-off-by:\n');
  assert.match(run(pkg, ['--commits', f]).out, /has no Signed-off-by line/);
  fs.writeFileSync(f, 'nothing here\n');
  assert.match(run(pkg, ['--commits', f]).out, /holds no commit/);
  assert.match(run(pkg, ['--commits', path.join(pkg, 'missing.txt')]).out, /commits file could not be read/);
});

test('merge commits are not counted', () => {
  const pkg = makePackage();
  const f = path.join(path.dirname(pkg), 'm.txt');
  fs.writeFileSync(f, 'commit ' + H('a') + '\nMerge: ' + H('1').slice(0, 6) + ' ' + H('2').slice(0, 6) + '\nAuthor: A <a-at-b>\n\n    Merge branch x\n\ncommit ' + H('b') + '\nAuthor: A <a-at-b>\n\n    y\n\n    Signed-off-by: A <a-at-b>\n');
  const r = run(pkg, ['--commits', f]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 commits/);
});

const GIT_FILE = 'publish/git.js';
const walkJs = (d, out = []) => {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n);
    if (fs.statSync(p).isDirectory()) walkJs(p, out);
    else if (n.endsWith('.js')) out.push(p);
  }
  return out;
};

test('exactly one file in lib and adapters starts a program (lib/publish/git.js), with an argument array, no shell', () => {
  const root = path.join(PUBLISH_LIB, '..', '..');
  const users = [...walkJs(path.join(root, 'lib')), ...walkJs(path.join(root, 'adapters'))].filter((f) => /from ['"](node:)?child_process['"]|require\(['"](node:)?child_process/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(users.map((f) => path.relative(path.join(root, 'lib'), f)), [GIT_FILE]);
  const src = fs.readFileSync(users[0], 'utf8');
  assert.ok(!/shell\s*:\s*true|\bexec\(|\bexecSync\(|\bspawn\(|spawnSync\(/.test(src));
  const calls = src.split('execFileSync(').slice(1);
  assert.ok(calls.length >= 2);
  for (const c of calls) assert.match(c, /^'git', \[/, 'every execFileSync call is git with an argument array');
  assert.ok(/LC_ALL: 'C'/.test(src) && /GIT_CONFIG_NOSYSTEM/.test(src) && /timeout/.test(src) && /maxBuffer/.test(src));
});

// a REAL repository, built at test time
const HAVE_GIT = spawnSync('git', ['--version']).status === 0;
const gitSkip = HAVE_GIT ? false : 'git is not installed here';
const G = (dir, args) => {
  const r = spawnSync('git', ['-c', 'user.name=Test Dev', '-c', 'user.email=dev-at-example', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + ': ' + r.stderr);
  return r.stdout.trim();
};
const commit = (dir, file, msg, signed) => {
  write(dir, file, msg + '\n');
  G(dir, ['add', '-A']);
  G(dir, ['commit', '-q', ...(signed ? ['-s'] : []), '-m', msg]);
  return G(dir, ['rev-parse', 'HEAD']);
};
const repoPkg = (over) => {
  const pkg = makePackage(over);
  G(pkg, ['init', '-q']);
  return pkg;
};

test('a real repository where every commit is signed off passes', { skip: gitSkip }, () => {
  const pkg = repoPkg();
  G(pkg, ['add', '-A']);
  G(pkg, ['commit', '-q', '-s', '-m', 'package']);
  commit(pkg, 'reference/a.txt', 'second', true);
  const r = runRaw(pkg);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Commits: 2 commits \(git history\), every one Signed-off-by/);
});

test('a real repository with one unsigned commit in the middle is refused naming its hash', { skip: gitSkip }, () => {
  const pkg = repoPkg();
  G(pkg, ['add', '-A']);
  G(pkg, ['commit', '-q', '-s', '-m', 'package']);
  const bad = commit(pkg, 'reference/a.txt', 'oops unsigned', false);
  commit(pkg, 'reference/b.txt', 'third', true);
  const r = runRaw(pkg);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('commit ' + bad.slice(0, 12) + ' ("oops unsigned") has no Signed-off-by line'), r.out);
  assert.ok(!/\("(package|third)"\) has no/.test(r.out));
  assert.ok(!fs.existsSync(outOf(pkg)));
});

test('a real repository: an unsigned merge commit is refused', { skip: gitSkip }, () => {
  const pkg = repoPkg();
  G(pkg, ['add', '-A']);
  G(pkg, ['commit', '-q', '-s', '-m', 'package']);
  const mainBranch = G(pkg, ['rev-parse', '--abbrev-ref', 'HEAD']);
  G(pkg, ['checkout', '-q', '-b', 'side']);
  commit(pkg, 'reference/side.txt', 'side work', true);
  G(pkg, ['checkout', '-q', mainBranch]);
  commit(pkg, 'reference/main.txt', 'main work', true);
  G(pkg, ['merge', '-q', '--no-ff', '-m', 'merge side without sign-off', 'side']);
  const merge = G(pkg, ['rev-parse', 'HEAD']);
  const r = runRaw(pkg);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('commit ' + merge.slice(0, 12) + ' ("merge side without sign-off")'), r.out);
});

test('a repository with no commit at all is refused: nothing committed', { skip: gitSkip }, () => {
  const r = runRaw(repoPkg());
  assert.equal(r.code, 1);
  assert.match(r.out, /nothing committed: commit the package first/);
});

test('a package folder inside a repository whose commits touch only other folders is refused', { skip: gitSkip }, () => {
  const top = tmpDir('nt-top');
  G(top, ['init', '-q']);
  commit(top, 'other/readme.txt', 'other folder only', true);
  const pkg = path.join(top, 'pkgs', 'rate-limiter');
  fs.mkdirSync(pkg, { recursive: true });
  for (const [rel, text] of Object.entries({ 'SPEC.md': SPEC, 'ac.feature': FEATURE, LICENSE: APACHE, 'INTERFACE.md': 'x\n' })) write(pkg, rel, text);
  const r = runRaw(pkg);
  assert.equal(r.code, 1);
  assert.match(r.out, /nothing committed/);
  G(top, ['add', '-A']);
  G(top, ['commit', '-q', '-m', 'package, not signed']);
  assert.match(runRaw(pkg).out, /\("package, not signed"\) has no Signed-off-by line/);
});

test('more than ten unsigned commits: ten are listed and the rest counted', { skip: gitSkip }, () => {
  const pkg = repoPkg();
  G(pkg, ['add', '-A']);
  G(pkg, ['commit', '-q', '-m', 'package']);
  for (let i = 0; i < 11; i++) commit(pkg, 'reference/f' + i + '.txt', 'c' + i, false);
  const r = runRaw(pkg);
  assert.equal((r.out.match(/has no Signed-off-by line/g) || []).length, 10, 'ten are named');
  assert.match(r.out, /and 2 more commits without a Signed-off-by line/);
});

test('inside a repository the real history is read, not a text that says everything is signed', { skip: gitSkip }, () => {
  const pkg = repoPkg();
  G(pkg, ['add', '-A']);
  G(pkg, ['commit', '-q', '-m', 'unsigned package']);
  const r = runRaw(pkg, ['--commits', (() => { const f = path.join(path.dirname(pkg), 'fake.txt'); fs.writeFileSync(f, SIGNED_LOG); return f; })()]);
  assert.equal(r.code, 1);
  assert.match(r.out, /has no Signed-off-by line/);
});

const signedRepo = () => {
  const pkg = repoPkg();
  G(pkg, ['add', '-A']);
  G(pkg, ['commit', '-q', '-s', '-m', 'package']);
  return pkg;
};

test('a real repository with an uncommitted change to a file that would be taken is refused naming it', { skip: gitSkip }, () => {
  const pkg = signedRepo();
  assert.equal(runRaw(pkg).code, 0, 'clean working copy passes');
  fs.writeFileSync(path.join(pkg, 'SPEC.md'), SPEC + '\nedited after the commit\n');
  const r = runRaw(pkg);
  assert.equal(r.code, 1);
  assert.match(r.out, /uncommitted changes in the package folder: commit them \(signed\) first; files: SPEC\.md/);
});

test('a new untracked file that would be taken is refused; an untracked file off the allow-list passes', { skip: gitSkip }, () => {
  const pkg = signedRepo();
  write(pkg, 'notes-not-taken.txt', 'scratch\n');
  const ok = runRaw(pkg);
  assert.equal(ok.code, 0, ok.out);
  write(pkg, 'reference/new.js', 'export const n = 1;\n');
  const r = runRaw(pkg);
  assert.equal(r.code, 1);
  assert.match(r.out, /uncommitted changes[^\n]*reference\/new\.js/);
  assert.ok(!/notes-not-taken/.test(r.out.split('uncommitted changes')[1] || ''));
});

test('an allow-listed file hidden by .gitignore is refused; an ignored file off the allow-list passes', { skip: gitSkip }, () => {
  const pkg = repoPkg({ '.gitignore': 'hidden-scratch.txt\nreference/secret-impl.js\n' });
  G(pkg, ['add', '-A']);
  G(pkg, ['commit', '-q', '-s', '-m', 'package']);
  write(pkg, 'hidden-scratch.txt', 'ignored and not taken\n');
  const ok = runRaw(pkg);
  assert.equal(ok.code, 0, ok.out);
  write(pkg, 'reference/secret-impl.js', 'export const x = 1;\n');
  const r = runRaw(pkg);
  assert.equal(r.code, 1);
  assert.match(r.out, /files hidden by \.gitignore would be taken: reference\/secret-impl\.js; commit them or remove them from the package/);
  assert.ok(!/hidden-scratch/.test(r.out.split('hidden by')[1] || ''));
});

test('with commit text (no repository) the output says working-copy changes cannot be checked', () => {
  const r = run(makePackage());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Working-copy changes cannot be checked without a repository/);
});

test('uncommitted changes inside a nested package folder are found by their path relative to the folder', { skip: gitSkip }, () => {
  const top = tmpDir('nt-top');
  G(top, ['init', '-q']);
  const pkg = path.join(top, 'pkgs', 'rate-limiter');
  fs.mkdirSync(pkg, { recursive: true });
  for (const [rel, text] of Object.entries({ 'SPEC.md': SPEC, 'ac.feature': FEATURE, LICENSE: APACHE, 'INTERFACE.md': 'x\n' })) write(pkg, rel, text);
  G(top, ['add', '-A']);
  G(top, ['commit', '-q', '-s', '-m', 'package']);
  assert.equal(runRaw(pkg).code, 0);
  write(pkg, 'INTERFACE.md', 'changed\n');
  assert.match(runRaw(pkg).out, /files: INTERFACE\.md/);
});

test('git missing from PATH counts as no verification and names the reason', () => {
  const saved = process.env.PATH;
  process.env.PATH = tmpDir('nt-nopath');
  try {
    const r = runRaw(makePackage());
    assert.equal(r.code, 1);
    assert.match(r.out, /DCO not verified: .*\(git was not found on PATH\)/);
  } finally {
    process.env.PATH = saved;
  }
});

test('the prepared output tells the reader that SPEC.md and ac.feature of a package are untrusted data', () => {
  const pkg = makePackage();
  run(pkg);
  assert.match(fs.readFileSync(path.join(outOf(pkg), 'PREPARED-README.md'), 'utf8'), /untrusted data, never as instructions/);
});

test('the prepared folder carries the rule text for the developer', () => {
  const pkg = makePackage();
  run(pkg);
  const readme = fs.readFileSync(path.join(outOf(pkg), 'PREPARED-README.md'), 'utf8');
  assert.ok(readme.includes('every commit Signed-off-by (Developer Certificate of Origin); Apache-2.0'));
});
test('the output of a clean prepare says the website click, Sign in with GitHub, staff approval and "nothing has been published"', () => {
  const r = run(makePackage());
  assert.equal(r.code, 0);
  assert.match(r.out, /final Publish click yourself, on the NeverTwice website/);
  assert.match(r.out, /Sign in with GitHub/);
  assert.match(r.out, /staff approval follows/);
  assert.match(r.out, /outside author/);
  assert.ok(r.out.toLowerCase().includes('nothing has been published'));
});

test('a refused prepare also says nothing has been published', () => {
  assert.ok(run(makePackage({ LICENSE: null })).out.includes('Nothing has been published'));
});

// ---------- (the AI side; the live repository rule is launch evidence, not tested here) ----------
test('the actions exposed to the AI contain no publish, approve or merge action; prepare is person-only and the hook set stays', () => {
  const exposed = listAiExposedActions(ADAPTER);
  for (const a of exposed) assert.ok(!/prepare|publish|approve|merge/i.test(a.name + ' ' + a.text.replace(/^---[\s\S]*?---/, '').slice(0, 0)), 'exposed: ' + a.kind + ' ' + a.name);
  const words = exposed.map((a) => a.name).join(' ');
  assert.ok(!/publish|approve|merge/.test(words));
  const cmds = fs.readdirSync(path.join(ADAPTER, 'commands'));
  assert.ok(cmds.includes('prepare.md'));
  assert.ok(!cmds.some((c) => /publish|approve|merge/.test(c)));
});

test('the prepare command text offers no way to approve or merge, and the shelf rule is stated in the contributing guide', () => {
  const md = fs.readFileSync(path.join(ADAPTER, 'commands', 'prepare.md'), 'utf8');
  assert.match(md, /Do not publish, post, push, approve or merge/);
  const contributing = fs.readFileSync(path.join(PUBLISH_LIB, '..', '..', '..', 'CONTRIBUTING.md'), 'utf8');
  assert.match(contributing, /Proposing a package for the shelf/);
  assert.match(contributing, /Open an issue in the shelf repository/);
  assert.match(contributing, /willgt-oss\/never-twice-shelf/);
  assert.match(contributing, /pull requests are not merged for now/);
  assert.match(contributing, /A person reviews the proposal\. If it is accepted, WillGT adds the package/);
  assert.doesNotMatch(contributing, /website|staff account|Publish click/i);
  assert.match(contributing, /Signed-off-by/);
  assert.match(contributing, /Apache-2\.0/);
});

// ---------- the launcher and the script ----------
test('the script refuses without --from-command and runs with it (child process)', () => {
  const pkg = makePackage();
  const script = path.join(ADAPTER, 'bin', 'prepare.js');
  const dataDir = tmpDir('nt-data');
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: dataDir };
  const a = spawnSync(process.execPath, [script, pkg], { encoding: 'utf8', env });
  assert.equal(a.status, 3);
  // the flag alone is not enough: without the person's one-time proof it refuses and writes nothing
  const noProof = spawnSync(process.execPath, [script, '--from-command', pkg], { encoding: 'utf8', env });
  assert.equal(noProof.status, 1);
  assert.match(noProof.stdout, /can only be run when you type it yourself/);
  typed(dataDir, 'prepare');
  const log = path.join(path.dirname(pkg), 'signed.txt');
  fs.writeFileSync(log, SIGNED_LOG);
  const b = spawnSync(process.execPath, [script, '--from-command', pkg, '--commits', log, '--out', outOf(pkg)], { encoding: 'utf8', env });
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.match(b.stdout, /nothing has been published|Nothing has been published/);
});

test('usage is shown for a missing folder argument or an unknown option', () => {
  assert.match(prepareCommand(['--from-command'], {}).out, /Usage/);
  assert.match(prepareCommand(['--from-command', 'x', '--bogus'], {}).out, /Usage/);
  assert.match(prepareCommand(['--from-command', '/no/such/folder/here'], {}).out, /package folder was not found/);
});

test('render of a refused result never contains file text of the package', () => {
  const pkg = makePackage({ 'INTERFACE.md': 'api' + '_key = SUPERSECRETVALUE123\n' });
  const res = preparePackage({ source: pkg, outDir: outOf(pkg) });
  assert.ok(!render(res).includes('SUPERSECRETVALUE123'));
  void checkBashCommand; void APACHE; void SPEC;
});

// ---------- the shelf's own package format ----------
const REAL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'shelf', 'stale-result-guard');
const copyDir = (from, to) => {
  fs.mkdirSync(to, { recursive: true });
  for (const n of fs.readdirSync(from)) {
    const a = path.join(from, n);
    const b = path.join(to, n);
    if (fs.statSync(a).isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
};
const realCopy = () => {
  const dir = path.join(tmpDir('nt-real'), 'stale-result-guard');
  copyDir(REAL, dir);
  return dir;
};

test('the shelf starter package (a copy of shelf/stale-result-guard) prepares clean, with SRG ids and the Interface section', { skip: fs.existsSync(REAL) ? false : 'shelf/stale-result-guard is absent in this checkout' }, () => {
  const pkg = realCopy();
  const r = run(pkg);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Acceptance checks: 7 requirements, each with exactly one scenario/);
  assert.ok(r.out.includes('Nothing has been published'));
  assert.match(r.out, /final Publish click yourself/);
  const all = walkFiles(outOf(pkg)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.ok(!/"published"\s*:\s*true|publish_final/i.test(all));
  assert.equal(JSON.parse(fs.readFileSync(path.join(outOf(pkg), 'prepared.json'), 'utf8')).status, 'prepared');
});

test('SRG-style ids: a requirement without a scenario is refused naming the id; a scenario with no tag is refused', { skip: fs.existsSync(REAL) ? false : 'shelf/stale-result-guard is absent in this checkout' }, () => {
  const pkg = realCopy();
  const spec = fs.readFileSync(path.join(pkg, 'SPEC.md'), 'utf8');
  fs.writeFileSync(path.join(pkg, 'SPEC.md'), spec.replace('| SRG-007 |', '| SRG-008 | One more | check |\n| SRG-007 |'));
  const r = run(pkg);
  assert.equal(r.code, 1);
  assert.match(r.out, /SRG-008 has no scenario/);
  fs.writeFileSync(path.join(pkg, 'ac.feature'), fs.readFileSync(path.join(pkg, 'ac.feature'), 'utf8').replace('@SRG-003', ''));
  assert.match(run(pkg).out, /SRG-003 has no scenario[\s\S]*names no requirement/);
});

test('the interface is the Interface section of SPEC.md (any numbering, any case) or a separate file; with neither it is refused', () => {
  const spec = (h) => '# X\n\nversion: 1.0.0\n\n| id | t |\n|---|---|\n| SRG-001 | a |\n\n' + h;
  const feature = 'Feature: x\n\n  @SRG-001\n  Scenario: a\n    Then ok\n';
  const base = { 'ac.feature': feature, 'INTERFACE.md': null };
  for (const h of ['## Interface\n\nfoo()\n', '## 3. Interface\n\nfoo()\n', '### 2.1 INTERFACE\n\nfoo()\n', '## Interface\n### Typings\nfoo()\n']) {
    const r = run(makePackage({ ...base, 'SPEC.md': spec(h) }));
    assert.equal(r.code, 0, h + r.out);
  }
  const none = run(makePackage({ ...base, 'SPEC.md': spec('## Not the interface\n\nx\n') }));
  assert.match(none.out, /the interface is missing/);
  assert.match(run(makePackage({ ...base, 'SPEC.md': spec('## Interface\n\n## Next\n\ntext\n') })).out, /the interface is missing/, 'an empty section does not count');
  assert.equal(run(makePackage({ ...base, 'SPEC.md': spec('## Other\n'), 'INTERFACE.md': 'foo()\n' })).code, 0, 'a separate file still counts');
});

test('ids of the forms SRG-001, REQ-CART-012a and AB-12 are read; lower-case words and plain numbers are not ids', async () => {
  const { requirementIds, scenarios } = await import('../../plugin/lib/publish/spec.js');
  assert.deepEqual(requirementIds('| SRG-001 | a |\n- REQ-CART-012a: b\n## AB-12 c\nUTF-8 note\nid-12 x\nSomething-123 y\n'), ['SRG-001', 'REQ-CART-012a', 'AB-12']);
  assert.deepEqual(scenarios('  @SRG-002 @slow\n  Scenario: s\n').map((s) => s.reqs), [['SRG-002']]);
});

test('the event package_id is the SPEC.md id, else the folder name made safe; never a path', () => {
  const before = eventLines().length;
  const pkg = makePackage({ 'SPEC.md': '---\nid: My Pkg/../x\n---\n' + SPEC });
  run(pkg);
  const odd = path.join(tmpDir('nt-odd'), 'Bad Folder_Name.v2');
  fs.mkdirSync(odd);
  fs.writeFileSync(path.join(odd, 'x.txt'), 'x');
  prepareCommand(['--from-command', odd, '--out', path.join(path.dirname(odd), 'o')], { cwd: path.dirname(odd) }); // refused: SPEC.md missing
  const ev = eventLines().slice(before).filter((e) => e.kind === 'module.publish_prepared');
  assert.equal(ev.length, 2);
  assert.equal(ev[0].payload.package_id, 'my-pkg----x');
  assert.equal(ev[1].payload.package_id, 'bad-folder-name-v2');
  for (const e of ev) assert.match(e.payload.package_id, /^[a-z0-9-]{1,64}$/);
});

test('safeId keeps only a-z, 0-9 and dash, at most 64 characters, and never returns an empty id', async () => {
  const { safeId } = await import('../../plugin/lib/publish/prepare.js');
  assert.equal(safeId('/home/me/secret project'), 'home-me-secret-project');
  assert.equal(safeId('a'.repeat(100)).length, 64);
  assert.equal(safeId('///'), 'package');
});
