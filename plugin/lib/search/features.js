// Feature records: what the developer decided before, read from the reuse-record files of past features.
//
// Two shapes are read, both with a tiny linear line reader (no regex over input, bounded work):
//   1. the reuse record `*.reuse.yaml` (for example `.never-twice/decisions/<feature_id>.reuse.yaml`; an older `.willgt/decisions/` is read too):
//        feature_id, date, by, capabilities: [ { id, need, found: { internal|oss|service: [ { name } ] }, recommendation, ... } ]
//   2. for tolerance, the flat `reuse-scan.yaml` rows written by /never-twice:choose (capability, candidate, decision).
// Anything unreadable is skipped and reported; nothing is guessed.

import path from 'node:path';

export const MAX_CAPABILITIES = 50;
export const MAX_FOUND_NAMES = 200;
export const MAX_FIELD_CHARS = 2000;
export const MAX_LINES = 20000;
export const MAX_LINE_CHARS = 20000;
export const DESCRIBE_CHARS = 200;

export function isFeatureFileName(name) {
  return name.endsWith('.reuse.yaml') || name === 'reuse-scan.yaml';
}

const indentOf = (line) => {
  let i = 0;
  while (i < line.length && line.charCodeAt(i) === 32) i++;
  return i;
};

function hasTabIndent(line) {
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 9) return true;
    if (c !== 32) return false;
  }
  return false;
}

function clip(s) {
  return s.length > MAX_FIELD_CHARS ? s.slice(0, MAX_FIELD_CHARS) : s;
}

function oneLine(s, max) {
  let out = '';
  let space = true;
  for (let i = 0; i < s.length && out.length < max; i++) {
    const c = s.charCodeAt(i);
    if (c <= 32) {
      if (!space) out += ' ';
      space = true;
    } else {
      out += s[i];
      space = false;
    }
  }
  return out.trim();
}

/** Value of a `key: value` scalar: strips a JSON-style or single-quoted wrapper; block markers return null. */
function scalar(raw) {
  const v = raw.trim();
  if (v === '' || v === '>' || v === '>-' || v === '|' || v === '|-' || v === '>+' || v === '|+') return null;
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
    try {
      const j = JSON.parse(v);
      if (typeof j === 'string') return clip(j);
    } catch {
      /* fall through to raw */
    }
    return clip(v.slice(1, -1));
  }
  if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return clip(v.slice(1, -1));
  return clip(v);
}

const isBlockMarker = (raw) => {
  const v = raw.trim();
  return v === '>' || v === '>-' || v === '|' || v === '|-' || v === '>+' || v === '|+';
};

/** Split `key: rest` at the first colon followed by space or end. Returns [key, rest] or null. */
function keyValue(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ':' && (i + 1 === text.length || text[i + 1] === ' ')) {
      const key = text.slice(0, i);
      if (key === '' || key.indexOf(' ') >= 0) return null;
      return [key, text.slice(i + 1)];
    }
    if (i > 64) return null;
  }
  return null;
}

/**
 * Parse a reuse record. Throws Error with a plain reason on anything unreadable.
 * @returns {{ featureId: string, date: string, caps: {id: string, need: string, recommendation: string, found: string[]}[], describe: string, shape: 'reuse-record' }}
 */
export function parseReuseRecord(text) {
  const lines = text.split('\n');
  if (lines.length > MAX_LINES) throw new Error('too many lines');
  let featureId = null;
  let date = '';
  const caps = [];
  let cur = null;
  let inCaps = false;
  let inFound = false;
  let block = null; // { indent, parts } while reading a folded or literal block for `need`
  let foundNames = 0;

  const endBlock = () => {
    if (block) {
      cur.need = oneLine(block.parts.join(' '), MAX_FIELD_CHARS);
      block = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > MAX_LINE_CHARS) throw new Error(`line ${i + 1} is too long`);
    if (hasTabIndent(line)) throw new Error(`line ${i + 1} has a tab in its indent`);
    const trimmed = line.trim();
    const ind = indentOf(line);
    if (block) {
      if (trimmed === '') continue;
      if (ind > block.indent) {
        if (block.parts.length < 400) block.parts.push(trimmed);
        continue;
      }
      endBlock();
    }
    if (trimmed === '' || trimmed[0] === '#') continue;

    if (ind === 0) {
      inFound = false;
      const kv = keyValue(line);
      if (!kv) throw new Error(`line ${i + 1} is not a key`);
      const [k, rest] = kv;
      inCaps = k === 'capabilities';
      if (inCaps) {
        if (rest.trim() !== '') throw new Error('capabilities is not a list');
        cur = null;
      } else if (k === 'feature_id') featureId = scalar(rest);
      else if (k === 'date') date = scalar(rest) || '';
      continue;
    }
    if (!inCaps) continue;

    if (ind === 2 && trimmed.startsWith('- ')) {
      if (caps.length >= MAX_CAPABILITIES) throw new Error('too many capabilities');
      cur = { id: '', need: '', recommendation: '', found: [] };
      caps.push(cur);
      inFound = false;
      const kv = keyValue(trimmed.slice(2));
      if (kv && kv[0] === 'id') cur.id = scalar(kv[1]) || '';
      continue;
    }
    if (!cur) throw new Error(`line ${i + 1} is outside a capability`);
    if (ind === 4) {
      inFound = false;
      const kv = keyValue(trimmed);
      if (!kv) continue;
      const [k, rest] = kv;
      if (k === 'id') cur.id = scalar(rest) || '';
      else if (k === 'recommendation') cur.recommendation = scalar(rest) || '';
      else if (k === 'need') {
        if (isBlockMarker(rest)) block = { indent: 4, parts: [] };
        else cur.need = oneLine(scalar(rest) || '', MAX_FIELD_CHARS);
      } else if (k === 'found') inFound = true;
      continue;
    }
    if (inFound && ind >= 8) {
      // an item of found.internal / oss / service: "- name: X" (indent 8) or "name: X" (indent 10)
      const body = trimmed.startsWith('- ') ? trimmed.slice(2) : trimmed;
      const kv = keyValue(body);
      if (kv && kv[0] === 'name' && ((trimmed.startsWith('- ') && ind === 8) || (!trimmed.startsWith('- ') && ind === 10))) {
        if (foundNames++ < MAX_FOUND_NAMES) {
          const n = scalar(kv[1]);
          if (n) cur.found.push(n);
        }
      }
    }
  }
  endBlock();
  if (!featureId) throw new Error('no feature_id');
  if (caps.length === 0) throw new Error('no capabilities');
  const first = caps.find((c) => c.need);
  if (!first) throw new Error('no capability has a need');
  return { featureId, date, caps, describe: first.need.slice(0, DESCRIBE_CHARS), shape: 'reuse-record' };
}

/** Parse the flat rows written by /never-twice:choose. */
export function parseFlatScan(text, filePath) {
  const lines = text.split('\n');
  if (lines.length > MAX_LINES) throw new Error('too many lines');
  const caps = [];
  const seen = new Set();
  const decisions = new Map();
  let lastCap = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > MAX_LINE_CHARS) throw new Error(`line ${i + 1} is too long`);
    const t = line.trim();
    const body = t.startsWith('- ') ? t.slice(2) : t;
    const kv = keyValue(body);
    if (!kv) continue;
    if (kv[0] === 'capability') {
      lastCap = oneLine(scalar(kv[1]) || '', MAX_FIELD_CHARS);
      if (lastCap && !seen.has(lastCap) && caps.length < MAX_CAPABILITIES) {
        seen.add(lastCap);
        caps.push({ id: '', need: lastCap, recommendation: '', found: [] });
      }
    } else if (kv[0] === 'decision' && lastCap) {
      const d = scalar(kv[1]);
      if (d && d !== 'not chosen') decisions.set(lastCap, d);
    }
  }
  if (caps.length === 0) throw new Error('no capability rows');
  for (const c of caps) c.recommendation = decisions.get(c.need) || '';
  const dir = path.basename(path.dirname(filePath)) === '.never-twice' ? path.dirname(path.dirname(filePath)) : path.dirname(filePath);
  return { featureId: path.basename(dir), date: '', caps, describe: caps[0].need.slice(0, DESCRIBE_CHARS), shape: 'flat-scan' };
}

export function parseFeatureFile(filePath, text) {
  return path.basename(filePath) === 'reuse-scan.yaml' ? parseFlatScan(text, filePath) : parseReuseRecord(text);
}

/** The text that feature search matches against, and the boosted "name" part. */
export function featureTexts(rec) {
  const name = [rec.featureId, ...rec.caps.map((c) => c.id)].filter(Boolean).join(' ');
  const body = [rec.describe, ...rec.caps.map((c) => c.need), ...rec.caps.flatMap((c) => c.found)].join(' ');
  return { name, body: body.slice(0, 8000) };
}
