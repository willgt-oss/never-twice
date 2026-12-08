import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex } from '../../plugin/lib/search/indexer.js';
import { saveConfig } from '../../plugin/lib/check/check.js';
import { tmpDir, write } from '../search/helpers.js';

// The plugin folder (the published one) is a sibling of this tests folder: <repository>/plugin and <repository>/plugin-tests.
export const PLUGIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin');
export const ADAPTER = path.join(PLUGIN_ROOT, 'adapters', 'claude-code');
// The launcher (bin/run.sh) names every script as ${CLAUDE_PLUGIN_ROOT}/...: Claude Code sets that variable, so the tests that run the
// launcher set it too, for themselves and for every child process they start.
// NT_TEST_UNSET_PLUGIN_ROOT=1 runs the same tests with the variable ABSENT (guard/env-unset.test.js): the launcher finds the plugin from its own path.
if (process.env.NT_TEST_UNSET_PLUGIN_ROOT === '1') delete process.env.CLAUDE_PLUGIN_ROOT; else process.env.CLAUDE_PLUGIN_ROOT = PLUGIN_ROOT;
export const NOW = Date.parse('2026-11-23T10:00:00.000Z'); // shelf fixture is 3 days old at this time
const TESTS_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))); // the plugin-tests folder
const SHELF_FIXTURE = path.join(TESTS_ROOT, 'shelf', 'fixtures', 'shelf.json');
const OWN_FIXTURE = path.join(TESTS_ROOT, 'search', 'fixtures', 'proj');

/** Own work: the search fixture project (one match, one miss) plus an MIT LICENSE. Shelf: the shelf fixture. */
export function makeEnv({ shelf = true, license = true } = {}) {
  const root = tmpDir('nt-own');
  fs.cpSync(OWN_FIXTURE, root, { recursive: true });
  if (license) write(root, 'LICENSE', 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy');
  const dataDir = tmpDir('nt-data');
  if (shelf) fs.copyFileSync(SHELF_FIXTURE, path.join(dataDir, 'shelf.json'));
  const config = { folders: [root] };
  saveConfig(dataDir, config.folders);
  buildIndex({ folders: config.folders, dataDir });
  return { root, dataDir, config };
}

/** Every file under dir with size and mtime, to prove nothing was written. */
export function snapshot(dir) {
  const out = {};
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const st = fs.statSync(p);
        out[p] = `${st.size}:${st.mtimeMs}`;
      }
    }
  })(dir);
  return out;
}
