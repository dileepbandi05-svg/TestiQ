import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runOutcome } from './runner.controller.js';

test('a run passes only when a test really passed and nothing went wrong', () => {
  assert.equal(runOutcome(['passed', 'skipped'], '').status, 'passed');
  assert.equal(runOutcome([], '').status, 'error');
  assert.equal(runOutcome(['skipped'], '').status, 'error');
  assert.equal(runOutcome(['passed'], 'Playwright crashed').status, 'error');
  for (const s of ['failed', 'timed_out', 'interrupted', 'running']) assert.equal(runOutcome(['passed', s], '').status, 'failed');
});
