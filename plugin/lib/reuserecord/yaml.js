// Small helpers for writing the reuse record: strict, single-line scalars and slugs. No parser here.

import { stripInvisible } from '../shelf/sanitize.js';

export const MAX_FIELD = 2000;

/** A kebab-case slug: lowercase letters and digits joined by single dashes, at most max characters ('' when nothing is left). */
export function slug(text, max = 48) {
  let out = '';
  let dash = true;
  for (let i = 0; i < text.length && out.length < max; i++) {
    const c = text.charCodeAt(i);
    const lower = c >= 65 && c <= 90 ? c + 32 : c;
    if ((lower >= 97 && lower <= 122) || (lower >= 48 && lower <= 57)) {
      out += String.fromCharCode(lower);
      dash = false;
    } else if (!dash) {
      out += '-';
      dash = true;
    }
  }
  return out.endsWith('-') ? out.slice(0, -1) : out;
}

export const isKebab = (s) => typeof s === 'string' && s.length > 0 && s.length <= 80 && slug(s, 80) === s;

/** One line of text: whitespace collapsed, control characters dropped, clipped. */
export function oneLine(s, max = MAX_FIELD) {
  let out = '';
  let space = true;
  const str = stripInvisible(s); // invisible and bidirectional characters never reach a record
  for (let i = 0; i < str.length && out.length < max; i++) {
    const c = str.charCodeAt(i);
    if (c <= 32 || (c >= 127 && c <= 159) || c === 0x2028 || c === 0x2029) {
      if (!space) out += ' ';
      space = true;
    } else {
      out += str[i];
      space = false;
    }
  }
  return out.trim();
}

const PLAIN_SAFE = (s) => {
  if (s === '') return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45 || c === 46 || c === 95 || c === 47;
    if (!ok) return false;
  }
  const first = s.charCodeAt(0);
  return first !== 45 && first !== 46; // not a leading dash or dot
};

/** A YAML scalar value: plain when it is safe, otherwise a double-quoted single line (JSON string syntax is valid YAML). */
export function scalar(value) {
  const s = oneLine(value);
  if (s === '') return '""';
  const reserved = new Set(['true', 'false', 'null', 'yes', 'on', 'off', '~']);
  return PLAIN_SAFE(s) && !reserved.has(s.toLowerCase()) && !/^[0-9]/.test(s) ? s : JSON.stringify(s);
}

/** Lines of a folded block scalar body (`key: >-` then the text indented). */
export function blockLines(text, indent, max = MAX_FIELD) {
  return `${' '.repeat(indent)}${oneLine(text, max) || 'unknown'}`;
}
