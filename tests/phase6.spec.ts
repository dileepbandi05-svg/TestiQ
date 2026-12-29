import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { client, signIn, sql } from './support.ts';

// Android tests with tests/sample-app. Runs after phase1.spec.ts. Needs the Android SDK and a started device:
// QORVEX_ENV_FILE=.env.acceptance node scripts/android.mjs --headless, and QORVEX_TEST_ANDROID=1 for the tests.
test.skip(!process.env['QORVEX_TEST_ANDROID'], 'No Android device was offered');
test.describe.configure({ mode: 'serial', timeout: 150_000 });
type Call = ReturnType<typeof client>;
const SECRET = 'S@mple "pass" 1';
const APK = join(tmpdir(), `sample-app-${process.pid}.apk`);
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
let admin: Call, senior: Call, junior: Call;
let p: string;

test.beforeEach(({ request }) => {
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  junior = client(request, tokens['junior']!);
});

const SIGN_IN = [
  { action: 'type', by: 'id', target: 'user', value: '{{username}}' }, { action: 'type', by: 'id', target: 'password', value: '{{password}}' }, { action: 'tap', by: 'text', target: 'Continue' },
  { action: 'see', by: 'text', target: 'Members' },
];
const steps = (list: object[], d: object = {}) => ({ android: { fresh: true, steps: list, timeoutMs: 8000, ...d } });
const collection = async (name: string, connection: string, tests: [string, object][]): Promise<string> => {
  const made = await senior('POST', `${p}/services/collections`, { kind: 'android', name, connection });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  for (const [title, d] of tests) {
    const res = await senior('POST', `${p}/services/collections/${made.body.id}/tests`, { name: title, ...d });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
  return made.body.id;
};
const start = async (collectionId: string, more: object = {}): Promise<string> => {
  const res = await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['env'], collectionId, ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
};
const finished = async (id: string) => {
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.finishedAt, { timeout: 140_000, intervals: [500] }).not.toBeNull();
  return (await senior('GET', `${p}/jobs/${id}`)).body;
};
const result = (job: { results: { title: string }[] }, title: string): any => job.results.find((r) => r.title === title)!;
const send = (token: string, name: string, data: Buffer, fileName = 'app.apk') => fetch(`${test.info().project.use.baseURL}/api/v1/${p}/android-apps`, {
  method: 'POST', headers: { authorization: `Bearer ${token}` }, body: (() => { const f = new FormData(); f.append('name', name); f.append('file', new Blob([new Uint8Array(data)]), fileName); return f; })(),
});
const problems = (at: Page) => { const all: string[] = []; at.on('console', (m) => { if (m.type() === 'error') all.push(m.text()); }); at.on('pageerror', (e) => all.push(e.message)); return all; };

test('set-up: a project, the sample app and a device', async ({ browser, request }) => {
  execFileSync(process.execPath, [join(import.meta.dirname, 'sample-app', 'build.mjs'), APK], { stdio: 'ignore' });
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => {
    const context = await browser.newContext();
    tokens[person] = await signIn(await context.newPage(), person);
    await context.close();
  }));
  admin = client(request, tokens['admin']!);
  p = `projects/${(await admin('POST', 'projects', { key: `A${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Sixth ${Date.now()}` })).body.id}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) if (/senior|junior/.test(u.email)) expect((await admin('PUT', `${p}/members/${u.id}`)).status).toBe(204);
  ids['env'] = (await admin('POST', `${p}/environments`, { kind: 'testing', name: 'Sample', baseUrl: 'http://sample-site:4000', authUsername: 'sample.user', authPassword: SECRET })).body.id;
  await expect.poll(async () => (await admin('GET', `${p}/jobs/workers`)).body.find((w: { kind: string }) => w.kind === 'android')?.capabilities.ready, { timeout: 45_000, message: 'Start the device first, see the top of this file' }).toBe(true);
});

test('only real APK files are taken, only from people who may manage tests, and old builds are removed', async () => {
  const apk = readFileSync(APK);
  expect((await send(tokens['junior']!, 'Sample', apk)).status).toBe(403);
  expect((await junior('GET', `${p}/android-apps`)).status).toBe(403);
  expect((await send(tokens['senior']!, 'Sample', Buffer.from('not an app'))).status).toBe(400);
  expect((await send(tokens['senior']!, 'Sample', Buffer.from('PK\u0003\u0004 some other archive'))).status).toBe(400);
  for (let i = 1; i <= 6; i++) expect((await send(tokens['senior']!, i % 2 ? 'Sample' : 'sample', apk, `build-${i}.apk`)).status).toBe(201);
  expect((await senior('GET', `${p}/android-apps`)).body).toMatchObject([{ fileName: 'build-6.apk', builds: 5, sizeBytes: apk.length }]);
  expect((await senior('POST', `${p}/android-apps`, { name: 'Settings', package: 'com.android.settings' })).status).toBe(201);
  expect((await senior('POST', `${p}/android-apps`, { name: 'Bad', package: 'x; rm -rf /' })).status).toBe(400);
  expect((await senior('POST', `${p}/android-apps`, { name: 'Neither' })).status).toBe(400);
});

test('tests without a check or an element are refused', async () => {
  const id = await collection('Rules', 'Sample', []);
  const add = (d: object) => senior('POST', `${p}/services/collections/${id}/tests`, { name: 'x', ...d });
  expect((await add(steps([{ action: 'tap', by: 'text', target: 'Continue' }]))).body.detail).toContain('checks something');
  expect((await add(steps([{ action: 'see', by: 'text' }]))).body.detail).toContain('which element');
  expect((await add(steps([{ action: 'shell', target: 'reboot' }]))).status).toBe(400);
  const see = { action: 'see', by: 'text', target: 'x' };
  expect((await add(steps([{ action: 'swipe', value: 'away' }, see]))).body.detail).toContain('up, down, left or right');
  expect((await add(steps([{ action: 'long_press' }, see]))).body.detail).toContain('which element');
  expect((await add(steps([see], { record: 'sometimes' }))).status).toBe(400);
  expect((await senior('POST', `${p}/services/collections`, { kind: 'android', name: 'No app' })).status).toBe(400);
  const other = await collection('Unknown app', 'Nothing', [['t', steps([{ action: 'see', by: 'text', target: 'x' }])]]);
  expect((await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['env'], collectionId: other })).status).toBe(409);
  expect((await senior('DELETE', `${p}/android-apps/Sample`)).status).toBe(409);
});

test('the app is installed and used on the device, faults are found, and the password stays hidden', async () => {
  ids['main'] = await collection('Members', 'Sample', [
    ['signs in', steps([...SIGN_IN, { action: 'equals', by: 'id', target: 'count', value: 'Visits: 0' }, { action: 'tap', by: 'part', target: 'Count a' }, { action: 'equals', by: 'id', target: 'count', value: 'Visits: 1' }, { action: 'picture' }])],
    ['keeps its data', steps([{ action: 'restart' }, ...SIGN_IN, { action: 'contains', by: 'id', target: 'count', value: '1' }], { fresh: false })],
    ['starts empty and scrolls', steps([...SIGN_IN, { action: 'equals', by: 'id', target: 'count', value: 'Visits: 0' }, { action: 'not_see', by: 'text', target: 'Member 60' }, { action: 'scroll_to', by: 'description', target: 'end' }, { action: 'see', by: 'xpath', target: '//*[@text="Member 60"]' }])],
    ['wrong password', steps([{ action: 'type', by: 'id', target: 'user', value: 'x' }, { action: 'tap', by: 'text', target: 'Continue' }, { action: 'equals', by: 'id', target: 'message', value: 'Welcome' }], { timeoutMs: 1500 })],
    ['not there', steps([{ action: 'see', by: 'text', target: 'No such text' }], { timeoutMs: 1000 })],
    ['crashes', steps([...SIGN_IN, { action: 'tap', by: 'text', target: 'Crash' }, { action: 'see', by: 'text', target: 'Members' }, { action: 'equals', by: 'id', target: 'count', value: 'after the crash' }], { timeoutMs: 6000 })],
  ]);
  const job = await finished(ids['job'] = await start(ids['main']));
  expect(job, `${job.error} ${JSON.stringify(job.results)}`).toMatchObject({ type: 'android.run', status: 'failed', passed: 3, failed: 3 });
  for (const name of ['signs in', 'keeps its data', 'starts empty and scrolls']) expect(result(job, name).status, name).toBe('passed');
  expect(result(job, 'wrong password').errorMessage).toContain('it was "Wrong user name or password"');
  expect(result(job, 'not there')).toMatchObject({ status: 'timed_out' });
  expect(result(job, 'crashes').errorMessage).toContain('has crashed');
  expect(result(job, 'signs in').steps[1]).toMatchObject({ title: 'Type "{{password}}" into id "password"' });
  const files = (await senior('GET', `${p}/evidence?jobId=${ids['job']}`)).body as { fileName: string; sizeBytes: number }[];
  expect(files.filter((f) => f.fileName.endsWith('-screen.png'))).toHaveLength(6);
  expect(files.some((f) => /elements\.txt$/.test(f.fileName))).toBe(true);
  expect(files.filter((f) => f.fileName.endsWith('.png')).every((f) => f.sizeBytes > 3000)).toBe(true);
  // The three that failed have a video, and only the crash has a trace.
  expect(files.filter((f) => f.fileName.endsWith('-video.mp4')).map((f) => f.fileName.slice(0, 2)).sort()).toEqual(['04', '05', '06']);
  expect(files.filter((f) => f.fileName.endsWith('-crash.txt')).map((f) => f.fileName.slice(0, 2))).toEqual(['06']);
  // Neither the password nor the address of the app is kept.
  const logs = JSON.stringify((await senior('GET', `${p}/jobs/${ids['job']}/logs?limit=1000`)).body) + JSON.stringify(job);
  expect(logs).not.toContain('S@mple');
  expect(logs).not.toMatch(/runner-apps\/[\w-]{10}/);
});

test('swipe and hold, video, the log of the app only, and a crash after the last step', async () => {
  const card = { by: 'id', target: 'card' };
  const id = await collection('Gestures', 'Sample', [
    ['swipes and holds', steps([...SIGN_IN, { action: 'swipe', value: 'left', ...card }, { action: 'equals', ...card, value: 'Swiped left' }, { action: 'swipe', value: 'right', ...card }, { action: 'equals', ...card, value: 'Swiped right' },
      { action: 'long_press', ...card }, { action: 'equals', ...card, value: 'Held' }, { action: 'swipe', value: 'up' }, { action: 'swipe', value: 'up' }, { action: 'not_see', by: 'text', target: 'Members' }, { action: 'swipe', value: 'down' }, { action: 'swipe', value: 'down' }, { action: 'swipe', value: 'down' }, { action: 'see', by: 'text', target: 'Members' }], { record: 'always' })],
    ['crashes at the end', steps([...SIGN_IN, { action: 'tap', by: 'text', target: 'Crash' }], { record: 'off' })],
    ['works again', steps(SIGN_IN)],
  ]);
  const jobId = await start(id), job = await finished(jobId);
  expect(result(job, 'swipes and holds'), JSON.stringify(job.results)).toMatchObject({ status: 'passed' });
  expect(result(job, 'swipes and holds').steps[4]).toMatchObject({ title: 'Swipe left on id "card"' });
  expect(result(job, 'crashes at the end')).toMatchObject({ status: 'failed' });
  expect(result(job, 'crashes at the end').errorMessage).toContain('The app has crashed: java.lang.IllegalStateException: sample crash');
  expect(result(job, 'works again').status).toBe('passed');
  const files = (await senior('GET', `${p}/evidence?jobId=${jobId}`)).body as { id: string; fileName: string; contentType: string; sizeBytes: number }[];
  const read = async (end: string) => { const all = files.filter((f) => f.fileName.endsWith(end)); expect(all, end).toHaveLength(1); return (await senior('GET', `${p}/evidence/${all[0]!.id}/content`)).raw as Buffer; };
  expect(files.find((f) => f.fileName.endsWith('.mp4'))).toMatchObject({ fileName: '01-swipes-and-holds-video.mp4', contentType: 'video/mp4' });
  ids['video'] = jobId; ids['gestures'] = id;
  expect((await read('-video.mp4')).length).toBeGreaterThan(20_000);
  expect((await read('-crash.txt')).toString()).toMatch(/Main\.java:\d+|test\.iq\.sample\.Main/);
  const log = (await read('-device-log.txt')).toString();
  expect(log).toContain('signed in with');
  expect(log).not.toContain('S@mple');
  expect(log, 'other programs on the device').not.toMatch(/ActivityManager|SystemUI/);
});

test('an app that hangs is noticed', async () => {
  const id = await collection('Hangs', 'Sample', [['freezes', steps([...SIGN_IN, { action: 'tap', by: 'text', target: 'Freeze' }, { action: 'back' }, { action: 'see', by: 'text', target: 'never' }], { timeoutMs: 15_000 })]]);
  const job = await finished(await start(id));
  expect(result(job, 'freezes').errorMessage, JSON.stringify(job.results)).toContain('did not react any more');
});

test('an app that is already on the device can be tested, and one that is not is explained', async () => {
  const settings = await collection('Settings', 'Settings', [['opens', steps([{ action: 'see', by: 'part', target: 'Network' }], { fresh: false, timeoutMs: 20_000 })]]);
  const job = await finished(await start(settings));
  expect(job, `${job.error} ${JSON.stringify(job.results)}`).toMatchObject({ status: 'passed' });
  await senior('POST', `${p}/android-apps`, { name: 'Absent', package: 'com.example.absent' });
  const absent = await finished(await start(await collection('Absent', 'Absent', [['x', steps([{ action: 'see', by: 'text', target: 'x' }])]])));
  expect(absent).toMatchObject({ status: 'error' });
  expect(absent.error).toContain('not installed on the device');
});

test('a run can be cancelled, and the device is free afterwards', async () => {
  const long = await collection('Long', 'Sample', [['waits', steps([{ action: 'see', by: 'text', target: 'never' }], { timeoutMs: 100_000 })]]);
  const id = await start(long);
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.status, { timeout: 60_000 }).toBe('running');
  expect((await senior('POST', `${p}/jobs/${id}/cancel`)).status).toBeLessThan(300);
  expect(await finished(id)).toMatchObject({ status: 'cancelled' });
  const only = (await senior('GET', `${p}/services/collections/${ids['main']}`)).body.tests[0].id;
  expect(await finished(await start(ids['main']!, { testIds: [only] }))).toMatchObject({ status: 'passed', total: 1 });
});

test('Android tests run in a pipeline', async () => {
  const good = await collection('Smoke', 'Sample', [['sign-in page', steps([{ action: 'see', by: 'text', target: 'Sign in' }])]]);
  const made = await senior('POST', `${p}/pipelines`, { name: 'Android', environmentId: ids['env'], steps: [{ type: 'collection', collectionId: good }] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const { id } = (await senior('POST', `${p}/pipelines/${made.body.id}/runs`, {})).body;
  await expect.poll(async () => (await senior('GET', `${p}/pipelines/runs/${id}`)).body.finishedAt, { timeout: 120_000, intervals: [500] }).not.toBeNull();
  expect((await senior('GET', `${p}/pipelines/runs/${id}`)).body).toMatchObject({ status: 'passed' });
});

test('the page: device state, upload, editor and a run', async ({ page }) => {
  const seen = problems(page);
  await signIn(page, 'senior');
  await page.goto(`/p/${p.split('/')[1]}/android-tests`);
  await expect(page.getByText('Tests can run.')).toBeVisible();
  await expect(page.getByText('Not built yet')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Android Testing' })).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload APK' }).click();
  await (await chooser).setFiles(APK);
  await page.getByLabel('Name of the app').fill('From the page');
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'From the page' })).toBeVisible();

  await page.getByRole('button', { name: 'New collection' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Page test');
  await page.getByLabel('App', { exact: true }).click();
  await page.getByRole('option', { name: 'From the page' }).click();
  await page.getByRole('button', { name: 'Create collection' }).click();
  await page.getByRole('button', { name: 'New test' }).click();
  await page.getByLabel('Test name').fill('Refuses an empty form');
  await page.getByRole('group', { name: 'Step 1' }).getByLabel('Element').fill('Continue');
  await page.getByRole('button', { name: 'Save test' }).click();
  await expect(page.getByText('Step 2: say which element.')).toBeVisible();
  await page.getByRole('group', { name: 'Step 2' }).getByLabel('Element').fill('Wrong user name or password');
  await page.screenshot({ path: test.info().outputPath('editor.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save test' }).click();
  await expect(page.getByText('2 steps')).toBeVisible();
  await page.getByRole('button', { name: 'Run all tests' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /run|start/i }).click();
  await expect(page).toHaveURL(/android-tests\/runs\//);
  await expect(page.locator('.tag', { hasText: /^passed$/i }).first()).toBeVisible({ timeout: 100_000 });
  await page.screenshot({ path: test.info().outputPath('run.png'), fullPage: true });
  // The video plays in the page.
  await page.goto(`/p/${p.split('/')[1]}/android-tests/runs/${ids['video']}`);
  await page.locator('.file', { hasText: 'video.mp4' }).getByRole('button', { name: 'View' }).click();
  await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(3);
  await page.locator('video').evaluate(async (v: HTMLVideoElement) => { v.currentTime = v.duration - 1; await new Promise((done) => { v.onseeked = done; }); });
  await page.locator('video').screenshot({ path: test.info().outputPath('video.png') });
  // A swipe, edited on the page.
  await page.goto(`/p/${p.split('/')[1]}/android-tests/${ids['gestures']}`);
  await page.getByRole('button', { name: 'Edit swipes and holds' }).click();
  await expect(page.getByRole('group', { name: 'Step 5' }).getByLabel('Finger moves')).toContainText('Left');
  await expect(page.getByLabel('Video of the screen')).toContainText('Always keep');
  await page.screenshot({ path: test.info().outputPath('gestures.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save test' }).click();
  await expect(page.getByText('Test saved')).toBeVisible();
  expect((await senior('GET', `${p}/services/collections/${ids['gestures']}`)).body.tests[0].definition).toMatchObject({ record: 'always', steps: expect.arrayContaining([{ action: 'swipe', value: 'left', by: 'id', target: 'card' }, { action: 'swipe', value: 'up' }]) });
  await page.goto(`/p/${p.split('/')[1]}/android-tests`);
  await expect(page.getByText('Page test').first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('page.png'), fullPage: true });
  expect(seen).toEqual([]);
});

test('another project cannot see the apps, and changes are in the audit log', async () => {
  expect(Number(sql('postgres', `SELECT count(*) FROM audit_logs WHERE action = 'android_app.added'`))).toBeGreaterThan(6);
  const other = `projects/${(await admin('POST', 'projects', { key: `B${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Other ${Date.now()}` })).body.id}`;
  expect((await senior('GET', `${other}/android-apps`)).status).toBeGreaterThanOrEqual(400);
});
