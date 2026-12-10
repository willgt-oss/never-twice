// FAIL SOFT on a Node below the floor: the two hooks (deny-choose, issue-nonce) never block Claude Code for a user on an old Node (or none).
// They allow, say so ONCE per session (a JSON systemMessage on stdout, the documented way to show a message without blocking), and still
// refuse a Write, Edit, MultiEdit, NotebookEdit or Bash call that names the files holding the person's choice. Typed commands keep their refusal.
// Three old Nodes are used: a stub `node` that prints an old version, a PATH with no node, and the real older-Node binary when this machine has one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { ADAPTER } from '../check/env.js';
import { tmpDir } from '../search/helpers.js';

const BIN = path.join(ADAPTER, 'bin');
const RUN = path.join(BIN, 'run.sh');
const SYSTEM = '/usr/bin:/bin';
const LINE = 'NeverTwice needs Node 22 or newer: install it from nodejs.org';
const REASON = 'NeverTwice is off (Node below 22) and these files hold your choice: your AI may not change them. Type the change yourself or upgrade Node.';
const SHELLS = ['sh', 'dash'].filter((s) => spawnSync('sh', ['-c', `command -v ${s}`]).status === 0);

function realOldNode() {
  const cands = [process.env.NT_OLD_NODE, '/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node'];
  try { const d = path.join(os.homedir(), '.nvm', 'versions', 'node'); for (const v of fs.readdirSync(d)) cands.push(path.join(d, v, 'bin', 'node')); } catch { /* none */ }
  for (const c of cands) {
    if (!c || !fs.existsSync(c)) continue;
    const r = spawnSync(c, ['-v'], { encoding: 'utf8' });
    const m = /^v(\d+)\./.exec((r.stdout || '').trim());
    if (m && Number(m[1]) < 22) return c;
  }
  return null;
}
// a `node` that says v20.19.5 for -v and otherwise runs the real node reporting 20.19.5 (so the typed commands meet a real old-Node check)
function stubNode(version = '20.19.5') {
  const dir = tmpDir('nt-oldnode-stub');
  const pre = path.join(dir, 'stub.cjs');
  fs.writeFileSync(pre, `Object.defineProperty(process, 'versions', { value: Object.assign({}, process.versions, { node: ${JSON.stringify(version)} }) });\n`);
  fs.writeFileSync(path.join(dir, 'node'), `#!/bin/sh\nif [ "$1" = "-v" ]; then echo v${version}; exit 0; fi\nexec "${process.execPath}" --require "${pre}" "$@"\n`, { mode: 0o755 });
  return dir;
}
const ENVS = {
  'a stub node printing v20.19.5': () => ({ PATH: `${stubNode()}:${SYSTEM}`, has: 'Node v20.19.5' }),
  'no node on the PATH': () => ({ PATH: SYSTEM, has: 'no Node' }),
};
const real = realOldNode();
if (real) ENVS['the real older-Node binary'] = () => ({ PATH: `${path.dirname(real)}:${SYSTEM}`, has: 'Node v' });

function hook(sh, name, input, env, tmp) {
  return spawnSync(sh, [RUN, name], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: { PATH: env.PATH, TMPDIR: tmp, CLAUDE_PLUGIN_DATA: path.join(tmp, 'data') } });
}
const call = (tool, input, sid = 's1') => ({ session_id: sid, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: '/tmp' });
const message = (r) => { const t = (r.stdout || '').trim(); return t ? JSON.parse(t).systemMessage : null; };

for (const sh of SHELLS) for (const [label, mk] of Object.entries(ENVS)) {
  test(`OLD NODE [${sh}, ${label}]: a benign Bash, Write or Edit call is ALLOWED with ONE message per session; the second call of the session is silent; a new session gets it again`, () => {
    const env = mk(); const tmp = tmpDir('nt-oldnode-tmp');
    const benign = [call('Bash', { command: 'ls -la' }), call('Write', { file_path: 'src/a.ts', content: 'x' }), call('Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' })];
    const first = hook(sh, 'deny-choose', benign[0], env, tmp);
    assert.equal(first.status, 0, first.stderr);
    const m = message(first);
    assert.match(m, /^NeverTwice is off: it needs Node 22 or newer \(this computer has /); assert.ok(m.includes(env.has), m);
    assert.match(m, /Install Node 22\+ from nodejs\.org\. Until then NeverTwice does not check anything, and its records and settings are only partly protected \(a simple name check\)\.$/);
    for (const b of benign) { const r = hook(sh, 'deny-choose', b, env, tmp); assert.equal(r.status, 0); assert.equal(r.stdout, '', 'silent after the first call'); assert.equal(r.stderr, ''); }
    const other = hook(sh, 'deny-choose', call('Bash', { command: 'ls' }, 'another-session'), env, tmp);
    assert.equal(other.status, 0); assert.ok(message(other));
    // no session id in the input: the user id and the date key the marker, still once
    const noSid = (n) => hook(sh, 'deny-choose', { tool_name: 'Bash', tool_input: { command: n } }, env, tmp);
    assert.ok(message(noSid('ls'))); assert.equal(noSid('pwd').stdout, '');
  });
  test(`OLD NODE [${sh}, ${label}]: every write tool or shell command that names a protected file is DENIED (exit 2, the plain reason): both new names and both older ones; Read is allowed`, () => {
    const env = mk(); const tmp = tmpDir('nt-oldnode-tmp');
    const names = ['.never-twice/decisions/f.reuse.yaml', '.never-twice/project-settings.json', '.willgt/decisions/f.reuse.yaml', '.willgt/never-twice.json'];
    let n = 0;
    for (const p of names) {
      const forms = [p, `./${p}`, `/home/me/project/${p}`, p.replace('decisions', 'dec"isions').replace('project-settings', 'project-"settings"'), p.replace('/', "/'") .replace(/(\.[^/]+)\/'(.*)$/, "$1/'$2'"), p.replace('.never', '.ne\\ver').replace('.willgt', '.wil\\lgt'), p.replace('/', '${IFS}/')];
      for (const f of forms) {
        const inputs = [['Write', { file_path: f, content: 'x' }], ['Edit', { file_path: f, old_string: 'a', new_string: 'b' }], ['MultiEdit', { file_path: f, edits: [] }], ['NotebookEdit', { notebook_path: f }], ['Bash', { command: `echo x > ${f}` }], ['Bash', { command: `cd ${path.dirname(p)} && rm ${path.basename(p)}` }]];
        for (const [tool, input] of inputs) {
          if (tool === 'Bash' && input.command.startsWith('cd ') && !/decisions$/.test(path.dirname(p))) continue; // only the folder name would be in the text: a known limit
          const r = hook(sh, 'deny-choose', call(tool, input, `p${n++}`), env, tmp);
          assert.equal(r.status, 2, `${tool} ${JSON.stringify(input)}\n${r.stdout}${r.stderr}`); assert.equal(r.stderr.trim(), REASON); assert.equal(r.stdout, '');
        }
      }
      const read = hook(sh, 'deny-choose', call('Read', { file_path: p }, `r${n++}`), env, tmp);
      assert.equal(read.status, 0, p); assert.equal(read.stderr, '');
      for (const tool of ['Grep', 'Glob']) assert.equal(hook(sh, 'deny-choose', call(tool, { pattern: p }, `g${n++}`), env, tmp).status, 0, tool);
    }
    assert.ok(n > 60);
    // other paths that merely look alike are allowed
    for (const f of ['.never-twice/packages/p/SPEC.md', '.willgt/packages/p/SPEC.md', '.willgt/skills.yaml', '.willgt/decisions/other.decision.yaml', 'notes/decisions.md', '.never-twice-x/decisions.txt']) assert.equal(hook(sh, 'deny-choose', call('Write', { file_path: f, content: 'x' }, `o${n++}`), env, tmp).status, 0, f);
  });
  test(`OLD NODE [${sh}, ${label}]: issue-nonce exits 0, writes no nonce file, and shares the once-per-session message with the guard hook`, () => {
    const env = mk(); const tmp = tmpDir('nt-oldnode-tmp');
    const nonce = (sid) => hook(sh, 'issue-nonce', { session_id: sid, hook_event_name: 'UserPromptSubmit', prompt: '/never-twice:choose build' }, env, tmp);
    const a = nonce('sa'); assert.equal(a.status, 0); assert.ok(message(a)); assert.equal(a.stderr, '');
    const b = nonce('sa'); assert.equal(b.status, 0); assert.equal(b.stdout, '');
    assert.equal(hook(sh, 'deny-choose', call('Bash', { command: 'ls' }, 'sa'), env, tmp).stdout, '', 'the guard hook stays silent: the message was already shown in this session');
    assert.ok(message(hook(sh, 'deny-choose', call('Bash', { command: 'ls' }, 'sb'), env, tmp)));
    assert.ok(!fs.existsSync(path.join(tmp, 'data')), 'no data folder, no nonce file');
    assert.deepEqual(fs.readdirSync(tmp).filter((f) => !f.startsWith('never-twice-oldnode-')), []);
  });
}

test('OLD NODE: typed commands and every other subcommand keep their clear refusal and a non-zero exit; a missing node says the same line', () => {
  const stub = stubNode(); const dataDir = tmpDir('nt-data');
  for (const cmd of ['check', 'choose', 'setup', 'end', 'receipt', 'get', 'prepare']) {
    const r = spawnSync('sh', [RUN, cmd, 'x'], { env: { PATH: `${stub}:${SYSTEM}`, CLAUDE_PLUGIN_DATA: dataDir }, encoding: 'utf8' });
    assert.equal(r.status, 1, cmd); assert.equal(r.stdout.trim(), LINE, cmd);
  }
  const none = spawnSync('sh', [RUN, 'check', 'x'], { env: { PATH: SYSTEM }, encoding: 'utf8' });
  assert.equal(none.status, 1); assert.equal(none.stdout.trim(), LINE);
  assert.equal(spawnSync('sh', [RUN, 'bogus'], { env: { PATH: `${stub}:${SYSTEM}` }, encoding: 'utf8' }).status, 2);
  if (real) { const r = spawnSync('sh', [RUN, 'check', 'x'], { env: { PATH: `${path.dirname(real)}:${SYSTEM}`, CLAUDE_PLUGIN_DATA: dataDir }, encoding: 'utf8' }); assert.equal(r.status, 1); assert.equal(r.stdout.trim(), LINE); }
});
test('OLD NODE: the typed commands refused on an old Node leave the data folder and the project untouched', () => {
  const stub = stubNode(); const dataDir = tmpDir('nt-data'); const proj = tmpDir('nt-proj');
  spawnSync('sh', [RUN, 'choose', '--from-command', 'build'], { env: { PATH: `${stub}:${SYSTEM}`, CLAUDE_PLUGIN_DATA: dataDir }, cwd: proj, encoding: 'utf8' });
  assert.deepEqual(fs.readdirSync(proj), []); assert.deepEqual(fs.readdirSync(dataDir), []);
});
test('OLD NODE: with Node 22 or newer nothing changes: the fail-soft branch is not taken (a stub 22 and the real node here go to the node guard)', () => {
  const dir = stubNode('22.0.0');
  const r = spawnSync('sh', [RUN, 'deny-choose'], { input: JSON.stringify(call('Write', { file_path: '.never-twice/decisions/f.reuse.yaml', content: 'x' })), env: { PATH: `${dir}:${SYSTEM}`, CLAUDE_PLUGIN_DATA: tmpDir('nt-data') }, encoding: 'utf8' });
  assert.ok(!/NeverTwice is off/.test(r.stdout + r.stderr), 'no fail-soft message with a new Node');
  assert.equal(r.status, 2, 'the node guard itself denies the protected path');
  if (Number(process.versions.node.split('.')[0]) >= 22) {
    const ok = spawnSync('sh', [RUN, 'deny-choose'], { input: JSON.stringify(call('Bash', { command: 'ls' })), env: { PATH: `${path.dirname(process.execPath)}:${SYSTEM}`, CLAUDE_PLUGIN_DATA: tmpDir('nt-data') }, encoding: 'utf8' });
    assert.equal(ok.status, 0); assert.equal(ok.stdout, ''); assert.equal(ok.stderr, '');
  }
});
test('OLD NODE: the fail-soft branch of run.sh is plain POSIX shell and plain utilities: no node, no python, no bash-isms', () => {
  const src = fs.readFileSync(RUN, 'utf8');
  const a = src.indexOf('# FAIL SOFT for the two hooks'); const b = src.indexOf('if ! command -v node');
  assert.ok(a > 0 && b > a);
  const code = src.slice(a, b).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.ok(!/\bpython|\bperl\b|\bruby\b|\bawk\b|\bbash\b|\bjq\b|node\s+["$-]|\bnpx\b/.test(code.replace(/node -v/g, '')), 'no interpreter other than the shell');
  assert.ok(!/<<<|\$'|\bfunction\b|\blocal\b|\bsource\b|==|=\(|\$\{[A-Za-z_]+\/|\$\(\(|\becho -e|\bset -o pipefail/.test(code.replace(/\[\[:[a-z]+:\]\]/g, '')), 'no bash-ism (the POSIX [[:space:]] classes are fine)');
  const used = new Set([...code.replace(/'[^']*'/g, "''").matchAll(/(?:^|[|;&(]\s*|\bthen\s+|\bdo\s+|\$\()\s*([a-z][a-z0-9_-]*)\b/gm)].map((m) => m[1]));
  const allowed = new Set(['case', 'if', 'then', 'fi', 'else', 'esac', 'node', 'printf', 'sed', 'head', 'tr', 'cut', 'wc', 'id', 'date', 'cat', 'echo', 'exit', 'grep', 'umask', 'test', 'dd', 'find', 'mkdir', 'set', 'deny-choose', 'issue-nonce']);
  for (const u of used) assert.ok(allowed.has(u), `a command outside the plain set: ${u}`);
  for (const sh of SHELLS) assert.equal(spawnSync(sh, ['-n', RUN]).status, 0, `${sh} -n`);
  // the branch is only for the two hook subcommands
  assert.match(src.slice(a, b), /case "\$1" in\n {2}deny-choose\|issue-nonce\)/);
});

// ---------------- round 6: the marker is created safely, a closed stdin never hangs, and the documented limits are pinned
const UID = typeof process.getuid === 'function' ? process.getuid() : 0;
const oldEnv = () => ({ PATH: `${stubNode()}:${SYSTEM}`, has: 'Node v20.19.5' });
const mdir = (tmp) => path.join(tmp, `never-twice-oldnode-${UID}`);
for (const sh of SHELLS) {
  test(`OLD NODE [${sh}]: a closed stdin (<&-) never hangs: the hook returns at once with the message once, then silent (the input is read as empty: the call is allowed)`, () => {
    const env = oldEnv(); const tmp = tmpDir('nt-oldnode-tmp');
    for (const [name, want] of [['deny-choose', true], ['deny-choose', false], ['issue-nonce', false]]) {
      const t0 = Date.now();
      const r = spawnSync(sh, ['-c', `${sh} "${RUN}" ${name} <&-`], { encoding: 'utf8', timeout: 20000, env: { PATH: env.PATH, TMPDIR: tmp } });
      assert.equal(r.status, 0, `${name} ${r.stderr}`); assert.ok(Date.now() - t0 < 10000, 'it did not wait for input');
      assert.equal(Boolean(message(r)), want, `${name} message ${want}`);
    }
  });
  test(`OLD NODE [${sh}]: a symlink planted where the marker would be is never written through (a link to a file, a dangling link, and a linked per-user folder)`, () => {
    const env = oldEnv();
    // a link to an existing file: the file is not truncated
    let tmp = tmpDir('nt-oldnode-tmp'); const victim = path.join(tmpDir('nt-victim'), 'precious.txt'); fs.writeFileSync(victim, 'do not truncate me');
    fs.mkdirSync(mdir(tmp), { mode: 0o700 }); fs.symlinkSync(victim, path.join(mdir(tmp), 'm-s1'));
    let r = hook(sh, 'deny-choose', call('Bash', { command: 'ls' }, 's1'), env, tmp);
    assert.equal(r.status, 0); assert.equal(fs.readFileSync(victim, 'utf8'), 'do not truncate me'); assert.equal(r.stdout, '', 'no marker, no message');
    // a DANGLING link: the target is not created
    tmp = tmpDir('nt-oldnode-tmp'); const target = path.join(tmpDir('nt-victim'), 'not-there.txt');
    fs.mkdirSync(mdir(tmp), { mode: 0o700 }); fs.symlinkSync(target, path.join(mdir(tmp), 'm-s2'));
    r = hook(sh, 'deny-choose', call('Bash', { command: 'ls' }, 's2'), env, tmp);
    assert.equal(r.status, 0); assert.ok(!fs.existsSync(target), 'the link target was not created'); assert.equal(r.stdout, '');
    // the per-user folder itself is a link to somewhere else: nothing is written there
    tmp = tmpDir('nt-oldnode-tmp'); const elsewhere = tmpDir('nt-elsewhere'); fs.symlinkSync(elsewhere, mdir(tmp));
    r = hook(sh, 'deny-choose', call('Bash', { command: 'ls' }, 's3'), env, tmp);
    assert.equal(r.status, 0); assert.deepEqual(fs.readdirSync(elsewhere), []); assert.equal(r.stdout, '');
    // a plain run makes the per-user folder private (0700) and one empty file in it
    tmp = tmpDir('nt-oldnode-tmp'); r = hook(sh, 'deny-choose', call('Bash', { command: 'ls' }, 's4'), env, tmp);
    assert.ok(message(r)); assert.equal(fs.statSync(mdir(tmp)).mode & 0o777, 0o700); assert.deepEqual(fs.readdirSync(mdir(tmp)), ['m-s4']); assert.equal(fs.statSync(path.join(mdir(tmp), 'm-s4')).size, 0);
  });
  test(`OLD NODE [${sh}]: a node that prints nothing for -v is treated as no Node, with the same message`, () => {
    const dir = tmpDir('nt-silentnode'); fs.writeFileSync(path.join(dir, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const tmp = tmpDir('nt-oldnode-tmp'); const r = hook(sh, 'deny-choose', call('Bash', { command: 'ls' }, 'q1'), { PATH: `${dir}:${SYSTEM}` }, tmp);
    assert.equal(r.status, 0); assert.match(message(r), /\(this computer has no Node\)/);
  });
  test(`OLD NODE [${sh}] known limit: a Bash call that only READS a protected path is denied while Node is old (over-match, documented)`, () => {
    const env = oldEnv(); const tmp = tmpDir('nt-oldnode-tmp');
    for (const c of ['cat .never-twice/decisions/f.reuse.yaml', 'git add .never-twice/project-settings.json', 'grep reuse_guard .willgt/never-twice.json']) {
      const r = hook(sh, 'deny-choose', call('Bash', { command: c }, 'k1'), env, tmp); assert.equal(r.status, 2, c); assert.equal(r.stderr.trim(), REASON);
    }
  });
  test(`OLD NODE [${sh}] known limit: a command that builds the path another way is NOT stopped (under-match, documented)`, () => {
    const env = oldEnv(); const tmp = tmpDir('nt-oldnode-tmp');
    for (const c of ['cd .never-twice && rm decisions/x.reuse.yaml', 'D=.never-; rm ${D}twice/dec*/x', 'cd .never-twice/dec* && rm x', 'printf x > ".never-twice/dec"ision*/x']) {
      const r = hook(sh, 'deny-choose', call('Bash', { command: c }, 'k2'), env, tmp); assert.equal(r.status, 0, c);
    }
  });
}
test('OLD NODE: the message no longer promises protection (wording): it says "only partly protected (a simple name check)"', () => {
  const src = fs.readFileSync(RUN, 'utf8');
  assert.ok(!/cannot be changed by your AI/.test(src)); assert.match(src, /its records and settings are only partly protected \(a simple name check\)/);
});

// NB-14: the old-Node guard reads up to 64 MB (head -c 67108864); a longer input is refused with one plain line, never scanned in part.
const BIGCAP = 64 * 1024 * 1024;
const CAPLINE = 'NeverTwice cannot check this tool call on a Node below 22: it is over 64 MB, so it is refused. Upgrade Node to 22 or newer.';
function bigInput(padBytes, tail) {
  const head = '{"session_id":"big","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"echo ';
  return head + 'a'.repeat(padBytes) + tail + '"},"cwd":"/tmp"}';
}
for (const sh of SHELLS) {
  test(`OLD NODE NB-14 [${sh}]: a protected name after 5 MB of padding is DENIED; 50 MB benign input is allowed fast; over the cap is refused with one plain line`, () => {
    const env = ENVS['a stub node printing v20.19.5'](); const tmp = tmpDir('nt-oldnode-tmp');
    const t0 = Date.now();
    const late = hook(sh, 'deny-choose', bigInput(5 * 1024 * 1024, ' > .never-twice/decisions/x.reuse.yaml'), env, tmp);
    assert.equal(late.status, 2, `${late.stdout}${late.stderr}`.slice(0, 300)); assert.equal(late.stderr.trim(), REASON);
    const benign = hook(sh, 'deny-choose', bigInput(50 * 1024 * 1024, ' done'), env, tmp);
    assert.equal(benign.status, 0, benign.stderr.slice(0, 300));
    assert.ok(Date.now() - t0 < 60000, 'fast');
    const over = hook(sh, 'deny-choose', bigInput(BIGCAP + 1024, ' done'), env, tmp);
    assert.equal(over.status, 2); assert.equal(over.stderr.trim(), CAPLINE);
    const overNonce = hook(sh, 'issue-nonce', bigInput(BIGCAP + 1024, ' done'), env, tmp);
    assert.equal(overNonce.status, 0);
  });
  test(`OLD NODE NB-14 [${sh}]: a closed stdin exits 0 in under 1 s; empty stdin and NUL bytes exit 0`, () => {
    const env = ENVS['a stub node printing v20.19.5'](); const tmp = tmpDir('nt-oldnode-tmp');
    const t0 = Date.now();
    const closed = spawnSync('/bin/sh', ['-c', `exec ${sh} "$0" deny-choose <&-`, RUN], { encoding: 'utf8', timeout: 5000, env: { PATH: env.PATH, TMPDIR: tmp } });
    assert.equal(closed.status, 0, closed.stderr); assert.ok(Date.now() - t0 < 1000, 'closed stdin is fast');
    assert.equal(hook(sh, 'deny-choose', '', env, tmp).status, 0);
    assert.equal(hook(sh, 'deny-choose', '\0\0\0\0', env, tmp).status, 0);
  });
}

// B-3 (QA of PR 198): the cap is exact also from a PIPE: cap + 1, cap + 34 are refused, the cap itself passes.
function exactBytes(total, tail) {
  const head = '{"session_id":"cap","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"echo ';
  const end = tail + '"},"cwd":"/tmp"}';
  return head + 'a'.repeat(total - head.length - end.length) + end;
}
for (const sh of SHELLS) test(`OLD NODE B-3 [${sh}]: through a pipe an input of cap+1 and cap+34 bytes is refused with the plain line (also with the name after the cut); exactly the cap is allowed`, () => {
  const env = ENVS['a stub node printing v20.19.5'](); const tmp = tmpDir('nt-oldnode-tmp');
  for (const extra of [1, 34]) {
    const r = hook(sh, 'deny-choose', exactBytes(BIGCAP + extra, ' ; cp x .never-twice/decisions/f.reuse.yaml'), env, tmp);
    assert.equal(r.status, 2, `cap+${extra}: ${r.stderr.slice(0, 200)}`); assert.equal(r.stderr.trim(), CAPLINE);
  }
  const ok = hook(sh, 'deny-choose', exactBytes(BIGCAP, ' done'), env, tmp);
  assert.equal(ok.status, 0, ok.stderr.slice(0, 200));
  const at = hook(sh, 'deny-choose', exactBytes(BIGCAP, ' ; cp x .never-twice/decisions/f.reuse.yaml'), env, tmp);
  assert.equal(at.status, 2); assert.equal(at.stderr.trim(), REASON, 'the name inside the cap is still denied');
});
