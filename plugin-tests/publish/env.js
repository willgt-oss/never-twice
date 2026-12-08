// Fixtures of the prepare tests: a small package folder, built in a temp folder.
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, write } from '../search/helpers.js';
import { PLUGIN_ROOT } from '../check/env.js';

// prepare writes one local event (module.publish_prepared): keep every test's event log out of the real data folder
process.env.CLAUDE_PLUGIN_DATA = tmpDir('nt-prepare-data');

export const APACHE = 'Apache License\nVersion 2.0, January 2004\nhttp://www.apache.org/licenses/\n\nTERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION\n';
export const SPEC = '# Rate limiter\n\nversion: 1.0.0\n\n| id | text |\n|---|---|\n| REQ-CART-001 | It limits calls per second |\n| REQ-CART-002 | It reports the wait |\n';
export const FEATURE = 'Feature: Rate limiter\n\n  @REQ-CART-001\n  Scenario: Limits\n    Given a limiter\n    Then it limits\n\n  @REQ-CART-002\n  Scenario: Wait\n    Given a limiter\n    Then it reports the wait\n';

/** A clean package folder; `over` replaces or (with null) removes files by relative path. */
export function makePackage(over = {}) {
  const dir = path.join(tmpDir('nt-pkg'), 'rate-limiter');
  fs.mkdirSync(dir, { recursive: true });
  const files = { 'SPEC.md': SPEC, 'ac.feature': FEATURE, LICENSE: APACHE, 'INTERFACE.md': '# Interface\n\nlimit(n)\n', ...over };
  for (const [rel, text] of Object.entries(files)) if (text !== null) write(dir, rel, text);
  return dir;
}

export function walkFiles(dir) {
  const out = [];
  (function w(d) {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) w(p);
      else out.push(p);
    }
  })(dir);
  return out;
}

export const PUBLISH_LIB = path.join(PLUGIN_ROOT, 'lib', 'publish');
export const outOf = (pkg) => path.join(path.dirname(pkg), 'prepared-out');
