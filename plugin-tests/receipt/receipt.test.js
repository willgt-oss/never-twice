import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReceipt, renderReceipt, shareText, validatePriceList, loadPriceList, money } from '../../plugin/lib/receipt/receipt.js';
import { PLUGIN_ROOT } from '../check/env.js';

const NOW = Date.parse('2026-11-23T10:00:00Z');
const shelfHit = { source: 'shelf', ref: 'rate-limiter', name: 'Rate limiter', sizeBytes: 4200 };

test('shipped price list is valid, labelled as an example, and dated', () => {
  const p = validatePriceList(loadPriceList());
  assert.deepEqual([p.asOf, p.model, p.usdPerMillion], ['2026-11-28', 'example-model', 10]);
  assert.match(p.label, /Example/);
});

test('figures: tokens = ceil(bytes / 4); money = tokens x price / 1e6; date from the clock', () => {
  const r = buildReceipt({ choice: 'reuse', hit: { ...shelfHit, sizeBytes: 5 }, now: NOW });
  assert.equal(r.tokensSaved, 2);
  assert.equal(r.moneyUsd, (2 * 10) / 1e6);
  assert.equal(r.date, '2026-11-23');
  assert.equal(r.module.id, 'rate-limiter');
});

test('not measured: unknown, zero, negative or non-number size; missing, empty or malformed price list', () => {
  for (const sizeBytes of [null, undefined, 0, -5, NaN, '4200']) {
    const r = buildReceipt({ choice: 'reuse', hit: { ...shelfHit, sizeBytes }, now: NOW });
    assert.equal(r.tokensSaved, null);
    assert.equal(r.moneyUsd, null);
    assert.match(renderReceipt(r), /Tokens saved: not measured/);
    assert.match(renderReceipt(r), /Money saved: not measured/);
  }
  for (const priceList of [null, {}, { asOf: '2026-01-01', models: [] }, { asOf: 'nope', models: [{ name: 'x', usdPerMillionOutputTokens: 1 }] }, { asOf: '2026-01-01', models: [{ name: 'x', usdPerMillionOutputTokens: 0 }] }, { asOf: '2026-01-01', models: [{ name: 'x', usdPerMillionOutputTokens: 'ten' }] }]) {
    const r = buildReceipt({ choice: 'reuse', hit: shelfHit, now: NOW, priceList });
    assert.equal(r.tokensSaved, 1050, 'tokens still known');
    assert.equal(r.moneyUsd, null);
    assert.equal(r.price, null);
    const t = renderReceipt(r);
    assert.match(t, /Money saved: not measured \(no price list\)/);
    assert.match(t, /Tokens saved: about 1050/);
  }
});

test('a custom price list is used and named in the method line', () => {
  const r = buildReceipt({ choice: 'reuse', hit: shelfHit, now: NOW, priceList: { asOf: '2026-12-01', models: [{ name: 'my-model', usdPerMillionOutputTokens: 100 }] } });
  assert.equal(r.moneyUsd, 0.105);
  const t = renderReceipt(r);
  assert.match(t, /\$100 per 1,000,000 output tokens \(my-model\), price list of 2026-12-01/);
  assert.match(t, /about \$0\.1050/);
});

test('money formatting', () => {
  assert.equal(money(0.0105), '$0.0105');
  assert.equal(money(12.3456), '$12.35');
});

test('share text: shelf name with a path-like name is not shared; own work is never named', () => {
  const weird = buildReceipt({ choice: 'reuse', hit: { ...shelfHit, name: '../secret/dir/thing.ts' }, now: NOW });
  const t = shareText(weird);
  assert.ok(!t.includes('secret') && !t.includes('/') && !t.includes('.ts'));
  assert.match(t, /a shelf module/);
  const own = shareText(buildReceipt({ choice: 'reuse', hit: { source: 'own', ref: '/home/me/private/x.ts', name: 'x.ts', sizeBytes: 400 }, now: NOW }));
  assert.ok(!own.includes('x.ts') && !own.includes('/home'));
  assert.match(own, /a module from my own past work and saved about 100 tokens \(estimate\)/);
  const nm = shareText(buildReceipt({ choice: 'reuse', hit: { ...shelfHit, sizeBytes: null }, now: NOW }));
  assert.match(nm, /Savings: not measured/);
  assert.doesNotMatch(nm, /\d+ tokens/);
});

test('lib/receipt and lib/counters import no network or model module and define no send function', () => {
  for (const dir of ['receipt', 'counters']) {
    for (const f of fs.readdirSync(path.join(PLUGIN_ROOT, 'lib', dir)).filter((n) => n.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(PLUGIN_ROOT, 'lib', dir, f), 'utf8');
      for (const bad of ['node:http', 'node:https', 'node:net', 'node:dns', 'node:tls', 'node:child_process', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'XMLHttp', 'sendBeacon'])
        assert.ok(!src.includes(bad), `lib/${dir}/${f} contains ${bad}`);
      assert.ok(!/function\s+send\w*\s*\(/i.test(src), `lib/${dir}/${f} defines a send function`);
    }
  }
  for (const f of ['adapters/claude-code/bin/share.js', 'adapters/claude-code/bin/optin.js']) assert.ok(!fs.readFileSync(path.join(PLUGIN_ROOT, f), 'utf8').includes('fetch('));
});
