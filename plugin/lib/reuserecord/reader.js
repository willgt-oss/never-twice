// A small line-by-line reader for the reuse record (the hub's template shape). Linear, bounded, fail closed.
// It locates capability blocks (so the writer can replace one without touching the rest of the file),
// reads back the entries this plugin writes, and checks a file against the template's shape rules.

import { isKebab } from './yaml.js';

export const MAX_LINES = 20000;
export const MAX_LINE_CHARS = 20000;
export const MAX_BYTES = 2 * 1024 * 1024;

export class RecordError extends Error {}

export const TEMPLATE_TOP_KEYS = ['feature_id', 'date', 'by', 'capabilities', 'integrations', 'module_candidates'];
export const REQUIRED_TOP_KEYS = ['feature_id', 'date', 'capabilities'];

const indentOf = (line) => {
  let i = 0;
  while (i < line.length && line.charCodeAt(i) === 32) i++;
  return i;
};

function splitLines(text) {
  if (typeof text !== 'string' || text.length > MAX_BYTES) throw new RecordError('reuse record is missing or too large');
  const lines = text.split('\n');
  if (lines.length > MAX_LINES) throw new RecordError('reuse record has too many lines');
  lines.forEach((l, i) => {
    if (l.length > MAX_LINE_CHARS) throw new RecordError(`line ${i + 1} is too long`);
    for (let k = 0; k < l.length; k++) {
      const c = l.charCodeAt(k);
      if (c === 9) throw new RecordError(`line ${i + 1} has a tab in its indent`);
      if (c !== 32) break;
    }
  });
  return lines;
}

const blank = (l) => l.trim() === '' || l.trim()[0] === '#';

function scalarOf(rest) {
  const v = rest.trim();
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

/**
 * Where the capabilities are. Returns { lines, capLine, capEnd, blocks: [{ id, start, end }] } (end exclusive).
 * Throws RecordError when there is no `capabilities:` section.
 */
export function locateCapabilities(text) {
  return locateList(text, 'capabilities');
}

/** The same for any top-level list key (capabilities, module_candidates). Throws RecordError when the key is absent. */
export function locateList(text, key) {
  const lines = splitLines(text);
  let capLine = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === `${key}:` || lines[i] === `${key}: []`) {
      capLine = i;
      break;
    }
  }
  if (capLine < 0) throw new RecordError(`no ${key} section`);
  let capEnd = lines.length;
  for (let i = capLine + 1; i < lines.length; i++) {
    if (!blank(lines[i]) && indentOf(lines[i]) === 0) {
      capEnd = i;
      break;
    }
  }
  const blocks = [];
  for (let i = capLine + 1; i < capEnd; i++) {
    if (indentOf(lines[i]) === 2 && lines[i].startsWith('  - ')) {
      if (blocks.length) blocks[blocks.length - 1].end = i;
      blocks.push({ id: '', start: i, end: capEnd });
    }
    if (blocks.length) {
      const b = blocks[blocks.length - 1];
      const t = lines[i].trim();
      const body = t.startsWith('- ') && i === b.start ? t.slice(2) : indentOf(lines[i]) === 4 ? t : '';
      if (b.id === '' && body.startsWith('id:')) b.id = scalarOf(body.slice(3));
    }
  }
  return { lines, capLine, capEnd, blocks };
}

/**
 * The ids under the top-level `module_candidates:` block, read the way the shared reuse-record reader reads them:
 * the block starts at a line that is exactly `module_candidates:` (an inline `[]` is not a block); it ends at the first
 * non-empty line that does not start with whitespace and is not a comment; an id is the first word after `- id:` on an
 * indented line, and ids that start with `<` (template placeholders) are ignored.
 */
export function moduleCandidateIds(text) {
  const ids = [];
  let inBlock = false;
  for (const line of splitLines(text)) {
    if (!inBlock) {
      if (line.trimEnd() === 'module_candidates:' && line === line.trimStart()) inBlock = true;
      continue;
    }
    if (line.length > 0 && line.trimStart() === line && line[0] !== '#') break;
    const t = line.trimStart();
    if (t === line || !t.startsWith('- id:')) continue;
    const rest = t.slice(5).trimStart();
    let end = 0;
    while (end < rest.length && rest.charCodeAt(end) > 32) end++;
    const id = rest.slice(0, end);
    if (id && !id.startsWith('<')) ids.push(id);
  }
  return ids;
}

/** The module_candidates entries as objects: [{ id, part, why_reusable, covered_by, recommendation, confirmation }]. */
export function parseCandidates(text) {
  let loc;
  try {
    loc = locateList(text, 'module_candidates');
  } catch {
    return [];
  }
  return loc.blocks.map((b) => {
    const o = { id: b.id };
    let block = null;
    for (let i = b.start + 1; i < b.end; i++) {
      const line = loc.lines[i];
      const t = line.trim();
      if (block && (blank(line) || indentOf(line) > 4)) {
        if (!blank(line)) o[block] = o[block] ? `${o[block]} ${t}` : t;
        continue;
      }
      block = null;
      if (blank(line)) continue;
      const at = t.indexOf(':');
      if (at < 1) continue;
      const key = t.slice(0, at);
      const rest = t.slice(at + 1).trim();
      if (rest === '>-' || rest === '>' || rest === '|' || rest === '|-') block = key;
      else o[key] = scalarOf(rest);
    }
    return o;
  });
}

/**
 * The entries of each capability: { id, need, recommendation, why, found: [{ section, name, ...keys }] }.
 * Reads the shape this plugin writes and the hub template shape; unknown keys are kept in `extra`.
 */
export function parseEntries(text) {
  const { lines, blocks } = locateCapabilities(text);
  return blocks.map((b) => {
    const cap = { id: b.id, need: '', recommendation: '', why: '', choice: '', found: [] };
    let section = null;
    let item = null;
    let block = null;
    for (let i = b.start; i < b.end; i++) {
      const line = lines[i];
      const ind = indentOf(line);
      const t = line.trim();
      if (block && (blank(line) || ind > block.indent)) {
        if (!blank(line)) cap[block.key] = cap[block.key] ? `${cap[block.key]} ${t}` : t;
        continue;
      }
      block = null;
      if (blank(line)) continue;
      if (ind <= 4) {
        const body = t.startsWith('- ') ? t.slice(2) : t;
        const at = body.indexOf(':');
        if (at < 0) continue;
        const key = body.slice(0, at);
        const rest = body.slice(at + 1);
        section = null;
        if (key === 'need' || key === 'why' || key === 'recommendation' || key === 'choice' || key === 'outcome' || key === 'finished_at') {
          const r = rest.trim();
          if (r === '>-' || r === '>' || r === '|' || r === '|-') block = { key, indent: ind };
          else cap[key] = scalarOf(rest);
        } else if (key === 'found') section = 'found';
      } else if (ind === 6 && t.endsWith(':')) {
        section = t.slice(0, -1);
        item = null;
      } else if (ind === 8 && t.startsWith('- ')) {
        item = { section };
        cap.found.push(item);
        const body = t.slice(2);
        const at = body.indexOf(':');
        if (at > 0) item[body.slice(0, at)] = scalarOf(body.slice(at + 1));
      } else if (ind === 10 && item) {
        const at = t.indexOf(':');
        if (at > 0) item[t.slice(0, at)] = scalarOf(t.slice(at + 1));
      }
    }
    return cap;
  });
}

/**
 * Shape rules of the hub tool (from the template): top-level keys are the template's keys; capability ids are kebab-case;
 * flow lists sit on ONE line; `kind:` is on its own line (no `{ ... kind: ... }` flow mapping); required keys exist.
 * @param {string} text
 * @param {{ topKeys?: string[], capKeys?: string[] }} template keys read from the template fixture
 * @returns {string[]} violations (empty when the text conforms)
 */
export function conformance(text, template = {}) {
  const out = [];
  let lines;
  try {
    lines = splitLines(text);
  } catch (e) {
    return [e.message];
  }
  const top = new Set();
  const capKeys = new Set();
  lines.forEach((line, i) => {
    if (blank(line)) return;
    const ind = indentOf(line);
    const t = line.trim();
    const n = i + 1;
    if (ind === 0) {
      const at = t.indexOf(':');
      if (at < 1) out.push(`line ${n}: not a key`);
      else top.add(t.slice(0, at));
    }
    if (ind === 4 && !t.startsWith('-')) {
      const at = t.indexOf(':');
      if (at > 0) capKeys.add(t.slice(0, at));
    }
    const open = (t.match(/\[/g) || []).length;
    const close = (t.match(/\]/g) || []).length;
    if (open !== close) out.push(`line ${n}: a flow list must sit on one line`);
    const brace = t.indexOf('{');
    if (brace >= 0) {
      const k = t.indexOf('kind:', brace);
      if (k >= 0 && t.indexOf('}', k) >= 0) out.push(`line ${n}: kind: must be on its own line`);
    }
  });
  const allowedTop = template.topKeys || TEMPLATE_TOP_KEYS;
  for (const k of top) if (!allowedTop.includes(k)) out.push(`unknown top-level key: ${k}`);
  for (const k of REQUIRED_TOP_KEYS) if (!top.has(k)) out.push(`missing top-level key: ${k}`);
  if (template.capKeys) for (const k of capKeys) if (!template.capKeys.includes(k)) out.push(`unknown capability key: ${k}`);
  try {
    for (const b of locateCapabilities(text).blocks) if (!isKebab(b.id)) out.push(`capability id is not kebab-case: ${JSON.stringify(b.id)}`);
  } catch (e) {
    out.push(e.message);
  }
  return out;
}

/** Template keys, read line by line from a copy of the template: top-level keys and capability-level keys. */
export function templateKeys(templateText) {
  const topKeys = [];
  const capKeys = [];
  for (const line of templateText.split('\n')) {
    if (blank(line)) continue;
    const ind = indentOf(line);
    const t = line.trim();
    const body = t.startsWith('- ') ? t.slice(2) : t;
    const at = body.indexOf(':');
    if (at < 1) continue;
    const key = body.slice(0, at);
    if (!/^[a-z_][a-z0-9_]*$/.test(key)) continue;
    if (ind === 0 && !topKeys.includes(key)) topKeys.push(key);
    else if ((ind === 4 || (ind === 2 && t.startsWith('- '))) && !capKeys.includes(key)) capKeys.push(key);
  }
  return { topKeys, capKeys };
}
