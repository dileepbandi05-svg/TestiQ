import { expect, test, type Page } from '@playwright/test';
import { client, compose, signIn, sql } from './support.ts';

// Load tests, pictures and accessibility against tests/sample-site. Runs after phase1.spec.ts.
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

const load = (d: object) => ({ performance: {
  method: 'GET', path: '/api/echo', headers: [], auth: 'none', bodyType: 'none', body: '', timeoutMs: 2000, followRedirects: true, verifyCertificate: true, users: 5, durationSeconds: 3, rampUpSeconds: 0, pauseMs: 50,
  checks: [{ type: 'p95', operator: 'less', value: '1000' }, { type: 'errors', operator: 'less', value: '1' }], ...d,
} });
const page = (d: object) => ({ visual: { path: '/look', signIn: false, width: 800, height: 600, fullPage: true, hide: ['.now'], compare: true, tolerance: 0.1, accessibility: 'off', timeoutMs: 10_000, ...d } });
const collection = async (kind: string, name: string, tests: [string, object][]): Promise<string> => {
  const made = await senior('POST', `${p}/services/collections`, { kind, name });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  for (const [title, d] of tests) {
    const res = await senior('POST', `${p}/services/collections/${made.body.id}/tests`, { name: title, ...d });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
  return made.body.id;
};
const finished = async (id: string) => {
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.finishedAt, { timeout: 45_000, intervals: [300] }).not.toBeNull();
  return (await senior('GET', `${p}/jobs/${id}`)).body;
};
const run = async (collectionId: string, more: object = {}) => {
  const res = await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['env'], collectionId, ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return finished(res.body.id);
};
const result = (job: { results: { title: string }[] }, title: string): any => job.results.find((r) => r.title === title)!;
const paint = (colour: string) => compose('exec', '-T', 'sample-site', 'node', '-e', `fetch('http://127.0.0.1:4000/look',{method:'POST',body:'${colour}'}).then(r=>r.text()).then(console.log)`);
const files = async (job: string, of: string) => (await senior('GET', `${p}/evidence?jobId=${job}&resultId=${of}`)).body as { id: string; fileName: string }[];
const problems = (at: Page) => { const all: string[] = []; at.on('console', (m) => { if (m.type() === 'error') all.push(m.text()); }); at.on('pageerror', (e) => all.push(e.message)); return all; };

test('set-up: a project with two environments', async ({ browser, request }) => {
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => {
    const context = await browser.newContext();
    tokens[person] = await signIn(await context.newPage(), person);
    await context.close();
  }));
  admin = client(request, tokens['admin']!);
  p = `projects/${(await admin('POST', 'projects', { key: `V${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Seventh ${Date.now()}` })).body.id}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) if (/senior|junior/.test(u.email)) expect((await admin('PUT', `${p}/members/${u.id}`)).status).toBe(204);
  const site = { kind: 'testing', baseUrl: 'http://sample-site:4000', loginUrl: 'http://sample-site:4000/login', authUsername: 'sample.user', authPassword: SECRET };
  ids['env'] = (await admin('POST', `${p}/environments`, { ...site, name: 'Sample' })).body.id;
  ids['other'] = (await admin('POST', `${p}/environments`, { ...site, name: 'Second' })).body.id;
  ids['live'] = (await admin('POST', `${p}/environments`, { ...site, name: 'Live', kind: 'production' })).body.id;
});

test('a load test measures real requests, checks its limits, and is compared with the run before', async () => {
  ids['load'] = await collection('performance', 'Load', [
    ['quick', load({})],
    ['too strict', load({ durationSeconds: 1, checks: [{ type: 'throughput', operator: 'greater', value: '1000000' }] })],
    ['busy server', load({ path: '/api/flaky', durationSeconds: 2 })],
    ['no answer', load({ path: '/api/slow', users: 1, durationSeconds: 1, timeoutMs: 400 })],
  ]);
  const job = await run(ids['load']);
  expect(job, `${job.error} ${JSON.stringify(job.results)}`).toMatchObject({ type: 'performance.run', status: 'failed', passed: 1, failed: 3 });
  const quick = result(job, 'quick');
  expect(quick.status).toBe('passed');
  // 5 users for 3 seconds, each with 50 ms of pause, send at most 300 requests.
  expect(quick.metrics.requests).toBeGreaterThan(100);
  expect(quick.metrics.requests).toBeLessThanOrEqual(305);
  expect(quick.metrics.failed).toBe(0);
  expect(quick.metrics.series.length).toBeGreaterThanOrEqual(3);
  expect(quick.before).toBeNull();
  expect(result(job, 'too strict').errorMessage).toContain('Requests per second is greater than 1000000');
  expect(result(job, 'busy server').metrics.errors).toBeGreaterThan(20);
  expect(result(job, 'busy server').metrics.errors).toBeLessThan(30);
  expect(result(job, 'busy server').errorMessage).toMatch(/\d+ × status 503/);
  expect(result(job, 'no answer').metrics.errors).toBe(100);
  expect(result(job, 'no answer').errorMessage).toContain('95% of answers in ms is less than 1000: it was nothing');
  expect((await files(job.id, quick.id)).map((f) => f.fileName).sort()).toEqual(['01-quick.json', '01-quick.txt']);

  const again = await finished((await senior('POST', `${p}/jobs/${job.id}/rerun`, {})).body.id);
  expect(result(again, 'quick').before).toMatchObject({ number: job.number, metrics: { requests: quick.metrics.requests } });
});

test('a load test stops when it is cancelled, and cannot reach TEST IQ itself', async () => {
  const long = await collection('performance', 'Long', [['minutes', load({ durationSeconds: 300 })]]);
  const { id } = (await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['env'], collectionId: long })).body;
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.status, { timeout: 15_000 }).toBe('running');
  await senior('POST', `${p}/jobs/${id}/cancel`);
  const from = Date.now();
  expect((await finished(id)).status).toBe('cancelled');
  expect(Date.now() - from).toBeLessThan(12_000);
  const inside = (await admin('POST', `${p}/environments`, { name: 'Inside', kind: 'testing', baseUrl: 'http://backend:3000' })).body.id;
  const refused = await run(long, { environmentId: inside });
  expect(refused.status).toBe('failed');
  expect(refused.results[0].errorMessage).toContain('part of TEST IQ');
  expect(refused.results[0].metrics).toBeNull();
});

test('a picture must be approved first, then a changed page fails and an unchanged one passes', async () => {
  paint('teal');
  ids['visual'] = await collection('visual', 'Look', [['look', page({})]]);
  const first = await run(ids['visual']);
  const look = result(first, 'look');
  expect(first.status).toBe('failed');
  expect(look.errorMessage).toContain('no approved picture');
  expect((await files(first.id, look.id)).map((f) => f.fileName)).toEqual(['01-look-actual.png']);
  expect((await junior('PUT', `${p}/services/results/${look.id}/baseline`)).status).toBe(403);
  expect((await senior('PUT', `${p}/services/results/${look.id}/baseline`)).status).toBe(204);
  expect(result((await senior('GET', `${p}/jobs/${first.id}`)).body, 'look').isBaseline).toBe(true);
  expect(first.status).toBe('failed'); // approving does not rewrite what happened

  // Nothing but the covered part differs.
  const same = await run(ids['visual']);
  expect(same.status, result(same, 'look').errorMessage).toBe('passed');

  paint('crimson');
  const changed = await run(ids['visual']);
  expect(changed.status).toBe('failed');
  expect(result(changed, 'look').errorMessage).toMatch(/^4\.\d\d% of the picture differs|^5\.\d\d% of the picture differs/);
  expect((await files(changed.id, result(changed, 'look').id)).map((f) => f.fileName).sort()).toEqual(['01-look-actual.png', '01-look-baseline.png', '01-look-difference.png']);

  // Another environment has its own pictures.
  expect(result(await run(ids['visual'], { environmentId: ids['other'] }), 'look').errorMessage).toContain('no approved picture');
  const audit = (await admin('GET', 'audit-logs?pageSize=100')).body.items as { action: string }[];
  expect(audit.some((a) => a.action === 'baseline.approved')).toBe(true);
});

test('accessibility problems of the chosen impact fail, pages behind the sign-in are reached, and errors are explained', async () => {
  const only = { compare: false, accessibility: 'serious' };
  const id = await collection('visual', 'Access', [
    ['barriers', page({ path: '/barriers', ...only })],
    ['clean', page({ path: '/', ...only })],
    ['members', page({ path: '/members', signIn: true, waitFor: 'h1:has-text("Members")', ...only })],
    ['members, signed out', page({ path: '/members', waitFor: 'h1:has-text("Members")', timeoutMs: 2000, ...only })],
    ['missing', page({ path: '/nowhere', ...only })],
  ]);
  const job = await run(id);
  const status = Object.fromEntries(job.results.map((r: { title: string; status: string }) => [r.title, r.status]));
  expect(status, JSON.stringify(job.results.map((r: { title: string; errorMessage: string }) => [r.title, r.errorMessage]))).toEqual({ barriers: 'failed', clean: 'passed', members: 'passed', 'members, signed out': 'timed_out', missing: 'failed' });
  const barriers = result(job, 'barriers');
  for (const rule of ['image-alt', 'button-name', 'label']) expect(barriers.errorMessage).toContain(rule);
  const [report] = await files(job.id, barriers.id);
  expect(report!.fileName).toBe('01-barriers-accessibility.txt');
  expect((await senior('GET', `${p}/evidence/${report!.id}/content`)).raw.toString()).toContain('dequeuniversity.com');
  expect(result(job, 'missing').errorMessage).toContain('answered 404');
  expect(JSON.stringify([job, (await senior('GET', `${p}/jobs/${job.id}/logs`)).body])).not.toContain(JSON.stringify(SECRET).slice(1, -1));
});

test('definitions, roles, production and isolation are guarded', async () => {
  const add = async (kind: string, d: object) => (await senior('POST', `${p}/services/collections/${ids[kind]}/tests`, { name: 'x', ...d })).status;
  expect(await add('load', load({ users: 201 }))).toBe(400);
  expect(await add('load', load({ durationSeconds: 601 }))).toBe(400);
  expect(await add('load', load({ durationSeconds: 3, rampUpSeconds: 3 }))).toBe(400);
  expect(await add('load', load({ checks: [] }))).toBe(400);
  expect(await add('load', load({ path: 'http://elsewhere.test/' }))).toBe(400);
  expect(await add('load', page({}))).toBe(400);
  expect(await add('visual', page({ compare: false }))).toBe(400);
  expect(await add('visual', page({ path: '//elsewhere.test' }))).toBe(400);
  expect((await junior('GET', `${p}/services/collections?kind=visual`)).status).toBe(403);
  for (const kind of ['load', 'visual']) {
    expect((await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['live'], collectionId: ids[kind] })).status).toBe(403);
    expect((await admin('POST', `${p}/jobs/service-runs`, { environmentId: ids['live'], collectionId: ids[kind] })).status).toBe(400);
  }
  const loadResult = (await senior('GET', `${p}/jobs?type=performance.run`)).body.items[0].id;
  const other = (await senior('GET', `${p}/jobs/${loadResult}`)).body.results[0].id;
  expect((await senior('PUT', `${p}/services/results/${other}/baseline`)).status).toBe(404);
  const user = sql('postgres', `SELECT id FROM users WHERE email = 'junior@example.test'`);
  expect(sql('postgres', 'SELECT count(*) > 0 FROM visual_baselines')).toBe('t');
  expect(compose('exec', '-T', 'postgres', 'psql', '-U', 'qorvex_app', '-d', 'qorvex', '-qAt', '-c', `SET app.user_id = '${user}'`, '-c', 'SELECT count(*) FROM visual_baselines')).toBe('0');
});

const start = async (at: Page) => {
  await at.getByRole('dialog').getByLabel('Environment').click();
  await at.getByRole('option', { name: 'Sample (testing)' }).click();
  await at.getByRole('button', { name: 'Start run' }).click();
};
const newCollection = async (at: Page, name: string) => {
  await at.getByRole('button', { name: 'New collection' }).click();
  await at.getByLabel('Name', { exact: true }).fill(name);
  await at.getByRole('button', { name: 'Create collection' }).click();
  await at.getByRole('button', { name: 'New test' }).click();
};

test('on screen: write and run a load test, and read its figures', async ({ page: at }) => {
  const errors = problems(at);
  await signIn(at, 'senior');
  await at.goto(`/p/${p.split('/')[1]}/performance-tests`);
  await expect(at.getByRole('link', { name: 'Performance Testing' })).toBeVisible();
  await newCollection(at, 'Load on screen');
  await at.getByLabel('Test name').fill('echo');
  await at.getByLabel('Path').fill('/api/echo');
  await at.getByLabel('Users at the same time').fill('4');
  await at.getByLabel('Duration in seconds').fill('6');
  await at.getByLabel('Start users over, seconds').fill('2');
  await at.getByLabel('Pause between requests, ms').fill('20');
  await at.getByRole('button', { name: 'Save test' }).click();
  await expect(at.getByText('GET /api/echo, 4 users, 6 s')).toBeVisible();
  await at.getByRole('button', { name: 'Run all tests' }).click();
  await start(at);
  await expect(at.getByText('1 passed, 0 failed').first()).toBeVisible({ timeout: 30_000 });
  await expect(at.getByRole('row', { name: /Requests per second/ }).first()).toBeVisible();
  const chart = at.locator('q-line-chart').first();
  await chart.scrollIntoViewIfNeeded();
  await chart.locator('svg').hover();
  await expect(chart.locator('.tip')).toBeVisible();
  expect(await at.locator('mat-sidenav-content').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await at.locator('q-load-figures').screenshot({ path: 'test-results/ui-load.png' });
  await at.getByRole('button', { name: 'Run again' }).click();
  await expect(at.getByRole('columnheader', { name: /the run before/ })).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('on screen: write a page test, approve its picture, see what changed', async ({ page: at }) => {
  const errors = problems(at);
  paint('teal');
  await signIn(at, 'senior');
  await at.goto(`/p/${p.split('/')[1]}/visual-tests`);
  await newCollection(at, 'Pages on screen');
  await at.getByLabel('Test name').fill('look');
  await at.getByLabel('Path').fill('/look');
  await at.getByLabel('Parts to cover').fill('.now');
  await at.screenshot({ path: 'test-results/ui-page-editor.png' });
  await at.getByRole('button', { name: 'Save test' }).click();
  await expect(at.getByText('Picture and Accessibility')).toBeVisible();
  await at.getByRole('button', { name: 'Run all tests' }).click();
  await start(at);
  await at.getByRole('button', { name: 'Approve the new picture of look' }).click({ timeout: 30_000 });
  await at.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(at.getByText('is the approved one for this environment')).toBeVisible();
  await at.getByRole('button', { name: 'Run again' }).click();
  await expect(at.getByText('1 passed, 0 failed').first()).toBeVisible({ timeout: 30_000 });
  paint('crimson');
  await at.getByRole('button', { name: 'Run again' }).click();
  await expect(at.getByText('0 passed, 1 failed').first()).toBeVisible({ timeout: 30_000 });
  await expect(at.getByAltText('Differences in red of look')).toBeVisible();
  await at.locator('q-picture-comparison').screenshot({ path: 'test-results/ui-pictures.png' });
  expect(errors).toEqual([]);
});
