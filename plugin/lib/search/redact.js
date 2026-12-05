// A guard, not a guarantee: replaces values that look like secrets with "[redacted]" before text is indexed, shown or saved.
// Catches: values after password / passwd / secret / token / api_key / apikey / api-key / private_key / authorization / bearer
// (after "=" or ":", quoted or not), well-known token shapes (AWS access key ids, GitHub, GitLab, Slack, Anthropic and
// OpenAI-style keys, Google API keys, npm tokens, JWTs), and PEM private key blocks.
// Does not catch: a secret with no key word near it and no known shape, a secret split over several lines, secrets in
// another language or encoding. Linear: one indexOf sweep per key word and one pass over the text, no backtracking patterns.

export const REDACTED = '[redacted]';
const MAX_VALUE = 200;
const MAX_LINE_VALUE = 120;
const MAX_KEY_BLOCK = 10000;

// Key words after which a value is redacted when "=" or ":" follows (the word may end a longer name: AWS_SECRET_ACCESS_KEY=).
const KEYS = [
  'password', 'passwd', 'passphrase', 'pwd', 'secret', 'secret_key', 'secret_access_key', 'client_secret', 'credentials', 'credential',
  'token', 'access_token', 'refresh_token', 'auth_token', 'session_token', 'api_key', 'apikey', 'api-key', 'access_key', 'accesskey',
  'private_key', 'master_key', 'encryption_key', 'signing_key', 'authorization', 'bearer',
  // the dash and camel-case spellings (the text is lower-cased first, so secretKey is secretkey), and database passwords
  'secret-key', 'secretkey', 'secret-access-key', 'client-secret', 'api-secret', 'api_secret', 'apisecret', 'access-key', 'access-token', 'auth-token', 'private-key',
  'dbpass', 'db_pass', 'db-pass', 'dbpassword', 'db_password',
];
// Short key words that only count when the value looks like a key (16 or more letters, digits, + / = _ -): key=..., pw=..., pass=...
const LONG_VALUE_KEYS = ['key', 'pw', 'pass'];
const LONG_VALUE_MIN = 16;
const LONG_SCAN = 64; // how far a short key word looks for its value
const isKeyChar = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 43 || c === 47 || c === 61 || c === 95 || c === 45;

const isWord = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isRun = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45 || c === 43 || c === 47 || c === 46;
const isStop = (c) => c <= 32 || c === 34 || c === 39 || c === 96 || c === 44 || c === 59 || c === 41 || c === 125 || c === 93;

function allIn(s, from, to, test) {
  for (let i = from; i < to; i++) if (!test(s.charCodeAt(i))) return false;
  return true;
}
const upperDigit = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90);
const alnumDash = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45 || c === 95;

/** Is this whole run (letters, digits, - _ + / .) a known token shape? */
function knownToken(r) {
  const n = r.length;
  if (n >= 20 && (r.startsWith('AKIA') || r.startsWith('ASIA') || r.startsWith('AGPA') || r.startsWith('AIDA') || r.startsWith('AROA')) && allIn(r, 4, 20, upperDigit)) return true;
  if (n >= 24 && /^(ghp|gho|ghu|ghs|ghr)_/.test(r.slice(0, 4))) return true;
  if (n >= 30 && r.startsWith('github_pat_')) return true;
  if (n >= 16 && r.startsWith('glpat-')) return true;
  if (n >= 14 && r.startsWith('xox') && 'bpasr'.includes(r[3]) && r[4] === '-') return true;
  if (n >= 17 && r.startsWith('sk-ant-')) return true;
  if (n >= 23 && r.startsWith('sk-') && allIn(r, 3, n, alnumDash)) return true;
  if (n >= 20 && (r.startsWith('sk_live_') || r.startsWith('sk_test_') || r.startsWith('rk_live_') || r.startsWith('rk_test_'))) return true;
  if (n >= 50 && r.startsWith('SG.')) {
    let dots = 0;
    for (let i = 0; i < n; i++) if (r.charCodeAt(i) === 46) dots++;
    return dots === 2;
  }
  if (n >= 20 && (r.startsWith('shpat_') || r.startsWith('dop_v1_'))) return true;
  if (n >= 34 && r.startsWith('AIza')) return true;
  if (n >= 34 && r.startsWith('npm_')) return true;
  if (n >= 30 && r.startsWith('eyJ')) {
    let dots = 0;
    for (let i = 0; i < n; i++) if (r.charCodeAt(i) === 46) dots++;
    return dots === 2;
  }
  return false;
}

/** @returns {string} the text with secret-looking values replaced */
export function redact(text) {
  if (typeof text !== 'string' || text.length < 8) return typeof text === 'string' ? text : '';
  const ranges = [];
  const lower = text.toLowerCase();
  const n = text.length;

  // 1. values after a key word
  for (const kw of [...KEYS, ...LONG_VALUE_KEYS]) {
    const longOnly = LONG_VALUE_KEYS.includes(kw);
    let at = lower.indexOf(kw);
    let skipTo = 0;
    while (at >= 0) {
      let p = at + kw.length;
      const next = p < n ? text.charCodeAt(p) : 0;
      const prev = at > 0 ? text.charCodeAt(at - 1) : 0;
      if (!isWord(next) && !(longOnly && isWord(prev))) {
        // optional closing quote or bracket, spaces
        while (p < n && (text[p] === '"' || text[p] === "'" || text[p] === ']' || text[p] === '`' || text[p] === ' ' || text[p] === '\t')) p++;
        let sep = kw === 'bearer';
        if (p < n && (text[p] === '=' || text[p] === ':')) {
          sep = true;
          while (p < n && (text[p] === '=' || text[p] === ':' || text[p] === '>' || text[p] === ' ' || text[p] === '\t')) p++;
        }
        if (sep) {
          while (p < n && (text[p] === '"' || text[p] === "'" || text[p] === '`')) p++;
          const start = p;
          let end = start;
          if (kw === 'authorization' || kw === 'passphrase') {
            // the rest of the line: a passphrase may be several words
            while (end < n && end - start < MAX_LINE_VALUE && text[end] !== '\n') end++;
          } else {
            const cap = longOnly ? LONG_SCAN : MAX_VALUE;
            while (end < n && end - start < cap && !isStop(text.charCodeAt(end))) end++;
          }
          const looksLikeKey = !longOnly || (end - start >= LONG_VALUE_MIN && allIn(text, start, end, isKeyChar));
          if (end - start >= 2 && looksLikeKey && !text.startsWith(REDACTED, start)) {
            ranges.push([start, end]);
            skipTo = end; // the value is replaced: the next search for this key word starts after it
          }
        }
      }
      at = lower.indexOf(kw, Math.max(at + kw.length, skipTo));
    }
  }

  // 2. well-known token shapes: one pass over runs of letters, digits and - _ + / .
  let i = 0;
  while (i < n) {
    if (!isRun(text.charCodeAt(i))) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && isRun(text.charCodeAt(j))) j++;
    if (j - i >= 14 && knownToken(text.slice(i, j))) ranges.push([i, j]);
    i = j;
  }

  // 2b. the password in a URL: scheme://user:password@host (the user and the host are kept)
  let u = text.indexOf('://');
  while (u >= 0) {
    let q = u + 3;
    const userStart = q;
    while (q < n && q - userStart < 100 && !isStop(text.charCodeAt(q)) && text[q] !== '/' && text[q] !== '@' && text[q] !== ':') q++;
    if (q < n && text[q] === ':' && q > userStart) {
      const passStart = q + 1;
      let r = passStart;
      while (r < n && r - passStart < MAX_VALUE && !isStop(text.charCodeAt(r)) && text[r] !== '/' && text[r] !== '@') r++;
      if (r < n && text[r] === '@' && r - passStart >= 1 && !text.startsWith(REDACTED, passStart)) ranges.push([passStart, r]);
    }
    u = text.indexOf('://', u + 3);
  }

  // 3. private key blocks
  // Linear: every search moves forward only. The header check looks at 80 characters, never at the rest of the line; the
  // position of the next END marker is remembered, so many BEGIN markers before one END (or before no END at all) cost one scan.
  let b = text.indexOf('-----BEGIN');
  let endAt = -2; // -2: not searched yet, -1: there is no END after endFrom, otherwise its position
  let endFrom = 0;
  while (b >= 0) {
    let head = text.slice(b, b + 80);
    const nl = head.indexOf('\n');
    if (nl >= 0) head = head.slice(0, nl);
    if (head.includes('PRIVATE KEY')) {
      if (endAt === -2 || (endAt >= 0 && endAt < b) || (endAt === -1 && b < endFrom)) {
        endAt = text.indexOf('-----END', b);
        endFrom = b;
      }
      let end = Math.min(n, b + MAX_KEY_BLOCK);
      if (endAt >= 0 && endAt - b <= MAX_KEY_BLOCK) {
        const close = text.slice(endAt + 8, endAt + 8 + 200).indexOf('-----');
        end = close >= 0 ? endAt + 8 + close + 5 : Math.min(n, endAt + 8 + 200);
      }
      ranges.push([b, end]);
    }
    b = text.indexOf('-----BEGIN', b + 10);
  }

  if (ranges.length === 0) return text;
  ranges.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  let out = '';
  let pos = 0;
  for (const [s, e] of ranges) {
    if (e <= pos) continue;
    if (s < pos) {
      pos = e; // overlaps a range already replaced: just extend it
      continue;
    }
    out += text.slice(pos, s) + REDACTED;
    pos = e;
  }
  return out + text.slice(pos);
}
