// On-disk layout of the search index (format version 2). Local files only.
//
//   <dataDir>/index/manifest.json     small: file table (path, size, mtime, sha256, shard), shard list, file-name index
//   <dataDir>/index/shard-<id>.dat    inverted index for one folder shard: buckets of { "token": [fileId, tf, fileId, tf, ...] } behind a 2 KB header
//   <dataDir>/index/shard-<id>.bloom  64 KB bit filter of the shard's tokens, so a query opens only shards that may hold its tokens
//   <dataDir>/index/shard-<id>.heads.json   first 300 characters of each file in the shard (snippets), read on demand
//   <dataDir>/index/features.json     feature records (past decisions), searched first; small
// A shard holds one top-level folder of a configured folder (split in chunks of MAX_SHARD_FILES files).
// A version-1 index (a single index.json) is ignored and rebuilt, then removed.

import fs from 'node:fs';
import path from 'node:path';

export const INDEX_VERSION = 3;
export const INDEX_DIR = 'index';
export const MANIFEST_FILE = 'manifest.json';
export const FEATURES_FILE = 'features.json';
export const LEGACY_FILE = 'index.json';
export const MAX_SHARD_FILES = 3000;
export const RACY_MS = 2000;
export const BLOOM_BITS = 1 << 19;
const MAX_JSON_BYTES = 512 * 1024 * 1024;

export const indexDir = (dataDir) => path.join(dataDir, INDEX_DIR);
export const shardFile = (dataDir, id, ext = 'json') => path.join(indexDir(dataDir), `shard-${id}.${ext}`);

export function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    if (fs.statSync(file).size > MAX_JSON_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function freshManifest() {
  return { version: INDEX_VERSION, builtAt: null, builtAtMs: 0, nextShard: 0, files: [], shards: {}, keyShards: {}, names: {}, truncated: [] };
}

/** The manifest, or null when absent, unreadable or of another version (the caller then rebuilds). */
export function readManifest(dataDir) {
  const m = readJson(path.join(indexDir(dataDir), MANIFEST_FILE));
  if (!m || m.version !== INDEX_VERSION || !Array.isArray(m.files) || !m.shards || !m.keyShards || !m.names) return null;
  if (!Array.isArray(m.truncated)) m.truncated = [];
  return m;
}

// Shard file (shard-<id>.dat): a header of SHARD_BUCKETS pairs of uint32 (offset, length), then the buckets.
// Each bucket is JSON { "token": [fileId, tf, ...] } for the tokens whose hash falls in that bucket. A query reads the
// 2 KB header and only the buckets of its own tokens, never the whole shard.
export const SHARD_BUCKETS = 256;
const HEADER_BYTES = SHARD_BUCKETS * 8;

function bucketOf(token) {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % SHARD_BUCKETS;
}

/** tokens: { "token": [fileId, tf, ...] } */
export function writeShard(dataDir, id, tokens) {
  const buckets = Array.from({ length: SHARD_BUCKETS }, () => ({}));
  for (const t of Object.keys(tokens)) buckets[bucketOf(t)][t] = tokens[t];
  const header = Buffer.alloc(HEADER_BYTES);
  const parts = [];
  let offset = HEADER_BYTES;
  buckets.forEach((b, i) => {
    const buf = Buffer.from(JSON.stringify(b), 'utf8');
    header.writeUInt32LE(offset, i * 8);
    header.writeUInt32LE(buf.length, i * 8 + 4);
    parts.push(buf);
    offset += buf.length;
  });
  atomicWrite(shardFile(dataDir, id, 'dat'), Buffer.concat([header, ...parts]));
}

/** The whole shard as { v, tokens } (used when rewriting a shard). Empty when absent or unreadable. */
export function readShard(dataDir, id) {
  const tokens = {};
  try {
    const all = fs.readFileSync(shardFile(dataDir, id, 'dat'));
    if (all.length < HEADER_BYTES) return { v: INDEX_VERSION, tokens };
    for (let i = 0; i < SHARD_BUCKETS; i++) {
      const off = all.readUInt32LE(i * 8);
      const len = all.readUInt32LE(i * 8 + 4);
      if (len > 2 && off + len <= all.length) Object.assign(tokens, JSON.parse(all.toString('utf8', off, off + len)));
    }
  } catch {
    return { v: INDEX_VERSION, tokens: {} };
  }
  return { v: INDEX_VERSION, tokens };
}

/** Only the postings of the given tokens: { "token": [fileId, tf, ...] }. Reads the header and the needed buckets. */
export function readShardTokens(dataDir, id, wanted) {
  const out = {};
  let fd;
  try {
    fd = fs.openSync(shardFile(dataDir, id, 'dat'), 'r');
    const header = Buffer.alloc(HEADER_BYTES);
    if (fs.readSync(fd, header, 0, HEADER_BYTES, 0) !== HEADER_BYTES) return out;
    const done = new Set();
    for (const t of wanted) {
      const b = bucketOf(t);
      if (done.has(b)) {
        continue;
      }
      done.add(b);
      const off = header.readUInt32LE(b * 8);
      const len = header.readUInt32LE(b * 8 + 4);
      if (len <= 2) continue;
      const buf = Buffer.alloc(len);
      if (fs.readSync(fd, buf, 0, len, off) !== len) continue;
      const bucket = JSON.parse(buf.toString('utf8'));
      for (const w of wanted) if (bucketOf(w) === b && Object.prototype.hasOwnProperty.call(bucket, w)) out[w] = bucket[w];
    }
  } catch {
    /* unreadable shard: no postings from it */
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return out;
}

export function readHeads(dataDir, id) {
  const h = readJson(shardFile(dataDir, id, 'heads.json'));
  return h && typeof h === 'object' ? h : {};
}

export function readFeatures(dataDir) {
  const f = readJson(path.join(indexDir(dataDir), FEATURES_FILE));
  return f && f.version === INDEX_VERSION && Array.isArray(f.records) ? f : { version: INDEX_VERSION, builtAt: null, records: [], errors: [] };
}

// Bloom filter: 3 probes from one 32-bit FNV-1a hash (double hashing).
function probes(token) {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h >>>= 0;
  const h2 = (Math.imul(h, 0x9e3779b1) | 1) >>> 0;
  return [h % BLOOM_BITS, (h + h2) % BLOOM_BITS, (h + 2 * h2) % BLOOM_BITS];
}

export function bloomFor(tokens) {
  const buf = Buffer.alloc(BLOOM_BITS / 8);
  for (const t of tokens) for (const p of probes(t)) buf[p >> 3] |= 1 << (p & 7);
  return buf;
}

export function bloomHas(buf, token) {
  for (const p of probes(token)) if ((buf[p >> 3] & (1 << (p & 7))) === 0) return false;
  return true;
}

export function readBloom(dataDir, id) {
  try {
    const b = fs.readFileSync(shardFile(dataDir, id, 'bloom'));
    return b.length === BLOOM_BITS / 8 ? b : null;
  } catch {
    return null;
  }
}
