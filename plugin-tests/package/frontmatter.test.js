// The front matter of every command and of the skill is PLAIN (one key: value per line; a value with a colon, #, bracket, quote,
// semicolon or parenthesis in double quotes), so Claude Code and the plugin directory read it the same way. This file holds the
// strict reader used by the test, and checks every file of the plugin with it, and checks that the reader itself refuses bad lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADAPTER } from '../check/env.js';
import { frontmatter } from '../../plugin/lib/choose/exposed.js';

/** Strict reader: { ok, values, problems }. A value is plain text without special characters, or "double quoted" with \" and \\ only. */
function strictFrontmatter(text) {
  const lines = text.split('\n');
  const problems = [];
  const values = {};
  if (lines[0] !== '---') return { ok: false, values, problems: ['no opening ---'] };
  const end = lines.indexOf('---', 1);
  if (end === -1) return { ok: false, values, problems: ['no closing ---'] };
  for (let i = 1; i < end; i++) {
    const ln = lines[i];
    if (ln.trim() === '') continue;
    if (ln.includes('\t')) { problems.push(`line ${i + 1}: tab`); continue; }
    const m = /^([A-Za-z][A-Za-z0-9_-]*): (.*)$/.exec(ln);
    if (!m) { problems.push(`line ${i + 1}: not "key: value"`); continue; }
    if (Object.prototype.hasOwnProperty.call(values, m[1])) problems.push(`line ${i + 1}: repeated key ${m[1]}`);
    const v = m[2];
    if (v[0] === '"') {
      if (v.length < 2 || v[v.length - 1] !== '"') { problems.push(`line ${i + 1}: unclosed quote`); continue; }
      let out = '';
      for (let k = 1; k < v.length - 1; k++) {
        if (v[k] === '\\') { const nx = v[k + 1]; if (nx !== '"' && nx !== '\\') { problems.push(`line ${i + 1}: bad escape \\${nx}`); break; } out += nx; k++; } else if (v[k] === '"') { problems.push(`line ${i + 1}: unescaped quote`); break; } else out += v[k];
      }
      values[m[1]] = out;
    } else {
      if (/: |:$| #|[[\]{}"'();&*!|>%@`]/.test(v)) problems.push(`line ${i + 1}: ${m[1]} holds a special character and is not in double quotes`);
      values[m[1]] = v;
    }
  }
  return { ok: problems.length === 0, values, problems };
}

const COMMANDS = path.join(ADAPTER, 'commands');
const files = fs.readdirSync(COMMANDS).filter((f) => f.endsWith('.md')).map((f) => path.join(COMMANDS, f)).concat(path.join(ADAPTER, 'skills', 'never-twice-check', 'SKILL.md'));

test('the nine command files and the skill have plain front matter (read strictly)', () => {
  assert.equal(files.length, 10);
  for (const f of files) {
    const r = strictFrontmatter(fs.readFileSync(f, 'utf8'));
    assert.deepEqual(r.problems, [], path.basename(f));
    assert.ok(r.values.description && r.values.description.length > 10, `${path.basename(f)} has a description`);
  }
});

test('the strict reading equals the plugin reader and means what it meant: the quoted values carry their quotes and colons inside', () => {
  const refresh = strictFrontmatter(fs.readFileSync(path.join(COMMANDS, 'refresh.md'), 'utf8')).values;
  assert.equal(refresh['argument-hint'], '[url of a shelf index, or the path of an index.json file] (optional: without it the default shelf, or the address you gave before, is used)');
  assert.equal(refresh['disable-model-invocation'], 'true');
  assert.equal(refresh['allowed-tools'], 'Bash(sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh":*)');
  for (const f of files) assert.deepEqual(frontmatter(fs.readFileSync(f, 'utf8')), strictFrontmatter(fs.readFileSync(f, 'utf8')).values, path.basename(f));
});

test('every command grants only the launcher and carries the launcher line (the same text in the grant and in the inline line)', () => {
  for (const f of files.filter((x) => x.includes('commands'))) {
    const text = fs.readFileSync(f, 'utf8');
    const name = path.basename(f, '.md');
    assert.equal(strictFrontmatter(text).values['allowed-tools'], 'Bash(sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh":*)', name);
    assert.ok(text.includes(`!\`sh "\${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" ${name} --from-command`), name);
  }
});

test('the strict reader refuses what the portal refused: the old refresh line, an unquoted bracket, quote, hash, semicolon, parenthesis, a tab, anchors, a repeated key', () => {
  const bad = (line) => strictFrontmatter(`---\n${line}\n---\nbody`).ok;
  assert.equal(bad('argument-hint: [url of a shelf index, or the path of an index.json file] (optional: without it the default shelf, or the address you gave before, is used)'), false);
  assert.equal(bad('allowed-tools: Bash(sh "x":*)'), false);
  assert.equal(bad('description: use when: the build fails'), false);
  assert.equal(bad('description: a note # not a comment'), false);
  assert.equal(bad('description: one; two'), false);
  assert.equal(bad('description: with (parentheses)'), false);
  assert.equal(bad('description: &anchor value'), false);
  assert.equal(bad('description: *alias'), false);
  assert.equal(bad('description: "unescaped "inner" quote"'), false);
  assert.equal(bad('description: "bad \\q escape"'), false);
  assert.equal(bad('description:\tvalue'), false);
  assert.equal(strictFrontmatter('---\na: "x"\na: "y"\n---\n').ok, false);
  assert.equal(bad('description: "fine: with a colon (and brackets) [ok] and \\"quotes\\""'), true);
  assert.equal(bad('disable-model-invocation: true'), true);
});
