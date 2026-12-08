// The default shelf address (lib/shelf/defaults.js): one constant, used by `refresh` with no address and by `get`.
// NO test here (or anywhere in the suite) may reach the real default address: a network trap is on for the whole file.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as refreshMain, readSource, SOURCE_FILE } from '../../plugin/lib/shelf/command.js';
import { DEFAULT_SHELF_ADDRESS, SHELF_REPOSITORY } from '../../plugin/lib/shelf/index.js';
import { getCommand } from '../../plugin/lib/package/index.js';
import { tmpDir, write, stubNetwork, here } from '../search/helpers.js';
import { NOW, makeShelf, makeProject } from '../package/env.js';

const V2 = path.join(here, '..', 'shelf', 'fixtures', 'shelf-v2.json');
const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin', 'lib');
const TESTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = ['raw', 'githubusercontent', 'com'].join('.'); // spelled in pieces so this file does not name the host in one string
const EXPLICIT = 'https://shelf.example.invalid/team/index.json';

// The guard: every network entry point is trapped for the whole file; the shelf is only ever read through a stub passed in.
const guard = stubNetwork();
after(() => {
  guard.restore();
  assert.deepEqual(guard.calls, [], 'no test in this file reached the network');
});

const fixtureText = () => fs.readFileSync(V2, 'utf8');
/** A fetch stub: answers each URL from `routes` (url -> text/Buffer) and records every URL asked. Anything else is a 404. */
function stubFetch(routes) {
  const log = [];
  const fn = async (url) => {
    log.push(String(url));
    const body = routes[String(url)];
    if (body === undefined) return { ok: false, status: 404, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(0) };
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    return { ok: true, status: 200, headers: new Map(), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) };
  };
  return { fn, log };
}
const ctx = (dataDir, extra = {}) => ({ env: { CLAUDE_PLUGIN_DATA: dataDir }, cwd: here, now: NOW, ...extra });
const refresh = (argv, c) => refreshMain(['--from-command', ...argv], c);

test('the default address is ONE line in ONE file under lib/, built from one repository name', () => {
  assert.equal(DEFAULT_SHELF_ADDRESS, `https://${HOST}/${SHELF_REPOSITORY}/main/index.json`);
  assert.equal(SHELF_REPOSITORY, 'willgt-oss/never-twice-shelf');
  const hits = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|mjs|json|md)$/.test(e.name)) {
        fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          if (line.includes(DEFAULT_SHELF_ADDRESS) || line.includes(HOST) || line.includes(SHELF_REPOSITORY)) hits.push(`${path.relative(LIB, p)}:${i + 1}`);
        });
      }
    }
  })(LIB);
  // defaults.js: the repository line and the address line (and the comment lines that explain them, none of which names the address)
  assert.ok(hits.every((h) => h.startsWith('shelf/defaults.js:')), `only lib/shelf/defaults.js names the shelf: ${hits.join(', ')}`);
  const text = fs.readFileSync(path.join(LIB, 'shelf', 'defaults.js'), 'utf8');
  const addressLines = text.split('\n').filter((l) => l.includes(DEFAULT_SHELF_ADDRESS));
  assert.equal(addressLines.length, 1);
  // a non-ESM tool (the release script, the gate) can read it with a regular expression
  const m = /^export const DEFAULT_SHELF_ADDRESS = '([^']+)';$/m.exec(text);
  assert.ok(m, 'one line: export const DEFAULT_SHELF_ADDRESS = \'...\';');
  assert.equal(m[1], DEFAULT_SHELF_ADDRESS);
});

test('refresh with NO address and none remembered reads the default address, and only that; the default is not remembered', async () => {
  const dataDir = tmpDir('nt-data');
  const net = stubFetch({ [DEFAULT_SHELF_ADDRESS]: fixtureText() });
  const r = await refresh([], ctx(dataDir, { fetch: net.fn }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /shelf refreshed: 2 modules/);
  assert.deepEqual(net.log, [DEFAULT_SHELF_ADDRESS]);
  assert.equal(readSource(dataDir), null, 'the default is not saved as the person\'s choice');
  assert.ok(!fs.existsSync(path.join(dataDir, SOURCE_FILE)));
  assert.ok(fs.existsSync(path.join(dataDir, 'shelf.json')));
});

test('an explicit URL overrides the default, is requested alone, and is remembered; a later refresh with no address uses it, not the default', async () => {
  const dataDir = tmpDir('nt-data');
  const net = stubFetch({ [EXPLICIT]: fixtureText() });
  const r1 = await refresh([EXPLICIT], ctx(dataDir, { fetch: net.fn }));
  assert.equal(r1.code, 0, r1.out);
  assert.deepEqual(net.log, [EXPLICIT]);
  assert.equal(readSource(dataDir), EXPLICIT);
  const r2 = await refresh([], ctx(dataDir, { fetch: net.fn }));
  assert.equal(r2.code, 0, r2.out);
  assert.deepEqual(net.log, [EXPLICIT, EXPLICIT], 'the saved address stays the choice; the default is never asked');
});

test('an explicit local index.json path overrides the default and the network is not used at all', async () => {
  const dataDir = tmpDir('nt-data');
  const net = stubFetch({});
  const r = await refresh([V2], ctx(dataDir, { fetch: net.fn }));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(net.log, []);
  assert.equal(readSource(dataDir), V2);
  // and a later refresh with no address reads the remembered file, not the default
  const r2 = await refresh([], ctx(dataDir, { fetch: net.fn }));
  assert.equal(r2.code, 0, r2.out);
  assert.deepEqual(net.log, []);
});

test('a refresh with no address that cannot reach the default keeps the last copy byte for byte and says offline', async () => {
  const dataDir = tmpDir('nt-data');
  write(dataDir, 'shelf.json', fixtureText()); // any prior copy
  const prior = fs.readFileSync(path.join(dataDir, 'shelf.json'));
  const down = async () => { throw new Error('down'); };
  const r = await refresh([], ctx(dataDir, { fetch: down }));
  assert.equal(r.code, 1);
  assert.match(r.out, /offline/);
  assert.ok(fs.readFileSync(path.join(dataDir, 'shelf.json')).equals(prior));
  const gone = stubFetch({}); // the default answers 404
  const r2 = await refresh([], ctx(dataDir, { fetch: gone.fn }));
  assert.equal(r2.code, 1);
  assert.ok(r2.out.startsWith(`the shelf was not found at ${DEFAULT_SHELF_ADDRESS} (not published yet, or moved)`), r2.out);
  assert.ok(!/^offline/.test(r2.out), 'a 404 does not start with "offline:"');
  assert.deepEqual(gone.log, [DEFAULT_SHELF_ADDRESS]);
  assert.ok(fs.readFileSync(path.join(dataDir, 'shelf.json')).equals(prior));
});

test('the guard works: with no stub passed in, a refresh with no address reaches for the network once and the trap stops it', async () => {
  const dataDir = tmpDir('nt-data');
  const before = guard.calls.length;
  const r = await refresh([], ctx(dataDir));
  assert.equal(r.code, 1);
  assert.match(r.out, /offline/);
  assert.deepEqual(guard.calls.slice(before), ['fetch']);
  guard.calls.length = before; // that one call is the proof, not a leak
  assert.ok(!fs.existsSync(path.join(dataDir, 'shelf.json')));
});

test('get with no remembered address reads the index at the default address and each file at <index directory>/<id>/<path> (root layout)', async () => {
  const shelf = makeShelf();
  const dir = path.dirname(DEFAULT_SHELF_ADDRESS) + '/'; // the repository root
  const routes = { [DEFAULT_SHELF_ADDRESS]: fs.readFileSync(path.join(shelf.shelfDir, 'index.json')) };
  for (const f of shelf.row.files) routes[`${dir}${shelf.id}/${f.path}`] = Buffer.from(shelf.files[f.path]);
  const net = stubFetch(routes);
  const proj = makeProject();
  const r = await getCommand(['--from-command', shelf.id], { env: { CLAUDE_PLUGIN_DATA: proj.dataDir }, cwd: proj.projectDir, now: NOW, fetch: net.fn });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(net.log, [DEFAULT_SHELF_ADDRESS, ...shelf.row.files.map((f) => `${dir}${shelf.id}/${f.path}`)]);
  for (const f of shelf.row.files) assert.equal(fs.readFileSync(path.join(proj.projectDir, '.never-twice', 'packages', shelf.id, f.path), 'utf8'), shelf.files[f.path]);
});

test('get follows the address the shelf copy came from: a remembered local index.json at a folder root reads <folder>/<id>/<path>', async () => {
  const shelf = makeShelf();
  const proj = makeProject();
  const index = path.join(shelf.shelfDir, 'index.json');
  write(proj.dataDir, SOURCE_FILE, JSON.stringify({ version: 1, source: index }));
  const net = stubFetch({});
  const r = await getCommand(['--from-command', shelf.id], { env: { CLAUDE_PLUGIN_DATA: proj.dataDir }, cwd: proj.projectDir, now: NOW, fetch: net.fn });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(net.log, [], 'a local shelf folder needs no network, and the default is not asked');
  for (const f of shelf.row.files) assert.ok(fs.existsSync(path.join(proj.projectDir, '.never-twice', 'packages', shelf.id, f.path)));
});

test('no other test file names the real shelf host: the suite cannot be written to reach it by accident', () => {
  const named = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|mjs|json|sh)$/.test(e.name) && fs.readFileSync(p, 'utf8').includes(HOST)) named.push(path.relative(TESTS, p));
    }
  })(TESTS);
  assert.deepEqual(named, []);
});
