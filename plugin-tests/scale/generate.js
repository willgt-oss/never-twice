// Deterministic year-scale corpus generator. Writes into a folder you name (use a temp folder outside the repo).
//   node plugin-tests/scale/generate.js <outDir> [--files 50000] [--features 1000] [--seed N]
// About 50,000 files and about 500 MB of mixed code and notes with a Zipf-like vocabulary,
// 1,000 feature folders each with a reuse record (.never-twice/decisions/<id>.reuse.yaml), and one planted matching module.
// Uses ~600 MB of disk. Never commit the output; scale.sh deletes it.

import fs from 'node:fs';
import path from 'node:path';

export const PLANTED_PHRASE = 'quorum ledger reconcile';
export const PLANTED_DIR = 'repo-07/src/quorum-ledger-reconcile';
export const PLANTED_FILE = 'quorum-ledger-reconcile.ts';
const VOCAB = 20000;
const MEAN_BYTES = 10000;
const MAX_BYTES = 400000;
const REPOS = 50;

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const SYL = ['ba', 'ce', 'di', 'fo', 'gu', 'ha', 'je', 'ki', 'lo', 'mu', 'na', 'pe', 'qi', 'ro', 'su', 'ta', 've', 'wi', 'xo', 'yu', 'za', 'bre', 'cla', 'dro', 'fli', 'gra', 'ple', 'sto', 'tri', 'sha'];
const PLANTED_WORDS = new Set(['quorum', 'ledger', 'reconcile']);

/** The shared vocabulary: ranks 0..VOCAB-1, rank 0 the most common. Exported so queries can pick ranks. */
export function makeVocab(seed) {
  const rng = mulberry32(seed);
  const seen = new Set(PLANTED_WORDS);
  const words = [];
  while (words.length < VOCAB) {
    const n = 2 + Math.floor(rng() * 3);
    let w = '';
    for (let i = 0; i < n; i++) w += SYL[Math.floor(rng() * SYL.length)];
    if (seen.has(w)) continue;
    seen.add(w);
    words.push(w);
  }
  return words;
}

function zipfTable(size) {
  // inverse-CDF table: table[i] = rank sampled at u = i / size, p(rank r) proportional to 1 / (r + 1)
  let h = 0;
  for (let r = 1; r <= VOCAB; r++) h += 1 / r;
  const table = new Uint16Array(size);
  let r = 0;
  let cum = 1 / h;
  for (let i = 0; i < size; i++) {
    const u = (i + 0.5) / size;
    while (cum < u && r < VOCAB - 1) {
      r++;
      cum += 1 / ((r + 1) * h);
    }
    table[i] = r;
  }
  return table;
}

const EXTS = [['.ts', 0.35], ['.md', 0.3], ['.py', 0.15], ['.txt', 0.1], ['.kt', 0.1]];
const pickExt = (u) => {
  let c = 0;
  for (const [e, p] of EXTS) {
    c += p;
    if (u < c) return e;
  }
  return '.md';
};

function makeText(rng, ext, bytes, words, table) {
  const out = [];
  let len = 0;
  const T = table.length;
  const w = () => words[table[(rng() * T) | 0]];
  while (len < bytes) {
    const n = 5 + ((rng() * 8) | 0);
    const ws = [];
    for (let i = 0; i < n; i++) ws.push(w());
    let line;
    if (ext === '.ts' || ext === '.kt') line = `export function ${ws[0]}${ws[1][0].toUpperCase()}${ws[1].slice(1)}(${ws[2]}) { return ${ws.slice(3).join(' + ')}; } // ${ws[0]}`;
    else if (ext === '.py') line = `def ${ws[0]}_${ws[1]}(${ws[2]}):  # ${ws.slice(3).join(' ')}`;
    else if (ext === '.md') line = rng() < 0.1 ? `## ${ws.slice(0, 3).join(' ')}` : ws.join(' ');
    else line = ws.join(' ');
    out.push(line);
    len += line.length + 1;
  }
  return out.join('\n');
}

export const DEFAULT_SEED = 2026 * 10000 + 1128;

export function generate(outDir, { files = 50000, features = 1000, seed = DEFAULT_SEED } = {}) {
  const rng = mulberry32(seed);
  const words = makeVocab(seed);
  const table = zipfTable(1 << 20);
  const stats = { files: 0, bytes: 0, features: 0 };
  const put = (rel, text) => {
    const p = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    stats.files++;
    stats.bytes += text.length;
  };

  const repoFiles = files - features - 1;
  for (let i = 0; i < repoFiles; i++) {
    const repo = `repo-${String(i % REPOS).padStart(2, '0')}`;
    const mod = `mod-${String(Math.floor(i / REPOS) % 25).padStart(2, '0')}`;
    const ext = pickExt(rng());
    const bytes = Math.min(MAX_BYTES, 1500 + Math.floor(-Math.log(1 - rng()) * (MEAN_BYTES - 1500)));
    put(`${repo}/src/${mod}/f${i}${ext}`, makeText(rng, ext, bytes, words, table));
  }

  // feature folders: a small note and a reuse record each (the records are in addition to the file count)
  for (let f = 0; f < features; f++) {
    const dir = `features/feat-${String(f).padStart(4, '0')}`;
    const need = Array.from({ length: 6 }, () => words[table[(rng() * table.length) | 0]]).join(' ');
    put(`${dir}/notes.md`, makeText(rng, '.md', 1500, words, table));
    const need2 = Array.from({ length: 5 }, () => words[table[(rng() * table.length) | 0]]).join(' ');
    const id = `feat-${String(f).padStart(4, '0')}`;
    const cap = (n, text, rec, found) => `  - id: cap-${n}\n    need: >-\n      ${text}\n    ac_ids: [AC-${n}]\n    found:\n      internal:\n        - name: ${found}\n          where: ${dir}\n          fit: partial\n          gap: none\n      oss: []\n      service: []\n    search_terms: [${text.split(' ')[0]}]\n    recommendation: ${rec}\n    why: >-\n      generated\n    product_opportunity: no\n`;
    const doc = `feature_id: ${id}\ndate: 2026-01-01\nby: implementer\ncapabilities:\n${cap(1, need, 'reuse-internal', words[table[(rng() * table.length) | 0]])}${cap(2, need2, 'build', words[table[(rng() * table.length) | 0]])}integrations: []\nmodule_candidates: []\n`;
    fs.mkdirSync(path.join(outDir, dir, '.never-twice', 'decisions'), { recursive: true });
    fs.writeFileSync(path.join(outDir, dir, '.never-twice', 'decisions', `${id}.reuse.yaml`), doc);
    stats.features++;
  }

  // the planted module: exact phrase in text and in the file name
  const filler = makeText(rng, '.ts', 1500, words, table);
  put(`${PLANTED_DIR}/${PLANTED_FILE}`, `// ${PLANTED_PHRASE}\nexport function quorumLedgerReconcile(entries) {\n  // ${PLANTED_PHRASE}: settle a ledger by quorum\n  return entries.filter(Boolean);\n}\n${filler}\n`);
  return { stats, words };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  const out = args[0];
  if (!out) {
    console.error('Usage: node plugin-tests/scale/generate.js <outDir> [--files N] [--features N] [--seed N]');
    process.exit(2);
  }
  const opt = (name, d) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : d);
  const t0 = Date.now();
  const { stats } = generate(out, { files: opt('--files', 50000), features: opt('--features', 1000), seed: opt('--seed', DEFAULT_SEED) });
  console.log(JSON.stringify({ ...stats, megabytes: Math.round(stats.bytes / (1024 * 1024)), seconds: Math.round((Date.now() - t0) / 100) / 10 }));
}
