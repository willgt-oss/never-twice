// Payloads for the two opt-in kinds. There is NO sending code and NO endpoint in this version.
// buildPayload returns the exact text that a sender would transmit; preview prints that same text.
// outbox lists what would be handed to a sender right now, given the opt-in settings: only kinds that are on.

import { loadCounters, summarize } from './counters.js';
import { loadSettings } from './settings.js';
import { loadLastReceipt } from '../receipt/receipt.js';

export const PAYLOAD_KINDS = ['counters', 'reuseReports'];

/**
 * @returns {{ kind: string, text: string } | null} null when there is nothing to report (for example a reuse of your own work)
 */
export function buildPayload(kind, { dataDir, receipt } = {}) {
  if (kind === 'counters') {
    const s = summarize(loadCounters(dataDir));
    const body = { kind: 'counters', version: 1, n1: s.n1, n2: s.n2, n3: { returnedWithinWeek: s.n3.returnedWithinWeek }, n4: s.n4 };
    return { kind, text: JSON.stringify(body, null, 2) };
  }
  if (kind === 'reuseReports') {
    const r = receipt || loadLastReceipt(dataDir);
    if (!r || r.module.source !== 'shelf' || !r.module.id) return null; // own work is never reported
    const body = { kind: 'reuseReport', version: 1, module: r.module.id, date: r.date };
    return { kind, text: JSON.stringify(body, null, 2) };
  }
  throw new Error(`unknown payload kind: ${kind}`);
}

/** The text the developer sees before anything could be sent. */
export function preview(kind, ctx) {
  const p = buildPayload(kind, ctx);
  if (!p) return `Nothing to report for ${kind}.`;
  const on = loadSettings(ctx.dataDir).optIn[kind];
  return [
    `This is exactly what would be sent for "${kind}" (opt-in is ${on ? 'ON' : 'OFF'}).`,
    on ? 'Sending does not exist in this version: nothing is sent.' : 'It is OFF, so nothing would be sent. Nothing is sent in this version either way.',
    '',
    p.text,
  ].join('\n');
}

/** What would be handed to a sender after an event. Empty unless the matching kind is on. */
export function outbox({ dataDir, event, receipt }) {
  const opt = loadSettings(dataDir).optIn;
  const out = [];
  if (opt.counters) {
    const p = buildPayload('counters', { dataDir });
    if (p) out.push(p);
  }
  if (event === 'reuse' && opt.reuseReports) {
    const p = buildPayload('reuseReports', { dataDir, receipt });
    if (p) out.push(p);
  }
  return out;
}
