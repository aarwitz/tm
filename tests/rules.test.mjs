import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHumanAsks, describeLintFailure } from '../worker/story_rules.js';
import { gateFor, tierRefusal, checkRefusal } from '../worker/gates.js';
import { RULES_VERSION } from '../worker/version.js';

test('the CLI and the Worker agree on the rules version', () => {
  const m = /^RULES_VERSION\s*=\s*(\d+)/m.exec(readFileSync(new URL('../cli/tm', import.meta.url), 'utf8'));
  assert.equal(Number(m[1]), RULES_VERSION);
});

test('asks of a person are one of five kinds, and decisions carry a default', () => {
  assert.equal(parseHumanAsks('Sam: sign the vendor contract (legal)').asks[0].kind, 'legal');
  assert.throws(() => parseHumanAsks('Sam: check the logs'), /Ask not understood/);
  assert.throws(() => parseHumanAsks('Sam: text or email? (decision)'), /default/);
  assert.throws(() => parseHumanAsks('Sam: add a card (payment)'), /free or cheaper/);
});

test('agent descriptions keep code below "For the developer"', () => {
  assert.match(describeLintFailure('Change src/app.js and set API_KEY'), /file path.*environment variable|environment variable.*file path/s);
  assert.equal(describeLintFailure('Plain words.\n\n## For the developer\nsrc/app.js, API_KEY'), null);
  assert.match(describeLintFailure('Plain words.', { isNew: true }), /What will look different/);
});

const base = { id: 1, tier: 'normal', assignee_id: 7, version: 'abcdef12', created_at: '2026-01-01T00:00:00.000Z', work_started_at: '2026-01-02T00:00:00.000Z' };
const report = { id: 10, kind: 'report', author_id: 7, body: 'Done', created_at: '2026-01-03T00:00:00.000Z' };

test('review needs a report with proof from the holder, in this round', () => {
  assert.equal(gateFor(base, [], []).in_review.ok, false);
  assert.equal(gateFor(base, [report], []).in_review.ok, false);
  assert.equal(gateFor(base, [report], [], { 10: [{ id: 1 }] }).in_review.ok, true);
  assert.equal(gateFor(base, [{ ...report, body: 'Nothing to see: a server change' }], []).in_review.ok, true);
  assert.equal(gateFor(base, [{ ...report, created_at: '2026-01-01T12:00:00.000Z' }], [], { 10: [{}] }).in_review.ok, false);
  assert.equal(gateFor(base, [{ ...report, author_id: 8 }], [], { 10: [{}] }).in_review.ok, false);
});

test('done: small needs nothing more, normal a check or approval, risky an approval', () => {
  const proof = [{ ...report, body: 'Nothing to see: x' }];
  const pass = { result: 'pass', commit_sha: 'abcdef1234', checker_id: 8 };
  const approve = { kind: 'review', verdict: 'approve', author_id: 9, author_is_agent: false, created_at: '2026-01-04T00:00:00.000Z' };
  assert.equal(gateFor({ ...base, tier: 'small' }, proof, []).done.ok, true);
  assert.equal(gateFor(base, proof, []).done.ok, false);
  assert.equal(gateFor(base, proof, [pass]).done.ok, true);
  assert.equal(gateFor(base, proof, [{ ...pass, checker_id: 7 }]).done.ok, false);
  assert.equal(gateFor(base, [...proof, approve], []).done.ok, true);
  const risky = { ...base, tier: 'risky' };
  assert.equal(gateFor(risky, [...proof, approve], [pass]).in_review.ok, false);
  const plan = { kind: 'plan', author_id: 7, created_at: '2026-01-02T01:00:00.000Z' };
  assert.equal(gateFor(risky, [...proof, plan], [pass]).done.ok, false);
  assert.equal(gateFor(risky, [...proof, plan, approve], []).done.ok, true);
  assert.equal(gateFor(risky, [...proof, plan, { ...approve, author_is_agent: true }], []).done.ok, false);
  assert.equal(gateFor(risky, [...proof, plan, { ...approve, created_at: '2026-01-01T06:00:00.000Z' }], []).done.ok, false);
});

test('tiers go up for agents, and checks are test runs by someone else', () => {
  assert.equal(tierRefusal('normal', 'risky', true), null);
  assert.match(tierRefusal('risky', 'normal', true), /never lower/);
  assert.match(tierRefusal('normal', 'small', true), /Only a person/);
  assert.equal(tierRefusal('risky', 'small', false), null);
  const results = { commit: 'abcdef1', command: 'npm test', passed: 3, failed: 0 };
  assert.equal(checkRefusal(base, 'pass', results, 8), null);
  assert.match(checkRefusal(base, 'pass', results, 7), /own work/);
  assert.match(checkRefusal(base, 'pass', { ...results, failed: 1 }, 8), /none that failed/);
  assert.match(checkRefusal({ ...base, version: null }, 'pass', results, 8), /no recorded version/);
});
