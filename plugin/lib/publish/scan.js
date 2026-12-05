// The two scans of the prepare command, in plain Node. Rules follow the public-export checks of the maintainers' own
// tooling (secret shapes, then the developer's private terms), written again here; no list of ours is shipped or read.
//
// secretFindings(text)        -> [{ line, kind }]            (never the matched text)
// termFindings(text, terms)   -> [{ line, term }]            (the developer's own terms)
// readTerms(text)             -> string[]                    (one term per line, # comments)

const SECRET_RULES = [
  { kind: 'AWS access key id', rx: /AKIA[0-9A-Z]{16}/ },
  { kind: 'private key block', rx: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: 'GitHub token', rx: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { kind: 'GitHub fine-grained token', rx: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { kind: 'Slack token', rx: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { kind: 'API secret key', rx: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { kind: 'JSON web token', rx: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { kind: 'credentials in a web address', rx: /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@[^\s/]+/i },
];
// key = value assignments: api_key, secret, password, token (the value must look like a value, not a placeholder)
const ASSIGN = /(api[_-]?key|secret|password|passwd|token)["']?\s*[:=]\s*["']?([^\s"',;]+)/i;

function placeholder(v) {
  return v.length < 6 || /^[<{$%(]/.test(v) || /^(your|example|changeme|xxx|none|null|true|false|undefined|redacted|\*+)/i.test(v);
}

/** @returns {{ line: number, kind: string }[]} one entry per line and kind; the matched text is never returned */
export function secretFindings(text) {
  const out = [];
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    for (const r of SECRET_RULES) if (r.rx.test(l)) out.push({ line: i + 1, kind: r.kind });
    const m = ASSIGN.exec(l);
    if (m && !placeholder(m[2])) out.push({ line: i + 1, kind: 'secret assigned a value' });
  }
  return out;
}

export function readTerms(text) {
  const terms = [];
  for (const raw of String(text).split('\n')) {
    const t = raw.trim();
    if (t && t[0] !== '#') terms.push(t);
  }
  return terms;
}

const ZERO_WIDTH = /[​-‏‪-‮⁠﻿­]/g;
const isWordChar = (c) => c !== undefined && /[A-Za-z0-9_]/.test(c);

/** Case-insensitive; a term of 6 letters or more matches inside words, a shorter one only as a whole word. Zero-width letters and
 *  separators between letters do not hide a term. */
export function termMatches(line, term) {
  const t = term.toLowerCase();
  if (!t) return false;
  const views = [line.toLowerCase(), line.toLowerCase().replace(ZERO_WIDTH, '')];
  const squashed = views[1].replace(/[-_.\s]/g, '');
  const tSquashed = t.replace(/[-_.\s]/g, '');
  if (tSquashed.length >= 6 && tSquashed && squashed.indexOf(tSquashed) !== -1) return true;
  for (const v of views) {
    let from = 0;
    for (;;) {
      const at = v.indexOf(t, from);
      if (at === -1) break;
      if (t.length >= 6) return true;
      if (!isWordChar(v[at - 1]) && !isWordChar(v[at + t.length])) return true;
      from = at + 1;
    }
  }
  return false;
}

/** @returns {{ line: number, term: string }[]} */
export function termFindings(text, terms) {
  const out = [];
  if (!terms || terms.length === 0) return out;
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const term of terms) if (termMatches(lines[i], term)) out.push({ line: i + 1, term });
  }
  return out;
}
