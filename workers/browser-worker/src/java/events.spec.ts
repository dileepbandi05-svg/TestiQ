import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Result } from '../api.js';
import { JavaResults, mavenProblem } from './events.js';

function reading() {
  const hidden: string[] = [], results: Result[] = [], evidence: string[] = [];
  return { hidden, results, evidence, reader: new JavaResults({ hide: (s: string) => { hidden.push(s); }, result: (r: Result) => { results.push(r); } }, (key, _, text) => { evidence.push(`${key}=${text}`); }) };
}

test('events become results, also when the file is read in pieces', () => {
  const { hidden, results, evidence, reader } = reading();
  const lines = [{ type: 'hide', value: 'token-1' }, { type: 'begin', key: 'k', file: 'a', title: 't', status: 'running' },
    { type: 'end', key: 'k', file: 'a', title: 't', status: 'failed', durationMs: 4.6, message: 'm', steps: [{ title: 's', durationMs: 1 }], calls: [{ method: 'GET', path: '/a/{id}', status: 200, durationMs: 3 }], evidence: 'E' }].map((e) => `${JSON.stringify(e)}\n`).join('');
  reader.read(lines.slice(0, 50)); reader.read(lines.slice(50));
  assert.deepEqual(hidden, ['token-1']);
  assert.deepEqual(results.map((r) => r.status), ['running', 'failed']);
  assert.deepEqual([results[1]!.durationMs, results[1]!.errorMessage, results[1]!.calls], [5, 'm', [{ method: 'GET', path: '/a/{id}', status: 200, durationMs: 3 }]]);
  assert.deepEqual(evidence, ['k=E']);
});

test('lines that do not fit are left out', () => {
  const { results, reader } = reading();
  reader.read('nonsense\n{"type":"end","key":"k","status":"perfect"}\n{"type":"hide","value":"a"}\n{"type":"end","key":"k","status":"passed","calls":[{"method":"HACK","path":"/","status":200},{"method":"GET","path":"x","status":200}]}\n');
  assert.equal(results.length, 1);
  assert.equal(results[0]!.calls, undefined);
  reader.read(`${JSON.stringify({ type: 'end', key: 'k'.repeat(900), title: 't', status: 'passed' })}\n`);
  assert.equal(results[1]!.key.length, 64);
});

test('a compiler error names the file and the line, not the folders of the worker', () => {
  const said = ['[INFO] x', '[ERROR] COMPILATION ERROR : ', '[ERROR] /work/1f/project/api/src/test/java/tests/ATest.java:[12,5] cannot find symbol', '[ERROR]   symbol:   class Foo', '[ERROR] Failed to execute goal'];
  assert.equal(mavenProblem(said), 'The Java files could not be compiled.\napi/src/test/java/tests/ATest.java, line 12: cannot find symbol\nsymbol:   class Foo');
  assert.match(mavenProblem(['[ERROR] tests.A.b() is depending on method c, which is not annotated']), /TestNG refused/);
  assert.equal(mavenProblem(['[INFO] BUILD SUCCESS']), '');
});
