// Opt-in settings: two separate kinds, both off by default.
//   counters      (a) share anonymous counters
//   reuseReports  (b) report a reuse to the module page
// Anything unreadable means "off" (fail closed).

import fs from 'node:fs';
import path from 'node:path';

export const SETTINGS_FILE = 'settings.json';
export const KINDS = ['counters', 'reuseReports'];
const ALIASES = { counters: 'counters', reports: 'reuseReports', reuseReports: 'reuseReports' };

export const defaults = () => ({ version: 1, optIn: { counters: false, reuseReports: false } });

export function kindFromWord(word) {
  return Object.prototype.hasOwnProperty.call(ALIASES, word) ? ALIASES[word] : null;
}

export function loadSettings(dataDir) {
  const s = defaults();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, SETTINGS_FILE), 'utf8'));
    if (raw && raw.version === 1 && raw.optIn && typeof raw.optIn === 'object') {
      for (const k of KINDS) s.optIn[k] = raw.optIn[k] === true; // only a literal true turns a kind on
    }
  } catch {
    /* missing or unreadable: everything off */
  }
  return s;
}

/** Turn one kind on or off. The other kind is never touched. */
export function setOptIn(dataDir, kind, on) {
  if (!KINDS.includes(kind)) throw new Error(`unknown opt-in kind: ${kind}`);
  const s = loadSettings(dataDir);
  s.optIn[kind] = on === true;
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, SETTINGS_FILE);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, target);
  return s;
}
