// Acceptance checks of the savings receipt and the share text. Test names start with the AC id; tests/acceptance.sh prints PASS/FAIL per id.
import test from 'node:test';
import assert from 'node:assert/strict';
import { session } from './env.js';
import { main as share } from '../../plugin/lib/receipt/cli.js';

test('a fixture reuse shows both figures and the word estimate; the method names the package, its rule, the bytes and the price-list date (changed in the build: a shelf module is a package with a size rule)', () => {
  const s = session();
  s.check('rate limiter');
  const n = s.hitNo('shelf', 'Rate limiter');
  assert.ok(n >= 1);
  const r = s.chooseAndEnd('reuse', String(n)); // changed in T13: the receipt comes from the end step, after the recorded choice
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Tokens saved: about 1050 \(estimate\)/); // ceil(4200 / 4)
  assert.match(r.out, /Money saved: about \$0\.0105 \(estimate\)/); // 1050 x $10 / 1,000,000
  assert.match(r.out, /Method: package rate-limiter, rule reference \(reference implementation 4200 bytes \/ 4 = 1050 tokens\); price \$10 per 1,000,000 output tokens \(example-model\), price list of 2026-11-28\./);
  assert.match(r.out, /Example price list/);
  assert.match(r.out, /Nothing leaves your machine/);
});

test('adapt gives the same figure labelled as before adaptation', () => {
  const s = session();
  s.check('rate limiter');
  const r = s.chooseAndEnd('adapt', String(s.hitNo('shelf', 'Rate limiter')));
  assert.match(r.out, /Tokens saved: about 1050 \(estimate, before adaptation\)/);
});

test('a reuse with no size data prints "not measured", not a number', () => {
  const s = session();
  s.check('exponential backoff');
  const n = s.hitNo('shelf', 'Retry helper'); // the shelf entry without a size
  assert.ok(n >= 1);
  const r = s.chooseAndEnd('reuse', String(n)); // changed in T13: the receipt comes from the end step, after the recorded choice
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Tokens saved: not measured/);
  assert.match(r.out, /Money saved: not measured \(no tokens figure\)/);
  assert.doesNotMatch(r.out, /about \d+ tokens/);
  assert.doesNotMatch(r.out, /Money saved: about/);
  assert.match(r.out, /module size: unknown/);
});

test('the share output for a fixture holds the module name, figures and date only: no path, file name or code', () => {
  const s = session();
  s.check('rate limiter');
  s.chooseAndEnd('reuse', String(s.hitNo('shelf', 'Rate limiter')));
  const out = share(['--from-command'], { env: s.env });
  assert.equal(out.code, 0, out.out);
  const text = out.out.split('\n').slice(2).join('\n');
  assert.equal(text, 'I reused rate-limiter and saved about 1050 tokens (estimate), about $0.0105 (estimate). Date: 2026-11-23. Price list of 2026-11-28.');

  // an own-work reuse: its file name and path are private and must not appear
  s.check('retry with exponential backoff');
  const own = s.hitNo('own');
  assert.ok(own >= 1);
  s.chooseAndEnd('reuse', String(own));
  const t2 = share(['--from-command'], { env: s.env }).out;
  for (const secret of [s.root, 'backoff.ts', 'backoff', 'retryWithBackoff', 'invoices', 'proj', '/', '\\', '.ts']) assert.ok(!t2.includes(secret), `share text contains ${JSON.stringify(secret)}`);
  assert.match(t2, /a module from my own past work/);
  assert.match(t2, /tokens \(estimate\)/);
});

test('sharing is refused without the developer command and prints nothing about the receipt', () => {
  const s = session();
  s.check('rate limiter');
  s.chooseAndEnd('reuse', String(s.hitNo('shelf', 'Rate limiter')));
  const r = share(['x'], { env: s.env });
  assert.equal(r.code, 3);
  assert.match(r.out, /^Refused/);
  assert.ok(!r.out.includes('Rate limiter'));
});
