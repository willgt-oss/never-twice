// The package rules (a shelf item is a spec package folder). Local only.
//   shelf/<id>/ holds SPEC.md (with an "Interface" section), ac.feature, shelf-entry.json (its index row), LICENSE,
//   and optionally ONE folder reference/ (the reference implementation).
// validatePackageFolder checks a folder on disk (all four required files); validateFileSet checks the files a fetch brings
// (the index row lists every file except shelf-entry.json, which holds the hashes and cannot hash itself).

import fs from 'node:fs';
import path from 'node:path';

export const REQUIRED_FILES = ['SPEC.md', 'ac.feature', 'shelf-entry.json', 'LICENSE'];
export const ONE_REFERENCE_RULE = 'one-reference rule: a package holds at most one reference implementation folder, named reference/';
const INTERFACE_HEADING = /^#{1,6}\s*(\d+\.\s*)?Interface\b/im;

/** Top-level folder names that look like a reference implementation (reference, reference-2, References, ...). */
function referenceFolders(names) {
  return [...new Set(names)].filter((n) => /^reference/i.test(n));
}

/** @returns {{ ok: boolean, errors: { file: string, message: string }[] }} */
export function validatePackageFolder(dir) {
  const errors = [];
  const err = (file, message) => errors.push({ file, message });
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { ok: false, errors: [{ file: dir, message: 'not a folder' }] };
  }
  for (const f of REQUIRED_FILES) if (!entries.some((e) => e.isFile() && e.name === f)) err(f, 'required file is missing');
  const refs = referenceFolders(entries.filter((e) => e.isDirectory()).map((e) => e.name));
  if (refs.length > 1 || (refs.length === 1 && refs[0] !== 'reference')) err(ONE_REFERENCE_RULE, `found: ${refs.join(', ')}`);
  if (entries.some((e) => e.isFile() && e.name === 'SPEC.md') && !INTERFACE_HEADING.test(fs.readFileSync(path.join(dir, 'SPEC.md'), 'utf8'))) {
    err('SPEC.md', 'has no "Interface" section');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * The file set of a fetched package: `files` is [{ path, content: Buffer }].
 * @returns {{ ok: boolean, errors: { file: string, message: string }[] }}
 */
export function validateFileSet(files) {
  const errors = [];
  const err = (file, message) => errors.push({ file, message });
  const names = new Set(files.map((f) => f.path));
  for (const f of ['SPEC.md', 'ac.feature', 'LICENSE']) if (!names.has(f)) err(f, 'required file is missing');
  const refs = referenceFolders(files.filter((f) => f.path.includes('/')).map((f) => f.path.split('/')[0]));
  if (refs.length > 1 || (refs.length === 1 && refs[0] !== 'reference')) err(ONE_REFERENCE_RULE, `found: ${refs.join(', ')}`);
  const spec = files.find((f) => f.path === 'SPEC.md');
  if (spec && !INTERFACE_HEADING.test(spec.content.toString('utf8'))) err('SPEC.md', 'has no "Interface" section');
  return { ok: errors.length === 0, errors };
}

export const describeErrors = (errors) => errors.map((e) => `${e.file}: ${e.message}`).join('; ');
