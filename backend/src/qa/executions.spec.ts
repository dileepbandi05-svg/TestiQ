import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overallResult } from './executions.controller.js';

test('the result of a run follows from its steps', () => {
  assert.equal(overallResult(['passed', 'passed'], 'failed'), 'passed');
  assert.equal(overallResult(['passed', 'failed', 'not_run'], 'passed'), 'failed');
  assert.equal(overallResult(['failed', 'blocked']), 'failed');
  assert.equal(overallResult(['passed', 'blocked', 'not_run']), 'blocked');
  assert.equal(overallResult(['skipped', 'skipped']), 'skipped');
  assert.equal(overallResult(['skipped', 'passed']), 'passed');
  assert.throws(() => overallResult(['passed', 'not_run'], 'passed'), /every step/);
});

test('a case without steps needs an explicit result', () => {
  assert.equal(overallResult([], 'passed'), 'passed');
  assert.throws(() => overallResult([]), /Choose a result/);
});
