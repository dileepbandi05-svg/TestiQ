import assert from 'node:assert/strict';
import { test } from 'node:test';
import { score, type RiskFactors } from './risk.js';

const base: RiskFactors = {
  id: 'x', number: 1, title: 'T', priority: 'medium', automationStatus: 'manual', lastStatus: 'passed', lastRunAt: new Date(), daysSince: 0,
  runs: 3, failures: 0, openSeverity: null, openDefects: 0, changedRequirements: [],
};
test('the score is the sum of the reasons shown', () => {
  const r = score({ ...base, lastStatus: 'failed', failures: 1, openDefects: 2, openSeverity: 'high', priority: 'critical', changedRequirements: [4], daysSince: 30 });
  assert.equal(r.score, 40 + 20 + 25 + 7 + 25 + 10);
  assert.equal(r.score, r.reasons.reduce((s, x) => s + x.points, 0));
  assert.equal(r.reasons[0]!.text, 'Failed in its last run');
});
test('a stable, recently passed case has only its priority', () => {
  assert.deepEqual(score(base).reasons, [{ points: 5, text: 'Priority medium' }]);
  assert.equal(score({ ...base, priority: 'low' }).score, 0);
});
test('a case that never ran says so', () => {
  assert.deepEqual(score({ ...base, lastStatus: null, lastRunAt: null, daysSince: null, runs: 0 }).reasons.map((r) => r.text), ['Never run', 'Priority medium']);
});
