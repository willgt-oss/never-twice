// The plugin-root variable can be missing in a hook process or a shell line (Claude Code does not promise it there). The launcher finds
// the plugin from its own path, so the guard, the typed-command proof flow, and the commands must all work with it ABSENT: the key test
// files run a second time in a child process with the variable removed (check/env.js leaves it unset when NT_TEST_UNSET_PLUGIN_ROOT=1).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILES = ['guard/person-only.test.js', 'guard/guard.test.js', 'guard/launcher-name.test.js', 'guard/fold.test.js', 'guard/reuse-guard.test.js', 'choose/choose.test.js', 'choose/ac.test.js', 'check/ac.test.js'];
for (const f of FILES) {
  test(`${f} passes with CLAUDE_PLUGIN_ROOT absent from the environment`, () => {
    const env = { ...process.env, NT_TEST_UNSET_PLUGIN_ROOT: '1' };
    delete env.CLAUDE_PLUGIN_ROOT; delete env.NODE_OPTIONS; delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(HERE, '..', f)], { env, encoding: 'utf8', timeout: 300000 });
    const m = /# fail (\d+)/.exec(r.stdout);
    assert.ok(m && /# pass [1-9]/.test(r.stdout), r.stdout.slice(-400));
    assert.equal(m[1], '0', r.stdout.slice(-1200));
    assert.equal(r.status, 0);
  });
}
