// The receipt: figures, method, estimate wording, and its rebuild from the event log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReceipt, renderReceipt, shareText, buildReceiptFromEvents, receiptEventPayload, loadLastReceipt, packageSizes, SPEC_LABEL, money } from '../../plugin/lib/receipt/receipt.js';
import { showMain, main as share } from '../../plugin/lib/receipt/cli.js';
import { writeEvent, readEvents, needKey } from '../../plugin/lib/events/index.js';
import { dataDir, T0, eventsFile } from '../events/env.js';
import { write } from '../search/helpers.js';

const NOW = T0;
const KEY = needKey('fixture need');

/** Build a receipt for a hit, write its reuse events, and return { d, built, fromLog }. */
function through(hit, choice = 'reuse') {
  const d = dataDir('nt-receipt');
  const built = buildReceipt({ choice, hit, now: NOW });
  const source = built.module.source === 'shelf' ? 'shelf' : 'own';
  const w = (kind, payload, i) => writeEvent(kind, payload, { dataDir: d, now: NOW + i, idempotencyKey: `${kind}:${i}` });
  assert.ok(w('module.reused', { need_key: KEY, source, package_id: source === 'shelf' ? built.module.id : null, version: null }, 0).ok);
  assert.ok(w('reuse_check.feature_ended', receiptEventPayload(KEY, built), 1).ok);
  return { d, built, fromLog: buildReceiptFromEvents(readEvents(d)) };
}
const own = (bytes) => ({ source: 'own', ref: '/home/me/private/x.ts', name: 'x.ts', sizeBytes: bytes });
const pkg = (extra) => Object.assign({ source: 'shelf', ref: 'pkg-one', name: 'Pkg One' }, extra);

test('b own code of 4000 bytes shows 1000 tokens and a money figure, each with "estimate"', () => {
  const t = renderReceipt(through(own(4000)).fromLog);
  assert.match(t, /Tokens saved: about 1000 \(estimate\)/);
  assert.match(t, /Money saved: about \$0\.0100 \(estimate\)/);
  assert.match(t, /Label: estimate/);
});

test('b a package with a 2000-byte reference implementation shows 500 tokens, rule reference', () => {
  const { built, fromLog } = through(pkg({ referenceBytes: 2000 }));
  const t = renderReceipt(fromLog);
  assert.match(t, /Tokens saved: about 500 \(estimate\)/);
  assert.match(t, /Money saved: about \$0\.0050 \(estimate\)/);
  assert.match(t, /rule reference \(reference implementation 2000 bytes \/ 4 = 500 tokens\)/);
  assert.equal(fromLog.moneyUsd, (500 * 10) / 1e6, 'money = tokens x the price-list figure');
  const strip = (x) => x.replace(/Module:.*\n/, '').replace(/^You saved.*\n/m, '');
  assert.equal(strip(renderReceipt(built)), strip(t));
});

test('b a package without one whose checks and interface are 1200 bytes shows 300 tokens, rule spec, with the "what you would have had to write" label', () => {
  const { fromLog } = through(pkg({ specBytes: 1200 }));
  const t = renderReceipt(fromLog);
  assert.match(t, /Tokens saved: about 300 \(estimate\)/);
  assert.match(t, new RegExp(`Label: ${SPEC_LABEL}`));
  assert.match(t, /rule spec \(acceptance checks and Interface section 1200 bytes \/ 4 = 300 tokens\)/);
  assert.equal(fromLog.moneyUsd, (300 * 10) / 1e6);
});

test('b a package of unknown size shows "not measured" and no money figure', () => {
  const { fromLog } = through(pkg({}));
  const t = renderReceipt(fromLog);
  assert.match(t, /Tokens saved: not measured/);
  assert.match(t, /Money saved: not measured/);
  assert.match(t, /Label: not measured/);
  assert.doesNotMatch(t, /about \d+ tokens|about \$/);
});

test('b a shelf index v2 row: reference = the files under reference/ without test files; spec = SPEC.md + ac.feature as a labelled proxy; v1 sizeBytes still works', () => {
  const files = [{ path: 'reference/a.js', size: 1000 }, { path: 'reference/b.js', size: 600 }, { path: 'reference/tests/c.js', size: 5000 }, { path: 'reference/d.test.js', size: 5000 }, { path: 'SPEC.md', size: 800 }, { path: 'ac.feature', size: 400 }];
  assert.deepEqual(packageSizes({ files }), { reference: 1600, spec: 1200, specSections: 0 });
  const withRef = through({ id: 'pkg-v2', name: 'Pkg V2', reference: true, checks: 3, files, capabilities: [] }).fromLog;
  assert.equal(withRef.tokensSaved, 400);
  assert.equal(withRef.rule, 'reference');
  assert.match(renderReceipt(withRef), /package pkg-v2, rule reference \(reference implementation 1600 bytes \/ 4 = 400 tokens\)/);
  const noRef = through({ id: 'pkg-v2', name: 'Pkg V2', reference: false, files: files.filter((f) => !f.path.startsWith('reference/')) }).fromLog;
  assert.equal(noRef.tokensSaved, 300);
  assert.match(renderReceipt(noRef), /rule spec \(proxy: whole SPEC.md and ac.feature files 1200 bytes \/ 4 = 300 tokens\)/);
  assert.match(renderReceipt(noRef), new RegExp(`Label: ${SPEC_LABEL}`));
  assert.equal(noRef.proxy, true);
  assert.equal(through({ id: 'p', name: 'P', files: [] }).fromLog.tokensSaved, null);
  assert.equal(through(pkg({ sizeBytes: 4200 })).fromLog.tokensSaved, 1050, 'a v1 entry');
  // fetched by get: the real sections are measured
  const d = dataDir('nt-placed');
  write(d, 'SPEC.md', '# Spec\n\nintro text\n\n## Interface\nabcd\n\n## Other\nignored text here\n\n## Acceptance checks\n12345678\n');
  const z = packageSizes({ files, placedDir: d });
  assert.equal(z.specSections, Buffer.byteLength('## Interface\nabcd\n\n## Acceptance checks\n12345678\n'));
  const placed = buildReceipt({ choice: 'reuse', hit: { id: 'p', name: 'P', files: files.filter((f) => !f.path.startsWith('reference/')), placedDir: d }, now: NOW });
  assert.equal(placed.rule, 'spec');
  assert.equal(placed.proxy, false);
});

test('a the receipt of own code names module size and the price-list date, with "estimate" next to each figure', () => {
  const t = renderReceipt(through(own(4000)).fromLog);
  assert.match(t, /Method: module size 4000 bytes \/ 4 = 1000 tokens; price \$10 per 1,000,000 output tokens \(example-model\), price list of 2026-11-28\./);
  assert.match(t, /Tokens saved: .*estimate/);
  assert.match(t, /Money saved: .*estimate/);
});

test('a the receipt of a spec package names the package id, the rule, the bytes and the price-list date', () => {
  const t = renderReceipt(through(pkg({ referenceBytes: 2000 })).fromLog);
  assert.match(t, /Method: package pkg-one, rule reference \(reference implementation 2000 bytes \/ 4 = 500 tokens\); price \$10 per 1,000,000 output tokens \(example-model\), price list of 2026-11-28\./);
  assert.match(t, /Tokens saved: about 500 \(estimate\)/);
  assert.match(t, /Money saved: about .* \(estimate\)/);
});

test('a reuse with no size data prints "not measured", not a number; so does a missing price list for money', () => {
  const { fromLog } = through(own(null));
  const t = renderReceipt(fromLog);
  assert.match(t, /Tokens saved: not measured/);
  assert.match(t, /Money saved: not measured \(no tokens figure\)/);
  assert.equal(fromLog.tokensSaved, null);
  const d = dataDir('nt-noprice');
  const built = buildReceipt({ choice: 'reuse', hit: own(4000), now: NOW, priceList: null });
  writeEvent('reuse_check.feature_ended', receiptEventPayload(KEY, built), { dataDir: d, now: NOW, idempotencyKey: 'e' });
  const r = buildReceiptFromEvents(readEvents(d));
  assert.match(renderReceipt(r), /Tokens saved: about 1000/);
  assert.match(renderReceipt(r), /Money saved: not measured \(no price list\)/);
  assert.match(renderReceipt(r), /price list: none/);
});

test('the share text from the log holds the module name, figures and date only: no path, file name or code', () => {
  const { d, fromLog } = through(own(4000));
  const text = shareText(fromLog);
  assert.equal(text, 'I reused a module from my own past work and saved about 1000 tokens (estimate), about $0.0100 (estimate). Date: 2026-11-23. Price list of 2026-11-28.');
  const log = fs.readFileSync(eventsFile(d), 'utf8');
  for (const s of ['/home/me', 'private', 'x.ts']) assert.ok(!log.includes(s) && !text.includes(s), s);
  const shelfText = shareText(through(pkg({ referenceBytes: 2000 })).fromLog);
  assert.equal(shelfText, 'I reused pkg-one and saved about 500 tokens (estimate), about $0.0050 (estimate). Date: 2026-11-23. Price list of 2026-11-28.');
  assert.match(shareText(through(own(null)).fromLog), /Savings: not measured/);
  assert.equal(share(['x'], { env: {} }).code, 3, 'refused without the developer command');
});

test('the last receipt is read from the feature_ended event: delete last-receipt.json and the receipt command prints the same receipt', () => {
  const { d } = through(pkg({ referenceBytes: 2000 }));
  const env = { CLAUDE_PLUGIN_DATA: d };
  const first = showMain(['--from-command'], { env });
  assert.equal(first.code, 0, first.out);
  const cache = path.join(d, 'last-receipt.json');
  assert.ok(fs.existsSync(cache), 'the cache is written');
  fs.unlinkSync(cache);
  const second = showMain(['--from-command'], { env });
  assert.equal(second.out, first.out);
  assert.ok(fs.existsSync(cache), 'rebuilt');
  assert.equal(share(['--from-command'], { env }).code, 0);
  assert.equal(showMain([], { env }).code, 3);
  // a stale cache is not believed: the log wins
  fs.writeFileSync(cache, JSON.stringify({ module: { name: 'stale', source: 'own', id: null }, date: '2000-01-01', tokensSaved: 1 }));
  assert.equal(showMain(['--from-command'], { env }).out, first.out);
});

test('the last reuse or adapt wins; a build outcome gives no receipt; no event gives the cache file or none', () => {
  const d = dataDir('nt-last');
  assert.equal(loadLastReceipt(d), null);
  const a = buildReceipt({ choice: 'reuse', hit: own(400), now: NOW });
  const b = buildReceipt({ choice: 'adapt', hit: pkg({ referenceBytes: 800 }), now: NOW + 1 });
  const w = (p, i) => writeEvent('reuse_check.feature_ended', p, { dataDir: d, now: NOW + i * 1000, idempotencyKey: `e${i}` });
  w(receiptEventPayload(needKey('a'), a), 0);
  w(receiptEventPayload(needKey('b'), b), 1);
  w({ need_key: needKey('c'), outcome: 'build', receipt_kind: 'not_measured', tokens: null, money_micros: null, method_id: null }, 2);
  const r = loadLastReceipt(d);
  assert.equal(r.choice, 'adapt');
  assert.equal(r.tokensSaved, 200);
  assert.match(renderReceipt(r), /estimate, before adaptation/);
  const empty = dataDir('nt-cache-only');
  fs.writeFileSync(path.join(empty, 'last-receipt.json'), JSON.stringify(Object.assign(buildReceipt({ choice: 'reuse', hit: own(40), now: NOW }))));
  assert.equal(loadLastReceipt(empty).tokensSaved, 10, 'without a log the cache file is read');
});

test('b the money in the log equals tokens times the price-list figure, as whole micro-dollars', () => {
  const custom = { asOf: '2026-12-01', models: [{ name: 'my-model', usdPerMillionOutputTokens: 100 }] };
  const built = buildReceipt({ choice: 'reuse', hit: pkg({ referenceBytes: 4200 }), now: NOW, priceList: custom });
  const p = receiptEventPayload(KEY, built);
  assert.deepEqual([p.tokens, p.money_micros, p.receipt_kind, p.method_id], [1050, 105000, 'estimate', 'reference:4200:my-model@2026-12-01']);
  const d = dataDir('nt-custom');
  writeEvent('reuse_check.feature_ended', p, { dataDir: d, now: NOW, idempotencyKey: 'k' });
  const t = renderReceipt(buildReceiptFromEvents(readEvents(d)));
  assert.match(t, /\$100 per 1,000,000 output tokens \(my-model\), price list of 2026-12-01/);
  assert.match(t, /about \$0\.1050/);
  assert.equal(money(0.105), '$0.1050');
});
