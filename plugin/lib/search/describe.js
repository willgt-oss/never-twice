// "What it does" for a file of your own: its first doc comment (code) or its first heading and first sentence (documents).
// Import, package, use and require lines, a shebang, licence headers and table rows are skipped. Pure functions, no I/O.
// The caller redacts and caps the result; '' means "nothing usable found" and the caller falls back to a snippet.

const MAX_SCAN_LINES = 120;
const MAX_CHARS = 400;
const LICENCE = /copyright|licen[sc]e|spdx|all rights reserved|permission is hereby granted/i;
const IMPORTISH = /^(import\b|package\b|use\b|require\b|from\b|#include\b|export \* from|export \{[^}]*\} from|'use strict'|"use strict"|const .*= require\(|@file:|using\b|namespace\b)/;

const DOC_EXT = new Set(['.md', '.txt']);
const HASH_EXT = new Set(['.py', '.sh', '.bash', '.yaml', '.yml', '.toml', '.rb']);
const SQL_EXT = new Set(['.sql']);

const extOf = (name) => {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
};

function lineList(text) {
  const out = [];
  let from = 0;
  while (out.length < MAX_SCAN_LINES && from <= text.length) {
    let to = text.indexOf('\n', from);
    if (to < 0) to = text.length;
    out.push(text.slice(from, Math.min(to, from + 400)).replace(/\r$/, ''));
    from = to + 1;
  }
  return out;
}

function firstSentence(s) {
  const t = s.trim();
  const m = /[.!?](\s|$)/.exec(t);
  return m ? t.slice(0, m.index + 1) : t;
}

function describeDocument(lines) {
  let i = 0;
  let title = '';
  if (lines[0] && lines[0].trim() === '---') {
    // front matter: use description or title when present, then skip it
    let j = 1;
    while (j < lines.length && lines[j].trim() !== '---') {
      const m = /^(description|title):\s*(.+)$/i.exec(lines[j]);
      if (m && (!title || m[1].toLowerCase() === 'description')) title = m[2].replace(/^["']|["']$/g, '').trim();
      j++;
    }
    i = j + 1;
  }
  let heading = '';
  let sentence = '';
  for (; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l || l.startsWith('|') || l.startsWith('```') || /^[-*_=]{3,}$/.test(l) || l.startsWith('<!--') || l.startsWith('---')) continue;
    if (/^#{1,6}\s/.test(l)) {
      if (!heading) heading = l.replace(/^#{1,6}\s+/, '').trim();
      continue;
    }
    if (/^[>\-*+]\s*$/.test(l) || /^\[.*\]:\s/.test(l)) continue;
    sentence = firstSentence(l.replace(/^[>\-*+]\s+/, ''));
    break;
  }
  const head = heading || title;
  if (head && sentence) return `${head}. ${sentence}`;
  return head || sentence;
}

function takeBlockText(raw) {
  const kept = [];
  for (const l of raw) {
    const t = l.trim();
    if (!t || t.startsWith('@') || /^[-=*_#/]{3,}$/.test(t)) continue;
    kept.push(t);
  }
  return kept.join(' ');
}

function describeCode(lines, ext) {
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#!') || IMPORTISH.test(t)) continue;
    let block = null;
    if (t.startsWith('/*')) {
      const raw = [];
      let j = i;
      for (; j < lines.length; j++) {
        raw.push(lines[j].replace(/^\s*\/\*+!?/, '').replace(/\*+\/\s*$/, '').replace(/^\s*\*\s?/, ''));
        if (lines[j].includes('*/')) break;
      }
      block = takeBlockText(raw);
      i = j;
    } else if (t.startsWith('"""') || t.startsWith("'''")) {
      const q = t.slice(0, 3);
      const raw = [t.slice(3)];
      let j = i;
      if (!t.slice(3).includes(q)) {
        for (j = i + 1; j < lines.length; j++) {
          raw.push(lines[j]);
          if (lines[j].includes(q)) break;
        }
      }
      block = takeBlockText(raw.map((l) => l.replace(q, '')));
      i = j;
    } else if (t.startsWith('//') || (t.startsWith('--') && SQL_EXT.has(ext)) || (t.startsWith('#') && HASH_EXT.has(ext))) {
      const marker = t.startsWith('//') ? '//' : t.startsWith('--') ? '--' : '#';
      const raw = [];
      let j = i;
      for (; j < lines.length; j++) {
        const u = lines[j].trim();
        if (!u.startsWith(marker)) break;
        raw.push(u.replace(/^(\/\/+|--+|#+)\s?/, ''));
      }
      block = takeBlockText(raw);
      i = j - 1;
    } else if (t.startsWith('<!--')) {
      const raw = [];
      let j = i;
      for (; j < lines.length; j++) {
        raw.push(lines[j].replace('<!--', '').replace('-->', ''));
        if (lines[j].includes('-->')) break;
      }
      block = takeBlockText(raw);
      i = j;
    } else if (ext === '.html' && /<title>/i.test(t)) {
      block = t.replace(/<\/?title>/gi, '').trim();
    } else if (ext === '.html' || ext === '.css' || ext === '.json') {
      continue;
    } else {
      return ''; // real code before any comment: nothing to say
    }
    if (block && !LICENCE.test(block)) return block;
  }
  return '';
}

/**
 * @param {string} text file text (only the start is read)
 * @param {string} fileName base name, for the extension
 * @returns {string} one short line (not yet redacted), or ''
 */
export function describeFile(text, fileName) {
  if (typeof text !== 'string' || !text) return '';
  const ext = extOf(fileName);
  const lines = lineList(text);
  const raw = DOC_EXT.has(ext) ? describeDocument(lines) : describeCode(lines, ext);
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
}
