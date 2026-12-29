import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Call, gitHost } from './hosts.js';
import { matches, referencesIn } from './impact.js';
import { isBlocked, send } from './outbound.js';

test('area patterns', () => {
  assert.ok(matches('src/login/**', 'src/login/form/a.ts'));
  assert.ok(matches('src/login', 'src/login/form/a.ts'));
  assert.ok(!matches('src/login', 'src/login-old/a.ts'));
  assert.ok(matches('**/*.css', 'a.css') && matches('**/*.css', 'x/y/a.css'));
  assert.ok(matches('src/*.ts', 'src/a.ts') && !matches('src/*.ts', 'src/b/a.ts'));
  assert.ok(!matches('a.b', 'aXb'));
  const from = performance.now();
  assert.ok(!matches('**/*a*a*b', 'a/'.repeat(490) + 'c'));
  assert.ok(performance.now() - from < 500);
});

test('records named in a text', () => {
  assert.deepEqual(referencesIn('Fix REQ-12, req-12 and TC-3. See (DEF-7), PREREQ-9, x-TC-5, TC-999999999'), { requirement: [12], test_case: [3], defect: [7] });
});

test('addresses of this computer are refused', async () => {
  for (const a of ['127.0.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1']) assert.ok(isBlocked(a), a);
  for (const a of ['140.82.112.3', '192.168.1.10', '2606:50c0::1']) assert.ok(!isBlocked(a), a);
  await assert.rejects(send(new URL('http://127.0.0.1:1/'), { own: [] }), /part of TestiQ/);
  await assert.rejects(send(new URL('http://localhost:1/'), { own: [] }), /part of TestiQ/);
});

test('every Git host is read into the same form', async () => {
  const sha = 'a'.repeat(40);
  const seen: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
  const call = (answers: Record<string, unknown>): Call => async (method, url, headers, body) => {
    seen.push({ method, url, headers, body });
    const key = Object.keys(answers).find((k) => url.includes(k));
    return key ? { status: 200, body: answers[key] } : { status: 404, body: {} };
  };
  const azure = gitHost('azure', 'https://dev.azure.com', 'org/My Shop/web', 'pat', call({
    '/pullRequests/5/iterations/2/changes': { changeEntries: [{ changeType: 'edit', item: { path: '/src/a.ts' } }] },
    '/pullRequests/5/iterations': { value: [{ id: 1 }, { id: 2 }] },
    '/changes': { changes: [{ changeType: 'add', item: { path: '/src/new.ts', gitObjectType: 'blob' } }, { changeType: 'edit', item: { path: '/src', isFolder: true } }] },
    '/statuses': {},
    '/commits?': { value: [{ commitId: sha, comment: 'x', author: { name: 'A', date: '2026-01-01T00:00:00Z' }, remoteUrl: 'https://u' }] },
    '/pullrequests': { value: [{ pullRequestId: 5, title: 't', status: 'completed', sourceRefName: 'refs/heads/f', targetRefName: 'refs/heads/main', lastMergeSourceCommit: { commitId: sha }, creationDate: '2026-01-01T00:00:00Z' }] },
    '/repositories/web?': { defaultBranch: 'refs/heads/main' },
  }));
  assert.equal(await azure.defaultBranch(), 'main');
  assert.equal(seen[0]!.url, 'https://dev.azure.com/org/My%20Shop/_apis/git/repositories/web?api-version=7.1');
  assert.equal(seen[0]!.headers['authorization'], `Basic ${Buffer.from(':pat').toString('base64')}`);
  assert.equal((await azure.commits('main'))[0]!.sha, sha);
  assert.deepEqual(await azure.pulls().then(([p]) => [p!.state, p!.source, p!.target]), ['merged', 'f', 'main']);
  assert.deepEqual(await azure.commitFiles(sha), [{ path: 'src/new.ts', status: 'added' }]);
  assert.deepEqual(await azure.pullFiles(5), [{ path: 'src/a.ts', status: 'changed' }]);
  await azure.report({ sha, state: 'passed', name: 'n', text: 't', url: 'u' });
  assert.equal((seen.at(-1)!.body as { state: string }).state, 'succeeded');

  const gitlab = gitHost('gitlab', 'https://gitlab.com/api/v4', 'group/sub/shop', null, call({ '/diff': [{ new_path: 'a', deleted_file: true }], '/merge_requests?': [{ iid: 2, title: 't', state: 'opened', source_branch: 'f', target_branch: 'main', sha, updated_at: 'x' }] }));
  assert.equal((await gitlab.pulls())[0]!.state, 'open');
  assert.ok(seen.at(-1)!.url.startsWith('https://gitlab.com/api/v4/projects/group%2Fsub%2Fshop/'));
  assert.deepEqual(await gitlab.commitFiles(sha), [{ path: 'a', status: 'removed' }]);
  await assert.rejects(gitlab.defaultBranch(), /private repository needs an access token/);
  // A sign-in page instead of data.
  await assert.rejects(gitHost('azure', 'https://dev.azure.com', 'a/b/c', 'old', async () => ({ status: 203, body: undefined })).commits('main'), /does not accept the access token/);
});
