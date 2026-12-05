// The local event log: one append-only file, one writer. Nothing here is sent anywhere.
//   events.jsonl in the data folder; closed as events-<n>.jsonl at 5 MB; never rewritten.
// writeEvent never throws: a failed write must never block the check.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { validate } from './validate.js';
import { defaultDataDir } from '../contract/env.js';

export const EVENTS_FILE = 'events.jsonl';
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const ACTOR_FILE = 'actor-id';
export const SOURCE = 'never-twice';

export const SCHEMA = JSON.parse(fs.readFileSync(new URL('./event.schema.json', import.meta.url), 'utf8'));
/** The seven kinds, in the order of the catalogue. */
export const KINDS = Object.freeze(Object.keys(SCHEMA.$defs));
const KIND_FORM = /^[a-z]+(_[a-z]+)*\.[a-z]+(_[a-z]+)*$/;
const ROTATED = /^events-(\d+)\.jsonl$/;

/** The first 16 hex characters of the SHA-256 of the need (trimmed, lower case, single spaces). Never the need itself. */
export function needKey(need) {
  const n = String(need === undefined || need === null ? '' : need).trim().toLowerCase().replace(/\s+/g, ' ');
  return crypto.createHash('sha256').update(n).digest('hex').slice(0, 16);
}

/** Problems of one whole line (envelope plus payload); empty when it fits. */
export function validateLine(line) {
  return validate(SCHEMA, line);
}

/** Event file names in reading order: events-1.jsonl, events-2.jsonl, ..., events.jsonl. */
export function eventFiles(dataDir) {
  let names = [];
  try {
    names = fs.readdirSync(dataDir);
  } catch {
    return [];
  }
  const rotated = names.map((n) => ROTATED.exec(n)).filter(Boolean).map((m) => ({ n: Number(m[1]), name: m[0] })).sort((a, b) => a.n - b.n).map((x) => x.name);
  return names.includes(EVENTS_FILE) ? rotated.concat([EVENTS_FILE]) : rotated;
}

/** True when the folder holds at least one event file. */
export const hasEventLog = (dataDir) => eventFiles(dataDir).length > 0;

function parseLines(text, out) {
  for (const raw of text.split('\n')) {
    if (!raw) continue;
    let o;
    try {
      o = JSON.parse(raw);
    } catch {
      continue; // a torn or foreign line is skipped
    }
    if (validateLine(o).length === 0) out.push(o);
  }
}

/** Every valid event, rotated files first, in file order. Bad lines are skipped. */
export function readEvents(dataDir) {
  const out = [];
  for (const f of eventFiles(dataDir)) {
    try {
      parseLines(fs.readFileSync(path.join(dataDir, f), 'utf8'), out);
    } catch {
      /* unreadable file: skip */
    }
  }
  return out;
}

function actorId(dataDir) {
  const file = path.join(dataDir, ACTOR_FILE);
  try {
    const v = fs.readFileSync(file, 'utf8').trim();
    if (/^m-[0-9a-f]{16}$/.test(v)) return v;
  } catch {
    /* make one */
  }
  const id = `m-${crypto.randomBytes(8).toString('hex')}`;
  try {
    fs.writeFileSync(file, `${id}\n`, { mode: 0o600 });
  } catch {
    /* unwritable folder: the id lives for this call only */
  }
  return id;
}

function keyExists(dataDir, key) {
  const needle = `"idempotency_key":${JSON.stringify(key)}`;
  for (const f of eventFiles(dataDir)) {
    let text;
    try {
      text = fs.readFileSync(path.join(dataDir, f), 'utf8');
    } catch {
      continue;
    }
    if (text.includes(needle)) return true;
  }
  return false;
}

function rotate(dataDir) {
  let max = 0;
  for (const n of fs.readdirSync(dataDir)) {
    const m = ROTATED.exec(n);
    if (m) max = Math.max(max, Number(m[1]));
  }
  fs.renameSync(path.join(dataDir, EVENTS_FILE), path.join(dataDir, `events-${max + 1}.jsonl`));
}

const fail = (reason, extra) => Object.assign({ ok: false, written: false, duplicate: false, refused: false, reason }, extra);

/**
 * Append one event line. Never throws.
 * @param {string} kind one of the seven kinds
 * @param {object} payload exactly the payload keys of that kind
 * @param {{ dataDir?: string, now?: number|Date, actorType?: 'human'|'tool', idempotencyKey?: string, maxBytes?: number }} [opts]
 * @returns {{ ok: boolean, written: boolean, duplicate: boolean, refused: boolean, reason?: string, errors?: string[], event?: object }}
 */
export function writeEvent(kind, payload, opts = {}) {
  try {
    if (typeof kind !== 'string' || !KIND_FORM.test(kind)) return fail('bad-kind', { refused: true, errors: ['kind: not of the form <thing>.<past tense>'] });
    if (!KINDS.includes(kind)) return fail('unknown-kind', { refused: true, errors: ['kind: not one of the seven kinds'] });
    const dataDir = opts.dataDir || defaultDataDir();
    const at = opts.now === undefined ? Date.now() : opts.now instanceof Date ? opts.now.getTime() : opts.now;
    if (typeof at !== 'number' || !Number.isFinite(at)) return fail('bad-time', { refused: true, errors: ['now: not a time'] });
    const key = opts.idempotencyKey === undefined ? `k-${crypto.randomBytes(12).toString('hex')}` : opts.idempotencyKey;
    const event = {
      id: `evt-${crypto.randomBytes(8).toString('hex')}`,
      kind,
      family: 'local',
      actor_type: opts.actorType === undefined ? 'human' : opts.actorType,
      actor_id: 'm-pending', // replaced below, after the line is known to be valid
      occurred_at: new Date(at).toISOString(),
      source: SOURCE,
      idempotency_key: key,
      payload,
    };
    const errors = validateLine(event);
    if (errors.length) return fail('invalid', { refused: true, errors });
    try {
      fs.mkdirSync(dataDir, { recursive: true });
    } catch (e) {
      return fail('write-failed', { errors: [`data folder: ${e && e.code ? e.code : 'cannot be made'}`] });
    }
    if (keyExists(dataDir, key)) return { ok: true, written: false, duplicate: true, refused: false, reason: 'duplicate' };
    event.actor_id = actorId(dataDir);
    const text = `${JSON.stringify(event)}\n`;
    const file = path.join(dataDir, EVENTS_FILE);
    const cap = typeof opts.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_FILE_BYTES;
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      size = 0;
    }
    if (size > 0 && size + Buffer.byteLength(text) > cap) rotate(dataDir);
    fs.appendFileSync(file, text, { flag: 'a', mode: 0o600 });
    return { ok: true, written: true, duplicate: false, refused: false, event };
  } catch (e) {
    return fail('write-failed', { errors: [`write: ${e && e.code ? e.code : 'failed'}`] });
  }
}
