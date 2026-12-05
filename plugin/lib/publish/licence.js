// The licence file: present, and Apache-2.0.

export const LICENCE_NAMES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md', 'LICENCE.txt'];

export function isApache2(text) {
  const t = String(text).replace(/\s+/g, ' ');
  return /Apache License/i.test(t) && /Version 2\.0/i.test(t);
}

/** @param {string|null} text  the licence file's text, or null when no licence file exists
 *  @returns {string|null} the refusal reason, or null when the licence is fine */
export function licenceProblem(text) {
  if (text === null || text === undefined) return 'the licence file is missing (add a LICENSE file with the Apache-2.0 text)';
  if (!isApache2(text)) return 'Apache-2.0 is required (the licence file is not the Apache License, Version 2.0)';
  return null;
}
