// The one place the prepare command records its event: module.publish_prepared (package_id, version, result, finding_count).
// It never carries file content or paths. The event log never throws; a failed write is ignored and prepare goes on.
import { writeEvent } from '../events/index.js';
import { defaultDataDir } from '../contract/env.js';
import { pickEnv } from '../util/env.js';

/** @returns {boolean} true when a line was written */
export function emitPrepared(payload, { dataDir = defaultDataDir(pickEnv()), now = Date.now() } = {}) {
  const r = writeEvent('module.publish_prepared', payload, { dataDir, now, actorType: 'human' });
  return r.written === true;
}
