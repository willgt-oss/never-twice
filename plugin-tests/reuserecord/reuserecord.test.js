// The reuse record (.never-twice/decisions/<feature_id>.reuse.yaml): shape, shared-reader view, two-phase writer, migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRecord, applyChoice, conformance, templateKeys, moduleCandidateIds, parseEntries, parseCandidates, locateCapabilities, hitId, recordPath, RecordError, migrateFlatScan } from '../../plugin/lib/reuserecord/index.js';
import { runCheck } from '../../plugin/lib/check/check.js';
import { buildIndex } from '../../plugin/lib/search/indexer.js';
import { checkBashCommand } from '../../plugin/lib/choose/guard.js';
import { runCheckFor, chooseIn, readRecord, recordFile, NOW } from '../choose/env.js';
import { tmpDir, write } from '../search/helpers.js';
import { here } from '../search/helpers.js';

const FIX = path.join(here, '..', 'reuserecord', 'fixtures');
const template = templateKeys(fs.readFileSync(path.join(FIX, 'template-reuse-scan.yaml'), 'utf8'));
const NEED = 'retry with exponential backoff';
const lastHits = (s) => JSON.parse(fs.readFileSync(path.join(s.dataDir, 'last-check.json'), 'utf8')).hits;

test('the written record conforms to the template shape and the shared reader returns exactly the fixture hit ids', () => {
  const s = runCheckFor(NEED);
  const hits = lastHits(s);
  assert.ok(hits.filter((h) => h.source === 'shelf').length >= 1, 'fixture has the matching shelf module among its hits'); // changed with the find threshold
  assert.equal(chooseIn(s, ['--from-command', 'adapt', '1']).code, 0);
  const text = fs.readFileSync(recordFile(s.cwd), 'utf8');
  assert.deepEqual(conformance(text, { topKeys: template.topKeys, capKeys: [...template.capKeys, 'choice', 'capabilities'] }), []);
  const ids = moduleCandidateIds(text);
  assert.deepEqual(ids, hits.map((h) => hitId(h, s.cwd)), 'exactly the hit ids, in order');
  for (const id of ['retry-helper']) assert.ok(ids.includes(id), id);
  // every top-level key of the file is a template key, and the template's required keys are there
  const top = text.split('\n').filter((l) => l && !l.startsWith(' ') && !l.startsWith('#')).map((l) => l.split(':')[0]);
  for (const k of top) assert.ok(template.topKeys.includes(k), `top-level key ${k} is in the template`);
  for (const k of ['feature_id', 'date', 'by', 'capabilities', 'integrations', 'module_candidates']) assert.ok(top.includes(k), k);
  // the template itself is the source of those keys
  assert.deepEqual(template.topKeys.slice().sort(), ['by', 'capabilities', 'date', 'feature_id', 'integrations', 'module_candidates']);
});

test('template shape checks: flow lists on one line, kind on its own line, kebab ids, unknown keys', () => {
  const ok = 'feature_id: a\ndate: 2026-01-01\ncapabilities:\n  - id: good-id\n    search_terms: [a, b]\n';
  assert.deepEqual(conformance(ok, template), []);
  assert.match(conformance(ok.replace('[a, b]', '[a,\n      b]'), template).join(), /flow list must sit on one line/);
  assert.match(conformance(`${ok}integrations:\n  - { id: x, kind: external-api }\n`, template).join(), /kind: must be on its own line/);
  assert.match(conformance(ok.replace('good-id', 'Bad_Id'), template).join(), /not kebab-case/);
  assert.match(conformance(`${ok}extra_key: 1\n`, template).join(), /unknown top-level key: extra_key/);
  assert.match(conformance('feature_id: a\ncapabilities:\n', template).join(), /missing top-level key: date/);
  assert.match(conformance('feature_id: a\ndate: x\ncapabilities:\n\t- id: tab\n', template).join(), /tab in its indent/);
});

test('two phases: the record exists at the start with every hit and no choice; the choice then updates the same file', () => {
  const s = runCheckFor(NEED);
  const hits = lastHits(s);
  const start = createRecord({ projectDir: s.cwd, featureId: 'my-feature', need: NEED, hits, now: NOW });
  const file = recordPath(s.cwd, 'my-feature');
  assert.equal(start.path, file);
  let text = fs.readFileSync(file, 'utf8');
  let caps = parseEntries(text);
  assert.deepEqual(moduleCandidateIds(text), hits.map((h) => hitId(h, s.cwd)));
  assert.equal(caps[0].recommendation, 'pending');
  assert.equal(caps[0].choice, 'pending');
  assert.match(caps[0].why, /no choice recorded yet/);
  assert.ok(caps[0].found.every((f) => f.fit === 'none' && f.gap === 'not yet chosen'), 'before the choice: fit none (the template allows full, partial, none)');
  assert.ok(parseCandidates(text).every((c) => c.recommendation === 'pending' && c.confirmation === 'unconfirmed'));
  assert.deepEqual(conformance(text, { topKeys: template.topKeys, capKeys: [...template.capKeys, 'choice', 'capabilities'] }), []);
  const mine = () => fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('my-feature'));
  assert.equal(mine().length, 1, 'startFeature-style creation writes exactly one record for this feature');

  const before = text;
  applyChoice({ projectDir: s.cwd, featureId: 'my-feature', need: NEED, hits, choice: 'reuse', index: 2, now: NOW });
  text = fs.readFileSync(file, 'utf8');
  assert.equal(mine().length, 1, 'the same file');
  assert.notEqual(text, before);
  caps = parseEntries(text);
  assert.equal(caps[0].recommendation, 'adopt', 'hit 2 is a free-shelf module chosen as it is');
  assert.deepEqual(moduleCandidateIds(text), hits.map((h) => hitId(h, s.cwd)), 'the ids do not change');
  assert.equal(parseCandidates(text).filter((c) => c.confirmation === 'already-exists').length, 1);
  assert.equal(text.split('\n').filter((l) => l.startsWith('feature_id:')).length, 1);
  assert.throws(() => applyChoice({ projectDir: s.cwd, featureId: 'my-feature', need: NEED, hits, choice: 'ship' }), RecordError);
});

test('no hits: the record starts pending with no module candidates, then build is recorded with a why', () => {
  const dir = tmpDir('nt-proj');
  createRecord({ projectDir: dir, featureId: 'empty-feature', need: 'something new', hits: [], now: NOW });
  let text = fs.readFileSync(recordPath(dir, 'empty-feature'), 'utf8');
  assert.deepEqual(moduleCandidateIds(text), []);
  assert.match(text, /^module_candidates: \[\]$/m);
  applyChoice({ projectDir: dir, featureId: 'empty-feature', need: 'something new', hits: [], choice: 'build', now: NOW });
  text = fs.readFileSync(recordPath(dir, 'empty-feature'), 'utf8');
  const cap = parseEntries(text)[0];
  assert.deepEqual([cap.recommendation, cap.choice], ['build', 'build']);
  assert.match(cap.why, /nothing exists that matches/);
});

test('hit ids are stable and unique: shelf ids, own files by relative path plus hash, earlier features', () => {
  const dir = '/work/proj';
  const a = { source: 'own', kind: 'exact', ref: '/work/proj/src/a/util.ts', name: 'util.ts' };
  const b = { source: 'own', kind: 'exact', ref: '/work/proj/src/b/util.ts', name: 'util.ts' };
  assert.notEqual(hitId(a, dir), hitId(b, dir));
  assert.equal(hitId(a, dir), hitId({ ...a }, dir));
  assert.match(hitId(a, dir), /^src-a-util-ts-[0-9a-f]{6}$/);
  assert.equal(hitId({ source: 'shelf', ref: 'rate-limiter', name: 'x' }, dir), 'rate-limiter');
  assert.equal(hitId({ source: 'shelf', ref: 'Retry helper', name: 'x' }, dir), 'retry-helper');
  assert.equal(hitId({ source: 'own', kind: 'feature', ref: '/x/f.reuse.yaml', name: 'Earlier feature my-feature' }, dir), 'feature-my-feature');
  assert.ok(!hitId(a, dir).includes('work'), 'the absolute path of the project does not leak into the id');
});

test('awkward text (colons, quotes, hashes, newlines, unicode, dashes) stays valid and round-trips through the reader', () => {
  const dir = tmpDir('nt-proj');
  const need = 'handle "retry: backoff" # not a comment\n- and a dash: é 日本';
  const hits = [{ source: 'own', kind: 'exact', ref: path.join(dir, 'a: b #c.ts'), name: 'a: b #c.ts', what: 'x: y\n- z' }, { source: 'shelf', kind: 'keyword', ref: 'odd-one', name: 'Odd: "name"', licence: 'GPL-3.0', version: '1.0: beta' }];
  applyChoice({ projectDir: dir, featureId: 'awkward', need, hits, choice: 'adapt', index: 2, why: 'change: the "thing" # now', now: NOW });
  const text = fs.readFileSync(recordPath(dir, 'awkward'), 'utf8');
  assert.deepEqual(conformance(text, { topKeys: template.topKeys, capKeys: [...template.capKeys, 'choice', 'capabilities'] }), []);
  const cap = parseEntries(text)[0];
  assert.equal(cap.need, 'handle "retry: backoff" # not a comment - and a dash: é 日本');
  assert.deepEqual(cap.found.map((f) => f.name), ['a: b #c.ts', 'Odd: "name"']);
  assert.equal(cap.found[1].gap, 'change: the "thing" # now');
  assert.equal(cap.found[1].license_risk, 'copyleft');
  assert.equal(cap.found[1].latest_release, '1.0: beta');
  assert.equal(moduleCandidateIds(text).length, 2);
  assert.equal(parseCandidates(text)[1].recommendation, 'wrap');
});

test('a hub-authored record: the product reader parses it; a choice keeps every original line and appends module_candidates', () => {
  const hubText = fs.readFileSync(path.join(FIX, 'sample-hub-format.reuse.yaml'), 'utf8');
  const blocks = locateCapabilities(hubText).blocks;
  assert.deepEqual(blocks.map((b) => b.id), ['whole-need', 'approval-step']);
  const caps = parseEntries(hubText);
  assert.equal(caps[0].recommendation, 'reuse-internal');
  assert.match(caps[0].need, /^A small task list per project/);
  assert.deepEqual(caps[0].found.map((f) => [f.section, f.name.split(' ')[0]]), [['internal', 'task-list'], ['oss', 'Example'], ['standard', 'Example']]);
  assert.deepEqual(moduleCandidateIds(hubText), [], 'an older record has no module candidates');
  // older hub records name the feature `epic_id` and carry extra capability keys; only the shape rules are checked here
  assert.deepEqual(conformance(hubText, { topKeys: [...template.topKeys, 'epic_id'], capKeys: [...template.capKeys, 'choice', 'sources', 'tech_need_ref', 'verified'] }), ['missing top-level key: feature_id']);
  assert.equal(parseEntries(hubText)[1].found[0].fit, 'full');

  const dir = tmpDir('nt-proj');
  write(dir, '.never-twice/decisions/hub.reuse.yaml', hubText);
  const hit = { source: 'own', kind: 'exact', ref: path.join(dir, 'src/board.ts'), name: 'board.ts', what: 'a board' };
  applyChoice({ projectDir: dir, featureId: 'hub', need: 'a brand new need', hits: [hit], choice: 'reuse', index: 1, now: NOW });
  const out = fs.readFileSync(recordPath(dir, 'hub'), 'utf8');
  for (const line of hubText.split('\n')) assert.ok(out.includes(line), `original line kept: ${line.slice(0, 50)}`);
  assert.deepEqual(parseEntries(out).map((c) => c.id), ['whole-need', 'approval-step', 'a-brand-new-need']);
  assert.equal(out.indexOf('  - id: a-brand-new-need') > out.indexOf('    product_opportunity: no'), true);
  assert.equal(moduleCandidateIds(out).length, 1);
  assert.ok(out.indexOf('module_candidates:') > out.indexOf('integrations: []'));
});

test('migration: an old flat .never-twice/reuse-scan.yaml is read once, written as a record and kept as .migrated', () => {
  const s = runCheckFor(NEED);
  const old = ['version: 1', 'rows:', ...[
    ['export csv fast', '/p/export.ts', 'reuse', 'chosen'],
    ['export csv fast', '/p/other.ts', 'not chosen', 'chose hit 1'],
    ['pick a queue', 'none', 'build', 'nothing exists that matches; the developer chose to build'],
  ].flatMap(([c, cand, d, r]) => [`  - capability: ${JSON.stringify(c)}`, `    candidate: ${JSON.stringify(cand)}`, `    decision: ${JSON.stringify(d)}`, `    reason: ${JSON.stringify(r)}`, '    decidedAt: "2026-11-01T00:00:00.000Z"'])].join('\n') + '\n';
  write(s.cwd, '.never-twice/reuse-scan.yaml', old);
  const r = chooseIn(s, ['--from-command', 'build']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /moved into .*migrated-scan-2026-11-23\.reuse\.yaml \(2 capabilities\)/);
  assert.equal(fs.existsSync(path.join(s.cwd, '.never-twice', 'reuse-scan.yaml')), false);
  assert.equal(fs.readFileSync(path.join(s.cwd, '.never-twice', 'reuse-scan.yaml.migrated'), 'utf8'), old, 'the old file is kept unchanged');
  const migrated = fs.readFileSync(recordPath(s.cwd, 'migrated-scan-2026-11-23'), 'utf8');
  assert.deepEqual(conformance(migrated, { topKeys: template.topKeys, capKeys: [...template.capKeys, 'choice', 'capabilities'] }), []);
  const caps = parseEntries(migrated);
  assert.deepEqual(caps.map((c) => [c.need, c.recommendation]), [['export csv fast', 'reuse-internal'], ['pick a queue', 'build']]);
  assert.deepEqual(caps[0].found.map((f) => [f.name, f.fit]), [['export.ts', 'full'], ['other.ts', 'none']]);
  assert.equal(fs.readdirSync(path.join(s.cwd, '.never-twice', 'decisions')).length, 2, 'migrated record plus the new feature record');
  // a second choose does not migrate again
  assert.doesNotMatch(chooseIn(s, ['--from-command', 'build']).out, /moved into/);
});

test('migration: an old file that does not parse is left untouched and the choice is still recorded', () => {
  const s = runCheckFor(NEED);
  const bad = 'version: 1\nrows:\n  - capability: "x"\n    nonsense: 3\n';
  write(s.cwd, '.never-twice/reuse-scan.yaml', bad);
  const r = chooseIn(s, ['--from-command', 'build']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Note: the old scan was left as it is/);
  assert.equal(fs.readFileSync(path.join(s.cwd, '.never-twice', 'reuse-scan.yaml'), 'utf8'), bad);
  assert.equal(migrateFlatScan({ projectDir: tmpDir('nt-proj') }).migrated, false);
});

test('the check lists an existing record as an earlier feature, first', () => {
  const s = runCheckFor(NEED);
  const hits = lastHits(s);
  applyChoice({ projectDir: s.root, featureId: 'earlier-limits', need: NEED, hits, choice: 'reuse', index: hits.findIndex((h) => h.source === 'shelf') + 1, now: NOW });
  buildIndex({ folders: s.config.folders, dataDir: s.dataDir });
  const r = runCheck({ need: NEED, config: s.config, dataDir: s.dataDir, now: NOW });
  assert.equal(r.hits[0].kind, 'feature');
  assert.match(r.hits[0].name, /Earlier feature earlier-limits/);
  assert.match(r.hits[0].what, /decided: adopt/);
});

test('the hook (narrowed in T13) lets the AI read and git add the reuse record, and still denies the functions that set the choice', () => {
  for (const c of ['cat .never-twice/decisions/x.reuse.yaml', 'git add .never-twice/decisions/x.reuse.yaml', 'git diff -- .never-twice/decisions', 'node bin/check.js "rate limiter"', 'grep recommendation my.reuse.yaml'])
    assert.equal(checkBashCommand(c).deny, false, c);
  for (const c of ['node -e "m.applyChoice({})"', 'node -e "import(\'./lib/choose/record.js\')"', 'node -e "m.writeChoice(1)"'])
    assert.equal(checkBashCommand(c).deny, true, c);
});

test('the reader fails closed and stays linear: 20k-character line, tab indent, 8 MB input, missing section', () => {
  assert.throws(() => locateCapabilities(`feature_id: x\ncapabilities:\n  - id: a\n    need: ${'w '.repeat(10001)}\n`), /too long/);
  assert.match(conformance(`feature_id: x\ncapabilities:\n  - id: a\n    need: ${'w '.repeat(10001)}\n`, template).join(), /too long/);
  assert.throws(() => locateCapabilities('feature_id: x\ncapabilities:\n\t- id: a\n'), /tab/);
  assert.throws(() => locateCapabilities('feature_id: x\n'), /no capabilities section/);
  const big = `feature_id: x\ncapabilities:\n${'# padding line for the size test\n'.repeat(Math.ceil((8 * 1024 * 1024) / 32))}`;
  const t0 = Date.now();
  assert.throws(() => locateCapabilities(big), /too large|too many lines/);
  assert.throws(() => moduleCandidateIds(big), /too large|too many lines/);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  const many = 'feature_id: x\ndate: d\ncapabilities:\n' + Array.from({ length: 5000 }, (_, i) => `  - id: c${i}\n    need: n`).join('\n') + '\n';
  const t1 = Date.now();
  assert.equal(locateCapabilities(many).blocks.length, 5000);
  assert.ok(Date.now() - t1 < 1500);
});

test('the shared reader shape: block starts at a bare module_candidates line; stops at the next top-level key; ignores placeholders and a comment-only tail', () => {
  const text = 'feature_id: x\nmodule_candidates:\n  - id: first-one\n    part: p\n  - id: <placeholder>\n  - id:   second-one extra\n# comment at column 0 does not end it\n  - id: third-one\nintegrations: []\n  - id: not-a-candidate\n';
  assert.deepEqual(moduleCandidateIds(text), ['first-one', 'second-one', 'third-one']);
  assert.deepEqual(moduleCandidateIds('module_candidates: []\n  - id: x\n'), []);
  assert.deepEqual(moduleCandidateIds('module_candidates:    # note\n  - id: x\n'), [], 'a trailing comment makes it a different line, as in the shared reader');
});
