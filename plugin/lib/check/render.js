// renderCheck: the short text shown in the AI session. Pure function, no I/O.
// One block per hit with the seven fields, then the three choices the developer types.

import { cleanLine, QUOTED_DATA_NOTE, MAX_WHAT, MAX_FIELD } from '../shelf/sanitize.js';

export const NOTHING_TEXT = 'nothing exists that matches';
export const CHOOSE = '/never-twice:choose';

function costText(c) {
  if (c && c.label === 'estimate' && typeof c.tokens === 'number') return `about ${c.tokens} tokens (estimate: ${c.method})`;
  return 'not measured';
}

/** 'Matched: latest, guard' (the need's words found in this hit), or the whole phrase for an exact match. */
function matchedLine(h) {
  const words = Array.isArray(h.matched) ? h.matched.map((w) => cleanLine(w, 40)).filter(Boolean) : [];
  if (words.length) return [`   Matched: ${words.join(', ')}`];
  return h.kind === 'exact' ? ['   Matched: the whole phrase'] : [];
}

function hitBlock(h, n) {
  const shelf = h.source !== 'own';
  const where = shelf ? 'free shelf' : 'your own work';
  const how = h.kind === 'capability' ? (h.isFeature ? 'earlier feature, capability match' : 'capability match') : h.kind === 'feature' ? 'earlier feature' : h.kind === 'exact' ? 'exact match' : 'keyword match';
  const caps = Array.isArray(h.capabilities) && h.capabilities.length ? h.capabilities.map((c) => cleanLine(c, 80)).join(', ') : 'none listed';
  // Text from the shelf comes from outside authors: one plain line per field, capped, and marked as quoted data.
  const f = (v, max = MAX_FIELD) => (shelf ? cleanLine(v, max) : v);
  return [
    `${n}. ${f(h.name)}  [${where}, ${how}]`,
    ...(shelf ? [`   ${QUOTED_DATA_NOTE}`] : []),
    `   What it does: ${f(h.what, MAX_WHAT)}`,
    ...matchedLine(h),
    `   Capabilities: ${caps}`,
    `   Tested: ${f(h.tested)}`,
    `   Maintained by: ${f(h.maintainer)}`,
    `   Licence: ${f(h.licence)}`,
    `   Author: ${f(h.author)}`,
    `   Reuse count: ${f(h.reuseCount)}`,
    `   What you get: ${f(h.whatYouGet === undefined || h.whatYouGet === '' ? 'unknown' : h.whatYouGet)}`,
    `   Cost to build it yourself: ${costText(h.buildCost)}`,
    `   Where: ${f(h.where ?? h.ref)}`,
  ].join('\n');
}

/** @param {object} result from runCheck */
export function renderCheck(result) {
  const lines = [];
  if (result.error) {
    lines.push(`NeverTwice check: ${result.error}`);
    return lines.join('\n');
  }
  lines.push(`NeverTwice check for: "${result.need}"`);
  const own = result.own.status === 'ok' ? `your own work (${result.own.message})` : `your own work (${result.own.message})`;
  lines.push(`Searched: ${own}; free shelf (${result.shelf.message})`);
  if (result.shelf.status === 'error') lines.push(`Shelf problem: ${result.shelf.message}`);
  lines.push('');
  if (result.nothingFound) {
    lines.push(NOTHING_TEXT);
    lines.push('');
    lines.push('You decide, not the AI. To go on, type:');
    lines.push(`  ${CHOOSE} build            build it new`);
  } else {
    result.hits.forEach((h, i) => {
      lines.push(hitBlock(h, i + 1));
      lines.push('');
    });
    lines.push('The list is only what was found. You decide, not the AI; nothing is recorded until you type one of:');
    lines.push(`  ${CHOOSE} reuse <n>        use hit <n> as it is`);
    lines.push(`  ${CHOOSE} adapt <n>        start from hit <n> and change it`);
    lines.push(`  ${CHOOSE} build            build it new`);
  }
  return lines.join('\n');
}
