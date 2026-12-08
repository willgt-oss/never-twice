// Second round of review fixes for `get`. Only cases review-fixes.test.js and
// get.test.js do not already have: the version/licence cross-check holds for EVERY package (SPEC.md front matter and LICENSE text,
// with or without reference/package.json), and names that collide after case folding are refused by `get` itself, end to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getCommand } from '../../plugin/lib/package/index.js';
import { NOW, makeShelf, serve, makeProject, listing, packageFiles } from './env.js';

const run = (argv, ctx) => getCommand(['--from-command', ...argv], { now: NOW, ...ctx });
const ctxFor = (srv, proj) => ({ env: { CLAUDE_PLUGIN_DATA: proj.dataDir }, cwd: proj.projectDir, shelfSource: srv.base });
async function withServer(shelf, fn) {
  const srv = await serve(shelf.shelfDir);
  try {
    return await fn(srv);
  } finally {
    await srv.close();
  }
}
const spec = (front) => `---\n${front}\n---\n# demo\n\n## 3. Interface\n\nlatest(fn)\n\n| DG-001 | one |\n`;
const MIT = 'Permission is hereby granted, free of charge, to any person obtaining a copy\n';
/** Package files without reference/package.json: only SPEC.md and LICENSE can tell the product what the package declares. */
const noPj = (extra = {}, opts = {}) => {
  const f = packageFiles({ ...opts, extra });
  delete f['reference/package.json'];
  return f;
};
async function refused(shelf, pattern) {
  const proj = makeProject();
  const before = listing(proj.projectDir);
  await withServer(shelf, async (srv) => {
    const r = await run(['demo-guard'], ctxFor(srv, proj));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, pattern);
  });
  assert.deepEqual(listing(proj.projectDir), before, 'nothing was placed');
}

test('EVERY package: the SPEC.md version is checked even when reference/package.json agrees with the index', async () => {
  const files = packageFiles({ extra: { 'SPEC.md': spec('version: 2.0.0\nlicence: Apache-2.0') } }); // package.json says 1.0.0 = the index
  await refused(makeShelf({ files }), /wrong version: the index says 1\.0\.0 but SPEC\.md says 2\.0\.0/);
});

test('EVERY package: the SPEC.md licence is checked even when reference/package.json agrees, and the US spelling "license:" counts', async () => {
  const a = packageFiles({ extra: { 'SPEC.md': spec('version: 1.0.0\nlicence: GPL-3.0') } });
  await refused(makeShelf({ files: a }), /wrong licence: the index says Apache-2\.0 but SPEC\.md says GPL-3\.0/);
  const b = noPj({ 'SPEC.md': spec('version: 1.0.0\nlicense: GPL-3.0') });
  await refused(makeShelf({ files: b }), /wrong licence: the index says Apache-2\.0 but SPEC\.md says GPL-3\.0/);
});

test('EVERY package: without reference/package.json the LICENSE text must be the licence the index declares', async () => {
  // the index says MIT; the package brings Apache text (and no SPEC.md statement that could settle it)
  await refused(makeShelf({ files: noPj({}, { licence: 'Apache-2.0' }), indexLicence: 'MIT' }), /wrong licence: the index says MIT but the LICENSE file is not that licence/);
  // and the other way round
  await refused(makeShelf({ files: noPj({ LICENSE: MIT }), indexLicence: 'Apache-2.0' }), /wrong licence: the index says Apache-2\.0 but the LICENSE file is not that licence/);
});

test('positive control: a package with no reference/package.json whose SPEC.md and LICENSE agree with the index is placed', async () => {
  const proj = makeProject();
  await withServer(makeShelf({ files: noPj({ 'SPEC.md': spec('version: 1.0.0\nlicence: Apache-2.0') }) }), async (srv) => {
    const r = await run(['demo-guard'], ctxFor(srv, proj));
    assert.equal(r.code, 0, r.out);
  });
});

test('a reference/package.json that is not valid JSON refuses the package', async () => {
  await refused(makeShelf({ files: packageFiles({ extra: { 'reference/package.json': '{ not json' } }) }), /reference\/package\.json is not valid JSON/);
});

test('`get` refuses a package whose index row lists names that collide after case folding: no file is requested, nothing is placed', async () => {
  const base = makeShelf();
  const h = 'd'.repeat(64);
  const clashes = [
    ['SPEC.md', 'spec.md'], // both orders
    ['spec.md', 'SPEC.md'],
    ['reference/src/Guard.js', 'reference/src/guard.js'],
    ['ＳPEC.md', 'spec.md'], // full-width S folds to the same name
  ];
  for (const pair of clashes) {
    const row = { ...base.row, files: [...base.row.files.filter((f) => f.path !== 'SPEC.md'), ...pair.map((p) => ({ path: p, sha256: h, size: 1 }))] };
    const shelf = makeShelf({ packages: [row] });
    const proj = makeProject();
    const before = listing(proj.projectDir);
    await withServer(shelf, async (srv) => {
      const r = await run(['demo-guard'], ctxFor(srv, proj));
      assert.equal(r.code, 1, `${pair.join(' + ')}: ${r.out}`);
      assert.match(r.out, /collide after case folding/, pair.join(' + '));
      assert.deepEqual(srv.log.map((l) => l.url), ['/shelf/index.json'], `${pair.join(' + ')}: only the index was read`);
    });
    assert.deepEqual(listing(proj.projectDir), before, `${pair.join(' + ')}: nothing placed`);
  }
});

test('the collision rule does not refuse a package whose names merely look alike (guard.js and guard.test.js)', async () => {
  const proj = makeProject();
  const files = packageFiles({ extra: { 'reference/src/guard.test.js': 'export const t = 1;\n' } });
  await withServer(makeShelf({ files }), async (srv) => {
    const r = await run(['demo-guard'], ctxFor(srv, proj));
    assert.equal(r.code, 0, r.out);
  });
});
