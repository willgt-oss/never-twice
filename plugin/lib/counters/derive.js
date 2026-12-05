// The four counters, computed from the local event log (all event files). counters.json is only a cache of this.
//   N1 searches that find something / all searches   reuse_check.completed (hit_count > 0 / all)
//   N2 finds that get reused / finds                  distinct need_key of module.reused / completed with hit_count > 0
//   N3 first search day and a return 1 to 7 days later (days of reuse_check.completed)
//   N4 prepared publishes                              module.publish_prepared with result ready

const DAY_MS = 24 * 60 * 60 * 1000;
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** The cache shape of counters.json, from events. */
export function countersFromEvents(events) {
  const c = { version: 1, runs: 0, finds: 0, reused: 0, publishes: 0, firstRunDay: null, runDays: [], reusedKeys: [] };
  for (const e of events || []) {
    if (!e || typeof e.kind !== 'string' || !e.payload) continue;
    if (e.kind === 'reuse_check.completed') {
      c.runs += 1;
      if (e.payload.hit_count > 0) c.finds += 1;
      const d = String(e.occurred_at).slice(0, 10);
      if (!c.runDays.includes(d)) c.runDays.push(d);
    } else if (e.kind === 'module.reused') {
      if (!c.reusedKeys.includes(e.payload.need_key)) c.reusedKeys.push(e.payload.need_key);
    } else if (e.kind === 'module.publish_prepared') {
      if (e.payload.result === 'ready') c.publishes += 1;
    }
  }
  c.runDays.sort();
  c.firstRunDay = c.runDays.length ? c.runDays[0] : null;
  c.reused = c.reusedKeys.length;
  return c;
}

/** The four counters as the developer reads them: { n1, n2, n3, n4 }. */
export function deriveCounters(events) {
  const c = countersFromEvents(events);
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
