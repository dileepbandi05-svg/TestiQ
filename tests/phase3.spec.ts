import { expect, test } from '@playwright/test';
import { inflateRawSync } from 'node:zlib';
import { client, compose, env, signIn, sql } from './support.ts';

// Real browsers, against tests/sample-site running next to the worker.
test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
const SECRET = 'S@mple "pass" 1';
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
let admin: Call, senior: Call, junior: Call;
let p: string;

test.beforeEach(({ request }) => {
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  junior = client(request, tokens['junior']!);
});

const LOGIN = `import { expect, test } from '@playwright/test';
import { signIn } from '../helpers/sign-in';

test('a member can sign in', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
});
`;
const HELPER = `import type { Page } from '@playwright/test';

export async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('User name').fill(process.env.QORVEX_USERNAME!);
  await page.getByLabel('Password').fill(process.env.QORVEX_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
`;
const script = async (path: string, content: string, more: object = {}): Promise<string> => {
  const res = await senior('POST', `${p}/automation/scripts`, { path, content, ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
};
const run = async (body: object): Promise<string> => {
  const res = await senior('POST', `${p}/jobs/runs`, { environmentId: ids['env'], ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
};
const finished = async (id: string, seconds = 50) => {
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.finishedAt, { timeout: seconds * 1000, intervals: [500] }).not.toBeNull();
  return (await senior('GET', `${p}/jobs/${id}`)).body;
};
const logs = async (id: string): Promise<string> => (await senior('GET', `${p}/jobs/${id}/logs`)).body.map((l: { stream: string; message: string }) => `${l.stream} ${l.message}`).join('\n');
const evidence = async (id: string): Promise<{ id: string; fileName: string; resultId: string | null; contentType: string }[]> => (await senior('GET', `${p}/evidence?jobId=${id}`)).body;
/** Calls the sample site from inside its container, since it has no public port. */
const site = (path: string, data?: object) => compose('exec', '-T', 'sample-site', 'node', '-e', `fetch('http://127.0.0.1:4000${path}', ${data ? `{method:'POST',body:${JSON.stringify(JSON.stringify(data))}}` : '{}'}).then(r=>r.text()).then(console.log)`);
/** All text inside a zip file, by reading its central directory. */
function unzip(zip: Buffer): string {
  let out = '';
  for (let at = zip.readUInt32LE(zip.length - 6); zip.readUInt32LE(at) === 0x02014b50;) {
    const [method, size, name, extra, comment, start] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)];
    const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const raw = zip.subarray(data, data + size);
    out += (method ? inflateRawSync(raw) : raw).toString('utf8');
    at += 46 + name + extra + comment;
  }
  return out;
}

test('set-up: a project whose environment is the sample site', async ({ browser, request }) => {
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => {
    const context = await browser.newContext();
    tokens[person] = await signIn(await context.newPage(), person);
    await context.close();
  }));
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  p = `projects/${(await admin('POST', 'projects', { key: `A${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Sample members ${Date.now()}` })).body.id}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) if (/senior|junior/.test(u.email)) expect((await admin('PUT', `${p}/members/${u.id}`)).status).toBe(204);
  site('/release', { version: 1 });
  const base = 'http://sample-site:4000';
  ids['env'] = (await admin('POST', `${p}/environments`, { name: 'Sample', kind: 'testing', baseUrl: base, loginUrl: `${base}/login`, authUsername: 'sample.user', authPassword: SECRET })).body.id;
  ids['live'] = (await admin('POST', `${p}/environments`, { name: 'Live', kind: 'production', baseUrl: base })).body.id;
  expect(ids['env']).toBeTruthy();
  await expect.poll(async () => (await senior('GET', `${p}/jobs/workers`)).body.length, { timeout: 30_000 }).toBeGreaterThan(0);
});

test('scripts: versions, conflicts, approval and permissions', async () => {
  await script('helpers/sign-in.ts', HELPER);
  const testCase = (await senior('POST', `${p}/test-cases`, { title: 'Sign in', steps: [{ action: 'Sign in', expectedResult: 'Members page' }] })).body.id;
  ids['login'] = await script('tests/login.spec.ts', '// first draft', { tags: ['smoke'], testCaseId: testCase });
  expect((await senior('GET', `${p}/test-cases/${testCase}`)).body.automationStatus).toBe('automated');
  for (const path of ['../x.spec.ts', '/etc/x.ts', 'a/../../b.ts', 'node_modules/x.ts', 'playwright.config.ts', 'x.js']) {
    expect((await senior('POST', `${p}/automation/scripts`, { path, content: '' })).status, path).toBe(400);
  }
  expect((await senior('POST', `${p}/automation/scripts`, { path: 'tests/LOGIN.spec.ts', content: '' })).status).toBe(409);
  const url = `${p}/automation/scripts/${ids['login']}`;
  expect((await senior('PATCH', url, { baseVersion: 1, content: LOGIN, status: 'approved' })).body).toEqual({ version: 2, status: 'approved' });
  expect((await senior('PATCH', url, { baseVersion: 1, content: 'lost update' })).status).toBe(409);
  expect((await senior('PATCH', url, { baseVersion: 2, content: `${LOGIN}\n` })).body).toEqual({ version: 3, status: 'draft' });
  expect((await senior('PATCH', url, { baseVersion: 3, status: 'approved' })).body).toEqual({ version: 3, status: 'approved' });
  expect((await senior('GET', `${url}/versions/1`)).body.content).toBe('// first draft');
  expect((await junior('GET', `${p}/automation/scripts`)).status).toBe(403);
  expect((await junior('POST', `${p}/jobs/runs`, { environmentId: ids['env'] })).status).toBe(403);
});

test('a real run in Chromium, Firefox and WebKit passes, with evidence, logs and a test execution', async () => {
  const configuration = await senior('POST', `${p}/automation/configurations`, {
    name: 'All browsers', browsers: ['chromium', 'firefox', 'webkit'], width: 1280, height: 720, timeoutMs: 30000, retries: 0, workers: 3, screenshot: 'on', video: 'on', trace: 'on',
  });
  expect(configuration.status).toBe(201);
  const id = await run({ tag: 'smoke', configurationId: configuration.body.id });
  const job = await finished(id);
  expect(job, `${job.error}\n${await logs(id)}`).toMatchObject({ status: 'passed', kind: 'smoke', passed: 3, failed: 0, total: 3, environmentName: 'Sample' });
  expect(job.events.map((e: { status: string }) => e.status)).toEqual(['queued', 'initializing', 'running', 'passed']);
  expect(job.results.map((r: { browser: string }) => r.browser).sort()).toEqual(['chromium', 'firefox', 'webkit']);
  expect(job.results[0].steps.length).toBeGreaterThan(2);
  expect(job.executions).toEqual([expect.objectContaining({ title: 'Sign in', status: 'passed' })]);
  const files = await evidence(id);
  for (const type of ['image/png', 'video/webm', 'application/zip']) expect(files.filter((f) => f.contentType === type), type).toHaveLength(3);
  expect(files.every((f) => f.resultId)).toBe(true);
  // The test account's password was typed into the page, but is in no log and no trace.
  expect(await logs(id)).not.toContain('S@mple');
  for (const trace of files.filter((f) => f.fileName.startsWith('trace'))) {
    const text = unzip((await senior('GET', `${p}/evidence/${trace.id}/content`)).raw);
    expect(text).toContain('sample.user');
    expect(text).toContain('********');
    for (const form of [SECRET, encodeURIComponent(SECRET), new URLSearchParams({ x: SECRET }).toString().slice(2), JSON.stringify(SECRET).slice(1, -1)]) expect(text).not.toContain(form);
  }
});

test('a real failure is reported as failed, with its reason and a locator suggestion that a person approves', async () => {
  const id = await script('tests/members.spec.ts', `import { expect, test } from '@playwright/test';
import { signIn } from '../helpers/sign-in';
test.use({ actionTimeout: 2000 });
test('add a member', async ({ page }) => {
  await signIn(page);
  await page.getByLabel('Full name').fill('Chitra');
  await page.getByRole('button', { name: 'Add a member' }).click();
  await expect(page.getByRole('link', { name: 'Chitra' })).toBeVisible();
});
test('wrong expectation', async ({ page }) => {
  await page.goto('/broken');
  await expect(page.getByRole('heading')).toHaveText('Fixed', { timeout: 1000 });
});
`);
  const first = await run({ scriptIds: [id] });
  const job = await finished(first);
  expect(job).toMatchObject({ status: 'failed', passed: 0, failed: 2 });
  const wrong = job.results.find((r: { title: string }) => r.title === 'wrong expectation');
  expect(wrong.errorMessage).toMatch(/Expected.*Fixed[\s\S]*Received.*Broken/);
  const log = await logs(first);
  expect(log).toMatch(/console chromium error: sample failure/);
  expect(log).toMatch(/network chromium GET http:\/\/sample-site:4000\/missing-api 404/);
  const files = (await evidence(first)).filter((f) => f.resultId === wrong.id).map((f) => f.contentType).sort();
  expect(files).toEqual(['application/zip', 'image/png', 'text/plain', 'video/webm']);

  expect(job.recommendations).toHaveLength(1);
  const [suggestion] = job.recommendations;
  expect(suggestion).toMatchObject({ line: 7, oldLocator: "getByRole('button', { name: 'Add a member' })", newLocator: "getByRole('button', { name: 'Add member', exact: true })", inAssertion: false, status: 'proposed' });
  expect((await senior('GET', `${p}/automation/scripts/${id}`)).body.version).toBe(1); // nothing changes by itself
  expect((await senior('POST', `${p}/automation/recommendations/${suggestion.id}/decision`, { decision: 'approved' })).body).toEqual({ version: 2 });
  expect((await senior('POST', `${p}/automation/recommendations/${suggestion.id}/decision`, { decision: 'approved' })).status).toBe(409);

  const again = await finished((await senior('POST', `${p}/jobs/${first}/rerun`, { failedOnly: true })).body.id);
  expect(again.results.map((r: { title: string; status: string }) => [r.title, r.status])).toEqual([['add a member', 'passed'], ['wrong expectation', 'failed']]);
});

test('tests/auth.setup.ts signs in once, and the tests start signed in, also when failed tests run again', async () => {
  const setup = await script('tests/auth.setup.ts', `import { test } from '@playwright/test';
import { signIn } from '../helpers/sign-in';
test('sign in', async ({ page }) => {
  await signIn(page);
  await page.waitForURL('**/members');
  await page.context().storageState({ path: '.auth/state.json' });
});
`);
  const id = await script('tests/signed-in.spec.ts', `import { expect, test } from '@playwright/test';
test('starts signed in', { tag: '@smoke' }, async ({ page }) => {
  await page.goto('/members');
  await expect(page.getByRole('heading')).toHaveText('Members');
  expect(process.env.TEST_PARALLEL_INDEX).toBe('no such value');
});
`);
  const first = await finished(await run({ scriptIds: [id] }));
  const titles = [['sign in', 'sign-in', 'passed'], ['starts signed in', 'chromium', 'failed']];
  const seen = (job: { results: { title: string; browser: string; status: string }[] }) => job.results.map((r) => [r.title, r.browser, r.status]);
  expect(seen(first)).toEqual(titles);
  expect(first.results[1].errorMessage).toContain('no such value');
  expect(seen(await finished((await senior('POST', `${p}/jobs/${first.id}/rerun`, { failedOnly: true })).body.id))).toEqual(titles);
  await senior('PATCH', `${p}/automation/scripts/${setup}`, { baseVersion: 1, status: 'archived' }); // the other tests sign in themselves
});

test('a run without a real result is an error, never a pass', async () => {
  const broken = await script('tests/syntax.spec.ts', 'this is not typescript');
  const skipped = await script('tests/skipped.spec.ts', `import { test } from '@playwright/test';\ntest.skip('later', () => {});\n`);
  const [a, b] = await Promise.all([await run({ scriptIds: [broken] }), await run({ scriptIds: [skipped] })].map((id) => finished(id)));
  expect(a).toMatchObject({ status: 'error', total: 0 });
  expect(a.error).toContain('SyntaxError');
  expect(b).toMatchObject({ status: 'error', skipped: 1, error: 'Every test was skipped, so nothing was checked.' });
});

test('a script cannot reach the secrets, the database or the files of the worker', async () => {
  const id = await script('tests/escape.spec.ts', `import { expect, test } from '@playwright/test';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
const read = (path: string) => { try { return readFileSync(path, 'latin1'); } catch { return ''; } };
const reach = (host: string, port: number) => new Promise((done) => connect({ host, port, timeout: 1500 }).on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false)));
test('escape', async ({}, info) => {
  expect(process.getuid!()).not.toBe(0);
  expect(Object.keys(process.env).filter((k) => /TOKEN|QUEUE/.test(k))).toEqual([]);
  for (const pid of [1, process.ppid, 7, 8, 9]) expect(read('/proc/' + pid + '/environ')).not.toMatch(/WORKER_TOKEN|QUEUE_URL/);
  expect(await reach('postgres', 5432)).toBe(false);
  expect(await reach('keycloak', 8080)).toBe(false);
  expect(() => writeFileSync('/app/dist/main.js', '')).toThrow();
  symlinkSync('/proc/1/environ', info.outputPath('stolen.txt'));
  info.attachments.push({ name: 'stolen', path: info.outputPath('stolen.txt'), contentType: 'text/plain' });
});
`);
  const job = await run({ scriptIds: [id] });
  expect(await finished(job), await logs(job)).toMatchObject({ status: 'passed' });
  expect((await evidence(job)).some((f) => f.fileName.includes('stolen'))).toBe(false);
  expect(await logs(job)).toContain('Skipped the attachment stolen');
});

test('cancelling ends a running and a waiting job, and leaves no process behind', async () => {
  const slow = await script('tests/slow.spec.ts', `import { test } from '@playwright/test';\ntest('slow', async ({ page }) => { test.setTimeout(0); await page.goto('/'); await page.waitForTimeout(600000); });\n`);
  const running = await run({ scriptIds: [slow] });
  const waiting = await run({ scriptIds: [slow] });
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${running}`)).body.results.length, { timeout: 30_000 }).toBe(1);
  expect((await senior('POST', `${p}/jobs/${waiting}/cancel`)).body).toEqual({ status: 'cancelled' });
  expect((await senior('POST', `${p}/jobs/${running}/cancel`)).body).toEqual({ status: 'running' });
  expect(await finished(running, 15)).toMatchObject({ status: 'cancelled', results: [expect.objectContaining({ status: 'interrupted' })] });
  expect(compose('exec', '-T', 'browser-worker', 'sh', '-c', 'cat /proc/[0-9]*/status | grep -c "^Uid:.1001" ; ls /work')).toBe('0');
  expect((await senior('POST', `${p}/jobs/${running}/cancel`)).status).toBe(409); // finished jobs do not change
});

test('jobs survive an outage of the queue, and a silent worker ends its job', async () => {
  test.setTimeout(120_000);
  compose('stop', '-t', '1', 'valkey');
  const id = await run({ scriptIds: [ids['login']] });
  expect((await senior('GET', `${p}/jobs/${id}`)).body.status).toBe('queued');
  compose('start', 'valkey');
  expect(await finished(id, 60)).toMatchObject({ status: 'passed' });

  const lost = await run({ scriptIds: [(await senior('GET', `${p}/automation/scripts?search=slow`)).body.items[0].id] });
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${lost}`)).body.status, { timeout: 30_000 }).toBe('running');
  compose('pause', 'browser-worker');
  sql('postgres', `UPDATE automation_jobs SET heartbeat_at = now() - interval '2 minutes' WHERE id = '${lost}'`);
  const job = await finished(lost, 25);
  compose('unpause', 'browser-worker');
  expect(job.status).toBe('error');
  expect(job.error).toContain('stopped responding');
});

test('production needs an Admin Tester and a confirmation; runner calls need the right token', async ({ request }) => {
  const body = { environmentId: ids['live'], scriptIds: [ids['login']] };
  expect((await senior('POST', `${p}/jobs/runs`, { ...body, confirmProduction: true })).status).toBe(403);
  expect((await admin('POST', `${p}/jobs/runs`, body)).body.detail).toContain('Confirm');
  // The database refuses it as well.
  const seniorId = sql('postgres', `SELECT id FROM users WHERE email = 'senior@example.test'`);
  expect(sql('qorvex_app', `BEGIN; SELECT set_config('app.user_id', '${seniorId}', true); INSERT INTO automation_jobs (project_id, type, title, environment_id, settings, created_by) VALUES ('${p.split('/')[1]}', 'browser.run', 'x', '${ids['live']}', '{}', '${seniorId}')`)).toContain('row-level security');

  const claim = await request.post('/api/v1/worker/claim', { headers: { 'x-worker-token': env['QORVEX_WORKER_TOKEN']! }, data: { jobId: ids['env'], worker: 'x' } });
  expect(claim.status()).toBe(404);
  const job = (await senior('GET', `${p}/jobs`)).body.items[0].id;
  for (const headers of [{}, { 'x-job-token': 'guess' }]) {
    expect((await request.post(`/api/v1/runner/${job}/finish`, { headers, data: { outcome: 'completed' } })).status()).toBe(410);
  }
});

test('Application Explorer maps the signed-in application, changes nothing, and finds what a release changed', async () => {
  const before = JSON.parse(site('/audit'));
  const explore = async (label: string, environmentId = ids['env']) => {
    const res = await senior('POST', `${p}/jobs/explorations`, { environmentId, maxPages: 20, maxDepth: 4, signIn: true, label });
    const job = await finished(res.body.id);
    expect(job, `${job.error} ${await logs(job.id)}`).toMatchObject({ status: 'passed' });
    return (await senior('GET', `${p}/application-versions/${job.applicationVersionId}`)).body;
  };
  const v1 = await explore('1.0');
  expect(v1).toMatchObject({ label: '1.0', signedIn: true, truncated: false });
  const routes = Object.fromEntries(v1.pages.map((x: { route: string }) => [x.route, x]));
  expect(Object.keys(routes).sort()).toEqual(['/', '/login', '/members', '/members/:id']);
  expect(routes['/login']).toMatchObject({ requiresLogin: false, components: expect.arrayContaining([expect.objectContaining({ name: 'User name' })]) });
  expect([routes['/'].requiresLogin, routes['/members'].requiresLogin]).toEqual([false, true]);
  const parts = routes['/members'].components;
  expect(parts).toContainEqual(expect.objectContaining({ kind: 'input', name: 'Full name', locator: "getByLabel('Full name')", details: expect.objectContaining({ required: true, maxLength: 50, validationMessage: expect.any(String) }) }));
  expect(parts).toContainEqual(expect.objectContaining({ kind: 'dropdown', name: 'Level', details: expect.objectContaining({ options: ['Basic', 'Gold'] }) }));
  expect(parts).toContainEqual(expect.objectContaining({ kind: 'table', name: 'Members', details: expect.objectContaining({ columns: ['Name', 'Action'] }) }));
  const after = JSON.parse(site('/audit'));
  expect(after.members).toEqual(before.members); // no delete link was opened
  expect(after.posts).toBe(before.posts + 1); // the sign-in, and no other form

  // A start page without any link: the pages behind the sign-in are found all the same.
  const plain = await admin('POST', `${p}/environments`, { kind: 'testing', name: 'Plain start', baseUrl: 'http://sample-site:4000/plain', loginUrl: 'http://sample-site:4000/login', authUsername: 'sample.user', authPassword: SECRET });
  expect(plain.status, JSON.stringify(plain.body)).toBe(201);
  const unlinked = await explore('plain', plain.body.id);
  expect(unlinked.pages.map((x: { route: string }) => x.route)).toEqual(expect.arrayContaining(['/plain', '/login', '/members', '/members/:id']));

  site('/release', { version: 2 });
  const v2 = await explore('2.0');
  const differences = (await senior('GET', `${p}/application-versions/${v2.id}/differences?with=${v1.id}`)).body;
  expect(differences.find((d: { route: string }) => d.route === '/events').change).toBe('added');
  const members = differences.find((d: { route: string }) => d.route === '/members');
  expect(members.added).toContain('button: Add new member');
  expect(members.removed).toContain('button: Add member');
  site('/release', { version: 1 });
});
