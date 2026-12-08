// getPackage: fetch ONE package of the free shelf, verify it, and place it inside the project. The product builds nothing.
//   1. the destination is checked first (inside the project, empty or absent): no network for a refused path
//   2. the shelf index is read from the shelf source; only the files its row for this package lists are requested
//   3. every file's size and sha256, the package version and the licence are checked; any mismatch refuses the whole package
//   4. everything is held in memory until all checks pass, then written to a staging folder and renamed into place
// A request carries the package path only: no project path, no need text, no feature id, nothing about the person or machine.
// Network failures say "offline" and change nothing. Local only except the reads through lib/shelf/transport.js.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseShelf, ID_FORM, MAX_SHELF_BYTES } from '../shelf/format.js';
import { loadShelf } from '../shelf/load.js';
import { readBytes, siblingOf, TransportError, FETCH_TIMEOUT_MS } from '../shelf/transport.js';
import { validateFileSet, describeErrors } from './validate.js';

export const DEFAULT_DIR = path.join('.never-twice', 'packages');

const result = (status, message, extra = {}) => ({ ok: status === 'placed', status, message, ...extra });

/** Licence ids whose text is checked against the LICENSE file the package brings (others are taken from the index as declared). */
const LICENCE_TEXT = {
  'apache-2.0': /Apache License[\s\S]{0,120}Version 2\.0/i,
  mit: /Permission is hereby granted, free of charge/i,
  isc: /Permission to use, copy, modify, and\/or distribute this software/i,
  'bsd-2-clause': /Redistribution and use in source and binary forms/i,
  'bsd-3-clause': /Redistribution and use in source and binary forms/i,
  unlicense: /This is free and unencumbered software/i,
};

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const inside = (root, p) => {
  const rel = path.relative(root, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

function realOfExistingAncestor(p) {
  let cur = p;
  for (;;) {
    try {
      return { real: fs.realpathSync(cur), rest: path.relative(cur, p) };
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return { real: cur, rest: '' };
      cur = up;
    }
  }
}

/**
 * The destination: a path the person chooses (default `.never-twice/packages/<id>/`), inside the project folder only.
 * @returns {{ ok: true, abs: string, rel: string } | { ok: false, message: string }}
 */
export function resolveDestination({ projectDir, id, destDir }) {
  const root = path.resolve(projectDir);
  const given = destDir === undefined || destDir === null || destDir === '' ? path.join(DEFAULT_DIR, id) : destDir;
  for (let i = 0; i < given.length; i++) if (given.charCodeAt(i) < 32 || given.charCodeAt(i) === 127) return { ok: false, message: 'the path has a control character' };
  const abs = path.resolve(root, given);
  if (!inside(root, abs)) return { ok: false, message: 'the path is outside the project folder; a package is placed inside the project only' };
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (rel === '.git' || rel.startsWith('.git/') || rel === '.willgt/decisions' /* the older records folder */ || rel.startsWith('.willgt/decisions/') || rel === '.never-twice/decisions' || rel.startsWith('.never-twice/decisions/')) {
    return { ok: false, message: `${rel} is not a place for a package (it holds the project's own records)` };
  }
  // a link inside the project must not lead out of it
  const { real, rest } = realOfExistingAncestor(abs);
  if (!inside(fs.realpathSync(root), path.join(real, rest))) return { ok: false, message: 'the path leads outside the project folder through a link' };
  let st = null;
  try {
    st = fs.statSync(abs);
  } catch {
    /* absent: fine */
  }
  if (st) {
    if (!st.isDirectory()) return { ok: false, message: `${rel} exists and is not a folder` };
    if (fs.readdirSync(abs).length > 0) return { ok: false, message: `${rel} already exists and is not empty; choose another path` };
  }
  return { ok: true, abs, rel };
}

function placeAtomically(abs, files) {
  const parent = path.dirname(abs);
  // the first folder of the chain that does not exist yet, so a failed write can remove what it made
  let firstMade = null;
  for (let cur = parent; ; cur = path.dirname(cur)) {
    if (fs.existsSync(cur)) break;
    firstMade = cur;
    if (path.dirname(cur) === cur) break;
  }
  let staging = null;
  try {
    fs.mkdirSync(parent, { recursive: true });
    staging = fs.mkdtempSync(path.join(parent, '.never-twice-part-'));
    for (const f of files) {
      const target = path.join(staging, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content);
    }
    if (fs.existsSync(abs)) fs.rmdirSync(abs); // an existing empty folder
    fs.renameSync(staging, abs);
    staging = null;
  } catch (e) {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
    if (firstMade) fs.rmSync(firstMade, { recursive: true, force: true });
    throw e;
  }
}

/** The version and licence the package's own files declare must agree with the index row. Returns a refusal text or null. */
function crossCheck(row, byPath) {
  const pj = byPath.get('reference/package.json');
  if (pj) {
    let doc = null;
    try {
      doc = JSON.parse(pj.toString('utf8'));
    } catch {
      return 'reference/package.json is not valid JSON';
    }
    if (doc && typeof doc.version === 'string' && doc.version !== row.version) return `wrong version: the index says ${row.version} but reference/package.json says ${doc.version}`;
    if (doc && typeof doc.license === 'string' && doc.license.toLowerCase() !== row.licence.toLowerCase()) return `wrong licence: the index says ${row.licence} but reference/package.json says ${doc.license}`;
  }
  // every package: the SPEC.md front matter and the LICENSE text must agree with the row
  const front = frontMatter(byPath.get('SPEC.md'));
  if (front.version !== undefined && front.version !== row.version) return `wrong version: the index says ${row.version} but SPEC.md says ${front.version}`;
  const declared = front.licence !== undefined ? front.licence : front.license;
  if (declared !== undefined && declared.toLowerCase() !== row.licence.toLowerCase()) return `wrong licence: the index says ${row.licence} but SPEC.md says ${declared}`;
  const lic = byPath.get('LICENSE');
  const re = LICENCE_TEXT[row.licence.toLowerCase()];
  if (re) {
    if (lic && !re.test(lic.toString('utf8'))) return `wrong licence: the index says ${row.licence} but the LICENSE file is not that licence`;
  } else if (declared === undefined) {
    return `the licence ${row.licence} cannot be confirmed: it is not one whose text is checked and SPEC.md front matter does not state it`;
  }
  return null;
}

/** The `key: value` lines of the front matter (between the first two `---` lines) of a SPEC.md; {} when there is none. */
function frontMatter(buf) {
  const out = {};
  if (!buf) return out;
  const lines = buf.toString('utf8').split('\n');
  if (lines[0].trim() !== '---') return out;
  for (let i = 1; i < lines.length && lines[i].trim() !== '---' && i < 60; i++) {
    const m = /^([A-Za-z_]+):\s*(.*?)\s*$/.exec(lines[i]);
    if (m && (m[1] === 'version' || m[1] === 'licence' || m[1] === 'license')) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/**
 * @param {{ dataDir: string, shelfSource?: string, id: string, destDir?: string, projectDir?: string, fetch?: Function, timeoutMs?: number }} opts
 * @returns {Promise<{ ok: boolean, status: 'placed'|'refused'|'offline'|'invalid', message: string, id?: string, name?: string, version?: string|null, licence?: string, dir?: string, absDir?: string, files?: string[], spec?: string }>}
 */
export async function getPackage({ dataDir, shelfSource, id, destDir, projectDir = process.cwd(), fetch: fetchFn = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS }) {
  if (typeof id !== 'string' || !ID_FORM.test(id) || id.includes('..')) return result('invalid', 'give a package id: lower-case letters, digits, dots and dashes');
  const dest = resolveDestination({ projectDir, id, destDir });
  if (!dest.ok) return result('refused', `refused: ${dest.message}; nothing was placed`, { id });
  if (typeof shelfSource !== 'string' || !shelfSource) return result('invalid', 'no shelf source is known yet: run /never-twice:refresh <url or folder of the shelf> once', { id });

  const readOpts = { fetch: fetchFn, timeoutMs };
  const net = (e, what) => {
    const code = e instanceof TransportError ? e.code : 'offline';
    const why = e && e.message ? e.message : 'unreachable';
    if (code === 'offline') return result('offline', `offline: could not reach the shelf (${why}); nothing was placed and nothing was changed`, { id });
    if (code === 'http' && e && (e.status === 404 || e.status === 410)) {
      // only the INDEX request means "the shelf is not there"; a missing package file means the index and the files disagree
      if (what === 'the shelf index') return result('refused', `refused: the shelf was not found at ${shelfSource} (not published yet, or moved); nothing was placed`, { id });
      return result('refused', `refused: file ${what} was not found on the shelf (the index lists it, so the shelf may be mid-update): try /never-twice:refresh; nothing was placed`, { id });
    }
    return result('refused', `refused: could not read ${what} (${why}); nothing was placed`, { id });
  };

  // the index
  let shelf;
  try {
    shelf = parseShelf((await readBytes(shelfSource, { ...readOpts, maxBytes: MAX_SHELF_BYTES })).toString('utf8'));
  } catch (e) {
    if (e instanceof TransportError || !(e && e.name === 'ShelfError')) return net(e, 'the shelf index');
    return result('refused', `refused: the shelf index is not usable (${e.message}); nothing was placed`, { id });
  }
  const row = shelf.modules.find((m) => m.id === id);
  if (!row) {
    const rej = shelf.rejected.find((r) => r.id === id);
    if (rej) return result('refused', `refused: the index row of "${id}" is incomplete (${rej.reason}); nothing was placed`, { id });
    return result('refused', `refused: the shelf has no package "${id}"; nothing was placed`, { id });
  }
  if (shelf.version < 2 || !Array.isArray(row.files)) return result('refused', `refused: the shelf index is a version 1 list: it names no files to fetch for "${id}"; nothing was placed`, { id });

  // what the person saw when they checked: the local copy must still agree with the index on version and licence
  try {
    const mine = loadShelf({ dataDir });
    const seen = mine.status === 'ok' ? mine.modules.find((m) => m.id === id) : null;
    if (seen && seen.version !== row.version) return result('refused', `refused: wrong version: your shelf copy lists ${seen.version} but the index now lists ${row.version}; run /never-twice:refresh and look again. Nothing was placed.`, { id, version: row.version });
    if (seen && seen.licence !== row.licence) return result('refused', `refused: wrong licence: your shelf copy lists ${seen.licence} but the index now lists ${row.licence}; run /never-twice:refresh and look again. Nothing was placed.`, { id, version: row.version });
  } catch {
    /* an unreadable local copy does not stop a get; the index just read is the reference */
  }

  // the files: only the ones the row lists, in memory until every check has passed
  const files = [];
  for (const f of row.files) {
    let buf;
    try {
      buf = await readBytes(siblingOf(shelfSource, [id, ...f.path.split('/')]), { ...readOpts, maxBytes: f.size });
    } catch (e) {
      if (e instanceof TransportError && e.code === 'too-large') return result('refused', `refused: ${f.path} is larger than the ${f.size} bytes the index lists; nothing was placed`, { id, version: row.version });
      return net(e, f.path);
    }
    if (buf.length !== f.size) return result('refused', `refused: ${f.path} has ${buf.length} bytes but the index lists ${f.size}; nothing was placed`, { id, version: row.version });
    if (sha256(buf) !== f.sha256) return result('refused', `refused: ${f.path} does not match its sha256 in the index (the file was changed); nothing was placed`, { id, version: row.version });
    files.push({ path: f.path, content: buf });
  }
  const byPath = new Map(files.map((f) => [f.path, f.content]));
  const bad = crossCheck(row, byPath);
  if (bad) return result('refused', `refused: ${bad}; nothing was placed`, { id, version: row.version });
  const shape = validateFileSet(files);
  if (!shape.ok) return result('refused', `refused: not a valid package (${describeErrors(shape.errors)}); nothing was placed`, { id, version: row.version });

  const fresh = resolveDestination({ projectDir, id, destDir }); // the folder may have appeared while the files came in
  if (!fresh.ok) return result('refused', `refused: ${fresh.message}; nothing was placed`, { id, version: row.version });
  try {
    placeAtomically(fresh.abs, files);
  } catch (e) {
    return result('refused', `refused: could not write ${fresh.rel} (${e && e.code ? e.code : 'error'}); nothing was placed`, { id, version: row.version });
  }
  return result('placed', `placed ${files.length} files of ${id} ${row.version} (${row.licence}) in ${fresh.rel}/`, {
    id, name: row.name, what: row.what, version: row.version, licence: row.licence, author: row.author, maintainer: row.maintainer, tested: row.tested,
    dir: fresh.rel, absDir: fresh.abs, files: files.map((f) => f.path), spec: `${fresh.rel}/SPEC.md`,
  });
}
