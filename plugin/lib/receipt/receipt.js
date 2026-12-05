// Savings receipt after a reuse or adapt. Every figure is an estimate and says so;
// a figure that cannot be computed is the words "not measured", never a guess.
// Local only: no network, no model call.

import fs from 'node:fs';
import path from 'node:path';
import { buildCost } from '../check/check.js';
import { cleanLine, MAX_FIELD } from '../shelf/sanitize.js';
import { readEvents, hasEventLog } from '../events/log.js';

export const NOT_MEASURED = 'not measured';
export const LAST_RECEIPT_FILE = 'last-receipt.json';

/** The shipped example price list (raw), or null when unreadable. */
export function loadPriceList() {
  try {
    return JSON.parse(fs.readFileSync(new URL('./prices.json', import.meta.url), 'utf8'));
  } catch {
    return null;
  }
}

/** Returns { asOf, label, model, usdPerMillion } or null when the list has no usable price. */
export function validatePriceList(list) {
  if (!list || typeof list !== 'object' || !Array.isArray(list.models)) return null;
  const m = list.models.find((x) => x && typeof x.name === 'string' && typeof x.usdPerMillionOutputTokens === 'number' && Number.isFinite(x.usdPerMillionOutputTokens) && x.usdPerMillionOutputTokens > 0);
  if (!m || typeof list.asOf !== 'string' || Number.isNaN(Date.parse(list.asOf))) return null;
  return { asOf: list.asOf, label: typeof list.label === 'string' ? list.label : '', model: m.name, usdPerMillion: m.usdPerMillionOutputTokens };
}

// Only code gives a savings figure: reusing a document or a spec does not save the tokens of writing it as code.
export const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.kt', '.kts', '.py', '.sh', '.sql', '.css']);
export const DOC_EXT = new Set(['.md', '.txt', '.yaml', '.yml', '.json', '.toml', '.html']);
export const NOT_CODE_TEXT = 'a document is not code, so no token figure is claimed';

/** True when the hit is code: an own file with a code extension, or a shelf module (a shelf entry is a module, named without an extension). */
export function isCodeHit(hit) {
  const shelf = isPackageRow(hit);
  const name = String(shelf ? hit.name || '' : hit.ref || hit.name || '');
  const ext = path.extname(name).toLowerCase();
  if (shelf) return !DOC_EXT.has(ext);
  return CODE_EXT.has(ext);
}

const day = (now) => new Date(now).toISOString().slice(0, 10);
const validBytes = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

export const SPEC_LABEL = 'what you would have had to write to specify and test it';
export const OWN_NAME = 'a module from your own past work';
const RULE_TEXT = {
  own: (b, t) => `module size ${b} bytes / 4 = ${t} tokens`,
  reference: (b, t, id) => `package ${id}, rule reference (reference implementation ${b} bytes / 4 = ${t} tokens)`,
  spec: (b, t, id) => `package ${id}, rule spec (acceptance checks and Interface section ${b} bytes / 4 = ${t} tokens)`,
  specfile: (b, t, id) => `package ${id}, rule spec (proxy: whole SPEC.md and ac.feature files ${b} bytes / 4 = ${t} tokens)`,
};

/**
 * The size rule of the receipt. Own code: its size. A package with a reference implementation: that size (`reference`).
 * A package without one: its acceptance checks and Interface section (`spec`). A shelf entry that carries only `sizeBytes` is its reference size.
 */
const isPackageRow = (hit) => hit.source === 'shelf' || Array.isArray(hit.files);
const fileSize = (f) => (f && typeof f.size === 'number' && Number.isFinite(f.size) && f.size > 0 ? f.size : 0);

/**
 * Sizes from a shelf index v2 package row (files[] of { path, size }). reference = the sum of the sizes of the files under
 * `reference/`, leaving out test files (a path with /tests/ or ending .test.js: they are not what you would have had to write
 * to get the module). spec = the whole files SPEC.md and ac.feature: the index holds no section sizes, so this is a labelled proxy
 * for "the acceptance checks and Interface section"; when `placedDir` (the folder `get` placed) is given, the real sections are measured.
 */
export function packageSizes(row) {
  const files = Array.isArray(row.files) ? row.files : [];
  let reference = 0;
  for (const f of files) {
    const pth = String((f && f.path) || '');
    if (pth.startsWith('reference/') && !pth.includes('/tests/') && !pth.endsWith('.test.js')) reference += fileSize(f);
  }
  let spec = 0;
  for (const f of files) if (f && (f.path === 'SPEC.md' || f.path === 'ac.feature')) spec += fileSize(f);
  let specSections = 0;
  if (typeof row.placedDir === 'string') {
    try {
      const text = fs.readFileSync(path.join(row.placedDir, 'SPEC.md'), 'utf8');
      const ls = text.split('\n');
      if (ls.length && ls[ls.length - 1] === '') ls.pop();
      let level = 0;
      let take = false;
      for (const l of ls) {
        const h = /^(#+)\s+(.*)$/.exec(l);
        if (h) {
          if (take && h[1].length <= level) take = false;
          if (!take && /(interface|acceptance)/i.test(h[2])) {
            take = true;
            level = h[1].length;
          }
        }
        if (take) specSections += Buffer.byteLength(`${l}\n`);
      }
    } catch {
      specSections = 0;
    }
  }
  return { reference, spec, specSections };
}

function sizeRule(hit, code) {
  if (!code) return { rule: null, bytes: null };
  if (Array.isArray(hit.files)) {
    const z = packageSizes(hit);
    if (z.reference > 0) return { rule: 'reference', bytes: z.reference };
    if (z.specSections > 0) return { rule: 'spec', bytes: z.specSections };
    if (z.spec > 0) return { rule: 'spec', bytes: z.spec, proxy: true };
    return { rule: null, bytes: null };
  }
  if (hit.source !== 'shelf') return validBytes(hit.sizeBytes) ? { rule: 'own', bytes: hit.sizeBytes } : { rule: null, bytes: null };
  if (validBytes(hit.referenceBytes)) return { rule: 'reference', bytes: hit.referenceBytes };
  if (validBytes(hit.specBytes)) return { rule: 'spec', bytes: hit.specBytes };
  if (validBytes(hit.sizeBytes)) return { rule: 'reference', bytes: hit.sizeBytes };
  return { rule: null, bytes: null };
}

/**
 * @param {{ choice: 'reuse'|'adapt', hit: { source: string, name: string, ref?: string, sizeBytes?: number|null, referenceBytes?: number|null, specBytes?: number|null }, now?: number, priceList?: object|null }} p
 */
export function buildReceipt({ choice, hit, now = Date.now(), priceList }) {
  const price = validatePriceList(priceList === undefined ? loadPriceList() : priceList);
  const code = isCodeHit(hit);
  const { rule, bytes, proxy } = sizeRule(hit, code);
  const cost = buildCost(bytes);
  const tokens = cost.tokens; // null when the size is unknown or the hit is not code
  let moneyUsd = null;
  let moneyMicros = null;
  let moneyWhy = '';
  if (tokens === null) moneyWhy = 'no tokens figure';
  else if (!price) moneyWhy = 'no price list';
  else {
    moneyUsd = (tokens * price.usdPerMillion) / 1e6;
    moneyMicros = Math.round(tokens * price.usdPerMillion);
  }
  const shelf = isPackageRow(hit);
  return {
    choice,
    module: { name: shelf ? cleanLine(hit.name, MAX_FIELD) : hit.name, source: shelf ? 'shelf' : hit.source, id: shelf ? hit.ref ?? hit.id ?? null : null },
    date: day(now),
    rule: tokens === null ? null : rule,
    proxy: tokens !== null && proxy === true,
    sizeBytes: tokens === null ? null : bytes,
    notCode: !code,
    tokensSaved: tokens,
    tokensNote: choice === 'adapt' ? 'estimate, before adaptation' : 'estimate',
    moneyUsd,
    moneyMicros,
    moneyWhy,
    price: price ? { asOf: price.asOf, model: price.model, usdPerMillion: price.usdPerMillion, label: price.label } : null,
  };
}

export function money(v) {
  return v < 1 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`;
}

function methodPart(r) {
  const id = r.module.source === 'shelf' ? cleanLine(r.module.id || r.module.name || 'unknown', MAX_FIELD) : null;
  if (r.tokensSaved !== null && RULE_TEXT[r.proxy ? 'specfile' : r.rule || 'own']) return RULE_TEXT[r.proxy ? 'specfile' : r.rule || 'own'](r.sizeBytes, r.tokensSaved, id);
  if (r.notCode) return 'not code: no figure';
  return id ? `package ${id}; module size: unknown` : 'module size: unknown';
}

export function renderReceipt(r) {
  const lines = ['Savings receipt', ''];
  const what = r.choice === 'adapt' ? 'adapting' : 'reusing';
  if (r.tokensSaved === null) lines.push(r.notCode ? `You chose ${what} ${r.module.name}. Saving: ${NOT_MEASURED} (${NOT_CODE_TEXT}).` : `You chose ${what} ${r.module.name}. Savings: ${NOT_MEASURED} (the module size is unknown, so no figure is given).`);
  else lines.push(`You saved about ${r.tokensSaved} tokens by ${what} ${r.module.name}${r.moneyUsd !== null ? `, about ${money(r.moneyUsd)}` : ''} (estimates).`);
  lines.push('');
  lines.push(`Tokens saved: ${r.tokensSaved === null ? (r.notCode ? `${NOT_MEASURED} (${NOT_CODE_TEXT})` : NOT_MEASURED) : `about ${r.tokensSaved} (${r.tokensNote})`}`);
  lines.push(`Money saved: ${r.moneyUsd === null ? `${NOT_MEASURED} (${r.moneyWhy})` : `about ${money(r.moneyUsd)} (estimate)`}`);
  lines.push(`Label: ${r.tokensSaved === null ? NOT_MEASURED : r.rule === 'spec' ? SPEC_LABEL : 'estimate'}`);
  const method = [methodPart(r)];
  method.push(r.price ? `price $${r.price.usdPerMillion} per 1,000,000 output tokens (${r.price.model}), price list of ${r.price.asOf}` : 'price list: none');
  lines.push(`Method: ${method.join('; ')}.`);
  if (r.price && /example/i.test(r.price.label)) lines.push(`Price list: ${r.price.label}`);
  lines.push(`Module: ${r.module.name} (${r.module.source === 'shelf' ? 'free shelf' : 'your own work'}), ${r.date}`);
  lines.push('');
  lines.push('Sharing is yours to decide: type /never-twice:share to print a text you can copy. Nothing leaves your machine.');
  return lines.join('\n');
}

const looksLikePath = (s) => s.includes('/') || s.includes('\\') || s.includes('..') || /^[A-Za-z]:/.test(s);

/**
 * Text for the developer to copy. Module name (shelf modules only), figures and date. No paths, file names or code.
 * Own-work modules are never named: their name is a private file name.
 */
export function shareText(r) {
  const name = r.module.source === 'shelf' && !looksLikePath(r.module.name) ? cleanLine(r.module.name, MAX_FIELD) : r.module.source === 'shelf' ? 'a shelf module' : 'a module from my own past work';
  const parts = [];
  const verb = r.choice === 'adapt' ? 'adapted' : 'reused';
  if (r.tokensSaved === null) parts.push(r.notCode ? `I ${verb} ${name}. Saving: ${NOT_MEASURED} (${NOT_CODE_TEXT}).` : `I ${verb} ${name}. Savings: ${NOT_MEASURED}.`);
  else {
    parts.push(`I ${verb} ${name} and saved about ${r.tokensSaved} tokens (estimate)${r.moneyUsd !== null ? `, about ${money(r.moneyUsd)} (estimate)` : `, money saved ${NOT_MEASURED}`}.`);
  }
  parts.push(`Date: ${r.date}.${r.price ? ` Price list of ${r.price.asOf}.` : ''}`);
  return parts.join(' ');
}

export function saveLastReceipt(dataDir, receipt) {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, LAST_RECEIPT_FILE);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(receipt, null, 2));
  fs.renameSync(tmp, target);
}

// ---- the receipt in the event log  ----
// The reuse_check.feature_ended line holds tokens, money_micros (price per million x tokens, so the price is recoverable) and
// method_id = <rule>:<bytes>:<price model>@<price-list date>   rule: own | reference | spec | specfile (proxy) | unknown | notcode; "none@none" with no price list.
// The module is read from the module.reused line of the same need_key. No path, file name or code is ever in the log.

const METHOD_RE = /^(own|reference|spec|specfile|unknown|notcode):(\d+):([A-Za-z0-9._-]+)@(\d{4}-\d{2}-\d{2}|none)$/;

/** The payload of a reuse_check.feature_ended event, made from a receipt of buildReceipt. */
export function receiptEventPayload(needKeyValue, receipt) {
  const rule = receipt.notCode ? 'notcode' : receipt.tokensSaved === null ? 'unknown' : receipt.proxy ? 'specfile' : receipt.rule || 'own';
  const model = receipt.price ? String(receipt.price.model).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64) || 'none' : 'none';
  const asOf = receipt.price && /^\d{4}-\d{2}-\d{2}$/.test(receipt.price.asOf) ? receipt.price.asOf : 'none';
  const known = receipt.tokensSaved !== null;
  return {
    need_key: needKeyValue,
    outcome: receipt.choice,
    receipt_kind: known ? 'estimate' : 'not_measured',
    tokens: known ? receipt.tokensSaved : null,
    money_micros: known && receipt.moneyMicros !== null && receipt.moneyMicros !== undefined ? receipt.moneyMicros : null,
    method_id: `${rule}:${known && receipt.sizeBytes ? Math.round(receipt.sizeBytes) : 0}:${model === 'none' || asOf === 'none' ? 'none@none' : `${model}@${asOf}`}`,
  };
}

/**
 * The receipt of the LAST reuse_check.feature_ended event with outcome reuse or adapt (events as returned by readEvents), or null.
 * The same object buildReceipt makes, so renderReceipt and shareText work on it.
 */
export function buildReceiptFromEvents(events) {
  const list = Array.isArray(events) ? events : [];
  let i = list.length - 1;
  while (i >= 0 && !(list[i] && list[i].kind === 'reuse_check.feature_ended' && list[i].payload && (list[i].payload.outcome === 'reuse' || list[i].payload.outcome === 'adapt'))) i -= 1;
  if (i < 0) return null;
  const ended = list[i];
  const p = ended.payload;
  let reused = null;
  for (let j = i - 1; j >= 0 && !reused; j -= 1) if (list[j].kind === 'module.reused' && list[j].payload.need_key === p.need_key) reused = list[j].payload;
  const m = METHOD_RE.exec(p.method_id || '');
  const rule = m ? m[1] : null;
  const tokens = p.tokens === null || p.tokens === undefined ? null : p.tokens;
  let price = null;
  if (m && m[3] !== 'none' && m[4] !== 'none' && tokens !== null && tokens > 0 && p.money_micros !== null && p.money_micros !== undefined) {
    const shipped = validatePriceList(loadPriceList());
    price = { asOf: m[4], model: m[3], usdPerMillion: p.money_micros / tokens, label: shipped && shipped.asOf === m[4] && shipped.model === m[3] ? shipped.label : '' };
  } else if (m && m[3] !== 'none' && m[4] !== 'none') {
    const shipped = validatePriceList(loadPriceList());
    if (shipped && shipped.asOf === m[4] && shipped.model === m[3]) price = { asOf: shipped.asOf, model: shipped.model, usdPerMillion: shipped.usdPerMillion, label: shipped.label };
  }
  const shelf = reused ? reused.source === 'shelf' : rule === 'reference' || rule === 'spec' || rule === 'specfile';
  const id = shelf && reused && reused.package_id ? reused.package_id : null;
  const moneyUsd = p.money_micros === null || p.money_micros === undefined ? null : p.money_micros / 1e6;
  return {
    choice: p.outcome,
    module: { name: shelf ? id || 'a shelf module' : OWN_NAME, source: shelf ? 'shelf' : 'own', id },
    date: String(ended.occurred_at).slice(0, 10),
    rule: tokens === null ? null : rule === 'unknown' || rule === 'notcode' ? null : rule === 'specfile' ? 'spec' : rule,
    proxy: tokens !== null && rule === 'specfile',
    sizeBytes: tokens === null ? null : Number(m ? m[2] : 0) || null,
    notCode: rule === 'notcode',
    tokensSaved: tokens,
    tokensNote: p.outcome === 'adapt' ? 'estimate, before adaptation' : 'estimate',
    moneyUsd,
    moneyMicros: p.money_micros === undefined ? null : p.money_micros,
    moneyWhy: tokens === null ? 'no tokens figure' : moneyUsd === null ? 'no price list' : '',
    price,
    fromEvent: true,
  };
}

/** The last receipt: from the event log when it holds one (last-receipt.json is then rewritten as a cache), else the cache file. */
export function loadLastReceipt(dataDir) {
  if (hasEventLog(dataDir)) {
    const r = buildReceiptFromEvents(readEvents(dataDir));
    if (r) {
      try {
        saveLastReceipt(dataDir, r);
      } catch {
        /* a cache only */
      }
      return r;
    }
  }
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dataDir, LAST_RECEIPT_FILE), 'utf8'));
    if (r && r.module && typeof r.module.name === 'string' && typeof r.date === 'string') return r;
  } catch {
    /* none */
  }
  return null;
}
