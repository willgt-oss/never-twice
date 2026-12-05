// Year-scale measurement. Generates the corpus in a temp folder, measures, prints a table, deletes the corpus.
//   node tests/scale/run.js [--files N] [--features N] [--keep] [--node-args "--max-old-space-size=16384"]
// Not part of the default `node --test`. Uses about 600 MB of disk and several minutes. See scale.sh.
// Exit 0 only when every budget row passes.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generate, makeVocab, PLANTED_FILE, DEFAULT_SEED } from './generate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const child = path.join(here, 'child.js');
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const FILES = Number(opt('--files', 50000));
const FEATURES = Number(opt('--features', 1000));
const KEEP = args.includes('--keep');
const NODE_ARGS = (opt('--node-args', '') || '').split(' ').filter(Boolean);
const SEED = DEFAULT_SEED;
const BUDGET_INCR_MS = 5000;
const BUDGET_SEARCH_MS = 1000;

const env = { ...process.env };
delete env.NODE_OPTIONS;

function freeGB(dir) {
  const out = execSync(`df -k ${JSON.stringify(dir)}`).toString().trim().split('\n').pop().split(/\s+/);
  return Number(out[3]) / (1024 * 1024);
}

function dirBytes(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    n += e.isDirectory() ? dirBytes(p) : fs.statSync(p).size;
  }
  return n;
}

function step(argv) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [...NODE_ARGS, child, ...argv], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 45 * 60 * 1000 });
  const wallMs = Date.now() - t0;
  if (r.status !== 0) return { failed: true, wallMs, status: r.status, signal: r.signal, error: (r.stderr || '').split('\n').filter(Boolean).slice(0, 4).join(' | ').slice(0, 400) };
  return { failed: false, wallMs, ...JSON.parse(r.stdout.trim().split('\n').pop()) };
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const rows = [];
let allPass = true;
const add = (name, value, budget, pass) => {
  rows.push({ name, value, budget: budget || 'reported', result: pass === undefined ? 'REPORTED' : pass ? 'PASS' : 'FAIL' });
  if (pass === false) allPass = false;
};

const freeAtStart = freeGB(process.env.NT_SCALE_TMP || os.tmpdir());
if (freeAtStart < 5) {
  console.error(`Only ${freeAtStart.toFixed(1)} GB free; need at least 5 GB. Stopping before anything is created.`);
  process.exit(2);
}
const corpus = fs.mkdtempSync(path.join(process.env.NT_SCALE_TMP || os.tmpdir(), 'nt-scale-corpus-'));
const data = fs.mkdtempSync(path.join(process.env.NT_SCALE_TMP || os.tmpdir(), 'nt-scale-data-'));
const cleanup = () => {
  if (!KEEP) {
    fs.rmSync(corpus, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
};
try {
  const free = freeGB(os.tmpdir());
  if (free < 5) {
    console.error(`Only ${free.toFixed(1)} GB free; need at least 5 GB. Stopping.`);
    process.exit(2);
  }
  const cpu = os.cpus()[0].model;
  console.log(`machine: ${cpu}, ${os.cpus().length} cores, ${Math.round(os.totalmem() / (1024 ** 3))} GB RAM, ${os.platform()} ${os.release()}; node ${process.version}; free disk ${free.toFixed(1)} GB`);

  const g0 = Date.now();
  const { stats } = generate(corpus, { files: FILES, features: FEATURES, seed: SEED });
  const words = makeVocab(SEED);
  console.log(`corpus: ${stats.files} files, ${Math.round(stats.bytes / (1024 * 1024))} MB, ${stats.features} feature folders with a reuse record, generated in ${Math.round((Date.now() - g0) / 1000)} s (${corpus})`);

  // Let the freshly written files age past the index's "racy" window (2 s); real folders are older than that.
  // Without this wait the first rebuild re-reads every file written in the last 2 s of generation.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);

  // (1) first full build
  const b1 = step(['build', corpus, data]);
  if (b1.failed) {
    add('first full build', `FAILED (status ${b1.status}${b1.signal ? ', ' + b1.signal : ''}) after ${Math.round(b1.wallMs / 1000)} s: ${b1.error}`, 'must complete', false);
  } else {
    add('first full build: time', `${(b1.ms / 1000).toFixed(1)} s`, undefined, undefined);
    add('first full build: peak memory', `${b1.peakRssMB} MB`, undefined, undefined);
    add('index size on disk', `${Math.round(dirBytes(data) / (1024 * 1024))} MB`, undefined, undefined);

    // (2) incremental rebuild after 0, 5, 50, 500 changed files
    const all = [];
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/^f\d+\.(ts|md|py|txt|kt)$/.test(e.name)) all.push(p);
      }
    })(corpus);
    let offset = 0;
    for (const k of [0, 5, 50, 500]) {
      const stride = Math.floor(all.length / Math.max(k, 1));
      for (let i = 0; i < k; i++) fs.appendFileSync(all[(offset + i * stride) % all.length], `\n// changed-${k}-${i} uniquechange${k}x${i}\n`);
      offset += 7;
      const r = step(['build', corpus, data]);
      const label = `incremental rebuild, ${k} changed`;
      if (r.failed) add(label, `FAILED: ${r.error}`, k === 5 ? `< ${BUDGET_INCR_MS / 1000} s` : undefined, k === 5 ? false : undefined);
      else add(label, `${(r.ms / 1000).toFixed(2)} s (peak ${r.peakRssMB} MB)`, k === 5 ? `< ${BUDGET_INCR_MS / 1000} s` : undefined, k === 5 ? r.ms < BUDGET_INCR_MS : undefined);
    }

    // (3) search: 20 runs, each in a new process
    const w = (r) => words[r];
    const planted = ['quorum ledger reconcile', 'Quorum Ledger Reconcile', 'ledger reconcile', 'quorum ledger', 'reconcile', 'reconcile quorum ledger handoff', `ledger quorum ${w(5000)}`, `reconcile ${w(2000)} ${w(3000)} quorum`];
    const plain = [`${w(800)} ${w(1500)} ${w(3000)}`, `${w(1200)} ${w(4000)}`, `${w(600)} ${w(2500)} ${w(7000)}`, `${w(900)} ${w(1800)}`, `${w(1100)} ${w(5200)} ${w(9000)}`, `${w(700)} ${w(3300)}`];
    const worst = [`${w(0)} ${w(1)} ${w(2)}`, `${w(0)} ${w(3)}`];
    const queries = [...planted, ...plain, ...worst, planted[0], planted[2], planted[5], planted[6]]; // 20
    const times = [];
    const peaks = [];
    let plantedFirstAll = true;
    const detail = [];
    for (const q of queries) {
      const r = step(['search', data, q]);
      if (r.failed) {
        add(`search "${q}"`, `FAILED: ${r.error}`, `< ${BUDGET_SEARCH_MS / 1000} s`, false);
        continue;
      }
      times.push(r.wallMs);
      peaks.push(r.peakRssMB);
      const isPlanted = planted.includes(q);
      const firstFile = r.top.find((t) => t.kind !== 'feature');
      if (isPlanted && !(firstFile && path.basename(firstFile.path) === PLANTED_FILE)) {
        plantedFirstAll = false;
        detail.push(`planted not first for "${q}": ${JSON.stringify(r.top.map((t) => path.basename(t.path)))}`);
      }
    }
    if (times.length === queries.length) {
      const med = median(times);
      const slow = Math.max(...times);
      add('search: median of 20 (wall, new process each)', `${med} ms`, `< ${BUDGET_SEARCH_MS} ms`, med < BUDGET_SEARCH_MS);
      add('search: slowest of 20', `${slow} ms (query "${queries[times.indexOf(slow)]}")`, `< ${BUDGET_SEARCH_MS} ms`, slow < BUDGET_SEARCH_MS);
      add('search: peak memory (largest of 20)', `${Math.max(...peaks)} MB`, undefined, undefined);
      add('planted module returned first (8 planted queries, first file hit)', plantedFirstAll ? 'yes' : detail.join('; '), 'always', plantedFirstAll);
    }
  }
} finally {
  cleanup();
}

console.log('\n| Measurement | Value | Budget | Result |\n|---|---|---|---|');
for (const r of rows) console.log(`| ${r.name} | ${r.value} | ${r.budget} | ${r.result} |`);
console.log(`\ncorpus and index deleted: ${!KEEP}`);
console.log(allPass ? 'SCALE: PASS' : 'SCALE: FAIL');
process.exitCode = allPass ? 0 : 1;
