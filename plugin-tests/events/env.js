import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../search/helpers.js';
import { writeEvent, needKey } from '../../plugin/lib/events/index.js';

export const T0 = Date.parse('2026-11-23T10:00:00Z');
export const DAY = 24 * 60 * 60 * 1000;
export const KEY_A = needKey('retry with exponential backoff');
export const KEY_B = needKey('rate limiter');
export const KEY_C = needKey('kubernetes operator reconciler');

/** One valid payload per kind. */
export const FIXTURE = {
  'reuse_check.completed': { need_key: KEY_A, hit_count: 2, top_tier: 'capability', shelf_age_days: 3, capability_ids: ['retry-with-backoff'] },
  'reuse_check.choice_recorded': { need_key: KEY_A, outcome: 'reuse', source: 'shelf', package_id: 'rate-limiter', version: '1.0.0' },
  'module.reused': { need_key: KEY_A, source: 'shelf', package_id: 'rate-limiter', version: '1.0.0' },
  'reuse_check.feature_ended': { need_key: KEY_A, outcome: 'reuse', receipt_kind: 'estimate', tokens: 1050, money_micros: 10500, method_id: 'reference:4200:example-model@2026-11-28' },
  'shelf.refreshed': { result: 'ok', index_version: '2026-11-28', package_count: 12 },
  'module.fetched': { package_id: 'rate-limiter', version: '1.0.0', result: 'placed' },
  'module.publish_prepared': { package_id: 'my-module', version: null, result: 'ready', finding_count: 0 },
};
export const clone = (o) => JSON.parse(JSON.stringify(o));
export const dataDir = (label = 'nt-events') => tmpDir(label);
export const eventsFile = (d) => path.join(d, 'events.jsonl');
export const lines = (d) => fs.readFileSync(eventsFile(d), 'utf8').split('\n').filter(Boolean);

/** The scripted run of the five-minute path: check, choose (reuse), end, refresh, get, prepare. One event of each kind. */
export function scriptedPath(d, t = T0) {
  const w = (kind, payload, i) => writeEvent(kind, payload, { dataDir: d, now: t + i * 1000, idempotencyKey: `script:${kind}:${t}` });
  return [
    w('reuse_check.completed', FIXTURE['reuse_check.completed'], 0),
    w('reuse_check.choice_recorded', FIXTURE['reuse_check.choice_recorded'], 1),
    w('module.reused', FIXTURE['module.reused'], 2),
    w('reuse_check.feature_ended', FIXTURE['reuse_check.feature_ended'], 3),
    w('shelf.refreshed', FIXTURE['shelf.refreshed'], 4),
    w('module.fetched', FIXTURE['module.fetched'], 5),
    w('module.publish_prepared', FIXTURE['module.publish_prepared'], 6),
  ];
}
