// The tested line. Report only: the website shows it. "tested" only when the reference implementation's result file
// says it passed the package's acceptance checks AT THE PACKAGE'S CURRENT VERSION; a result for an older version is "not tested";
// no reference implementation is "no reference implementation". Nothing here runs the developer's code.

export const TESTED = 'tested';
export const NOT_TESTED = 'not tested';
export const NO_REFERENCE = 'no reference implementation';

export function specVersion(specText) {
  for (const line of String(specText).split('\n')) {
    const t = line.replace(/^[*_`#>\-\s]+/, '');
    const m = /^version\s*[:=]\s*v?([0-9][0-9A-Za-z.+-]*)/i.exec(t);
    if (m) return m[1];
  }
  return null;
}

/** @param {{ hasReference: boolean, version: string|null, result: string|null }} p  result = text of reference/RESULT.json */
export function testedStatus({ hasReference, version, result }) {
  if (!hasReference) return NO_REFERENCE;
  let r = null;
  try {
    r = result ? JSON.parse(result) : null;
  } catch {
    r = null;
  }
  if (r && r.passed === true && version && String(r.version) === String(version)) return TESTED;
  return NOT_TESTED;
}
