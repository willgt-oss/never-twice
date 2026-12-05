// Shelf copy format and validation. Local only: no I/O here.
//
// Version 2 (current): { version: 2, fetchedAt: ISO string | null, source: string, packages: [{
//     id, name, what, version, capabilities: [id], licence, author, maintainer, tested: 'tested'|'not tested'|'unknown',
//     reference: boolean, checks: number, reuseReported: number|null, files: [{ path, sha256, size }] }] }
// A package whose row is incomplete (a file without a sha256 or a size, no files, an unsafe file path, no version or licence)
// is rejected on its own and listed in `rejected`; the other packages are kept.
//
// Version 1 (still read): { version: 1, fetchedAt, source, modules: [{ id, name, what, tested, maintainer, licence, author,
//     reuseReported, sizeBytes, version }] }. It is shown without files and capabilities, and cannot be fetched.
//
// Either way the loader returns `modules` (one list, one record per item). A missing text field becomes 'unknown',
// a missing number becomes null. Anything else wrong in the whole file is an error with a plain message.

import { cleanLine, MAX_WHAT, MAX_FIELD } from './sanitize.js';

export const SHELF_VERSION = 2;
export const SHELF_VERSION_1 = 1;
export const SHELF_FILE = 'shelf.json';
export const MAX_SHELF_BYTES = 5 * 1024 * 1024;
export const MAX_MODULES = 5000;
export const MAX_FIELD_CHARS = 2000;
export const MAX_FILES = 200;
export const MAX_FILE_SIZE = 5 * 1024 * 1024;
export const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
export const UNKNOWN = 'unknown';
const TESTED = new Set(['tested', 'not tested', 'unknown']);
export const ID_FORM = /^[a-z0-9][a-z0-9._-]{0,99}$/;
export const VERSION_FORM = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const CONTROL = new RegExp('[\\u0000-\\u001F\\u007F]');

export class ShelfError extends Error {
  constructor(message, code = 'invalid') {
    super(message);
    this.name = 'ShelfError';
    this.code = code;
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A text field from the shelf, as one plain line: quoted data, never instructions (see sanitize.js). */
function text(v, max = MAX_FIELD) {
  if (typeof v !== 'string') return UNKNOWN;
  const t = cleanLine(v.slice(0, MAX_FIELD_CHARS), max);
  return t === '' ? UNKNOWN : t;
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** A file path inside a package: relative, '/' separators, no '.', '..' or empty part, no drive letter, no control characters. */
export function isSafeRelPath(p) {
  if (typeof p !== 'string' || p === '' || p.length > 200) return false;
  if (p.startsWith('/') || p.includes('\\') || p.includes(':')) return false;
  if (CONTROL.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** The reference implementation size used by the receipt: the bytes of the files under reference/src/ (null when there are none). */
function referenceBytes(files) {
  const own = files.filter((f) => f.path.startsWith('reference/src/'));
  return own.length === 0 ? null : own.reduce((n, f) => n + f.size, 0);
}

/** @returns {{ ok: true, value: object } | { ok: false, id: string, reason: string }} */
function normalizePackage(p, i) {
  const bad = (id, reason) => ({ ok: false, id, reason });
  if (!isObj(p)) return bad(`package ${i + 1}`, 'is not an object');
  const id = typeof p.id === 'string' ? p.id : '';
  if (!ID_FORM.test(id) || id.includes('..')) return bad(`package ${i + 1}`, 'has no usable id (lower-case letters, digits, dots, dashes)');
  const name = text(p.name, MAX_FIELD);
  if (name === UNKNOWN) return bad(id, 'has no name');
  if (typeof p.version !== 'string' || !VERSION_FORM.test(p.version)) return bad(id, 'has no usable version');
  if (typeof p.licence !== 'string' || text(p.licence) === UNKNOWN) return bad(id, 'has no licence');
  if (!Array.isArray(p.files) || p.files.length === 0) return bad(id, 'lists no files');
  if (p.files.length > MAX_FILES) return bad(id, `lists more than ${MAX_FILES} files`);
  const files = [];
  const seen = new Set();
  const folds = new Map();
  let total = 0;
  for (const f of p.files) {
    if (!isObj(f) || !isSafeRelPath(f.path)) return bad(id, 'lists a file with an unsafe or missing path');
    if (seen.has(f.path)) return bad(id, `lists ${f.path} twice`);
    seen.add(f.path);
    // names that are the same after case folding collide on a case-insensitive disk (macOS, Windows): one file would overwrite the other
    const folded = f.path.normalize('NFKC').toLowerCase();
    if (folds.has(folded)) return bad(id, `lists file names that collide after case folding (${folds.get(folded)} and ${f.path})`);
    folds.set(folded, f.path);
    if (typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) return bad(id, `file ${f.path} has no sha256 hash`);
    if (!Number.isInteger(f.size) || f.size < 0 || f.size > MAX_FILE_SIZE) return bad(id, `file ${f.path} has no usable size`);
    total += f.size;
    files.push({ path: f.path, sha256: f.sha256, size: f.size });
  }
  if (total > MAX_PACKAGE_BYTES) return bad(id, 'is larger than the package size limit');
  const capabilities = (Array.isArray(p.capabilities) ? p.capabilities : [])
    .filter((c) => typeof c === 'string' && KEBAB.test(c.slice(0, 80))).slice(0, 20).map((c) => c.slice(0, 80));
  return {
    ok: true,
    value: {
      id,
      name,
      what: text(p.what, MAX_WHAT),
      version: p.version,
      capabilities,
      licence: text(p.licence),
      author: text(p.author),
      maintainer: text(p.maintainer),
      tested: TESTED.has(p.tested) ? p.tested : UNKNOWN,
      reference: p.reference === true,
      checks: num(p.checks) === null ? null : Math.floor(num(p.checks)),
      reuseReported: num(p.reuseReported),
      files,
      sizeBytes: p.reference === true ? referenceBytes(files) : null,
    },
  };
}

function normalizeV1Module(m, i) {
  if (!isObj(m)) throw new ShelfError(`module ${i + 1} is not an object`);
  const name = text(m.name, MAX_FIELD);
  if (name === UNKNOWN) throw new ShelfError(`module ${i + 1} has no name`);
  return {
    id: text(m.id) === UNKNOWN ? name : text(m.id),
    name,
    what: text(m.what, MAX_WHAT),
    tested: TESTED.has(m.tested) ? m.tested : UNKNOWN,
    maintainer: text(m.maintainer),
    licence: text(m.licence),
    author: text(m.author),
    reuseReported: num(m.reuseReported),
    sizeBytes: num(m.sizeBytes),
    version: text(m.version),
  };
}

/** Validate and normalize a parsed shelf object. Throws ShelfError. */
export function validateShelf(raw) {
  if (!isObj(raw)) throw new ShelfError('shelf copy must be a JSON object');
  if (raw.version !== SHELF_VERSION && raw.version !== SHELF_VERSION_1) {
    throw new ShelfError(`unsupported shelf version ${JSON.stringify(raw.version)} (expected ${SHELF_VERSION}, or ${SHELF_VERSION_1} for an old copy)`);
  }
  const key = raw.version === SHELF_VERSION ? 'packages' : 'modules';
  if (!Array.isArray(raw[key])) throw new ShelfError(`shelf copy has no "${key}" list`);
  if (raw[key].length > MAX_MODULES) throw new ShelfError(`shelf copy has more than ${MAX_MODULES} ${key}`);
  let fetchedAt = null;
  if (raw.fetchedAt !== null && raw.fetchedAt !== undefined) {
    if (typeof raw.fetchedAt !== 'string' || Number.isNaN(Date.parse(raw.fetchedAt))) throw new ShelfError('"fetchedAt" is not a valid date');
    fetchedAt = raw.fetchedAt;
  }
  const source = text(raw.source);
  if (raw.version === SHELF_VERSION_1) {
    return { version: SHELF_VERSION_1, fetchedAt, source, modules: raw.modules.map(normalizeV1Module), rejected: [] };
  }
  const modules = [];
  const rejected = [];
  raw.packages.forEach((p, i) => {
    const r = normalizePackage(p, i);
    if (r.ok) modules.push(r.value);
    else rejected.push({ id: r.id, reason: r.reason });
  });
  return { version: SHELF_VERSION, fetchedAt, source, modules, packages: modules, rejected };
}

/** The shelf copy as it is written to disk: the same format version it was read in, no derived fields. */
export function toCopy(shelf, { fetchedAt = shelf.fetchedAt, source = shelf.source } = {}) {
  if (shelf.version === SHELF_VERSION_1) return { version: SHELF_VERSION_1, fetchedAt, source, modules: shelf.modules };
  const packages = shelf.modules.map((m) => {
    const row = { ...m };
    delete row.sizeBytes;
    return row;
  });
  return { version: SHELF_VERSION, fetchedAt, source, packages };
}

/** Parse shelf JSON text. Throws ShelfError with a clear message on bad input. */
export function parseShelf(jsonText) {
  if (typeof jsonText !== 'string' || jsonText.length > MAX_SHELF_BYTES) throw new ShelfError('shelf copy is missing or too large');
  let raw;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new ShelfError('shelf copy is not valid JSON', 'corrupt');
  }
  return validateShelf(raw);
}
