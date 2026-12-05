// Names are compared the way a file system compares them, not the way a program spells them: Unicode compatibility
// normalised (NFKC: the long s, the Kelvin sign, full-width letters, composed and decomposed forms), invisible characters
// removed, case folded the way the platform folds (upper then lower, so U+017F becomes s), and a name's trailing dots and
// spaces dropped. The macOS and Windows default disks treat names that fold to the same text as the same file.
//
// Honest limit: this follows the Unicode tables of the running Node; a file system with a different table could still equate
// two names this does not. The directory identity check in pathguard.js is the second line for names that do exist.

// Default-ignorable and zero-width characters that a file name can hide inside without changing how it looks.
const IGNORABLE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ\u{E0000}-\u{E0FFF}]/gu;

/** One string folded for comparison (no path logic). */
export function foldString(s) {
  return String(s).normalize('NFKC').replace(IGNORABLE, '').toUpperCase().toLowerCase().normalize('NFKC');
}

/** One path component folded; '.' and '..' are left alone, trailing dots and spaces are dropped. */
export function foldComponent(c) {
  if (c === '.' || c === '..') return c;
  const f = foldString(c);
  let end = f.length;
  while (end > 0 && (f[end - 1] === '.' || f[end - 1] === ' ')) end--;
  return end === 0 ? f : f.slice(0, end);
}

/** A whole path folded component by component. */
export function foldPath(p, sep) {
  return p.split(sep).map(foldComponent).join(sep);
}

/** True when a component holds anything but printable ASCII after folding (so it cannot be judged with certainty by name). */
export function hasUnexpectedChars(p) {
  for (let i = 0; i < p.length; i++) {
    const c = p.charCodeAt(i);
    if (c < 32 || c === 127 || c > 126) return true;
  }
  return false;
}
