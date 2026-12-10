// Secrets: files named like secrets are never opened; inline secret-looking values are replaced before they are indexed,
// shown or saved; stop words do not make a keyword match. The redactor is a guard, not a guarantee.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { redact, REDACTED } from '../../plugin/lib/search/redact.js';
import { isSecretName } from '../../plugin/lib/search/indexer.js';
import { meaningful, STOP_WORDS } from '../../plugin/lib/search/stopwords.js';
import { session } from '../receipt/env.js';
import { share } from './share.js';
import { write } from '../search/helpers.js';

// Key words and token prefixes are written in two pieces so this file holds no secret-looking line of its own.
const KW = { pw: 'pass' + 'word', tok: 'tok' + 'en', key: 'api' + '_key' };
const GH = 'gh' + 'p_';
const SLACK = 'xo' + 'xb';
const ANT = 'sk-' + 'ant';
const SK = 'sk';
const AK = 'AK' + 'IA'; // access-key prefix
const PEM_BEGIN = '-----BEGIN '; // PEM markers are joined from parts too
const PEM_END = '-----END ';
const RSA_KEY = 'RSA ' + 'PRIVATE KEY-----';
const PLAIN_KEY = 'PRIVATE ' + 'KEY-----';

const SECRET_NAMES = [
  'api_key.ts', 'apikey.js', 'api-key.json', 'ApiKey.ts', 'token.txt', 'access_token.json', 'tokens.md', 'auth.ts', 'auth-service.js', 'oauth.json', 'authentication.md',
  'secret.yaml', 'client_secret.json', 'secrets.json', 'credentials', 'aws_credentials.js', 'credentials.txt', 'password.txt', 'passwords.md', 'passwd', 'private.md', 'private_key.txt',
  '.env', '.env.local', '.env.production', 'prod.env', '.pgpass', '.git-credentials', '.netrc', '.npmrc', '.pypirc', '.htpasswd',
  'id_rsa', 'id_ed25519', 'id_ecdsa.pub', 'id_custom', 'server.pem', 'app.key', 'store.p12', 'store.pfx', 'release.jks', 'debug.keystore', 'kubeconfig', 'terraform.tfstate', 'terraform.tfstate.backup', 'prod.tfvars', 'vault.kdbx',
  'service-account.json', 'service_account_key.json', 'serviceaccount.json', 'sa-key.json', 'sa_key.txt', 'known_hosts', '.dockerconfigjson', '.aws_creds', '.boto', 'vault.json',
  'keychain.txt', 'login.keychain', 'wallet.dat', 'jwt.txt', 'my-jwt.json', 'jwt_signing.pem', 'pass.txt', 'pass.json', 'privkey.txt', 'my-privkey.pem', 'my-passphrase.txt', 'session_cookie.json',
];
const ORDINARY_NAMES = ['author.md', 'authors.txt', 'authority.md', 'readme.md', 'keyboard.ts', 'monkey.js', 'backoff.ts', 'total.ts', 'index.js', 'environment.md', 'env.ts', 'identity.ts', 'idle.ts', 'passage.md', 'bypass.ts', 'compass.md', 'passenger.ts', 'service.ts', 'vault-notes.md', 'hosts.md'];

test('secret-looking file names: every one is skipped, ordinary names are not', () => {
  for (const n of SECRET_NAMES) assert.equal(isSecretName(n), true, n);
  for (const n of ORDINARY_NAMES) assert.equal(isSecretName(n), false, n);
});

function readAll(dir) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push([p, fs.readFileSync(p)]);
    }
  })(dir);
  return out;
}

test('a file for every secret name, with a marker in its content: the marker appears nowhere (check, last check, feature data, index, record, share text)', () => {
  const s = session();
  const marker = 'HONEYPOTSECRETVALUE';
  const content = `retry exponential backoff ${marker}`;
  SECRET_NAMES.forEach((n, i) => write(s.root, `secretdir/${i}/${n}`, `${content}${i}`));
  for (const dir of ['.ssh', '.aws', '.gnupg', '.kube']) write(s.root, `${dir}/notes.md`, `${content} in ${dir}`);
  // the ordinary file the check should find
  const check = s.check('retry with exponential backoff');
  assert.equal(check.code, 0);
  assert.match(check.out, /backoff\.ts/);
  const n = s.hitNo('own');
  assert.equal(s.chooseAndEnd('reuse', String(n)).code, 0);
  const shared = share(s);
  const texts = [check.out, shared];
  for (const [p, buf] of [...readAll(s.dataDir), ...readAll(s.cwd)]) {
    assert.ok(!buf.toString('utf8').includes(marker), `${path.relative(path.dirname(s.dataDir), p)} holds the marker`);
    assert.ok(!buf.toString('latin1').toLowerCase().includes(marker.toLowerCase()), `${p} holds the marker in another case`);
  }
  for (const t of texts) assert.ok(!t.includes(marker));
});

test('inline secrets in an ordinary file never reach the check, last check, feature data, index or record; they show as [redacted]', () => {
  const s = session();
  write(s.root, 'config/settings.ts', [
    'export const settings = {',
    '  // retry with exponential backoff for the billing client',
    `  ${KW.pw} = "HONEYPOTPW-zqxwvu",`,
    `  awsKey: "${AK}HONEYPOT12345678",`,
    `  api${KW.tok}: "HONEYPOTTOKEN-qrstuvwxyzqrstuvwxyz",`,
    '};',
    PEM_BEGIN + RSA_KEY,
    'HONEYPOTPEMBODYAAAA',
    PEM_END + RSA_KEY,
  ].join('\n'));
  const check = s.check('billing client exponential backoff settings');
  assert.match(check.out, /settings\.ts/);
  assert.match(check.out, /\[redacted\]/);
  s.chooseAndEnd('reuse', String(s.hitNo('own', 'settings.ts')));
  const honeypots = ['HONEYPOTPW', 'AKIAHONEYPOT', 'HONEYPOTTOKEN', 'HONEYPOTPEMBODY', 'honeypotpw', 'akiahoneypot', 'honeypottoken', 'honeypotpembody'];
  for (const [p, buf] of [...readAll(s.dataDir), ...readAll(s.cwd)]) {
    const t = buf.toString('utf8');
    for (const h of honeypots) assert.ok(!t.includes(h), `${path.basename(p)} holds ${h}`);
  }
  for (const h of honeypots) assert.ok(!check.out.includes(h));
});

test('redact: the examples (password, AKIA key, bearer, token shapes, PEM) and what it leaves alone', () => {
  const cases = [
    [`const ${KW.pw} = "hunter2hunter2"; ok`, `const ${KW.pw} = "[redacted]"; ok`],
    [`${KW.pw} = "hunter2"`, `${KW.pw} = "[redacted]"`],
    [`${AK}QAHONEYPOT1234567 is a key`, '[redacted] is a key'],
    [`{"${KW.key}": "ghi123jkl456", "x": 1}`, `{"${KW.key}": "[redacted]", "x": 1}`],
    ['Authorization: Bearer abcdefghijklmnop.qrstuvwx', 'Authorization: [redacted]'],
    [`${KW.tok}: ${GH}${'a'.repeat(36)}`, `${KW.tok}: [redacted]`],
    [`see ${GH}${'b'.repeat(36)} here`, 'see [redacted] here'],
    [`${SLACK}-ghijklmnop-ghijklmnop and ${ANT}-abcdefghijklmnop`, '[redacted] and [redacted]'],
    [`key ${SK}-abcdefghijklmnopqrstuvwxyz0123 end`, 'key [redacted] end'],
    [['ey' + 'JhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abcdefghijklmnop'].join('.'), '[redacted]'],
    [`GITHUB_${KW.tok.toUpperCase()}=ghi456jkl next`, `GITHUB_${KW.tok.toUpperCase()}=[redacted] next`],
    [`${PEM_BEGIN}${RSA_KEY}\nMIIabc\n${PEM_END}${RSA_KEY} after`, '[redacted] after'],
    [`X-Api-${'Key'}: ghijklmnopqrstuv`, `X-Api-${'Key'}: [redacted]`],
    // names that end a longer word, and more key words (the shapes a review found missing)
    [`SECRET${'_'}KEY=ghijkl12345 x`, `SECRET${'_'}KEY=[redacted] x`],
    [`aws_secret${'_'}access_key=wJalrXUtnFEMI/K7MDENG next`, `aws_secret${'_'}access_key=[redacted] next`],
    [`access${'_'}key: ${AK}IOSFODNN7EXAMPLE`, `access${'_'}key: [redacted]`],
    [`my_access${'_'}key: ghijklmnop and accesskey=qrstuvwx`, `my_access${'_'}key: [redacted] and accesskey=[redacted]`],
    [`credentials${'='}ghijklmnop`, `credentials${'='}[redacted]`],
    [`p${'wd'}=hunter2xx`, `p${'wd'}=[redacted]`],
    [`pass${'phrase'}: correct horse battery`, `pass${'phrase'}: [redacted]`],
    [`secret-key: vvvvv and secretKey: "wwwww" and dbpass=qrstuvwxyzqrstuvwxyz`, 'secret-key: [redacted] and secretKey: "[redacted]" and dbpass=[redacted]'],
    [`${'sk'}_live_abcdefghijklmnopqrstu`, '[redacted]'],
    [`${'S'}G.${'a'.repeat(22)}.${'b'.repeat(43)}`, '[redacted]'],
    [`postgres://app:${'s3cr3tpw'}@db.example.com:5432/x`, 'postgres://app:[redacted]@db.example.com:5432/x'],
    ['https://user:pw@host/path and https://nopass@host/x and http://localhost:3000/a', 'https://user:[redacted]@host/path and https://nopass@host/x and http://localhost:3000/a'],
    [`key${'='}${'ab'.repeat(16)}`, 'key=[redacted]'],
    [`pw${'='}AbCdEfGhIjKlMnOpQrStUv==`, 'pw=[redacted]'],
  ];
  for (const [input, want] of cases) assert.equal(redact(input), want, input);
  // left alone: no key word near a value, tokenizer words, short values, secret-like words without a separator
  for (const keep of [`const ${KW.tok}s = {a: 1}; ${KW.tok}ize(x)`, `const ${KW.tok} = 5;`, `${KW.pw}_hash: x1y2z3`, 'the secretary and the passport', 'key=short', `monkey${'='}${'ab'.repeat(16)}`, 'keyboard layout and key=value pairs', 'http://localhost:3000/a and https://nopass@host/x', 'retry with exponential backoff', 'a commit zz9yy88 and a file name']) assert.equal(redact(keep), keep, keep);
  assert.equal(redact(redact(`${KW.pw}=abcdef`)), `${KW.pw}=[redacted]`, 'idempotent');
  assert.equal(redact(''), '');
  assert.equal(redact(null), '');
});

test('redact is linear: a 20,000-character line, an 8 MB input, many key words, many BEGIN markers', () => {
  const lines = {
    long: `${'x '.repeat(10000)}${KW.pw}=${'y'.repeat(20000)}`,
    keys: `${KW.pw}=a `.repeat(2000),
    quotes: `${KW.tok}: "${'a'.repeat(20000)}`,
    begin: '-----BEGIN '.repeat(3000),
    pem: `${PEM_BEGIN}${PLAIN_KEY}${'A'.repeat(20000)}`,
    runs: `${'AKIA'.repeat(5000)}`,
    spaces: `password${' '.repeat(20000)}=x`,
    shortkeys: `${'key='.repeat(5000)}`,
    urls: `${'x://u:'.repeat(3000)}`,
    slashes: `${'://'.repeat(7000)}`,
    longpw: `pw=${'a'.repeat(30000)}`,
    manywords: `${'secret_key '.repeat(2000)}= x`,
  };
  for (const [name, input] of Object.entries(lines)) {
    const t0 = Date.now();
    const out = redact(input);
    assert.ok(Date.now() - t0 < 500, `${name} took ${Date.now() - t0} ms`);
    assert.ok(out.length <= input.length + 50 * REDACTED.length * 3000, name);
  }
  const big = 'ordinary words about a retry helper and a token bucket\n'.repeat(Math.ceil((8 * 1024 * 1024) / 54));
  const t1 = Date.now();
  assert.equal(redact(big), big);
  assert.ok(Date.now() - t1 < 3000, `8 MB took ${Date.now() - t1} ms`);
  assert.equal(redact(`${KW.pw}=hunter2`).includes('hunter2'), false);
});

test('stop words: "with" alone no longer makes a keyword match; the exact phrase still matches whole', () => {
  const s = session();
  const out = s.check('retry with exponential backoff');
  assert.match(out.out, /backoff\.ts/);
  const last = s.last();
  assert.ok(!last.hits.some((h) => h.name === 'CSV export'), 'CSV export matched only on "with" before');
  assert.ok(last.hits.some((h) => h.name === 'Retry helper'));
  // an own file that shares only the word "with" is not listed either
  write(s.root, 'notes/with-only.md', 'something going on with nothing else in common');
  s.check('retry with exponential backoff');
  assert.ok(!s.last().hits.some((h) => h.name === 'with-only.md'), 'a file matching only on "with" was listed');
  // the exact phrase, stop words included, is still found as an exact match
  write(s.root, 'notes/phrase.md', 'We should retry with exponential backoff when the call fails');
  const again = s.check('retry with exponential backoff');
  assert.match(again.out, /phrase\.md\s+\[your own work, exact match\]/);
  // a query that is only stop words has no meaningful token (0.2.1: it used to keep them all and match almost everything)
  assert.deepEqual(meaningful(['to', 'be', 'or']), []);
  assert.deepEqual(meaningful(['retry', 'with', 'backoff']), ['retry', 'backoff']);
  assert.ok(STOP_WORDS.has('with') && STOP_WORDS.has('the') && STOP_WORDS.has('and'));
});

test('record labels: shelf reuse is adopt, shelf adapt is wrap, own-work reuse is reuse-internal', () => {
  const s = session();
  s.check('retry with exponential backoff'); // changed with the find threshold: one need that matches a shelf module and an own file
  const shelfNo = s.hitNo('shelf', 'Retry helper');
  const ownNo = s.hitNo('own');
  const rec = () => {
    const dir = path.join(s.cwd, '.never-twice', 'decisions');
    return fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').match(/^ {4}recommendation: (.+)$/m)[1];
  };
  s.choose('reuse', String(shelfNo));
  assert.equal(rec(), 'adopt');
  s.choose('adapt', String(shelfNo));
  assert.equal(rec(), 'wrap');
  s.choose('reuse', String(ownNo));
  assert.equal(rec(), 'reuse-internal');
  s.choose('adapt', String(ownNo));
  assert.equal(rec(), 'reuse-internal');
});

test('share text says adapted for an adapt and reused for a reuse', () => {
  const s = session();
  s.check('rate limiter');
  s.chooseAndEnd('adapt', String(s.hitNo('shelf', 'Rate limiter')));
  assert.match(share(s), /^I adapted rate-limiter and saved about 1050 tokens/);
  s.chooseAndEnd('reuse', String(s.hitNo('shelf', 'Rate limiter')));
  assert.match(share(s), /^I reused rate-limiter and saved about 1050 tokens/);
});

test('the skill and the README say plainly that the hook guards the obvious path only and the record should be reviewed', () => {
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'plugin');
  const skill = fs.readFileSync(path.join(root, 'adapters', 'claude-code', 'skills', 'never-twice-check', 'SKILL.md'), 'utf8');
  assert.match(skill, /never edit the choice/i);
  assert.match(skill, /guards only the obvious paths/i);
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.match(readme, /Edit, Write, MultiEdit and NotebookEdit tools/);
  assert.match(readme, /a text check cannot see a program the model writes/);
  assert.match(readme, /review the record/i);
  assert.match(readme, /a guard, not a guarantee/i);
  assert.ok(readme.includes('sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" choose --from-command $ARGUMENTS'));
});
