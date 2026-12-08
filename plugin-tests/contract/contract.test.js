// The contract (start call, end call, adapters): start, the person's choice, end. And the Claude Code adapter that calls only it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startFeature, applyChoice, endFeature, endCommand, NO_CHOICE_MESSAGE } from '../../plugin/lib/contract/index.js';
import { loadCounters } from '../../plugin/lib/counters/counters.js';
import { parseEntries, parseCandidates, moduleCandidateIds, hitId } from '../../plugin/lib/reuserecord/index.js';
import { makeEnv, NOW, ADAPTER, PLUGIN_ROOT } from '../check/env.js';
import { tmpDir, stubNetwork } from '../search/helpers.js';
import { typed } from '../nonce.js';

const DESC = 'rate limiter';
const NOW_ISO = new Date(NOW).toISOString();
const decisions = (dir) => path.join(dir, '.never-twice', 'decisions');
const recordsIn = (dir) => (fs.existsSync(decisions(dir)) ? fs.readdirSync(decisions(dir)).filter((f) => f.endsWith('.reuse.yaml')) : []);

function fresh() {
  const e = makeEnv();
  const projectDir = tmpDir('nt-project');
  return { ...e, projectDir };
}

test('calling the contract directly returns the hits and creates exactly one record with those hits and no choice', () => {
  const s = fresh();
  const net = stubNetwork();
  let r;
  try {
    r = startFeature({ description: DESC, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW });
  } finally {
    net.restore();
  }
  assert.deepEqual(net.calls, [], 'no network, no model call');
  assert.equal(r.ok, true);
  assert.ok(r.hits.length >= 1); // changed with the find threshold: only hits that match enough of the need are listed
  for (const h of r.hits) for (const f of ['what', 'tested', 'maintainer', 'licence', 'author', 'reuseCount', 'buildCost']) assert.ok(f in h, `hit has ${f}`);
  assert.equal(recordsIn(s.projectDir).length, 1, 'exactly one record');
  assert.equal(path.basename(r.recordPath), `${r.featureId}.reuse.yaml`);
  const text = fs.readFileSync(r.recordPath, 'utf8');
  assert.deepEqual(moduleCandidateIds(text), r.hits.map((h) => hitId(h, s.projectDir)), 'the record holds exactly the hits');
  assert.ok(parseCandidates(text).every((c) => c.recommendation === 'pending' && c.confirmation === 'unconfirmed'));
  const cap = parseEntries(text)[0];
  assert.deepEqual([cap.recommendation, cap.choice], ['pending', 'pending'], 'no choice recorded');
  assert.ok(cap.found.every((f) => f.fit === 'none' && f.gap === 'not yet chosen'));
  assert.match(r.text, new RegExp(`Feature id: ${r.featureId}`));
  // an empty description or no setup creates nothing
  const empty = startFeature({ description: '  ', projectDir: s.projectDir, dataDir: s.dataDir, now: NOW });
  assert.equal(empty.ok, false);
  assert.equal(startFeature({ description: DESC, projectDir: tmpDir('nt-p2'), dataDir: tmpDir('nt-empty'), now: NOW }).ok, false);
  assert.equal(recordsIn(s.projectDir).length, 1);
});

test('the end step reads the recorded choice, finalises the same record, returns an estimate receipt and records no publish action', () => {
  const s = fresh();
  const start = startFeature({ description: DESC, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW });
  const n = start.hits.findIndex((h) => h.name === 'Rate limiter') + 1;
  assert.ok(n >= 1);
  const chosen = applyChoice({ featureId: start.featureId, projectDir: s.projectDir, dataDir: s.dataDir, outcome: 'reuse', index: n, now: NOW });
  assert.equal(chosen.ok, true);
  assert.equal('receipt' in chosen, false, 'choosing prints and returns no receipt');
  assert.ok(!fs.existsSync(path.join(s.dataDir, 'last-receipt.json')), 'no receipt exists before the end step');
  const afterChoice = fs.readFileSync(start.recordPath, 'utf8');
  assert.equal(loadCounters(s.dataDir).reused, 1, 'N2 counts the reuse at the choice');

  // a caller that passes an outcome that disagrees with the record gets the record's outcome
  const end = endFeature({ featureId: start.featureId, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW, outcome: 'build' });
  assert.equal(end.ok, true);
  assert.equal(end.outcome, 'reuse');
  assert.equal(end.receipt.tokensSaved, 1050);
  assert.match(end.text, /Tokens saved: about 1050 \(estimate\)/);
  assert.match(end.text, /Money saved: about \$0\.0105 \(estimate\)/);
  assert.equal(end.publishOffer, null);
  assert.equal(recordsIn(s.projectDir).length, 1, 'the same record');
  const finished = fs.readFileSync(start.recordPath, 'utf8');
  assert.match(finished, /^ {4}outcome: reuse$/m);
  assert.match(finished, /^ {4}finished_at: 2026-11-23$/m);
  assert.equal(finished.split('\n').filter((l) => !/^ {4}(outcome|finished_at):/.test(l)).join('\n'), afterChoice, 'the end step changed nothing but the outcome and the date');
  assert.doesNotMatch(finished + end.text, /publish/i, 'no publish action anywhere');
  assert.equal(parseEntries(finished)[0].outcome, 'reuse');

  // finishing again is the same, and the end step never counts a reuse again
  assert.equal(loadCounters(s.dataDir).reused, 1);
  assert.equal(endFeature({ featureId: start.featureId, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW }).outcome, 'reuse');
  assert.equal(loadCounters(s.dataDir).reused, 1);
  assert.equal(fs.readFileSync(start.recordPath, 'utf8'), finished);
});

test('the end step refuses while the choice is pending, with the exact message and no receipt; it never sets a choice', () => {
  const s = fresh();
  const start = startFeature({ description: DESC, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW });
  const before = fs.readFileSync(start.recordPath, 'utf8');
  for (const extra of [{}, { outcome: 'reuse' }, { outcome: 'build', index: 1, choice: 'reuse' }]) {
    const r = endFeature({ featureId: start.featureId, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW, ...extra });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'no choice has been made: ask the person to run /never-twice:choose');
    assert.equal(r.error, NO_CHOICE_MESSAGE);
    assert.equal(r.receipt, undefined);
  }
  assert.equal(fs.readFileSync(start.recordPath, 'utf8'), before, 'nothing in the record changed');
  assert.ok(!fs.existsSync(path.join(s.dataDir, 'last-receipt.json')));
  // through the command layer the AI uses: exit 1, same message, and extra words are refused
  const c = endCommand(['--feature-id', start.featureId], { env: { CLAUDE_PLUGIN_DATA: s.dataDir }, cwd: s.projectDir, now: NOW });
  assert.equal(c.code, 1);
  assert.match(c.out, /no choice has been made: ask the person to run \/never-twice:choose/);
  for (const argv of [[], ['--feature-id'], ['--feature-id', 'x', '--outcome', 'reuse'], ['--outcome', 'reuse', '--feature-id', 'x'], ['--feature-id', 'Bad Id']])
    assert.equal(endCommand(argv, { env: { CLAUDE_PLUGIN_DATA: s.dataDir }, cwd: s.projectDir, now: NOW }).code, 2, JSON.stringify(argv));
  assert.equal(endFeature({ featureId: 'no-such-feature', projectDir: s.projectDir, dataDir: s.dataDir, now: NOW }).ok, false);
});

test('end after build: outcome build from the record, no savings receipt; adapt: receipt labelled before adaptation', () => {
  const s = fresh();
  const a = startFeature({ description: DESC, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW });
  applyChoice({ featureId: a.featureId, projectDir: s.projectDir, dataDir: s.dataDir, outcome: 'build', why: 'we must stay offline', now: NOW });
  const e1 = endFeature({ featureId: a.featureId, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW, outcome: 'reuse' });
  assert.equal(e1.outcome, 'build');
  assert.equal(e1.receipt, null);
  assert.match(e1.text, /No savings receipt/);
  assert.ok(!fs.existsSync(path.join(s.dataDir, 'last-receipt.json')));
  const n = a.hits.findIndex((h) => h.name === 'Rate limiter') + 1;
  applyChoice({ featureId: a.featureId, projectDir: s.projectDir, dataDir: s.dataDir, outcome: 'adapt', index: n, now: NOW });
  const e2 = endFeature({ featureId: a.featureId, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW });
  assert.equal(e2.outcome, 'adapt');
  assert.match(e2.text, /estimate, before adaptation/);
  assert.equal(parseEntries(fs.readFileSync(a.recordPath, 'utf8'))[0].outcome, 'adapt', 'the outcome follows the latest recorded choice');
});

test('a second check for a need that already has a choice keeps the choice; the person can change it before the end', () => {
  const s = fresh();
  const a = startFeature({ description: DESC, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW });
  applyChoice({ featureId: a.featureId, projectDir: s.projectDir, dataDir: s.dataDir, outcome: 'build', now: NOW });
  const again = startFeature({ description: DESC, projectDir: s.projectDir, dataDir: s.dataDir, now: NOW });
  assert.match(again.text, /a choice is already recorded/);
  assert.equal(parseEntries(fs.readFileSync(a.recordPath, 'utf8'))[0].recommendation, 'build');
});

test('the Claude Code adapter and a direct contract call produce identical reuse records', () => {
  const direct = fresh();
  // the adapter run gets its own project folder and its own copy of the data folder (config, shelf copy), same own-work folder
  const viaAdapter = { projectDir: tmpDir('nt-project'), dataDir: tmpDir('nt-data') };
  fs.cpSync(direct.dataDir, viaAdapter.dataDir, { recursive: true });
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: viaAdapter.dataDir, NEVER_TWICE_NOW: NOW_ISO };
  const run = (script, args) => spawnSync(process.execPath, [path.join(ADAPTER, 'bin', script), ...args], { cwd: viaAdapter.projectDir, env, encoding: 'utf8' });

  const d = startFeature({ description: DESC, projectDir: direct.projectDir, dataDir: direct.dataDir, now: NOW });
  const a = run('check.js', [DESC]);
  assert.equal(a.status, 0, a.stderr);
  const aRecord = path.join(decisions(viaAdapter.projectDir), recordsIn(viaAdapter.projectDir)[0]);
  assert.equal(recordsIn(viaAdapter.projectDir)[0], `${d.featureId}.reuse.yaml`, 'same feature id');
  assert.equal(fs.readFileSync(aRecord, 'utf8'), fs.readFileSync(d.recordPath, 'utf8'), 'start: identical records');
  assert.equal(a.stdout.split('Feature id:')[0], d.text.split('Feature id:')[0], 'the same check text');

  const n = d.hits.findIndex((h) => h.name === 'Rate limiter') + 1;
  applyChoice({ featureId: d.featureId, projectDir: direct.projectDir, dataDir: direct.dataDir, outcome: 'adapt', index: n, why: 'change the limits', now: NOW });
  typed(viaAdapter.dataDir, 'choose');
  const c = run('choose.js', ['--from-command', 'adapt', String(n), '--why', 'change', 'the', 'limits']);
  assert.equal(c.status, 0, c.stderr);
  assert.doesNotMatch(c.stdout, /Tokens saved|Savings receipt/, 'choosing prints no receipt');
  assert.equal(fs.readFileSync(aRecord, 'utf8'), fs.readFileSync(d.recordPath, 'utf8'), 'choice: identical records');

  const de = endFeature({ featureId: d.featureId, projectDir: direct.projectDir, dataDir: direct.dataDir, now: NOW });
  const ae = run('end.js', ['--feature-id', d.featureId]);
  assert.equal(ae.status, 0, ae.stderr);
  assert.equal(fs.readFileSync(aRecord, 'utf8'), fs.readFileSync(d.recordPath, 'utf8'), 'end: identical records');
  assert.equal(ae.stdout.trim(), de.text.trim(), 'the same receipt text');
  assert.match(ae.stdout, /estimate/);
});

test('the adapter imports only the contract: no search, shelf, check, choose, receipt, counters or record logic of its own', () => {
  const files = fs.readdirSync(ADAPTER, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => path.join(ADAPTER, f));
  assert.ok(files.length >= 6, 'the adapter scripts and the hook');
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const specs = [...src.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of specs) assert.ok(spec.startsWith('node:') || spec === '../../../lib/contract/index.js', `${path.relative(PLUGIN_ROOT, f)} imports ${spec}`);
    for (const bad of ['lib/search', 'lib/shelf', 'lib/check', 'lib/choose', 'lib/receipt', 'lib/counters', 'lib/reuserecord', 'buildIndex', 'runCheck', 'createRecord', 'buildReceipt']) assert.ok(!src.includes(bad), `${path.relative(PLUGIN_ROOT, f)} contains ${bad}`);
  }
  // the old locations hold nothing any more
  for (const old of ['bin', 'commands', 'skills', 'hooks']) assert.equal(fs.existsSync(path.join(PLUGIN_ROOT, old)), false, `${old}/ moved into the adapter`);
});

test('the skill tells the AI the three steps; the end script is the only action it is told to run after the check', () => {
  const skill = fs.readFileSync(path.join(ADAPTER, 'skills', 'never-twice-check', 'SKILL.md'), 'utf8');
  const iStart = skill.indexOf('bin/run.sh" check');
  const iChoose = skill.indexOf('Then stop and tell the developer to type their choice');
  const iEnd = skill.indexOf('bin/run.sh" end');
  assert.ok(iStart > 0 && iStart < iChoose && iChoose < iEnd);
  assert.match(skill, /--feature-id <feature-id>/);
  assert.match(skill, /you cannot pass or change an outcome/);
  assert.doesNotMatch(skill, /choose\.js|share\.js|optin\.js|run" (choose|share|optin)/);
});
