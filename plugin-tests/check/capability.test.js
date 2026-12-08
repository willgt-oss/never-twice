// The capability tier, the nine fields and the capability list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCheck, renderCheck, saveConfig } from '../../plugin/lib/check/index.js';
import { buildIndex } from '../../plugin/lib/search/indexer.js';
import { loadCapabilities, parseCapabilities, checkCapabilityIds, matchCapabilities, ID_PATTERN, CapabilityError } from '../../plugin/lib/capabilities/index.js';
import { createRecord, RecordError } from '../../plugin/lib/reuserecord/index.js';
import { PLUGIN_ROOT, NOW } from './env.js';
import { tmpDir, write, stubNetwork } from '../search/helpers.js';

const SEED = path.join(PLUGIN_ROOT, '..', '..', '..', 'spec', 'free-reuse-check', 'capabilities.seed.yaml');
const NEED = 'retry failed payment calls with exponential backoff';

const mod = (id, what, extra = {}) => ({ id, name: id, what, tested: 'tested', maintainer: 'someone', licence: 'Apache-2.0', author: 'someone', reuseReported: 3, sizeBytes: null, version: '1.0.0', capabilities: [], ...extra });

function world() {
  const root = tmpDir('nt-cap');
  const dataDir = tmpDir('nt-data');
  write(root, 'notes/unrelated.md', 'quarterly gardening notes about tomatoes');
  // one earlier reuse record of the project, found by the need's words
  write(root, '.never-twice/decisions/older.reuse.yaml', [
    'feature_id: older', 'date: 2026-11-01', 'by: implementer', 'capabilities:', '  - id: older-need', '    need: >-', `      ${NEED}`, '    recommendation: build', 'integrations: []', 'module_candidates: []', ''].join('\n'));
  saveConfig(dataDir, [root]);
  buildIndex({ folders: [root], dataDir });
  const shelf = {
    status: 'ok', ageText: 'last copied today', ageDays: 0,
    modules: [
      mod('by-keyword', 'failed payment calls exponential helper'),
      mod('by-exact', `how to ${NEED} in a client`),
      mod('by-capability', 'a small http wrapper', { capabilities: ['retry-with-backoff'], checks: 7, reference: true }),
      mod('matches-nothing', 'image resizer for thumbnails'),
    ],
  };
  return { root, dataDir, shelf };
}

test('capability match first, then the earlier record, then exact, then keyword; the non-match is left out; no model call', () => {
  const w = world();
  const net = stubNetwork();
  let r;
  try {
    r = runCheck({ need: NEED, config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: w.shelf, projectDir: w.root });
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
  const names = r.hits.map((h) => h.name);
  assert.equal(names[0], 'by-capability', 'the capability tier ranks first');
  assert.ok(names.includes('Earlier feature older'), 'the earlier reuse record is returned');
  assert.ok(names.indexOf('by-exact') < names.indexOf('by-keyword'), 'exact before keyword');
  assert.ok(!names.includes('matches-nothing'));
  const tiers = r.hits.map((h) => h.kind);
  assert.ok(tiers.indexOf('capability') < tiers.indexOf('feature') || !tiers.includes('feature'));
  assert.ok(tiers.lastIndexOf('capability') < tiers.indexOf('exact') && tiers.indexOf('exact') < tiers.indexOf('keyword'));
  assert.equal(r.topTier, 'capability');
});

test('an earlier record that carries a matched capability id is a capability hit, listed once', () => {
  const w = world();
  write(w.root, '.never-twice/decisions/withcap.reuse.yaml', ['feature_id: withcap', 'date: 2026-11-02', 'capabilities:', '  - id: x', '    need: >-', '      something else', 'module_candidates:', '  - id: m', '    capabilities: [retry-with-backoff]', ''].join('\n'));
  const r = runCheck({ need: 'retry', config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: w.shelf, projectDir: w.root });
  const hit = r.hits.filter((h) => h.name === 'Earlier feature withcap');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].kind, 'capability');
  assert.deepEqual(hit[0].capabilities, ['retry-with-backoff']);
});

test('a need worded with the alias "retry" ranks the entry with retry-with-backoff first, with no model call', () => {
  const w = world();
  const net = stubNetwork();
  let r;
  try {
    r = runCheck({ need: 'retry the upload', config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: w.shelf, projectDir: w.root });
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, []);
  assert.equal(r.hits[0].name, 'by-capability');
  assert.equal(r.hits[0].kind, 'capability');
  assert.ok(matchCapabilities('retry the upload').some((m) => m.id === 'retry-with-backoff' && m.via === 'alias'));
});

test('a need that matches no alias falls through to exact and keyword; passed ids count', () => {
  const w = world();
  const r = runCheck({ need: 'resizer for thumbnails', config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: w.shelf, projectDir: w.root });
  assert.deepEqual(r.capabilityIds, []);
  assert.equal(r.hits[0].name, 'matches-nothing');
  assert.notEqual(r.hits[0].kind, 'capability');
  // the ids the AI passes in are matched too
  const given = runCheck({ need: 'resizer for thumbnails', config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: w.shelf, projectDir: w.root, capabilityIds: ['retry-with-backoff'] });
  assert.equal(given.hits[0].name, 'by-capability');
  assert.deepEqual(given.capabilityIds, ['retry-with-backoff']);
});

test('a shelf hit renders all nine fields; a missing field shows unknown, never a guess', () => {
  const w = world();
  const r = runCheck({ need: NEED, config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: w.shelf, projectDir: w.root });
  const text = renderCheck(r);
  const block = text.split('\n\n').find((b) => b.includes('by-capability'));
  for (const label of ['What it does:', 'Capabilities: retry-with-backoff', 'Tested: tested', 'Maintained by:', 'Licence:', 'Author:', 'Reuse count:', 'What you get: 7 acceptance checks; reference implementation: yes', 'Cost to build it yourself:']) assert.ok(block.includes(label), label);
  // a package row with nothing known about checks and reference
  const bare = { status: 'ok', ageText: 'x', ageDays: 0, modules: [mod('bare-one', 'retry failed payment calls', { tested: 'unknown', maintainer: 'unknown', author: 'unknown', licence: 'unknown', reuseReported: null })] };
  const t2 = renderCheck(runCheck({ need: 'retry failed payment calls', config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: bare, projectDir: w.root }));
  assert.match(t2, /What you get: unknown/);
  assert.match(t2, /Capabilities: none listed/);
  assert.match(t2, /Reuse count: unknown/);
});

test('the check records no decision: candidates are listed and nothing says use this', () => {
  const w = world();
  const r = runCheck({ need: NEED, config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: w.shelf, projectDir: w.root });
  assert.equal(r.choice, null);
  assert.ok(r.hits.length > 0);
  assert.ok(!fs.existsSync(path.join(w.dataDir, 'last-receipt.json')));
  assert.match(renderCheck(r), /You decide, not the AI; nothing is recorded until you type one of/);
});

test('the capability list parses; ids are kebab and unique; five fields each; the plugin copy has the seed ids', () => {
  const list = loadCapabilities();
  assert.ok(list.length > 50);
  const seen = new Set();
  for (const c of list) {
    assert.match(c.id, ID_PATTERN);
    assert.ok(!seen.has(c.id), `unique ${c.id}`);
    seen.add(c.id);
    for (const k of ['id', 'name', 'meaning', 'aliases', 'group']) assert.ok(k in c, `${c.id} has ${k}`);
    assert.ok(Array.isArray(c.aliases) && typeof c.meaning === 'string' && c.meaning.length > 0);
  }
  if (fs.existsSync(SEED)) assert.deepEqual(list.map((c) => c.id), parseCapabilities(fs.readFileSync(SEED, 'utf8')).map((c) => c.id), 'same ids as the seed at this commit');
  // the reader fails closed
  assert.throws(() => parseCapabilities('version: 1\ncapabilities:\n  - id: Bad_Id\n    name: "x"\n    meaning: "m"\n    aliases: []\n    group: g\n'), CapabilityError);
  assert.throws(() => parseCapabilities('version: 1\ncapabilities:\n  - id: a-b\n    name: "x"\n    meaning: "m"\n    aliases: []\n    group: g\n  - id: a-b\n    name: "x"\n    meaning: "m"\n    aliases: []\n    group: g\n'), /twice/);
  assert.throws(() => parseCapabilities('version: 1\ncapabilities:\n  - id: a-b\n    name: "x"\n'), /lacks/);
});

test('the reuse record writer refuses an unknown capability id and names it; a known id is accepted', () => {
  const project = tmpDir('nt-project');
  const hit = (caps) => ({ source: 'shelf', ref: 'mod-a', name: 'Mod A', kind: 'capability', what: 'x', licence: 'MIT', version: '1.0.0', capabilities: caps });
  assert.throws(() => createRecord({ projectDir: project, featureId: 'f-one', need: 'n', hits: [hit(['not-on-the-list'])], now: NOW }), (e) => e instanceof RecordError && /not-on-the-list/.test(e.message));
  assert.ok(!fs.existsSync(path.join(project, '.willgt')), 'nothing was written');
  const ok = createRecord({ projectDir: project, featureId: 'f-one', need: 'n', hits: [hit(['retry-with-backoff'])], now: NOW });
  assert.match(fs.readFileSync(ok.path, 'utf8'), /capabilities: \[retry-with-backoff\]/);
  assert.deepEqual(checkCapabilityIds(['retry-with-backoff', 'nope']), { ok: false, unknown: ['nope'] });
});

test('the check\'s cost line for a package equals the receipt\'s tokens for the same row, and names the rule', async () => {
  const { buildReceipt } = await import('../../plugin/lib/receipt/receipt.js');
  const w = world();
  const rows = [
    mod('with-ref', 'retry helper for payments', { capabilities: ['retry-with-backoff'], files: [{ path: 'reference/src/a.js', size: 4000 }, { path: 'reference/tests/a.test.js', size: 900 }, { path: 'SPEC.md', size: 1200 }, { path: 'ac.feature', size: 400 }], reference: true }),
    mod('spec-only', 'retry spec for payments', { capabilities: ['retry-with-backoff'], files: [{ path: 'SPEC.md', size: 1200 }, { path: 'ac.feature', size: 400 }], reference: false }),
  ];
  const r = runCheck({ need: 'retry payments', config: { folders: [w.root] }, dataDir: w.dataDir, now: NOW, shelf: { status: 'ok', ageText: 'x', ageDays: 0, modules: rows }, projectDir: w.root });
  for (const row of rows) {
    const hit = r.hits.find((h) => h.name === row.id);
    const receipt = buildReceipt({ choice: 'reuse', hit: { source: 'shelf', ref: row.id, id: row.id, name: row.id, files: row.files, reference: row.reference }, priceList: null });
    assert.equal(hit.buildCost.tokens, receipt.tokensSaved, row.id);
    assert.ok(hit.buildCost.tokens > 0);
    assert.ok(hit.buildCost.method.startsWith(`rule ${receipt.rule}`), hit.buildCost.method);
    assert.ok(renderCheck(r).includes(`about ${receipt.tokensSaved} tokens (estimate: rule ${receipt.rule}`));
  }
  assert.equal(r.hits.find((h) => h.name === 'with-ref').buildCost.tokens, 1000, 'reference rule: 4000 bytes / 4, test files left out');
});
