// Search: feature records first, then exact phrase, then keyword ranking. Local only, no model call.
//
// Ranking contract (documented in the README):
//   1. kind 'feature': past decisions (reuse records), at most MAX_FEATURES, exact phrase first, then keyword.
//   2. kind 'exact'  : whole phrase (case-insensitive, whitespace collapsed) found in the file name or the file text.
//                      score = 1000 + keyword score.
//   3. kind 'keyword': for each distinct meaningful query token t (stop words removed) the file has:
//                        ( bm25(content) + NAME_BOOST * tf(name) ) * idf(t),  tf(n) = 1 + ln(n),
//                        bm25(c) = c * (K1 + 1) / (c + K1 * (1 - B + B * len / avgLen)),  K1 = 1.2, B = 0.75,
//                        len = tokens in the file, avgLen = their average over the index (a long file needs more hits to score as high),
//                        idf(t) = ln((N + 1) / (df(t) + 1)) + 1,  N = indexed files, df = files whose content has t.
//                      The sum is multiplied by the share of the need's meaningful words the file has (matched / total).
//                      A keyword hit must also pass the FIND THRESHOLD (see passesThreshold); an exact phrase always counts.
//   Test files (*.test.*, *.spec.*, or in a test/tests/__tests__ folder) score TEST_FACTOR times, and never rank above the
//   source file of the same stem when both are hits.
// Only the shards whose filter says they may hold a query token are opened. Exact-phrase checks read at most
// MAX_EXACT_VERIFY candidate files (the best keyword scores first, plus files whose token list was cut at the cap).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tokenize, MAX_QUERY_CHARS, MAX_QUERY_TOKENS } from './tokenize.js';
import { loadIndex, MAX_FILE_BYTES, nameTokens } from './indexer.js';
import { readShardTokens, readHeads, readBloom, bloomHas, readFeatures, RACY_MS } from './store.js';
import { featureTexts } from './features.js';
import { redact } from './redact.js';
import { meaningful } from './stopwords.js';
import { describeFile } from './describe.js';

export const NAME_BOOST = 3;
export const BM25_K1 = 1.2;
export const BM25_B = 0.75;
/** FIND THRESHOLD: a keyword hit needs at least this share of the need's meaningful words in the file name or text. */
export const MIN_MATCH_SHARE = 0.5;
/** ... and at least this many words when the need has MIN_WORDS_FOR_PAIR or more meaningful words. */
export const MIN_MATCHED_WORDS = 2;
export const MIN_WORDS_FOR_PAIR = 3;
export const TEST_FACTOR = 0.5;
export const EXACT_BASE = 1000;
export const DEFAULT_LIMIT = 20;
export const MAX_FEATURES = 3;
export const MAX_EXACT_VERIFY = 300;
const SNIPPET_CHARS = 160;

/** True when matched of total meaningful need words is enough for a keyword hit to count. */
export function passesThreshold(matched, total) {
  if (total <= 0 || matched <= 0) return false;
  if (total >= MIN_WORDS_FOR_PAIR && matched < MIN_MATCHED_WORDS) return false;
  return matched / total >= MIN_MATCH_SHARE;
}

const TEST_DIRS = new Set(['test', 'tests', '__tests__']);
const isTestPath = (p) => /[._-](test|spec|tests)\.[a-z0-9]+$/i.test(path.basename(p)) || /\.(test|spec)\./i.test(path.basename(p)) || path.dirname(p).split(path.sep).some((d) => TEST_DIRS.has(d.toLowerCase()));
const stemOf = (p) => path.basename(p).replace(/\.[a-z0-9]+$/i, '').replace(/[._-](test|spec|tests)$/i, '').toLowerCase();

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const tf = (count) => (count > 0 ? 1 + Math.log(count) : 0);
const round = (x) => Math.round(x * 1000) / 1000;

function collapseSpaces(s) {
  let out = '';
  let space = true;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ws = c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12;
    if (ws) {
      if (!space) out += ' ';
      space = true;
    } else {
      out += s[i];
      space = false;
    }
  }
  return space && out.length ? out.slice(0, -1) : out;
}

function readVerified(m, e) {
  try {
    const st = fs.statSync(e.p);
    if (st.size > MAX_FILE_BYTES) return null;
    const buf = fs.readFileSync(e.p);
    if (st.size === e.s && st.mtimeMs === e.m && e.m < m.builtAtMs - RACY_MS) return buf.toString('utf8'); // unchanged since indexing
    if (crypto.createHash('sha256').update(buf).digest('hex') !== e.h) return null; // changed since indexing
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

/** A short piece of the file around the match, with secret-looking values replaced (the window starts at a line start, so a value is not cut in half). */
function makeSnippet(text, needleLower) {
  const at = text.toLowerCase().indexOf(needleLower);
  let from = at < 0 ? 0 : Math.max(0, at - 50);
  const lineStart = text.lastIndexOf('\n', from);
  if (lineStart >= 0 && from - lineStart < 400) from = lineStart + 1;
  return collapseSpaces(redact(text.slice(from, from + SNIPPET_CHARS + 300))).slice(0, SNIPPET_CHARS);
}

function searchFeatures(dataDir, qTokens, phrase) {
  const recs = readFeatures(dataDir).records;
  const N = recs.length;
  if (N === 0) return [];
  const df = new Map(qTokens.map((t) => [t, 0]));
  for (const r of recs) for (const t of qTokens) if (has(r.tc, t)) df.set(t, df.get(t) + 1);
  const idf = (t) => Math.log((N + 1) / (df.get(t) + 1)) + 1;
  const out = [];
  for (const r of recs) {
    let score = 0;
    let matched = 0;
    let all = true;
    const words = [];
    for (const t of qTokens) {
      const c = has(r.tc, t) ? r.tc[t] : 0;
      const n = has(r.nc, t) ? r.nc[t] : 0;
      if (c || n) {
        score += (tf(c) + NAME_BOOST * tf(n)) * idf(t);
        matched++;
        words.push(t);
      } else all = false;
    }
    if (matched === 0) continue;
    score *= matched / qTokens.length;
    let exact = false;
    if (all) {
      const { name, body } = featureTexts(r);
      exact = collapseSpaces(`${name} ${body}`).toLowerCase().includes(phrase);
    }
    if (!exact && !passesThreshold(matched, qTokens.length)) continue;
    out.push({ path: r.path, kind: 'feature', exact, matched: words, score: exact ? EXACT_BASE + score : score, snippet: r.describe, featureId: r.featureId, recommendation: r.caps.map((c) => c.recommendation).find(Boolean) || '' });
  }
  out.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || (a.path < b.path ? -1 : 1));
  return out.slice(0, MAX_FEATURES).map(({ exact, ...r }) => ({ ...r, score: round(r.score) }));
}

function searchFiles(m, dataDir, qTokens, phrase, limit) {
  const files = m.files;
  let N = 0;
  let lenSum = 0;
  for (const e of files) if (e) {
    N++;
    lenSum += e.l > 0 ? e.l : 0;
  }
  if (N === 0) return [];
  const avgLen = lenSum > 0 ? lenSum / N : 1;

  // open only the shards that may hold a query token
  const post = new Map(qTokens.map((t) => [t, new Map()]));
  for (const id of Object.keys(m.shards)) {
    const bloom = readBloom(dataDir, id);
    if (bloom && !qTokens.some((t) => bloomHas(bloom, t))) continue;
    const got = readShardTokens(dataDir, id, qTokens);
    for (const t of qTokens) {
      if (!has(got, t)) continue;
      const arr = got[t];
      const mp = post.get(t);
      for (let i = 0; i < arr.length; i += 2) if (files[arr[i]]) mp.set(arr[i], arr[i + 1]);
    }
  }
  const idf = new Map(qTokens.map((t) => [t, Math.log((N + 1) / (post.get(t).size + 1)) + 1]));

  // candidates: files with a content or file-name token match
  const nameFids = new Set();
  for (const t of qTokens) if (has(m.names, t)) for (const id of m.names[t]) if (files[id]) nameFids.add(id);
  const cand = new Set(nameFids);
  for (const mp of post.values()) for (const id of mp.keys()) cand.add(id);

  const scored = new Map(); // fid -> { score, matched, all, words }
  for (const id of cand) {
    const e = files[id];
    let nameCounts = null;
    if (nameFids.has(id)) {
      nameCounts = new Map();
      for (const t of nameTokens(e.p)) nameCounts.set(t, (nameCounts.get(t) || 0) + 1);
    }
    let score = 0;
    let matched = 0;
    let all = true;
    const words = [];
    const norm = BM25_K1 * (1 - BM25_B + (BM25_B * (e.l > 0 ? e.l : avgLen)) / avgLen);
    for (const t of qTokens) {
      const c = post.get(t).get(id) || 0;
      const n = nameCounts ? nameCounts.get(t) || 0 : 0;
      if (c || n) {
        score += ((c * (BM25_K1 + 1)) / (c + norm) + NAME_BOOST * tf(n)) * idf.get(t);
        matched++;
        words.push(t);
      } else all = false;
    }
    scored.set(id, { score: (score * matched) / qTokens.length, matched, all, words });
  }

  // exact phrase: in the file name (any file), or in the text of a candidate (read, bounded)
  const exactIds = new Set();
  const texts = new Map();
  for (let id = 0; id < files.length; id++) {
    const e = files[id];
    if (e && path.basename(e.p).toLowerCase().includes(phrase)) exactIds.add(id);
  }
  const verify = [];
  for (const [id, s] of scored) if (!exactIds.has(id) && s.all) verify.push(id);
  for (const id of m.truncated) if (files[id] && !exactIds.has(id) && !scored.has(id)) verify.push(id);
  verify.sort((a, b) => (scored.has(b) ? scored.get(b).score : 0) - (scored.has(a) ? scored.get(a).score : 0) || a - b);
  for (const id of verify.slice(0, MAX_EXACT_VERIFY)) {
    const text = readVerified(m, files[id]);
    if (text !== null && text.toLowerCase().includes(phrase)) {
      exactIds.add(id);
      texts.set(id, text);
    }
  }

  const rows = [];
  for (const id of exactIds) rows.push({ id, kind: 'exact', score: EXACT_BASE + (scored.has(id) ? scored.get(id).score : 0), words: scored.has(id) ? scored.get(id).words : [] });
  for (const [id, s] of scored) if (!exactIds.has(id) && passesThreshold(s.matched, qTokens.length)) rows.push({ id, kind: 'keyword', score: s.score, words: s.words });
  // Test files score TEST_FACTOR times (the exact-phrase bonus is kept), and never rank above the source file of the same stem
  // when both are hits, whatever their kind. One order for all rows: exact matches first, because of their bonus, then by score.
  for (const r of rows) r.order = r.score;
  const sourceOf = new Map(); // stem -> best source row
  for (const r of rows) {
    const stem = stemOf(files[r.id].p);
    if (!isTestPath(files[r.id].p) && (!sourceOf.has(stem) || r.order > sourceOf.get(stem).order)) sourceOf.set(stem, r);
  }
  for (const r of rows) {
    const p = files[r.id].p;
    if (!isTestPath(p)) continue;
    const base = r.kind === 'exact' ? EXACT_BASE : 0;
    r.score = base + (r.score - base) * TEST_FACTOR;
    r.order = r.score;
    const src = sourceOf.get(stemOf(p));
    if (src !== undefined && r.order >= src.order) {
      r.order = src.order * 0.999; // listed right after its source, with the source's kind (it is not ranked as an exact match any more)
      r.kind = src.kind;
      r.score = r.order;
    }
  }
  const byOrder = (a, b) => b.order - a.order || (files[a.id].p < files[b.id].p ? -1 : files[a.id].p > files[b.id].p ? 1 : 0);
  const top = rows.sort(byOrder).slice(0, limit);

  const headCache = new Map();
  return top.map((r) => {
    const e = files[r.id];
    let text = texts.get(r.id) ?? null;
    if (text === null) text = readVerified(m, e);
    let snippet;
    let what = '';
    if (text !== null) what = describeFile(redact(text.slice(0, 6000)), path.basename(e.p)); // secret-looking values are replaced before anything is described
    if (text !== null) {
      const needle = r.kind === 'exact' && text.toLowerCase().includes(phrase) ? phrase : qTokens.find((t) => text.toLowerCase().includes(t));
      snippet = needle ? makeSnippet(text, needle) : collapseSpaces(redact(text.slice(0, 600))).slice(0, 300);
    } else {
      if (!headCache.has(e.sh)) headCache.set(e.sh, readHeads(dataDir, e.sh));
      snippet = collapseSpaces(redact(headCache.get(e.sh)[r.id] || ''));
    }
    if (!what) what = describeFile(redact(headCache.get(e.sh)?.[r.id] || ''), path.basename(e.p));
    return { path: e.p, kind: r.kind, score: round(r.score), snippet, what, matched: r.words };
  });
}

/**
 * @param {string} query
 * @param {{ dataDir: string, limit?: number, index?: object }} opts index: a result of loadIndex or buildIndex (optional)
 * @returns {{ path: string, kind: 'feature'|'exact'|'keyword', score: number, snippet: string }[]}
 */
export function search(query, opts) {
  if (typeof query !== 'string') return [];
  const q = collapseSpaces(query.slice(0, MAX_QUERY_CHARS));
  if (!q) return [];
  const allTokens = [...new Set(tokenize(q, { maxTokens: MAX_QUERY_TOKENS }))];
  if (allTokens.length === 0) return [];
  const qTokens = meaningful(allTokens); // keyword matching and ranking ignore stop words; the exact phrase keeps them
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_LIMIT, 200));
  const phrase = q.toLowerCase();
  const view = opts.index && opts.index._m ? opts.index : loadIndex(opts.dataDir);
  const m = view._m;
  const feats = searchFeatures(opts.dataDir, qTokens, phrase);
  const files = searchFiles(m, opts.dataDir, qTokens, phrase, limit);
  return feats.concat(files).slice(0, limit);
}
