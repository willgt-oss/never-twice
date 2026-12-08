// The seven dogfood bugs: ranking of sentence needs, the find threshold, more file types, build output, design-token files,
// code-only receipts, "what it does" and test-file order. Small synthetic fixtures; the real-data run is in the result file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildIndex, isSecretName, isDesignTokenName, hasGeneratedHeader, isGeneratedName, SKIP_DIRS, ALLOWED_EXT } from '../../plugin/lib/search/indexer.js';
import { search, passesThreshold, MIN_MATCH_SHARE, MIN_MATCHED_WORDS, MIN_WORDS_FOR_PAIR, TEST_FACTOR } from '../../plugin/lib/search/search.js';
import { describeFile } from '../../plugin/lib/search/describe.js';
import { saveConfig } from '../../plugin/lib/check/check.js';
import { startFeature, applyChoice, endFeature } from '../../plugin/lib/contract/index.js';
import { loadCounters } from '../../plugin/lib/counters/counters.js';
import { buildReceipt, renderReceipt, shareText, isCodeHit, NOT_CODE_TEXT } from '../../plugin/lib/receipt/receipt.js';
import { NOW } from '../check/env.js';
import { tmpDir, write } from '../search/helpers.js';

/** A project folder with the given files, an index of it, and a data folder with the folder configured. */
function world(files) {
  const root = tmpDir('nt-dog-root');
  const dataDir = tmpDir('nt-dog-data');
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  saveConfig(dataDir, [root]);
  const { index, stats } = buildIndex({ folders: [root], dataDir });
  return { root, dataDir, index, stats, projectDir: tmpDir('nt-dog-proj') };
}
const indexed = (w) => Object.keys(w.index.files).map((p) => path.relative(w.root, p)).sort();
const start = (w, description, extra = {}) => startFeature({ description, projectDir: w.projectDir, dataDir: w.dataDir, now: NOW, ...extra });
const filler = (n) => Array.from({ length: n }, (_, i) => `lorem${i % 400} ipsum${i % 300}`).join(' ');

test('rank: a big generic document does not outrank the small file that matches (length normalisation, share of the need)', () => {
  const need = 'guard so an older async result never overwrites a newer one on the page';
  const w = world({
    'docs/LEARNINGS_INDEX.md': `# Index\n${filler(30000)} guard older async result never overwrites newer dashboard guard older result newer\n`,
    'docs/CHANGELOG.md': `# Changelog\n${filler(30000)} guard older async result dashboard\n`,
    'platform/lib/async/latestGuard.ts': '// Guard so an older async result never overwrites a newer one.\nexport function latestGuard() { return 1; }\n',
  });
  const res = search(need, { dataDir: w.dataDir, limit: 5 });
  assert.equal(path.basename(res[0].path), 'latestGuard.ts');
  assert.ok(res.slice(1).every((r) => r.score < res[0].score));
  // the same words in a short and in a very long file: the short one wins (length normalisation)
  const w2 = world({ 'a/short.md': 'alpha beta gamma\n', 'b/long.md': `alpha beta gamma ${filler(20000)}\n` });
  const r2 = search('alpha beta gamma', { dataDir: w2.dataDir });
  assert.equal(path.basename(r2[0].path), 'short.md');
  assert.ok(r2[0].score > r2[1].score);
});

test('rank: stop words are not matched and are not saved in the record\'s search_terms; matched words are kept per hit', () => {
  const w = world({ 'lib/latestGuard.ts': '// Guard so an older async result never overwrites a newer one.\nexport const x = 1;\n' });
  const r = start(w, 'guard so an older async result never overwrites a newer one on the page');
  assert.equal(r.ok, true);
  const rec = fs.readFileSync(r.recordPath, 'utf8');
  const terms = /search_terms: \[(.*)\]/.exec(rec)[1].split(', ');
  for (const stop of ['so', 'an', 'one', 'in', 'the']) assert.ok(!terms.includes(stop), `${stop} is not a search term`);
  assert.ok(terms.includes('guard') && terms.includes('async'));
  const hit = r.hits[0];
  assert.ok(hit.matched.includes('guard') && hit.matched.includes('older') && !hit.matched.includes('the'));
  assert.match(r.text, /^ {3}Matched: .*guard.*$/m);
});

test('find threshold: a hit needs half of the need\'s meaningful words (two when it has three or more); below it nothing is found and N1 is not raised', () => {
  assert.equal(MIN_MATCH_SHARE, 0.5);
  assert.equal(MIN_MATCHED_WORDS, 2);
  assert.equal(MIN_WORDS_FOR_PAIR, 3);
  assert.deepEqual([[1, 1], [1, 2], [2, 3], [2, 4], [1, 3], [1, 4], [0, 3], [3, 8]].map(([m, t]) => passesThreshold(m, t)), [true, true, true, true, false, false, false, false]);
  const w = world({ 'lib/a.ts': '// alpha helper\nexport const a = 1;\n', 'lib/ab.ts': '// alpha beta helper\nexport const b = 1;\n' });
  const none = start(w, 'zeta alpha omega sigma');
  assert.equal(none.ok, true);
  assert.equal(none.nothingFound, true, 'one word of four is not a find');
  assert.match(none.text, /nothing exists that matches/);
  assert.match(none.text, /\/never-twice:choose build/);
  assert.ok(!/choose reuse/.test(none.text), 'the only choice is build');
  const c1 = loadCounters(w.dataDir);
  assert.deepEqual([c1.runs, c1.finds], [1, 0], 'N1: a check with no hit above the minimum does not count as a find');
  const some = start(w, 'alpha beta omega sigma', { featureId: 'second-one' });
  assert.equal(some.nothingFound, false, 'two of four words is a find');
  assert.deepEqual(some.hits.map((h) => path.basename(h.ref)), ['ab.ts']);
  const c2 = loadCounters(w.dataDir);
  assert.deepEqual([c2.runs, c2.finds], [2, 1]);
  // three meaningful words with only one matching is not a find, even though 1 of 3 words are matched
  assert.equal(start(w, 'alpha zeta omega', { featureId: 'third-one' }).nothingFound, true);
});

test('file types: .sh .sql .css .yml .kts .html .toml .bash .gradle are indexed, and a script is found by its name', () => {
  const files = {};
  for (const e of ['sh', 'sql', 'css', 'yml', 'kts', 'html', 'toml', 'bash', 'gradle']) files[`x/file.${e}`] = '# zorbulate quantum\n';
  files['bin/willgt-dev-docker.sh'] = '#!/usr/bin/env bash\n# Run a docker command for a worktree.\ndocker "$@"\n';
  const w = world(files);
  for (const e of ['sh', 'sql', 'css', 'yml', 'kts', 'html', 'toml', 'bash', 'gradle']) assert.ok(indexed(w).includes(`x/file.${e}`), e);
  for (const e of ['.sh', '.sql', '.css', '.yml', '.kts', '.html', '.toml', '.bash', '.gradle']) assert.ok(ALLOWED_EXT.has(e), e);
  const res = search('dev docker script', { dataDir: w.dataDir });
  assert.equal(path.basename(res[0].path), 'willgt-dev-docker.sh');
  assert.equal(res[0].what, 'Run a docker command for a worktree.');
});

test('build output: build folders, minified files, source maps, bundles, lock files and generated files are not indexed', () => {
  const files = { 'src/app.ts': 'export const real = "kappa";\n', 'src/gen-late.ts': '// one\n// two\n// three\n// four\n// five\n// generated later\nexport const g = "kappa";\n' };
  for (const d of ['build', 'dist', 'out', '.next', 'coverage', 'target', '.gradle', 'vendor', '__pycache__', 'node_modules']) files[`${d}/a.js`] = 'kappa';
  for (const f of ['app.min.js', 'app.min.css', 'app.js.map', 'NOTICE.LICENSE.txt', 'app.bundle.js', 'package-lock.json', 'pnpm-lock.yaml']) files[`src/${f}`] = 'kappa {}';
  files['src/gen1.ts'] = '// @generated by a tool\nexport const g = "kappa";\n';
  files['src/gen2.ts'] = '// a\n// b\n// c\n// d\n// DO NOT EDIT this file\nexport const g = "kappa";\n';
  files['src/gen3.md'] = '# Title\nGenerated from the schema.\nkappa\n';
  const w = world(files);
  assert.deepEqual(indexed(w), ['src/app.ts', 'src/gen-late.ts']);
  for (const d of ['build', 'dist', 'out', '.next', 'coverage', 'target', '.gradle', 'vendor', '__pycache__']) assert.ok(SKIP_DIRS.has(d), d);
  assert.ok(isGeneratedName('X.MIN.JS') && isGeneratedName('a.js.map') && isGeneratedName('Package-Lock.json') && !isGeneratedName('mini.js'));
  assert.ok(hasGeneratedHeader('x\ny\n@generated') && !hasGeneratedHeader('1\n2\n3\n4\n5\ngenerated'));
  assert.equal(w.stats.skippedGenerated >= 8, true);
  // a hit that exists only in a bundle is not shown
  assert.deepEqual(search('kappa', { dataDir: w.dataDir }).map((r) => path.basename(r.path)).sort(), ['app.ts', 'gen-late.ts']);
});

test('design-token files are indexed (plural form) and redacted; secret tokens (singular) are still skipped', () => {
  const planted = ['AKI', 'AHONEY', 'POT', 'QWERTY', '7890'].join('');
  const w = world({
    'ui/tokens.json': `{ "color-primary": "#123456", "awsKey": "${planted}", "spacing": "design scale" }\n`,
    'ui/brand-tokens.css': ':root { --color-brand: #fff; }\n',
    'ui/colors.tokens.json': '{ "design": "scale" }\n',
    'ui/ColorTokens.kt': 'object ColorTokens { val design = 1 }\n',
    'ui/SpacingTokens.ts': 'export const design = 1;\n',
    'ui/SpacingTokens.tsx': 'export const design = 1;\n',
    'ui/tokens.ts': 'export const design = 1;\n',
    'ui/tokens.css': ':root { --design: 1 }\n',
    'secrets/token.json': '{ "design": "scale" }\n',
    'secrets/token.txt': 'design',
    'secrets/access_token.json': 'design',
    'secrets/auth_token.ts': 'design',
    'secrets/api_token.kt': 'design',
    'secrets/refresh_token.json': 'design',
    'secrets/my.token': 'design',
    'secrets/AccessTokens.kt': 'design',
    'secrets/tokens.txt': 'design',
  });
  assert.deepEqual(indexed(w), ['ui/ColorTokens.kt', 'ui/SpacingTokens.ts', 'ui/SpacingTokens.tsx', 'ui/brand-tokens.css', 'ui/colors.tokens.json', 'ui/tokens.css', 'ui/tokens.json', 'ui/tokens.ts']);
  for (const n of ['token.json', 'token.txt', '.token', 'my.token', 'access_token.json', 'auth_token.ts', 'api_token.kt', 'refresh_token.json', 'x_token.yaml', 'AccessTokens.kt', 'RefreshTokens.ts', 'secret-tokens.css', 'tokens.txt']) assert.ok(isSecretName(n), `${n} stays skipped`);
  for (const n of ['tokens.json', 'tokens.css', 'tokens.ts', 'brand-tokens.css', 'a.tokens.json', 'ColorTokens.kt', 'SpacingTokens.ts', 'SpacingTokens.tsx']) assert.ok(isDesignTokenName(n) && !isSecretName(n), `${n} is a design-token file`);
  // the planted value reaches no index file, head or snippet
  const all = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(path.join(d, e.name)) : all.push(path.join(d, e.name)));
  })(w.dataDir);
  for (const f of all) assert.ok(!fs.readFileSync(f).toString('latin1').includes(planted), `${path.basename(f)} holds the planted value`);
  const res = search('design scale', { dataDir: w.dataDir });
  assert.ok(res.some((r) => path.basename(r.path) === 'tokens.json'));
  for (const r of res) assert.ok(!JSON.stringify(r).includes(planted));
  assert.match(res.find((r) => path.basename(r.path) === 'tokens.json').snippet, /\[redacted\]/);
});

test('receipt: only code files give a savings figure; a document or spec says not measured, and the share text follows', () => {
  const code = buildReceipt({ choice: 'adapt', hit: { source: 'own', name: 'a.ts', ref: '/p/lib/a.ts', sizeBytes: 2913 }, now: NOW });
  assert.equal(code.tokensSaved, 729);
  assert.equal(code.notCode, false);
  for (const f of ['SPEC.md', 'notes.txt', 'plan.yaml', 'plan.yml', 'data.json', 'conf.toml', 'page.html']) {
    const r = buildReceipt({ choice: 'adapt', hit: { source: 'own', name: f, ref: `/p/${f}`, sizeBytes: 118614 }, now: NOW });
    assert.equal(r.tokensSaved, null, f);
    assert.equal(r.moneyUsd, null, f);
    assert.equal(r.notCode, true, f);
    assert.match(renderReceipt(r), /Saving: not measured \(a document is not code, so no token figure is claimed\)/);
    assert.ok(!/saved about/.test(renderReceipt(r)) && !/saved about/.test(shareText(r)));
    assert.match(shareText(r), /Saving: not measured \(a document is not code, so no token figure is claimed\)/);
  }
  for (const f of ['a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.kt', 'a.kts', 'a.py', 'a.sh', 'a.sql', 'a.css']) assert.equal(isCodeHit({ source: 'own', ref: `/p/${f}` }), true, f);
  assert.equal(isCodeHit({ source: 'shelf', name: 'Rate limiter' }), true, 'a shelf module is code');
  assert.equal(isCodeHit({ source: 'shelf', name: 'notes.md' }), false);
  assert.equal(isCodeHit({ source: 'own', ref: '/p/Makefile' }), false);
  assert.ok(NOT_CODE_TEXT.includes('not code'));
  // end to end: a spec chosen and finished gives no figure
  const w = world({ 'spec/pdf-invoice/SPEC.md': '# PDF invoice\nCreate a PDF invoice for a customer order.\n' });
  const s = start(w, 'create a PDF invoice for a customer order');
  assert.equal(s.hits.length, 1);
  assert.equal(applyChoice({ featureId: s.featureId, projectDir: w.projectDir, dataDir: w.dataDir, outcome: 'adapt', index: 1, now: NOW }).ok, true);
  const e = endFeature({ featureId: s.featureId, projectDir: w.projectDir, dataDir: w.dataDir, now: NOW });
  assert.equal(e.receipt.tokensSaved, null);
  assert.match(e.text, /Saving: not measured \(a document is not code/);
});

test('what it does: the first doc comment or heading, skipping imports, shebang, licence headers and table rows', () => {
  const cases = [
    ['a.ts', "import x from 'y';\nimport { z } from 'w';\n/**\n * Retry a failing call with backoff.\n * @param fn the call\n */\nexport function r() {}\n", 'Retry a failing call with backoff.'],
    ['a.ts', '/* Copyright 2024 Someone. All rights reserved. */\n// Parse the CSV rows.\nexport const p = 1;\n', 'Parse the CSV rows.'],
    ['a.kt', 'package com.x\n\nimport a.b\n// Matrix of client flags.\n// Second line.\nclass M\n', 'Matrix of client flags. Second line.'],
    ['a.py', '#!/usr/bin/env python3\n"""Scan a folder for secrets."""\nimport os\n', 'Scan a folder for secrets.'],
    ['a.sh', '#!/usr/bin/env bash\n# willgt-public-scan.sh: fail-closed private-term scan.\n#\n# Usage: x\nset -e\n', 'willgt-public-scan.sh: fail-closed private-term scan. Usage: x'],
    ['a.sql', '-- Price tables for resellers.\nCREATE TABLE t (id int);\n', 'Price tables for resellers.'],
    ['a.css', '/* Tenant nav focus ring. */\n.a { color: red; }\n', 'Tenant nav focus ring.'],
    ['a.md', '| a | b |\n|---|---|\n# Work orders and invoices\n\n| x | y |\nThe spec for work orders. More text.\n', 'Work orders and invoices. The spec for work orders.'],
    ['a.md', '---\ntitle: Front matter title\n---\n\nFirst sentence here. Second one.\n', 'Front matter title. First sentence here.'],
    ['a.ts', "import a from 'b';\nexport const code = 1; // no comment before code\n", ''],
    ['a.json', '{ "a": 1 }', ''],
  ];
  for (const [name, text, want] of cases) assert.equal(describeFile(text, name), want, name + ' ' + text.slice(0, 30));
});

test('order: a test file never ranks above its source file; matched words are printed; output is stable', () => {
  assert.equal(TEST_FACTOR, 0.5);
  const body = '// Retry a failing call with exponential backoff.\n';
  const w = world({
    'lib/retry.ts': `${body}export function retry() {}\n`,
    'lib/retry.test.ts': `${body}// retry backoff retry backoff retry backoff exponential exponential\ntest("retry backoff", () => {});\n`,
    'tests/retry.spec.js': `${body}// retry backoff retry backoff exponential\n`,
    'tests/only.test.ts': `${body}// retry backoff exponential\n`,
  });
  const need = 'retry with exponential backoff';
  const res = search(need, { dataDir: w.dataDir, limit: 10 });
  const names = res.map((r) => path.relative(w.root, r.path));
  assert.equal(names[0], 'lib/retry.ts', 'the source file comes first');
  assert.ok(names.indexOf('lib/retry.test.ts') > 0 && names.indexOf('tests/retry.spec.js') > 0);
  assert.ok(res.find((r) => r.path.endsWith('retry.test.ts')).score < res[0].score);
  assert.deepEqual(res[0].matched, ['retry', 'exponential', 'backoff']);
  const a = start(w, need, { featureId: 'one' });
  assert.match(a.text, /^ {3}Matched: retry, exponential, backoff$/m);
  assert.match(a.text, /^ {3}What it does: Retry a failing call with exponential backoff\.$/m);
  const b = start(w, need, { featureId: 'two' });
  const body2 = (t) => t.split('\n').filter((l) => !/Feature id|record/i.test(l)).join('\n');
  assert.equal(body2(a.text), body2(b.text), 'the same need prints the same list');
  assert.deepEqual(search(need, { dataDir: w.dataDir, limit: 10 }), res);
});

test('names: the folder name counts as part of a file\'s name (spec/<feature>/PRD.md is found by its feature name)', () => {
  const w = world({ 'spec/zorbulant-widget-provider/PRD.md': '# Plan\nNothing else here.\n', 'spec/other/NOTES.md': '# Other\nzorbulant only once.\n' });
  const res = search('zorbulant widget provider', { dataDir: w.dataDir });
  assert.equal(path.relative(w.root, res[0].path), 'spec/zorbulant-widget-provider/PRD.md');
  assert.deepEqual(res[0].matched, ['zorbulant', 'widget', 'provider']);
});

test('rank: the share of the need\'s words a file has counts (a file with all four words beats one that repeats two)', () => {
  const files = { 'a/all.md': 'delta gamma beta alpha\n', 'b/two.md': `${'alpha beta '.repeat(6)}\n` };
  for (let i = 0; i < 40; i++) files[`c/common${i}.md`] = `gamma delta common${i}\n`;
  const w = world(files);
  const res = search('alpha beta gamma delta', { dataDir: w.dataDir, limit: 5 });
  assert.equal(path.basename(res[0].path), 'all.md');
  assert.equal(path.basename(res[1].path), 'two.md');
});

test('order: a test file scores half, and also stays below its own source file when it matches much better', () => {
  const w = world({
    'lib/other.ts': '// retry exponential backoff\n',
    'tests/only.test.ts': '// retry exponential backoff\n// retry exponential backoff retry exponential backoff\n',
    'lib/fetchy.ts': '// fetchy retry exponential\n',
    'tests/fetchy.test.ts': `// retry exponential backoff\n${'// retry exponential backoff\n'.repeat(8)}`,
  });
  const names = search('retry exponential backoff', { dataDir: w.dataDir, limit: 10 }).map((r) => path.relative(w.root, r.path));
  assert.ok(names.indexOf('lib/other.ts') < names.indexOf('tests/only.test.ts'), 'a test file with no source scores half and falls behind an equal source file');
  assert.ok(names.indexOf('lib/fetchy.ts') < names.indexOf('tests/fetchy.test.ts'), 'a test file never ranks above the source of its stem');
});

test('what it does: secret-looking values in a doc comment are redacted before they are shown', () => {
  const pw = `pass${'word'}`;
  const w = world({ 'lib/conf.ts': `// Settings. ${pw} = "HONEYPOTPW-zqxwvu" for the billing client.\nexport const s = 1;\n` });
  const res = search('settings billing client', { dataDir: w.dataDir });
  assert.ok(res.length >= 1);
  assert.ok(!JSON.stringify(res).includes('HONEYPOTPW'));
  const r = start(w, 'settings billing client');
  assert.ok(!r.text.includes('HONEYPOTPW'));
});
