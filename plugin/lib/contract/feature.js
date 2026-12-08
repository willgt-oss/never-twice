// The contract (the start call, the end call and the adapters). Three steps, each with one owner:
//   startFeature  the AI may call it: the check, and the reuse record with every hit and the choice `pending`.
//   applyChoice   only the developer's typed command calls it: sets the choice (reuse, adapt or build). No receipt.
//   endFeature    the AI may call it: reads the RECORDED choice, finalises the record, makes the receipt.
//                 It takes the outcome from the record, never from its caller, and can never set or alter the choice.
// Adapters (one per AI tool) call only this module. Local only: no network, no model call.

import fs from 'node:fs';
import path from 'node:path';
import { buildIndex } from '../search/indexer.js';
import { runCheck, loadConfig } from '../check/check.js';
import { renderCheck } from '../check/render.js';
import { outbox } from '../counters/payload.js';
import { buildReceipt, renderReceipt, loadLastReceipt, receiptEventPayload } from '../receipt/receipt.js';
import { writeEvent, needKey } from '../events/index.js';
import { checkCapabilityIds } from '../capabilities/index.js';
import { saveCurrentFeature, readGuardSetting, findProjectDir, unsupportedLine } from './guardstate.js';
import { recordChoice, ChooseError } from '../choose/record.js';
import { createRecord, finalizeCapability, parseEntries, recordPath, defaultFeatureId, isKebab, slug, RecordError } from '../reuserecord/index.js';
import { migrateFlatScan } from '../reuserecord/migrate.js';
import { migrateProject } from './projectfiles.js';
import { saveLastCheck } from '../choose/lastcheck.js';
import { saveFeatureData, loadFeatureData } from './store.js';

export const NO_CHOICE_MESSAGE = 'no choice has been made: ask the person to run /never-twice:choose';
export const SETUP_LINE = 'type /never-twice:setup to choose what is read';
/** The result when no folders are set: no search, no question. Names the current project folder and the setup command. */
export const setupHelp = (projectDir) => ['NeverTwice has no folders yet.', `Current project folder: ${projectDir}`, SETUP_LINE].join('\n');
export const SETUP_HELP = setupHelp('<the current project folder>');

const OUTCOMES = new Set(['reuse', 'adapt', 'build']);

/** Is the record of this feature id finished (its end step ran)? A missing record is not. */
function isFinished(projectDir, id) {
  try {
    return /^ {4}finished_at:/m.test(fs.readFileSync(recordPath(projectDir, id), 'utf8'));
  } catch {
    return false;
  }
}

/**
 * The feature id for a start that was given none: the id made from the need and the day, unless that feature is already
 * finished: then the next free one (`<id>-2`, `<id>-3` ...), so a new check after an end starts a new feature. A feature still in
 * progress keeps its id (the start is idempotent). An id given by the caller is never changed.
 */
function openFeatureId(projectDir, base) {
  if (!isFinished(projectDir, base)) return base;
  for (let n = 2; n < 1000; n++) {
    const cand = `${base}-${n}`;
    if (!isFinished(projectDir, cand)) return cand;
  }
  return base;
}

/** A path for the screen: relative to the project folder; for a file elsewhere, the folder you listed plus the path below it. */
export function displayPath(ref, projectDir, folders = []) {
  const rel = path.relative(projectDir, ref);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  for (const f of folders) {
    const r = path.relative(f, ref);
    if (r && !r.startsWith('..') && !path.isAbsolute(r)) return `${path.basename(f)}/${r}`;
  }
  return path.basename(ref);
}

/**
 * Start of the feature. Input: the one-line description and the project folder.
 * @returns {{ ok: true, featureId, need, hits, nothingFound, recordPath, text, result } | { ok: false, error: string, text: string }}
 */
export function startFeature({ description, projectDir, dataDir, now = Date.now(), featureId, capabilityIds = [], actorType = 'tool', shelf }) {
  const need = typeof description === 'string' ? description.trim() : '';
  if (!need) return { ok: false, error: 'no need given', text: 'NeverTwice check: no need given: say in one line what the feature must do' };
  const config = loadConfig(dataDir);
  if (!config || config.folders.length === 0) return { ok: false, error: 'not set up', text: setupHelp(projectDir) };
  const capCheck = checkCapabilityIds(capabilityIds);
  if (!capCheck.ok) return { ok: false, error: `unknown capability id: ${String(capCheck.unknown[0])}`, text: `NeverTwice check: unknown capability id: ${String(capCheck.unknown[0])} (the ids are listed in lib/capabilities/capabilities.yaml)` };
  const id = featureId || openFeatureId(projectDir, defaultFeatureId(need, now));
  if (!isKebab(id)) return { ok: false, error: 'bad feature id', text: 'The feature id must be lowercase letters, digits and single dashes.' };

  const moved = migrateProject(projectDir); // the first write of a project: the old records and settings move once
  buildIndex({ folders: config.folders, dataDir });
  const result = runCheck({ need, config, dataDir, now, shelf, capabilityIds, projectDir, featureId: id });
  for (const h of result.hits) if (h.source === 'own') h.where = displayPath(h.ref, projectDir, config.folders); // shown as a project-relative path, not the full local path
  const movedText = moved.lines.length ? `\n\n${moved.lines.join('\n')}` : ''; // what a move or an ignored old record said must reach the person on every way out
  if (result.error) return { ok: false, error: result.error, text: `${renderCheck(result)}${movedText}` };

  saveLastCheck(dataDir, result, now, { featureId: id, projectDir }); // the list the developer will choose from; not a decision
  saveFeatureData(dataDir, id, { need: result.need, hits: result.hits, projectDir, now, capabilityIds: result.capabilityIds });

  // the record: every hit, every choice pending. A choice already recorded for this need is never reset by a second check.
  let kept = false;
  const file = recordPath(projectDir, id);
  try {
    const existing = parseEntries(fs.readFileSync(file, 'utf8')).find((c) => c.id === (slug(result.need, 48) || 'capability'));
    kept = Boolean(existing && existing.recommendation && existing.recommendation !== 'pending');
  } catch {
    kept = false;
  }
  if (!kept) {
    try {
      createRecord({ projectDir, featureId: id, need: result.need, hits: result.hits, now, capabilityIds: result.capabilityIds });
    } catch (e) {
      if (e instanceof RecordError) return { ok: false, error: e.message, text: `${renderCheck(result)}\n\nThe reuse record could not be created: ${e.message}${movedText}` };
      throw e;
    }
  }
  // the check ran for this feature: the guard's note, and the one event (also with zero hits); a repeat of the same feature writes nothing
  saveCurrentFeature(dataDir, findProjectDir(projectDir), id, now, projectDir);
  writeEvent('reuse_check.completed', { need_key: needKey(result.need), hit_count: result.hits.length, top_tier: result.topTier, shelf_age_days: Number.isInteger(result.shelf.ageDays) ? result.shelf.ageDays : null, capability_ids: result.capabilityIds }, { dataDir, now, actorType, idempotencyKey: `${id}:reuse_check.completed` });
  const setting = readGuardSetting(findProjectDir(projectDir));
  const footer = [
    '',
    `Feature id: ${id}`,
    `Reuse record: ${file} (${kept ? 'a choice is already recorded for this need' : 'no choice recorded yet'})`,
    ...(setting.unsupported ? [unsupportedLine(setting.unsupported)] : []),
    ...(setting.note ? [setting.note] : []),
    ...(moved.lines.length ? ['', ...moved.lines] : []),
  ].join('\n');
  return { ok: true, featureId: id, need: result.need, hits: result.hits, nothingFound: result.nothingFound, capabilityIds: result.capabilityIds, recordPath: file, text: `${renderCheck(result)}${footer}`, result };
}

/**
 * The developer's choice, typed by the person (the adapter's user-only command). Sets the choice in the record. No receipt.
 * @returns {{ ok: true, featureId, recordPath, notes: string[], text } | { ok: false, error: string }}
 */
export function applyChoice({ featureId, projectDir, dataDir, outcome, index, why, now = Date.now() }) {
  if (!OUTCOMES.has(outcome)) return { ok: false, error: 'choice must be reuse, adapt or build' };
  const id = featureId;
  const data = id ? loadFeatureData(dataDir, id) : null;
  const notes = [...migrateProject(projectDir).lines]; // the first call that touches the project moves the older files and says what it ignored, whatever the call then does
  if (!data) return { ok: false, error: ['There is no check to choose from yet. Run the check first (the AI runs it when you start a feature), then choose.', ...notes].join('\n') };
  const mig = migrateFlatScan({ projectDir, now });
  if (mig.migrated) notes.push(`Your old .never-twice/reuse-scan.yaml was moved into ${mig.path} (${mig.capabilities} capabilit${mig.capabilities === 1 ? 'y' : 'ies'}); the old file is kept as reuse-scan.yaml.migrated.`);
  else if (mig.reason) notes.push(`Note: ${mig.reason}.`);
  let done;
  try {
    done = recordChoice({ projectDir, need: data.need, hits: data.hits, choice: outcome, index, featureId: id, why, now });
  } catch (e) {
    if (e instanceof ChooseError) return { ok: false, error: notes.length ? `${e.message}\n${notes.join('\n')}` : e.message };
    throw e;
  }
  const hit = outcome === 'build' ? null : data.hits[index - 1];
  writeChoiceEvents({ dataDir, featureId: id, need: data.need, outcome, hit, index, now });
  return { ok: true, featureId: id, need: data.need, hits: data.hits, recordPath: done.path, entries: done.entries, notes };
}

const packageIdOf = (hit) => (hit && hit.source === 'shelf' && typeof hit.ref === 'string' && /^[A-Za-z0-9._:@-]{1,120}$/.test(hit.ref) ? hit.ref : null);
const versionOf = (hit) => (hit && typeof hit.version === 'string' && hit.version !== 'unknown' && /^[A-Za-z0-9._:@+-]{1,120}$/.test(hit.version) ? hit.version : null);

/** The events of the person's choice: reuse_check.choice_recorded, and module.reused for reuse or adapt. The counters read them. */
function writeChoiceEvents({ dataDir, featureId, need, outcome, hit, index, now }) {
  const key = needKey(need);
  const source = outcome === 'build' || !hit ? 'none' : hit.source === 'shelf' ? 'shelf' : 'own';
  writeEvent('reuse_check.choice_recorded', { need_key: key, outcome, source, package_id: packageIdOf(hit), version: versionOf(hit) }, { dataDir, now, actorType: 'human', idempotencyKey: `${featureId}:reuse_check.choice_recorded:${outcome}:${index || 0}` });
  if (outcome !== 'build' && hit) writeEvent('module.reused', { need_key: key, source: source === 'shelf' ? 'shelf' : 'own', package_id: packageIdOf(hit), version: versionOf(hit) }, { dataDir, now, actorType: 'human', idempotencyKey: `${featureId}:module.reused:${source}:${packageIdOf(hit) || 'own'}` });
}

function chosenFrom(cap) {
  if (cap.recommendation === 'build') return { outcome: 'build', hit: null };
  const hit = cap.found.find((f) => f.fit === 'full' || f.fit === 'partial');
  if (!hit) return null;
  return { outcome: hit.fit === 'full' ? 'reuse' : 'adapt', hit };
}

/** A stored hit as buildReceipt reads it: a shelf package keeps its id, files and reference flag. */
function receiptHit(h) {
  if (h.source !== 'shelf') return h;
  return { ...h, id: h.ref, ...(Array.isArray(h.files) ? { files: h.files } : {}), ...(typeof h.reference === 'boolean' ? { reference: h.reference } : {}) };
}

/**
 * End of the feature. Input: the feature id (and where it lives). The outcome is read from the recorded choice;
 * any outcome passed in by the caller is ignored.
 * @returns {{ ok: true, featureId, outcome, receipt, receiptText, recordPath, publishOffer: null, text } | { ok: false, error: string, text: string }}
 */
export function endFeature({ featureId, projectDir, dataDir, now = Date.now(), actorType = 'tool' }) {
  let movedLines = [];
  const refuse = (error) => ({ ok: false, error, text: `NeverTwice end: ${error}${movedLines.length ? `\n\n${movedLines.join('\n')}` : ''}` });
  if (!isKebab(featureId)) return refuse('give the feature id the check printed');
  const movedAtEnd = migrateProject(projectDir);
  movedLines = movedAtEnd.lines; // said on every way out of this call, the refusals too
  const file = recordPath(projectDir, featureId);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return refuse(`no reuse record found for feature id ${featureId}`);
  }
  let caps;
  try {
    caps = parseEntries(text);
  } catch (e) {
    return refuse(`the reuse record cannot be read (${e.message})`);
  }
  const data = loadFeatureData(dataDir, featureId);
  const wanted = data ? slug(data.need, 48) || 'capability' : null;
  const cap = wanted ? caps.find((c) => c.id === wanted) : caps.length === 1 ? caps[0] : null;
  if (!cap) return refuse('the record has no capability for this feature');
  if (cap.recommendation === 'pending' || !cap.recommendation) return refuse(NO_CHOICE_MESSAGE);
  const chosen = chosenFrom(cap);
  if (!chosen) return refuse('the recorded choice cannot be read; ask the person to run /never-twice:choose again');

  try {
    finalizeCapability({ projectDir, featureId, capabilityId: cap.id, outcome: chosen.outcome, now });
  } catch (e) {
    if (e instanceof RecordError) return refuse(e.message);
    throw e;
  }
  const lines = [`Feature finished: ${featureId} (outcome: ${chosen.outcome}, from the choice recorded by the person)`];
  let receipt = null;
  const key = needKey(data ? data.need : cap.need);
  if (chosen.outcome === 'build') {
    lines.push('No savings receipt: you built it new.');
    writeEvent('reuse_check.feature_ended', { need_key: key, outcome: 'build', receipt_kind: 'not_measured', tokens: null, money_micros: null, method_id: null }, { dataDir, now, actorType, idempotencyKey: `${featureId}:reuse_check.feature_ended:build` });
  } else {
    const known = data ? data.hits.find((h) => h.name === chosen.hit.name) : null;
    const hit = known ? receiptHit(known) : { source: chosen.hit.section === 'oss' ? 'shelf' : 'own', ref: chosen.hit.where || chosen.hit.name, name: chosen.hit.name, sizeBytes: null };
    receipt = buildReceipt({ choice: chosen.outcome, hit, now });
    // module.reused first (idempotent: the choice wrote it already), so the receipt can be read back from the log
    const src = hit.source === 'shelf' ? 'shelf' : 'own';
    writeEvent('module.reused', { need_key: key, source: src, package_id: packageIdOf(hit), version: versionOf(known) }, { dataDir, now, actorType: 'human', idempotencyKey: `${featureId}:module.reused:${src}:${packageIdOf(hit) || 'own'}` });
    const w = writeEvent('reuse_check.feature_ended', receiptEventPayload(key, receipt), { dataDir, now, actorType, idempotencyKey: `${featureId}:reuse_check.feature_ended:${chosen.outcome}:${packageIdOf(known) || 'own'}` });
    const fromLog = w.written ? loadLastReceipt(dataDir) : null; // the printed receipt is the one the receipt command reads from the log
    lines.push('', renderReceipt(fromLog || receipt));
    if (outbox({ dataDir, event: 'reuse', receipt }).length > 0) lines.push('', 'You turned sharing on, but sending does not exist in this version: nothing was sent.');
  }
  if (movedAtEnd.lines.length) lines.push('', ...movedAtEnd.lines);
  return { ok: true, featureId, outcome: chosen.outcome, receipt, recordPath: file, publishOffer: null, text: lines.join('\n') };
}
