// Writer for the reuse record: `.never-twice/decisions/<feature_id>.reuse.yaml` (an older `.willgt/decisions/` is read and moved once), in the shape of the hub's reuse-scan template.
// One file per feature, in two phases:
//   createRecord  (start of the feature): the need, every hit, no choice recorded (recommendation: pending).
//   applyChoice   (end of the feature):   the developer's choice for the need (reuse, adapt or build).
// The record has capabilities[] (one per need: need, found, search_terms, recommendation, why) AND a top-level
// module_candidates: list with one `- id:` entry per hit, which is the list the shared reuse-record reader returns.
// Choosing again for the same need replaces that capability and those hit entries only; the rest of the file is kept.
// Local only: fs and path.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { slug, isKebab, oneLine, scalar } from './yaml.js';
import { tokenize } from '../search/tokenize.js';
import { meaningful } from '../search/stopwords.js';
import { locateList, RecordError } from './reader.js';
import { checkCapabilityIds } from '../capabilities/index.js';

import { DECISIONS_DIR, OLD_DECISIONS_DIR, RECORD_SUFFIX, recordFile } from './folders.js';
export { DECISIONS_DIR, OLD_DECISIONS_DIR, RECORD_SUFFIX };
const MAX_SEARCH_TERMS = 12;
const PERMISSIVE = new Set(['mit', 'apache-2.0', 'apache', 'bsd', 'isc', 'unlicense', 'cc0', 'bsd-3-clause', 'bsd-2-clause']);
const COPYLEFT = new Set(['gpl', 'gpl-3.0', 'gpl-2.0', 'agpl', 'agpl-3.0', 'lgpl', 'lgpl-3.0', 'mpl', 'mpl-2.0']);

export const recordPath = (projectDir, featureId) => recordFile(projectDir, featureId);

export function defaultFeatureId(need, now) {
  return `${slug(need, 40) || 'feature'}-${new Date(now).toISOString().slice(0, 10)}`;
}

/** A path as shown in the record: relative to the project when inside it, otherwise just the file name. */
export function shownPath(ref, projectDir) {
  const rel = path.relative(projectDir, ref);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : path.basename(ref);
}

/**
 * The stable id of a hit: a shelf module's id (as a slug), the id of an earlier feature, or for a file of your own work
 * the slug of its project-relative path plus a short hash of its full path (so equal names in different places differ).
 */
export function hitId(hit, projectDir) {
  if (hit.source === 'shelf') return slug(hit.ref, 80) || slug(hit.name, 80) || 'module';
  if (hit.kind === 'feature' || hit.isFeature) return `feature-${slug(hit.name.replace(/^Earlier feature /, ''), 60) || 'record'}`;
  const h = crypto.createHash('sha256').update(String(hit.ref)).digest('hex').slice(0, 6);
  return `${slug(shownPath(hit.ref, projectDir), 60) || 'file'}-${h}`;
}

function licenceRisk(licence) {
  const l = String(licence || '').toLowerCase();
  if (PERMISSIVE.has(l)) return 'none';
  if (COPYLEFT.has(l)) return 'copyleft';
  return 'unknown';
}

/** found items for every hit, with fit and gap from the developer's choice (choice null: not decided yet). */
function foundLists(hits, choice, index, gapText, projectDir) {
  const internal = [];
  const oss = [];
  hits.forEach((h, i) => {
    const chosen = choice !== null && choice !== 'build' && i + 1 === index;
    let fit = 'none'; // the template allows full, partial or none; before the choice nothing fits yet
    let gap = 'not yet chosen';
    if (choice !== null) {
      fit = chosen ? (choice === 'reuse' ? 'full' : 'partial') : 'none';
      gap = chosen ? (choice === 'reuse' ? 'none' : gapText || 'to be adapted') : 'not chosen by the developer';
    }
    if (h.source === 'shelf') {
      oss.push([
        `        - name: ${scalar(h.name)}`,
        `          url: ${scalar(h.url || 'unverified')}`,
        `          license: ${scalar(h.licence && h.licence !== 'unknown' ? h.licence : 'unknown')}`,
        `          license_risk: ${licenceRisk(h.licence)}`,
        `          latest_release: ${scalar(h.version && h.version !== 'unknown' ? h.version : 'unverified')}`,
        '          activity: unverified',
        '          docker: no',
        `          fit: ${fit}`,
        `          gap: ${scalar(gap)}`,
      ]);
    } else {
      internal.push([
        `        - name: ${scalar(h.name)}`,
        `          where: ${scalar(shownPath(h.ref, projectDir))}`,
        `          fit: ${fit}`,
        `          gap: ${scalar(gap)}`,
      ]);
    }
  });
  const section = (name, items) => (items.length === 0 ? [`      ${name}: []`] : [`      ${name}:`, ...items.flat()]);
  return ['    found:', ...section('internal', internal), ...section('oss', oss), '      service: []'];
}

function reasonFor({ choice, hits, chosenHit, why }) {
  if (choice === null) return 'no choice recorded yet; the developer has not decided';
  if (choice === 'reuse') return `the developer chose to reuse ${chosenHit.name} as it is`;
  if (choice === 'adapt') return `the developer chose to adapt ${chosenHit.name}${why ? `: ${oneLine(why, 400)}` : ''}`;
  if (why) return oneLine(why, 600);
  return hits.length === 0 ? 'nothing exists that matches; the developer chose to build' : 'none of the listed hits fit; the developer chose to build';
}

/** The capability ids of a list of hits plus the ids given for the need: unique, in order. */
export function idsOf(hits, given = []) {
  const out = [];
  for (const id of [...(Array.isArray(given) ? given : []), ...hits.flatMap((h) => (Array.isArray(h.capabilities) ? h.capabilities : []))]) if (!out.includes(id)) out.push(id);
  return out;
}

const flow = (ids) => `[${ids.join(', ')}]`;

/** The lines of one capability block (indent 2 for the dash). choice null = created at the start, nothing chosen. */
export function renderCapability({ need, hits, choice = null, index, why, projectDir, capabilityIds = [] }) {
  const cleanNeed = oneLine(need);
  const id = slug(cleanNeed, 48) || 'capability';
  const terms = meaningful([...new Set(tokenize(cleanNeed))]).slice(0, MAX_SEARCH_TERMS); // stop words (the, and, it) are not search terms
  const chosenHit = choice === 'reuse' || choice === 'adapt' ? hits[index - 1] : null;
  // the template's values: reuse-internal for your own work, adopt (as it is) or wrap (adapted) for a free-shelf module
  const rec = choice === null ? 'pending' : choice === 'build' ? 'build' : chosenHit.source === 'shelf' ? (choice === 'reuse' ? 'adopt' : 'wrap') : 'reuse-internal';
  const lines = [
    `  - id: ${id}`,
    '    need: >-',
    `      ${cleanNeed || 'unknown'}`,
    '    ac_ids: []',
    ...foundLists(hits, choice, index, choice === 'adapt' ? oneLine(why || '', 400) : '', projectDir),
    `    search_terms: [${terms.join(', ')}]`,
    `    recommendation: ${rec}`,
    `    choice: ${choice === null ? 'pending' : chosenHit ? scalar(chosenHit.name) : 'build'}`,
    '    why: >-',
    `      ${reasonFor({ choice, hits, chosenHit, why })}`,
    '    product_opportunity: unclear',
    // nothing found: the row says so, with outcome build; the choice itself stays the person's
    ...(hits.length === 0 && choice === null ? ['    outcome: build'] : []),
  ];
  return { id, lines };
}

/** The module_candidates entries (one per hit). Recommendation: pending before the choice, then reuse|adopt|wrap|build. */
export function renderCandidates({ hits, choice = null, index, projectDir }) {
  return hits.map((h, i) => {
    const chosen = choice === 'reuse' || choice === 'adapt' ? i + 1 === index : false;
    let rec = 'pending';
    let confirmation = 'unconfirmed';
    if (choice !== null) {
      if (chosen) {
        rec = h.source === 'shelf' ? (choice === 'reuse' ? 'adopt' : 'wrap') : 'reuse';
        confirmation = 'already-exists';
      } else rec = 'build';
    }
    const id = hitId(h, projectDir);
    return {
      id,
      lines: [
        `  - id: ${id}`,
        `    part: ${scalar(h.name)}`,
        '    why_reusable: >-',
        `      ${oneLine(h.what || `listed by the NeverTwice check as ${h.kind || 'a match'}`, 300) || 'listed by the NeverTwice check'}`,
        `    covered_by: ${scalar(id)}`, // the hit's own id: the hub counts only covered_by: none as a new module
        `    capabilities: ${flow(Array.isArray(h.capabilities) ? h.capabilities : [])}`,
        `    recommendation: ${rec}`,
        `    confirmation: ${confirmation}`,
      ],
    };
  });
}

export function renderNewRecord({ featureId, now, capLines, candLines }) {
  return [
    `# NeverTwice reuse record: one capability per need, one module candidate per hit, and the developer's choice.`,
    `# Same shape as the reuse-scan template; the choice is written only by the developer's choose command.`,
    `feature_id: ${featureId}`,
    `date: ${new Date(now).toISOString().slice(0, 10)}`,
    'by: implementer',
    'capabilities:',
    ...capLines,
    'integrations: []',
    ...(candLines.length ? ['module_candidates:', ...candLines] : ['module_candidates: []']),
    '',
  ].join('\n');
}

/**
 * Insert or replace blocks (by id) in a top-level list of an existing record text; everything else is kept as it was.
 * A missing list is appended (module_candidates) or refused (capabilities, via strict).
 */
export function upsertList(text, key, items, { strict = false } = {}) {
  let loc;
  try {
    loc = locateList(text, key);
  } catch (e) {
    if (strict) throw e;
    const lines = text.split('\n');
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    return [...lines, `${key}:`, ...items.flatMap((i) => i.lines), ''].join('\n');
  }
  let { lines } = loc;
  let { capLine, capEnd, blocks } = loc;
  if (lines[capLine] === `${key}: []`) {
    lines = [...lines.slice(0, capLine), `${key}:`, ...lines.slice(capLine + 1)];
  }
  for (const item of items) {
    const same = blocks.find((b) => b.id === item.id);
    if (same) {
      lines = [...lines.slice(0, same.start), ...item.lines, ...lines.slice(same.end)];
    } else {
      let last = capEnd;
      while (last > capLine + 1 && (lines[last - 1].trim() === '' || lines[last - 1].trim()[0] === '#')) last--;
      lines = [...lines.slice(0, last), ...item.lines, ...lines.slice(last)];
    }
    const next = locateList(lines.join('\n'), key);
    ({ capLine, capEnd, blocks } = next);
  }
  return lines.join('\n');
}

export function upsertCapability(text, cap) {
  return upsertList(text, 'capabilities', [cap], { strict: true });
}

function persist(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, text.endsWith('\n') ? text : `${text}\n`);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* nothing to remove */ }
    // NB-6: one plain line, never a stack trace (a read-only record folder, a full disk, a folder in the way)
    throw new RecordError(`the reuse record cannot be written (${e && e.code ? e.code : 'write failed'}): the folder ${path.basename(path.dirname(file))} may be read-only or full; nothing was changed`);
  }
}

function write({ projectDir, featureId, need, hits, choice, index, why, now, capabilityIds = [] }) {
  if (!isKebab(featureId)) throw new RecordError('feature id must be lowercase letters, digits and single dashes');
  const bad = checkCapabilityIds(idsOf(hits, capabilityIds));
  if (!bad.ok) throw new RecordError(`unknown capability id: ${String(bad.unknown[0])}`); // refused, naming the id
  const cap = renderCapability({ need, hits, choice, index, why, projectDir, capabilityIds });
  const cands = renderCandidates({ hits, choice, index, projectDir });
  const file = recordPath(projectDir, featureId);
  let existing = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (!e || e.code !== 'ENOENT') throw new RecordError('cannot read the reuse record; not changed');
  }
  let text;
  if (existing === null) text = renderNewRecord({ featureId, now, capLines: cap.lines, candLines: cands.flatMap((c) => c.lines) });
  else {
    text = upsertList(existing, 'capabilities', [cap], { strict: true });
    if (cands.length) text = upsertList(text, 'module_candidates', cands);
  }
  persist(file, text);
  return { path: file, featureId, capabilityId: cap.id, candidateIds: cands.map((c) => c.id), entries: Math.max(hits.length, 1) };
}

/** Start of the feature: the need and every hit, no choice recorded. */
export function createRecord({ projectDir, featureId, need, hits, now = Date.now(), capabilityIds = [] }) {
  return write({ projectDir, featureId, need, hits, choice: null, now, capabilityIds });
}

/** End of the feature: the developer's choice. Creates the record first when the start call never ran. */
export function applyChoice({ projectDir, featureId, need, hits, choice, index, why, now = Date.now(), capabilityIds = [] }) {
  if (!['reuse', 'adapt', 'build'].includes(choice)) throw new RecordError('choice must be reuse, adapt or build');
  return write({ projectDir, featureId, need, hits, choice, index, why, now, capabilityIds });
}

export const writeChoice = applyChoice;

/**
 * End of the feature: add `outcome` and `finished_at` to the capability block of this need. Nothing else in the file
 * changes, and the choice itself (recommendation, choice, found) is never touched here.
 */
export function finalizeCapability({ projectDir, featureId, capabilityId, outcome, now = Date.now() }) {
  if (!isKebab(featureId)) throw new RecordError('feature id must be lowercase letters, digits and single dashes');
  const file = recordPath(projectDir, featureId);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new RecordError('no reuse record found for this feature id');
  }
  const { lines, blocks } = locateList(text, 'capabilities');
  const b = blocks.find((x) => x.id === capabilityId);
  if (!b) throw new RecordError('the capability is not in the record');
  const kept = lines.slice(b.start, b.end).filter((l) => !l.startsWith('    outcome:') && !l.startsWith('    finished_at:'));
  let last = kept.length;
  while (last > 1 && (kept[last - 1].trim() === '' || kept[last - 1].trim()[0] === '#')) last--;
  const block = [...kept.slice(0, last), `    outcome: ${outcome}`, `    finished_at: ${new Date(now).toISOString().slice(0, 10)}`, ...kept.slice(last)];
  persist(file, [...lines.slice(0, b.start), ...block, ...lines.slice(b.end)].join('\n'));
  return { path: file };
}
