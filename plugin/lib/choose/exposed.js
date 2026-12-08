// The actions the plugin exposes to the AI session, read from the plugin's own files:
// commands the model may invoke (disable-model-invocation not true), skills, and hooks.
// A test asserts none of them is a choose action.

import fs from 'node:fs';
import path from 'node:path';

export function frontmatter(text) {
  const lines = text.split('\n');
  if (lines[0] !== '---') return {};
  const out = {};
  for (let i = 1; i < lines.length && lines[i] !== '---'; i++) {
    const at = lines[i].indexOf(':');
    if (at > 0) out[lines[i].slice(0, at).trim()] = unquote(lines[i].slice(at + 1).trim());
  }
  return out;
}

/** A front matter value: plain text as it is, or "double quoted" text with \" and \\ unescaped (the plain form the directory asks for). */
function unquote(v) {
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') return v.slice(1, -1).replace(/\\(["\\])/g, '$1');
  return v;
}

const listMd = (dir) => {
  try {
    return fs.readdirSync(dir).filter((n) => n.endsWith('.md')).map((n) => path.join(dir, n));
  } catch {
    return [];
  }
};

/** @returns {{ kind: 'command'|'skill', name: string, file: string, text: string }[]} */
export function listAiExposedActions(pluginRoot) {
  const out = [];
  for (const f of listMd(path.join(pluginRoot, 'commands'))) {
    const text = fs.readFileSync(f, 'utf8');
    if (frontmatter(text)['disable-model-invocation'] !== 'true') out.push({ kind: 'command', name: path.basename(f, '.md'), file: f, text });
  }
  let skills = [];
  try {
    skills = fs.readdirSync(path.join(pluginRoot, 'skills'));
  } catch {
    /* none */
  }
  for (const s of skills) {
    const f = path.join(pluginRoot, 'skills', s, 'SKILL.md');
    if (fs.existsSync(f)) out.push({ kind: 'skill', name: s, file: f, text: fs.readFileSync(f, 'utf8') });
  }
  return out;
}
