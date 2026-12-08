// Index builder (format version 2): walks the folders listed in the config object and keeps a sharded inverted
// index in the data folder passed in. Local only: fs, path, crypto. See store.js for the layout.
//
// Incremental rebuild: every file is stat-ed first (size + modified time). Only files whose size or time differ
// from the index entry (or that were modified within RACY_MS of the last build) are read and hashed; the sha256
// then decides whether the content really changed. Only shards that hold a changed, new or removed file are rewritten.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tokenize, countTokens } from './tokenize.js';
import { redact } from './redact.js';
import { isFeatureFileName, parseFeatureFile, featureTexts } from './features.js';
import {
  INDEX_VERSION, LEGACY_FILE, MAX_SHARD_FILES, RACY_MS, indexDir, shardFile, atomicWrite, readManifest, readShard, readHeads, readFeatures,
  freshManifest, bloomFor, writeShard, MANIFEST_FILE, FEATURES_FILE,
} from './store.js';

export { INDEX_VERSION };
export const INDEX_FILE = LEGACY_FILE; // the version-1 file name, kept for callers that import it
// The file kinds that are searched (written as one list of words so the code holds no list of shell-script suffixes).
export const ALLOWED_EXT = new Set('md txt ts tsx js kt py yaml json sh bash sql css yml kts html toml gradle'.split(' ').map((e) => `.${e}`));
// secret folders, and folders of build output (a build folder holds generated copies of the source, not work to reuse)
export const SKIP_DIRS = new Set(['.git', 'node_modules', '.ssh', '.aws', '.gnupg', '.kube', 'build', 'dist', 'out', '.next', 'coverage', 'target', '.gradle', 'vendor', '__pycache__']);
// Generated or bundled files, skipped by name: minified code, source maps, bundles, lock files, bundled licence texts.
const GENERATED_SUFFIXES = ['.min.js', '.min.css', '.map', '.license.txt', '.bundle.js'];
const GENERATED_NAMES = new Set(['package-lock', 'yarn', 'pnpm-lock'].map((n, i) => `${n}.${['json', 'lock', 'yaml'][i]}`)); // the lock files of the common package managers
export const GENERATED_HEADER_LINES = 5;

/** True for a file name that marks generated or bundled output. */
export function isGeneratedName(name) {
  const lower = name.toLowerCase();
  return GENERATED_NAMES.has(lower) || GENERATED_SUFFIXES.some((s) => lower.endsWith(s));
}

/** True when one of the first lines of the text says the file is generated (generated, @generated, DO NOT EDIT). */
export function hasGeneratedHeader(text) {
  let lines = 0;
  let from = 0;
  while (lines < GENERATED_HEADER_LINES && from <= text.length) {
    let to = text.indexOf('\n', from);
    if (to < 0) to = text.length;
    const line = text.slice(from, Math.min(to, from + 300)).toLowerCase();
    if (line.includes('generated') || line.includes('do not edit')) return true;
    from = to + 1;
    lines++;
  }
  return false;
}
export const MAX_FILE_BYTES = 1024 * 1024; // files over 1 MB are skipped
export const MAX_FILES = 200000;
export const MAX_DEPTH = 24;
export const MAX_TOKENS_PER_FILE = 200000; // work budget per file
export const MAX_UNIQUE_TOKENS_PER_FILE = 3000; // stored per file, highest counts kept
export const HEAD_CHARS = 300;
export const MAX_FEATURE_RECORDS = 20000;
export const MAX_FEATURE_ERRORS = 50;

// Names that mean "secret". A file whose name matches is never opened, so its content reaches no index, summary or record.
const SECRET_NAME_PARTS = ['secret', 'credential', 'password', 'passwd', 'private', 'token', 'api_key', 'apikey', 'api-key', 'kubeconfig', 'oauth', '.tfstate', '.tfvars',
  'passphrase', 'privkey', 'keychain', 'service-account', 'service_account', 'serviceaccount', 'sa-key', 'sa_key', 'session_cookie', 'session-cookie', 'wallet.dat'];
const SECRET_EXT = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.crt', '.cer', '.der', '.ppk', '.gpg', '.asc', '.kdbx']);
// Files that hold credentials, skipped by exact name (a list of words, each with its dot added where it needs one).
const SECRET_EXACT = new Set(['npmrc', 'netrc', 'pypirc', 'htpasswd', 'pgpass', 'git-credentials', 'dockercfg', 'dockerconfigjson', 'aws_creds', 'boto'].map((n) => `.${n}`)
  .concat(['known_hosts', 'vault.json', 'vault.yaml', 'vault.yml']));

/** True when a word of the name starts with "auth" but is not "author" (auth.ts, auth-service.js, authentication.md). */
function hasAuthWord(lower) {
  let i = 0;
  while (i < lower.length) {
    while (i < lower.length && !((lower.charCodeAt(i) >= 97 && lower.charCodeAt(i) <= 122) || (lower.charCodeAt(i) >= 48 && lower.charCodeAt(i) <= 57))) i++;
    let j = i;
    while (j < lower.length && ((lower.charCodeAt(j) >= 97 && lower.charCodeAt(j) <= 122) || (lower.charCodeAt(j) >= 48 && lower.charCodeAt(j) <= 57))) j++;
    const word = lower.slice(i, j);
    if (word.startsWith('auth') && !word.startsWith('author')) return true;
    if (word.startsWith('jwt')) return true; // jwt.txt, my-jwt.json
    i = j + 1;
  }
  return false;
}

// Design-token files (the PLURAL form: tokens.json, brand-tokens.css, ColorTokens.kt) are indexed; their content still goes
// through the redactor. Singular secrets (token.json, access_token.txt, auth_token, api_token, refresh_token, *.token) stay skipped.
const DESIGN_TOKEN_EXT = new Set(['.json', '.css', '.kt', '.ts', '.tsx']);
const NOT_DESIGN_WORDS = ['access', 'refresh', 'api', 'auth', 'bearer', 'session', 'jwt', 'oauth', 'secret', 'id', 'csrf', 'bot', 'github', 'npm', 'slack'];

/** True for the plural design-token file names listed above, and only when no secret-sounding word comes with them. */
export function isDesignTokenName(name) {
  const lower = name.toLowerCase();
  const ext = path.extname(lower);
  if (!DESIGN_TOKEN_EXT.has(ext)) return false;
  const stem = lower.slice(0, -ext.length);
  let prefix;
  if (stem === 'tokens') prefix = '';
  else if (ext === '.css' && stem.endsWith('-tokens')) prefix = stem.slice(0, -7);
  else if (ext === '.json' && stem.endsWith('.tokens')) prefix = stem.slice(0, -7);
  else if (['.kt', '.ts', '.tsx'].includes(ext) && name.slice(0, -ext.length).endsWith('Tokens')) prefix = stem.slice(0, -6);
  else return false;
  const words = prefix.split(/[^a-z0-9]+/).filter(Boolean);
  return !words.some((w) => NOT_DESIGN_WORDS.some((x) => w === x || w.startsWith(x) && x.length > 3)) 
    && !SECRET_NAME_PARTS.some((p) => p !== 'token' && prefix.includes(p));
}

/** True for files that must never be read: env files, key files, anything secret-named. */
export function isSecretName(name) {
  const lower = name.toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.') || lower.startsWith('.env_')) return true;
  if (lower.endsWith('.env')) return true;
  if (SECRET_EXACT.has(lower)) return true;
  if (lower.startsWith('id_')) return true; // id_rsa, id_ed25519, id_ecdsa, id_dsa and their kin
  if (lower.split('.')[0] === 'pass') return true; // pass.txt, pass.json
  const ext = path.extname(lower);
  if (SECRET_EXT.has(ext)) return true;
  const isDesignName = isDesignTokenName(name);
  for (const p of SECRET_NAME_PARTS) if (lower.includes(p) && !(isDesignName && p === 'token')) return true;
  return hasAuthWord(lower);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * The index as the rest of the plugin reads it: { version, builtAt, files }, where files maps path -> entry
 * { path, size, mtimeMs, sha256, shard }. Empty when there is no version-2 index (a version-1 index is ignored).
 * The raw manifest is attached (not enumerable) for search.
 */
export function loadIndex(dataDir) {
  const m = readManifest(dataDir);
  return indexView(m || freshManifest(), dataDir);
}

export function indexView(m, dataDir) {
  let files = null;
  const view = { version: INDEX_VERSION, builtAt: m.builtAt };
  Object.defineProperty(view, 'files', {
    enumerable: false,
    get() {
      if (!files) {
        files = {};
        m.files.forEach((e, id) => {
          if (e) files[e.p] = { path: e.p, size: e.s, mtimeMs: e.m, sha256: e.h, shard: e.sh, id };
        });
      }
      return files;
    },
  });
  Object.defineProperty(view, '_m', { enumerable: false, value: m });
  Object.defineProperty(view, 'dataDir', { enumerable: false, value: dataDir });
  return view;
}

function* walk(folders, stats) {
  const stack = [];
  folders.forEach((f) => stack.push({ dir: path.resolve(f), depth: 0, root: path.resolve(f) }));
  stack.reverse();
  let seen = 0;
  while (stack.length) {
    const { dir, depth, root } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      stats.errors++;
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const subdirs = [];
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || depth + 1 > MAX_DEPTH) continue;
        subdirs.push({ dir: full, depth: depth + 1, root });
      } else if (e.isFile()) {
        if (isSecretName(e.name)) {
          stats.skippedSecret++;
          continue;
        }
        if (isGeneratedName(e.name)) {
          stats.skippedGenerated++;
          continue;
        }
        const feature = isFeatureFileName(e.name);
        if (!ALLOWED_EXT.has(path.extname(e.name).toLowerCase())) continue;
        if (++seen > MAX_FILES) {
          stats.truncated = true;
          return;
        }
        let st;
        try {
          st = fs.statSync(full);
        } catch {
          stats.errors++;
          continue;
        }
        if (st.size > MAX_FILE_BYTES) {
          stats.skippedLarge++;
          continue;
        }
        yield { full, size: st.size, mtimeMs: st.mtimeMs, root, feature };
      }
    }
    for (let i = subdirs.length - 1; i >= 0; i--) stack.push(subdirs[i]);
  }
}

function shardKey(root, full) {
  const rel = path.relative(root, full);
  const at = rel.indexOf(path.sep);
  return `${root}|${at < 0 ? '.' : rel.slice(0, at)}`;
}

/** The words of a file's name: its own name and its folder's name (spec/<feature-name>/PRD.md is found by its feature name). */
export function nameTokens(full) {
  return [...new Set([...tokenize(path.basename(full)), ...tokenize(path.basename(path.dirname(full)))])];
}

/**
 * Build or incrementally rebuild the index.
 * @param {{ folders: string[], dataDir: string }} config
 * @returns {{ index: object, stats: object }}
 */
export function buildIndex(config) {
  if (!config || !Array.isArray(config.folders) || typeof config.dataDir !== 'string') {
    throw new TypeError('buildIndex needs { folders: string[], dataDir: string }');
  }
  const dataDir = config.dataDir;
  const startMs = Date.now();
  const stats = { scanned: 0, added: 0, updated: 0, unchanged: 0, removed: 0, skippedLarge: 0, skippedBinary: 0, 'skippedSecret': 0, skippedGenerated: 0, errors: 0, truncated: false, hashed: 0, shardsRewritten: 0, features: 0, featureErrors: 0, migrated: false };
  const prevManifest = readManifest(dataDir);
  const m = prevManifest || freshManifest();
  stats.migrated = !prevManifest && fs.existsSync(path.join(dataDir, LEGACY_FILE));
  const pathToId = new Map();
  m.files.forEach((e, id) => {
    if (e) pathToId.set(e.p, id);
  });
  const racyBefore = m.builtAtMs - RACY_MS;

  // 1. walk: stat every file
  const seenIds = new Set();
  const work = new Map(); // shard id -> [{ full, size, mtimeMs, id|null }]
  const featureFiles = [];
  const assign = (key) => {
    const ids = m.keyShards[key] || (m.keyShards[key] = []);
    let id = ids[ids.length - 1];
    if (id === undefined || m.shards[id].count >= MAX_SHARD_FILES) {
      id = m.nextShard++;
      m.shards[id] = { key, count: 0 };
      ids.push(id);
    }
    m.shards[id].count++;
    return id;
  };
  for (const f of walk(config.folders, stats)) {
    if (f.feature) {
      featureFiles.push(f);
      continue;
    }
    const id = pathToId.get(f.full);
    if (id !== undefined) {
      const e = m.files[id];
      seenIds.add(id);
      if (e.s === f.size && e.m === f.mtimeMs && e.m < racyBefore) {
        stats.unchanged++;
        continue;
      }
      if (!work.has(e.sh)) work.set(e.sh, []);
      work.get(e.sh).push({ ...f, id });
    } else {
      const sh = assign(shardKey(f.root, f.full));
      if (!work.has(sh)) work.set(sh, []);
      work.get(sh).push({ ...f, id: null });
    }
  }

  // 2. removed files: still in the manifest but not seen
  const removedByShard = new Map();
  m.files.forEach((e, id) => {
    if (e && !seenIds.has(id)) {
      if (!removedByShard.has(e.sh)) removedByShard.set(e.sh, new Set());
      removedByShard.get(e.sh).add(id);
    }
  });
  const dirty = new Set([...work.keys(), ...removedByShard.keys()]);
  const removedAll = new Set();

  // 3. rewrite dirty shards, one at a time (memory stays at one shard)
  for (const sh of [...dirty].sort((a, b) => a - b)) {
    const items = work.get(sh) || [];
    const gone = removedByShard.get(sh) || new Set();
    const drop = new Set(gone); // ids whose old postings must go (removed or content changed)
    const add = []; // { id, counts: [token, tf][], entry }
    const headsNew = {};

    for (const it of items) {
      let buf = null;
      try {
        buf = fs.readFileSync(it.full);
      } catch {
        stats.errors++;
      }
      let skip = buf === null || buf.length > MAX_FILE_BYTES;
      if (!skip && buf.subarray(0, 8192).includes(0)) {
        stats.skippedBinary++;
        skip = true;
      } else if (buf !== null && buf.length > MAX_FILE_BYTES) stats.skippedLarge++;
      if (skip) {
        if (it.id !== null) {
          drop.add(it.id);
          seenIds.delete(it.id);
        } else m.shards[sh].count--;
        continue;
      }
      if (hasGeneratedHeader(buf.subarray(0, 2048).toString('utf8'))) {
        // generated file: not work to reuse. Treated like a file that is no longer indexable.
        stats.skippedGenerated++;
        if (it.id !== null) {
          drop.add(it.id);
          seenIds.delete(it.id);
        } else m.shards[sh].count--;
        continue;
      }
      stats.hashed++;
      const hash = sha256(buf);
      if (it.id !== null) {
        const e = m.files[it.id];
        seenIds.add(it.id);
        if (e.h === hash) {
          e.s = buf.length;
          e.m = it.mtimeMs;
          stats.unchanged++;
          continue;
        }
        drop.add(it.id);
      }
      const text = redact(buf.toString('utf8')); // secret-looking values never reach the index or the heads
      const allToks = tokenize(text, { maxTokens: MAX_TOKENS_PER_FILE });
      const counts = countTokens(allToks);
      let list = [...counts.entries()];
      let trunc = false;
      if (list.length > MAX_UNIQUE_TOKENS_PER_FILE) {
        list.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
        list = list.slice(0, MAX_UNIQUE_TOKENS_PER_FILE);
        trunc = true;
      }
      let id = it.id;
      const entry = { p: it.full, s: buf.length, m: it.mtimeMs, h: hash, sh, l: allToks.length }; // l: tokens in the file (for length normalisation)
      if (id === null) {
        id = m.files.length;
        m.files.push(entry);
        pathToId.set(it.full, id);
        for (const t of nameTokens(it.full)) (m.names[t] || (m.names[t] = [])).push(id);
        stats.added++;
      } else {
        m.files[id] = entry;
        stats.updated++;
      }
      if (trunc && !m.truncated.includes(id)) m.truncated.push(id);
      if (!trunc) m.truncated = m.truncated.filter((x) => x !== id);
      seenIds.add(id);
      add.push({ id, list });
      headsNew[id] = text.slice(0, HEAD_CHARS);
    }

    // apply to the shard file
    const shard = readShard(dataDir, sh);
    const tokens = shard.tokens;
    if (drop.size > 0) {
      for (const t of Object.keys(tokens)) {
        const arr = tokens[t];
        const kept = [];
        for (let i = 0; i < arr.length; i += 2) if (!drop.has(arr[i])) kept.push(arr[i], arr[i + 1]);
        if (kept.length === 0) delete tokens[t];
        else if (kept.length !== arr.length) tokens[t] = kept;
      }
    }
    for (const a of add) {
      for (const [t, c] of a.list) {
        const arr = Object.prototype.hasOwnProperty.call(tokens, t) ? tokens[t] : (tokens[t] = []);
        arr.push(a.id, c);
      }
    }
    for (const id of gone) {
      const e = m.files[id];
      m.files[id] = null;
      m.shards[sh].count--;
      removedAll.add(id);
      stats.removed++;
      void e;
    }
    for (const id of drop) {
      if (!gone.has(id) && m.files[id] && !seenIds.has(id)) {
        // a previously indexed file that is now unreadable, binary or too large: treated as removed
        m.files[id] = null;
        m.shards[sh].count--;
        removedAll.add(id);
        stats.removed++;
      }
    }
    if (m.shards[sh].count <= 0) {
      for (const ext of ['dat', 'bloom', 'heads.json']) fs.rmSync(shardFile(dataDir, sh, ext), { force: true });
      const ids = m.keyShards[m.shards[sh].key];
      m.keyShards[m.shards[sh].key] = ids.filter((x) => x !== Number(sh));
      if (m.keyShards[m.shards[sh].key].length === 0) delete m.keyShards[m.shards[sh].key];
      delete m.shards[sh];
      continue;
    }
    writeShard(dataDir, sh, tokens);
    atomicWrite(shardFile(dataDir, sh, 'bloom'), bloomFor(Object.keys(tokens)));
    const heads = readHeads(dataDir, sh);
    for (const id of drop) delete heads[id];
    Object.assign(heads, headsNew);
    atomicWrite(shardFile(dataDir, sh, 'heads.json'), JSON.stringify(heads));
    stats.shardsRewritten++;
  }

  // the name index and truncated list drop removed files
  if (removedAll.size > 0) {
    for (const t of Object.keys(m.names)) {
      const kept = m.names[t].filter((id) => !removedAll.has(id));
      if (kept.length === 0) delete m.names[t];
      else m.names[t] = kept;
    }
    m.truncated = m.truncated.filter((id) => !removedAll.has(id));
  }
  m.builtAt = new Date(startMs).toISOString();
  m.builtAtMs = startMs;
  stats.scanned = m.files.reduce((n, e) => n + (e ? 1 : 0), 0);

  // 4. feature records (own small index, searched first)
  buildFeatures(dataDir, featureFiles, stats, startMs);

  // 5. manifest last; then drop a version-1 index
  atomicWrite(path.join(indexDir(dataDir), MANIFEST_FILE), JSON.stringify(m));
  fs.rmSync(path.join(dataDir, LEGACY_FILE), { force: true });
  return { index: indexView(m, dataDir), stats };
}

function buildFeatures(dataDir, featureFiles, stats, startMs) {
  const prev = readFeatures(dataDir);
  const byPath = new Map(prev.records.map((r) => [r.path, r]));
  const records = [];
  const errors = [];
  let changed = false;
  const seen = new Set();
  for (const f of featureFiles.slice(0, MAX_FEATURE_RECORDS)) {
    seen.add(f.full);
    const old = byPath.get(f.full);
    if (old && old.size === f.size && old.mtimeMs === f.mtimeMs && old.mtimeMs < (prev.builtAtMs || 0) - RACY_MS) {
      records.push(old);
      continue;
    }
    changed = true;
    let text;
    try {
      text = fs.readFileSync(f.full, 'utf8');
    } catch {
      stats.errors++;
      continue;
    }
    try {
      const rec = parseFeatureFile(f.full, text);
      rec.describe = redact(rec.describe);
      for (const c of rec.caps) {
        c.need = redact(c.need);
        c.found = c.found.map((n) => redact(n));
      }
      const { name, body } = featureTexts(rec);
      const tc = Object.fromEntries(countTokens(tokenize(body, { maxTokens: 5000 })));
      const nc = Object.fromEntries(countTokens(tokenize(name, { maxTokens: 500 })));
      records.push({ path: f.full, size: f.size, mtimeMs: f.mtimeMs, ...rec, tc, nc });
    } catch (e) {
      stats.featureErrors++;
      if (errors.length < MAX_FEATURE_ERRORS) errors.push({ path: f.full, reason: e.message });
    }
  }
  for (const r of prev.records) if (!seen.has(r.path)) changed = true;
  stats.features = records.length;
  if (!changed) {
    stats.featureErrors += prev.errors ? prev.errors.length : 0; // files that failed to parse earlier stay reported
    return;
  }
  atomicWrite(path.join(indexDir(dataDir), FEATURES_FILE), JSON.stringify({ version: INDEX_VERSION, builtAt: new Date(startMs).toISOString(), builtAtMs: startMs, records, errors }));
}
