// Four local counters in <dataDir>/counters.json. Nothing here is sent anywhere.
//   N1 searches that find something / all runs
//   N2 finds that get reused / runs with a find
//   N3 first-run date, and whether the developer came back 1 to 7 days after it
//   N4 prepared publishes (the publish command is a later slice; recordPublish exists and is tested)
// Counters never break the check: a write failure is reported, not thrown.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readEvents, hasEventLog } from '../events/log.js';
import { countersFromEvents } from './derive.js';

export const COUNTERS_FILE = 'counters.json';
const MAX_DAYS = 400;
const MAX_KEYS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

const empty = () => ({ version: 1, runs: 0, finds: 0, reused: 0, publishes: 0, firstRunDay: null, runDays: [], reusedKeys: [] });
const isCount = (n) => Number.isInteger(n) && n >= 0 && n < 1e9;
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/**
 * Counters. When an event log exists the four numbers are derived from it (the log is the truth) and counters.json is
 * rewritten as a cache, so a deleted or stale file is rebuilt. Without a log: the file, or fresh zeros when it is missing or unusable.
 */
export function loadCounters(dataDir) {
  if (hasEventLog(dataDir)) {
    const c = countersFromEvents(readEvents(dataDir));
    save(dataDir, c);
    return c;
  }
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dataDir, COUNTERS_FILE), 'utf8'));
    if (c && c.version === 1 && ['runs', 'finds', 'reused', 'publishes'].every((k) => isCount(c[k])) && Array.isArray(c.runDays) && Array.isArray(c.reusedKeys)) {
      return { ...empty(), ...c, runDays: c.runDays.filter((d) => typeof d === 'string').slice(-MAX_DAYS), reusedKeys: c.reusedKeys.filter((d) => typeof d === 'string').slice(-MAX_KEYS) };
    }
  } catch {
    /* start again */
  }
  return empty();
}

function save(dataDir, c) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const target = path.join(dataDir, COUNTERS_FILE);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2));
    fs.renameSync(tmp, target);
    return true;
  } catch {
    return false;
  }
}

/** One check run. found = the check listed at least one hit. */
export function recordRun({ dataDir, found, now = Date.now() }) {
  const c = loadCounters(dataDir);
  const d = dayOf(now);
  c.runs += 1;
  if (found) c.finds += 1;
  if (c.firstRunDay === null) c.firstRunDay = d;
  if (!c.runDays.includes(d)) c.runDays.push(d);
  c.runDays = c.runDays.slice(-MAX_DAYS);
  return save(dataDir, c);
}

/** A find that the developer reused or adapted. Counted once per need (choosing again does not count twice). */
export function recordReuse({ dataDir, need }) {
  const c = loadCounters(dataDir);
  const key = crypto.createHash('sha256').update(String(need)).digest('hex').slice(0, 16);
  if (c.reusedKeys.includes(key)) return true;
  c.reused += 1;
  c.reusedKeys.push(key);
  c.reusedKeys = c.reusedKeys.slice(-MAX_KEYS);
  return save(dataDir, c);
}

/** A prepared publish. Nothing calls this yet (the publish command is a later slice). */
export function recordPublish({ dataDir }) {
  const c = loadCounters(dataDir);
  c.publishes += 1;
  return save(dataDir, c);
}

/** The four counters as the developer reads them. */
export function summarize(c) {
  const returned = c.firstRunDay !== null && c.runDays.some((d) => {
    const n = daysBetween(c.firstRunDay, d);
    return n >= 1 && n <= 7;
  });
  return {
    n1: { finds: c.finds, runs: c.runs },
    n2: { reused: c.reused, finds: c.finds },
    n3: { firstRunDay: c.firstRunDay, returnedWithinWeek: returned },
    n4: { publishes: c.publishes },
  };
}

export function renderCounters(s) {
  return [
    'Local counters (kept on this machine only):',
    `  N1 searches that found something: ${s.n1.finds} of ${s.n1.runs}`,
    `  N2 finds that were reused: ${s.n2.reused} of ${s.n2.finds}`,
    `  N3 first run: ${s.n3.firstRunDay ?? 'not yet'}; came back within 1 to 7 days: ${s.n3.returnedWithinWeek ? 'yes' : 'no'}`,
    `  N4 prepared publishes: ${s.n4.publishes}`,
  ].join('\n');
}
