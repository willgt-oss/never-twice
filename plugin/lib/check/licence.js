// Find the licence of a hit from a LICENSE file in its folder or a parent folder
// (never above the configured root). Returns a short name or 'unknown'; never guesses.

import fs from 'node:fs';
import path from 'node:path';

const NAMES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md', 'LICENCE.txt', 'COPYING'];
const MAX_UP = 12;
const READ_BYTES = 4000;

/** Name a licence from the start of its text, or 'unknown'. Order matters (LGPL before GPL). */
export function nameLicence(text) {
  const t = text.toLowerCase();
  if (t.includes('permission is hereby granted, free of charge') || t.includes('mit license')) return 'MIT';
  if (t.includes('apache license')) return t.includes('version 2.0') ? 'Apache-2.0' : 'Apache';
  if (t.includes('gnu lesser general public license')) return 'LGPL';
  if (t.includes('gnu affero general public license')) return 'AGPL';
  if (t.includes('gnu general public license')) return 'GPL';
  if (t.includes('mozilla public license')) return 'MPL';
  if (t.includes('this is free and unencumbered software')) return 'Unlicense';
  if (t.includes('isc license')) return 'ISC';
  if (t.includes('redistribution and use in source and binary forms')) return 'BSD';
  return 'unknown';
}

function readHead(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(READ_BYTES);
    const n = fs.readSync(fd, buf, 0, READ_BYTES, 0);
    return buf.toString('utf8', 0, n);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * @param {string} filePath  the hit file
 * @param {string[]} roots   configured folders; the search stops at the root that holds the file
 */
export function licenceFor(filePath, roots) {
  const root = (roots || []).map((r) => path.resolve(r)).find((r) => filePath === r || filePath.startsWith(r + path.sep));
  if (!root) return 'unknown';
  let dir = path.dirname(filePath);
  for (let i = 0; i < MAX_UP; i++) {
    for (const n of NAMES) {
      const f = path.join(dir, n);
      let st;
      try {
        st = fs.lstatSync(f);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      const head = readHead(f);
      if (head !== null) return nameLicence(head);
    }
    if (dir === root) break;
    const up = path.dirname(dir);
    if (up === dir || !up.startsWith(root)) break;
    dir = up;
  }
  return 'unknown';
}
