import { spawnSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { client, compose, signIn, sql } from './support.ts';

// Git, pipelines and schedules, with the Git host that tests/sample-site plays. Runs after phase1.spec.ts.
test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
const TOKEN = 'git-token-1';
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
let admin: Call, senior: Call, junior: Call;
let p: string;

test.beforeEach(({ request }) => {
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  junior = client(request, tokens['junior']!);
});

/** Speaks to the pretended Git host from inside its container. */
const git = (path: string, data?: object): any => JSON.parse(compose('exec', '-T', 'sample-site', 'node', '-e',
  `fetch('http://127.0.0.1:4000/git/${path}',${JSON.stringify(data ? { method: 'POST', body: JSON.stringify(data) } : {})}).then(r=>r.text()).then(console.log)`));
const made = async (call: Call, path: string, body: object): Promise<string> => {
  const res = await call('POST', `${p}/${path}`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
};
const runs = async (pipeline: string) => (await senior('GET', `${p}/pipelines/runs?pipelineId=${pipeline}`)).body.items as any[];
const finished = async (id: string) => {
  await expect.poll(async () => (await senior('GET', `${p}/pipelines/runs/${id}`)).body.finishedAt, { timeout: 40_000, intervals: [300] }).not.toBeNull();
  return (await senior('GET', `${p}/pipelines/runs/${id}`)).body;
};
const start = async (pipeline: string) => finished((await senior('POST', `${p}/pipelines/${pipeline}/runs`, {})).body.id);
const step = (id: string) => ({ type: 'collection', collectionId: ids[id] });
const load = (durationSeconds: number) => ({ name: 'long', performance: { method: 'GET', path: '/api/echo', headers: [], auth: 'none', bodyType: 'none', body: '', timeoutMs: 2000, followRedirects: true, verifyCertificate: true, users: 1, durationSeconds, rampUpSeconds: 0, pauseMs: 100, checks: [{ type: 'errors', operator: 'less', value: '1' }] } });
const check = (repository = ids['repo']) => senior('POST', `${p}/git/repositories/${repository}/check`);
const problems = (at: Page) => { const all: string[] = []; at.on('console', (m) => { if (m.type() === 'error') all.push(m.text()); }); at.on('pageerror', (e) => all.push(e.message)); return all; };

test('set-up: a project with tests', async ({ browser, request }) => {
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => {
    const context = await browser.newContext();
    tokens[person] = await signIn(await context.newPage(), person);
    await context.close();
  }));
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  p = `projects/${(await admin('POST', 'projects', { key: `G${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Eighth ${Date.now()}` })).body.id}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) if (/senior|junior/.test(u.email)) expect((await admin('PUT', `${p}/members/${u.id}`)).status).toBe(204);
  ids['env'] = await made(admin, 'environments', { name: 'Sample', kind: 'testing', baseUrl: 'http://sample-site:4000' });
  ids['live'] = await made(admin, 'environments', { name: 'Live', kind: 'production', baseUrl: 'http://sample-site:4000' });
  ids['requirement'] = await made(senior, 'requirements', { title: 'Members can sign in' });
  ids['case'] = await made(senior, 'test-cases', { title: 'Sign in works', requirementIds: [ids['requirement']] });
  const request1 = (name: string, path: string) => ({ name, testCaseId: ids['case'], api: { method: 'GET', path, headers: [], auth: 'none', bodyType: 'none', body: '', timeoutMs: 5000, followRedirects: true, verifyCertificate: true, checks: [{ type: 'status', operator: 'equals', value: '200' }], extract: [] } });
  for (const [name, tests] of [['good', ['/api/echo', '/', '/broken']], ['bad', ['/nowhere', '/api/echo', '/', '/broken']]] as const) {
    ids[name] = await made(senior, 'services/collections', { kind: 'api', name });
    for (const path of tests) await made(senior, `services/collections/${ids[name]}/tests`, request1(`get ${path}`, path));
  }
  const script = async (path: string, tags: string[], body: string) => {
    const id = await made(senior, 'automation/scripts', { path, tags, content: `import { test, expect } from '@playwright/test';\ntest('${path}', async ({ page }) => { ${body} });\n` });
    return id;
  };
  ids['login'] = await script('tests/login.spec.ts', ['login'], `await page.goto('/login'); await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();`);
  ids['home'] = await script('tests/home.spec.ts', ['home'], `await page.goto('/');`);
  for (const id of ['login', 'home']) {
    const res = await senior('PATCH', `${p}/automation/scripts/${ids[id]}`, { status: 'approved', baseVersion: 1 });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  }
});

test('a repository is connected only when it can be read, and its token never comes back', async () => {
  const connect = (more: object) => admin('POST', `${p}/git/repositories`, { provider: 'github', apiUrl: 'http://sample-site:4000/git', path: 'team/shop', token: TOKEN, ...more });
  expect((await senior('POST', `${p}/git/repositories`, { provider: 'github', path: 'team/shop' })).status).toBe(403);
  expect((await connect({ token: 'wrong' })).body.detail).toContain('does not accept the access token');
  expect((await connect({ token: undefined })).body.detail).toContain('private repository needs an access token');
  expect((await connect({ branch: 'nowhere' })).body.detail).toContain('branch was not found');
  expect((await connect({ path: 'team' })).body.detail).toContain('owner/repository');
  expect((await connect({ path: 'team/moved' })).status).toBe(400); // redirects are not followed
  for (const apiUrl of ['http://backend:3000', 'http://keycloak:8080', 'http://postgres:5432', 'http://valkey:6379', 'http://web', 'http://127.0.0.1:3000', 'http://169.254.169.254']) expect((await connect({ apiUrl })).body.detail, apiUrl).toContain('part of TEST IQ');
  const res = await connect({});
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  ids['repo'] = res.body.id;
  const [repository] = (await senior('GET', `${p}/git/repositories`)).body;
  expect(repository).toMatchObject({ path: 'team/shop', branch: 'main', hasToken: true, checkError: '' });
  expect(JSON.stringify(repository)).not.toContain(TOKEN);
  expect(sql('postgres', `SELECT position('${TOKEN}' IN encode(token_enc, 'escape')) FROM git_repositories WHERE id = '${ids['repo']}'`)).toBe('0');
  expect(JSON.stringify((await admin('GET', 'audit-logs?pageSize=100')).body)).not.toContain(TOKEN);
  const { items } = (await senior('GET', `${p}/git/commits`)).body;
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ message: 'First version', url: '' }); // the host sent a script address as link
});

test('a change is linked to the tests it concerns', async () => {
  const number = (await senior('GET', `${p}/requirements/${ids['requirement']}`)).body.number;
  expect((await admin('PUT', `${p}/git/repositories/${ids['repo']}`, { areas: [{ pattern: 'src/login/**', tag: 'login' }] })).status).toBe(204);
  const { sha } = git('push', { message: `Sign in faster\n\nFor REQ-${number}`, files: ['src/login/form/a.ts', 'docs/x.md'] });
  expect((await check()).body.checkError).toBe('');
  const listed = (await senior('GET', `${p}/git/commits?search=${sha}`)).body.items[0];
  const { impact, files } = (await senior('GET', `${p}/git/commits/${listed.id}`)).body;
  expect(files).toHaveLength(2);
  expect(impact.uncovered).toBe(1);
  expect(impact.references).toEqual([expect.objectContaining({ kind: 'requirement', id: ids['requirement'] })]);
  expect(impact.scripts.map((s: { path: string }) => s.path)).toEqual(['tests/login.spec.ts']);
  expect(impact.scripts[0].reasons).toEqual(['Tag login, because src/login/form/a.ts changed']);
  expect(impact.collections.map((c: { name: string; reasons: string[] }) => [c.name, c.reasons])).toEqual([['bad', [`Covers REQ-${number}`]], ['good', [`Covers REQ-${number}`]]]);
  expect((await junior('GET', `${p}/git/commits`)).status).toBe(403);
});

test('the gate decides from the share of passed tests and open critical defects', async () => {
  const all = { environmentId: ids['env'], steps: [step('good'), { type: 'browser', tag: 'login' }] };
  ids['release'] = await made(senior, 'pipelines', { name: 'Release', ...all, blockOnCritical: true });
  const good = await start(ids['release']);
  expect(good, JSON.stringify(good)).toMatchObject({ status: 'passed', passed: 4, total: 4, trigger: 'person' });
  expect(good.jobs.map((j: { type: string }) => j.type).sort()).toEqual(['api.run', 'browser.run']);
  expect((await senior('GET', `${p}/jobs/${good.jobs[0].id}`)).body).toMatchObject({ origin: 'pipeline', pipelineRunId: good.id, pipelineRunNumber: good.number });

  const strict = await made(senior, 'pipelines', { name: 'Strict', environmentId: ids['env'], steps: [step('bad')], minPassRate: 76 });
  expect(await start(strict)).toMatchObject({ status: 'failed', passed: 3, total: 4, checks: [{ check: 'jobs', ok: true }, { check: 'pass_rate', ok: false, limit: 76, actual: 75 }] });
  expect((await senior('PUT', `${p}/pipelines/${strict}`, { name: 'Strict', environmentId: ids['env'], steps: [step('bad')], minPassRate: 75 })).status).toBe(204);
  expect((await start(strict)).status).toBe('passed');

  const defect = await made(senior, 'defects', { title: 'Nobody can pay', severity: 'critical' });
  const blocked = await start(ids['release']);
  expect(blocked).toMatchObject({ status: 'failed', passed: 4 });
  expect(blocked.checks).toContainEqual({ check: 'critical_defects', ok: false, limit: 0, actual: 1 });
  sql('postgres', `UPDATE defects SET status = 'closed' WHERE id = '${defect}'`);

  // One step that cannot start stops all of them.
  const broken = await made(senior, 'pipelines', { name: 'Broken', environmentId: ids['env'], steps: [step('good'), { type: 'browser', tag: 'missing' }] });
  const before = (await senior('GET', `${p}/jobs`)).body.total;
  expect((await senior('POST', `${p}/pipelines/${broken}/runs`, {})).body.detail).toContain('No approved test has the tag missing');
  expect((await senior('GET', `${p}/jobs`)).body.total).toBe(before);
  expect(await runs(broken)).toHaveLength(0);
  ids['broken'] = broken;
});

test('a pipeline run can be cancelled', async () => {
  const slow = await made(senior, 'services/collections', { kind: 'performance', name: 'slow' });
  await made(senior, `services/collections/${slow}/tests`, load(120));
  const pipeline = await made(senior, 'pipelines', { name: 'Slow', environmentId: ids['env'], steps: [{ type: 'collection', collectionId: slow }] });
  const { id } = (await senior('POST', `${p}/pipelines/${pipeline}/runs`, {})).body;
  await expect.poll(async () => (await senior('GET', `${p}/pipelines/runs/${id}`)).body.jobs[0].status, { timeout: 15_000 }).toBe('running');
  expect((await senior('POST', `${p}/pipelines/runs/${id}/cancel`)).status).toBe(204);
  expect((await finished(id)).status).toBe('cancelled');
});

test('new commits and pull requests start pipelines, and the Git host is told the result', async () => {
  ids['watch'] = await made(senior, 'pipelines', { name: 'Watch', environmentId: ids['env'], steps: [step('bad')], repositoryId: ids['repo'], onCommit: true, onPullRequest: true, reportStatus: true });
  await check();
  expect(await runs(ids['watch'])).toHaveLength(0); // nothing is new
  const { sha } = git('push', { message: 'Second', files: ['a'] });
  await check();
  await expect.poll(async () => (await runs(ids['watch'])).length).toBe(1);
  await check();
  const [run] = await runs(ids['watch']);
  expect(await finished(run.id)).toMatchObject({ trigger: 'commit', commit: sha, branch: 'main', status: 'failed' });
  await expect.poll(async () => (await senior('GET', `${p}/pipelines/runs/${run.id}`)).body.report, { timeout: 20_000 }).toBe('sent');
  const sent = git('statuses').filter((s: { sha: string }) => s.sha === sha);
  expect(sent.at(-1)).toMatchObject({ state: 'failure', context: 'TEST IQ / Watch', description: '3 of 4 tests passed' });
  expect(sent.at(-1).target_url).toContain(`/pipelines/runs/${run.id}`);

  const pull = git('pull', { title: 'Better cart', branch: 'feature/cart', files: ['src/login/x.ts'] });
  await check();
  await expect.poll(async () => (await runs(ids['watch'])).length).toBe(2);
  expect((await runs(ids['watch']))[0]).toMatchObject({ trigger: 'pull_request', commit: pull.sha, pull: 1, branch: 'feature/cart' });
  const [listed] = (await senior('GET', `${p}/git/pulls`)).body.items;
  expect((await senior('GET', `${p}/git/pulls/${listed.id}`)).body.impact.scripts).toHaveLength(1);

  // A start that nobody watches leaves a trace when it is impossible.
  await senior('PUT', `${p}/pipelines/${ids['broken']}`, { name: 'Broken', environmentId: ids['env'], steps: [{ type: 'browser', tag: 'missing' }], repositoryId: ids['repo'], onCommit: true });
  git('push', { message: 'Third', files: ['a'] });
  await check();
  await expect.poll(async () => (await runs(ids['broken']))[0]).toMatchObject({ status: 'error', error: 'No approved test has the tag missing.' });

  git('down', { down: true });
  expect((await check()).body.checkError).toContain('status 500');
  git('down', { down: false });
  expect((await check()).body.checkError).toBe('');
});

test('commits are noticed without anyone asking', async () => {
  test.setTimeout(100_000);
  git('push', { message: 'Noticed alone', files: ['a'] });
  await expect.poll(async () => (await senior('GET', `${p}/git/commits?search=Noticed`)).body.total, { timeout: 85_000, intervals: [2000] }).toBe(1);
});

test('a CI system starts one pipeline with its token, and the offered step fails or passes with the gate', async ({ request, page }) => {
  const { token } = (await senior('POST', `${p}/pipelines/${ids['release']}/token`)).body;
  const ci = (method: string, path: string, key = token, data?: object) => request.fetch(`/api/v1/${path}`, { method, data, headers: { Authorization: `Bearer ${key}` } });
  expect((await ci('POST', 'ci/runs', 'tiq_wrongwrongwrongwrongwrong', {})).status()).toBe(401);
  expect((await ci('POST', 'ci/runs', tokens['admin'], {})).status()).toBe(401);
  expect((await ci('GET', `${p}/pipelines`)).status()).toBe(401); // nothing but its own runs
  expect((await ci('POST', 'ci/runs', token, { commit: 'abc' })).status()).toBe(400);
  expect((await ci('GET', `ci/runs/${(await runs(ids['watch']))[0].id}`)).status()).toBe(404);
  expect((await senior('GET', `${p}/pipelines/${ids['release']}`)).body).toMatchObject({ hasToken: true });

  // The step exactly as the screen offers it.
  await signIn(page, 'senior');
  await page.goto(`/p/${p.split('/')[1]}/pipelines/${ids['release']}`);
  await page.getByLabel('CI system').click();
  await page.getByRole('option', { name: 'Any other, as a shell script' }).click();
  await expect(page.locator('pre')).not.toContainText('runs-on');
  const step = (await page.locator('pre').textContent())!;
  const ciStep = (key: string) => spawnSync('sh', ['-c', step.replace('sleep 10', 'sleep 1')], { env: { ...process.env, TEST_IQ_TOKEN: key, COMMIT: 'c'.repeat(40), BRANCH: 'main' }, encoding: 'utf8', timeout: 45_000 });
  const good = ciStep(token);
  expect(good.status, good.stderr).toBe(0);
  expect(good.stdout).toContain('"status":"passed"');
  expect((await runs(ids['release']))[0]).toMatchObject({ trigger: 'ci', commit: 'c'.repeat(40) });
  const failing = (await senior('POST', `${p}/pipelines/${ids['watch']}/token`)).body.token;
  expect(ciStep(failing).status).not.toBe(0);

  expect((await senior('DELETE', `${p}/pipelines/${ids['release']}/token`)).status).toBe(204);
  expect((await ci('POST', 'ci/runs', token, {})).status()).toBe(401);
});

test('schedules start pipelines when due, leave out what is too late or still running, and follow clock time', async () => {
  // Long enough to be still running when the next time comes.
  const long = await made(senior, 'services/collections', { kind: 'performance', name: 'long' });
  await made(senior, `services/collections/${long}/tests`, load(14));
  const pipelineId = await made(senior, 'pipelines', { name: 'Long', environmentId: ids['env'], steps: [{ type: 'collection', collectionId: long }] });
  const body = { pipelineId, timezone: 'Asia/Kolkata', enabled: true };
  const add = (d: object) => senior('POST', `${p}/schedules`, { name: `s${Math.random()}`, ...body, ...d });
  for (const wrong of [{}, { everyMinutes: 5 }, { everyMinutes: 30, days: [1], time: '10:00' }, { days: [], time: '10:00' }, { days: [7], time: '10:00' }, { days: [1], time: '25:00' }, { everyMinutes: 30, timezone: 'Mars/Base' }]) expect((await add(wrong)).status, JSON.stringify(wrong)).toBe(400);
  expect((await junior('GET', `${p}/schedules`)).status).toBe(403);
  const id = (await add({ name: 'Nightly', everyMinutes: 60 })).body.id;
  const get = async () => (await senior('GET', `${p}/schedules`)).body.find((s: { id: string }) => s.id === id);
  const due = (ago: string) => sql('postgres', `UPDATE schedules SET next_run_at = now() - interval '${ago}' WHERE id = '${id}'`);
  expect(new Date((await get()).nextRunAt).getTime() - Date.now()).toBeGreaterThan(59 * 60_000);

  due('1 second');
  await expect.poll(async () => (await get()).lastRunNumber, { timeout: 15_000 }).not.toBeNull();
  const first = await get();
  expect(new Date(first.nextRunAt).getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
  due('1 second');
  await expect.poll(async () => (await get()).lastProblem, { timeout: 15_000 }).toContain('the run before had not finished');
  expect(await finished(first.lastRunId)).toMatchObject({ trigger: 'schedule', status: 'passed' });
  due('2 hours');
  await expect.poll(async () => (await get()).lastProblem, { timeout: 15_000 }).toContain('was not running');
  expect((await get()).lastRunId).toBe(first.lastRunId);

  expect((await senior('PUT', `${p}/schedules/${id}`, { name: 'Nightly', ...body, everyMinutes: 60, enabled: false })).status).toBe(204);
  expect((await get()).nextRunAt).toBeNull();

  // Chrome on Windows still says Asia/Calcutta, which PostgreSQL does not know.
  expect((await add({ name: 'Old name', days: [1, 5], time: '02:30', timezone: 'Asia/Calcutta' })).status).toBe(201);
  expect((await senior('GET', `${p}/schedules`)).body.find((s: { name: string }) => s.name === 'Old name')).toMatchObject({ timezone: 'Asia/Kolkata', days: [1, 5], time: '02:30' });
  await admin('PATCH', p, { timezone: 'Asia/Calcutta' });
  expect((await admin('GET', p)).body.timezone).toBe('Asia/Kolkata');

  // 02:30 does not exist on 28 March 2027 in Berlin, and the offset differs before and after.
  const next = (days: string, time: string, zone: string, after: string) => sql('postgres', `SELECT app.next_run(NULL, '{${days}}', '${time}', '${zone}', '${after}') AT TIME ZONE 'UTC'`);
  expect(next('5', '02:30', 'Asia/Kolkata', '2026-12-24 20:00+00')).toBe('2026-12-24 21:00:00'); // already Friday there
  expect(next('5', '02:30', 'Asia/Kolkata', '2026-12-24 21:00+00')).toBe('2026-12-31 21:00:00');
  expect(next('6', '09:00', 'Europe/Berlin', '2027-03-26 00:00+00')).toBe('2027-03-27 08:00:00');
  expect(next('1', '09:00', 'Europe/Berlin', '2027-03-26 00:00+00')).toBe('2027-03-29 07:00:00');
});

test('production, roles, isolation and lost rights are guarded', async () => {
  const live = { name: 'To live', environmentId: ids['live'], steps: [step('good')] };
  expect((await senior('POST', `${p}/pipelines`, { ...live, confirmProduction: true })).status).toBe(403);
  expect((await admin('POST', `${p}/pipelines`, live)).status).toBe(400);
  const pipeline = await made(admin, 'pipelines', { ...live, confirmProduction: true });
  expect((await senior('POST', `${p}/pipelines/${pipeline}/runs`, { confirmProduction: true })).status).toBe(403);
  expect((await admin('POST', `${p}/pipelines/${pipeline}/runs`, {})).status).toBe(400);
  expect((await senior('POST', `${p}/pipelines/${pipeline}/token`)).status).toBe(403);
  expect((await senior('POST', `${p}/schedules`, { name: 'x', pipelineId: pipeline, everyMinutes: 60, timezone: 'UTC' })).status).toBe(403);
  const schedule = (await admin('POST', `${p}/schedules`, { name: 'Live', pipelineId: pipeline, everyMinutes: 60, timezone: 'UTC' })).body.id;
  // Someone without the right for production saved it last.
  const user = (email: string) => sql('postgres', `SELECT id FROM users WHERE email = '${email}'`);
  sql('postgres', `UPDATE schedules SET updated_by = '${user('senior@example.test')}', next_run_at = now() WHERE id = '${schedule}'`);
  await expect.poll(async () => (await runs(pipeline))[0], { timeout: 15_000 }).toMatchObject({ status: 'error', error: 'Only an Admin Tester can start automation against production.' });

  expect((await senior('POST', `${p}/pipelines`, { name: 'x', environmentId: ids['env'], steps: [step('good')], onCommit: true })).status).toBe(400);
  expect((await senior('POST', `${p}/pipelines`, { name: 'x', environmentId: ids['env'], steps: [{ type: 'collection', collectionId: ids['env'] }] })).status).toBe(400);
  const other = `projects/${(await admin('POST', 'projects', { key: `H${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Other ${Date.now()}` })).body.id}`;
  for (const path of [`git/repositories`, `pipelines`, `schedules`]) expect((await senior('GET', `${other}/${path}`)).status).toBe(404);
  expect((await admin('POST', `${other}/git/repositories/${ids['repo']}/check`)).status).toBe(404);
  expect((await admin('POST', `${other}/pipelines/${ids['release']}/runs`, {})).status).toBe(404);
  for (const table of ['git_repositories', 'git_commits', 'ci_cd_pipelines', 'ci_cd_pipeline_runs', 'schedules']) {
    expect(compose('exec', '-T', 'postgres', 'psql', '-U', 'qorvex_app', '-d', 'qorvex', '-qAt', '-c', `SET app.user_id = '${user('junior@example.test')}'`, '-c', `SELECT count(*) FROM ${table}`), table).toBe('0');
  }
  const audit = (await admin('GET', 'audit-logs?pageSize=100')).body.items as { action: string }[];
  for (const action of ['pipeline.started', 'pipeline.token_created', 'schedule.created']) expect(audit.some((a) => a.action === action), action).toBe(true);
});

test('on screen: from a connected repository to a scheduled pipeline', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = problems(page);
  expect((await admin('DELETE', `${p}/git/repositories/${ids['repo']}`)).status).toBe(204);
  await signIn(page, 'admin');
  const at = `/p/${p.split('/')[1]}`;
  await page.goto(`${at}/git`);
  await expect(page.getByText('Phase 8')).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect repository' }).click();
  await page.getByLabel('Repository', { exact: true }).fill('team/shop');
  await page.getByLabel('Access token').fill(TOKEN);
  await page.getByLabel('API address of your own server').fill('http://sample-site:4000/git');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('cell', { name: /team\/shop/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Tests by file' }).click();
  await page.getByLabel('Rules').fill('src/login/** = login');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/ui-git.png', fullPage: true });
  await page.getByRole('link', { name: '#1 Better cart' }).click();
  await expect(page.getByRole('link', { name: 'tests/login.spec.ts' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run this test' })).toBeVisible();
  await page.screenshot({ path: 'test-results/ui-change.png' });

  await page.getByRole('link', { name: 'CI/CD Pipelines' }).click();
  await page.getByRole('button', { name: 'New pipeline' }).click();
  await page.getByLabel('Name', { exact: true }).fill('On screen');
  await page.getByLabel('Tests to run').click();
  await page.getByRole('option', { name: 'Browser: approved tests tagged login' }).click();
  await page.getByRole('option', { name: 'API: good' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Environment' }).click();
  await page.getByRole('option', { name: 'Sample (testing)' }).click();
  await page.screenshot({ path: 'test-results/ui-pipeline-form.png' });
  await page.getByRole('button', { name: 'Create pipeline' }).click();
  await expect(page.getByRole('heading', { name: 'On screen' })).toBeVisible();
  await page.getByRole('button', { name: 'Create token' }).click();
  await expect(page.locator('code.token')).toHaveText(/^tiq_/);
  await page.screenshot({ path: 'test-results/ui-pipeline.png', fullPage: true });
  await page.getByRole('button', { name: 'Run pipeline' }).click();
  await expect(page.getByText('4 of 4 passed').first()).toBeVisible({ timeout: 40_000 });
  await expect(page.getByText('At least 100% of the tests pass: 100%')).toBeVisible();
  await page.screenshot({ path: 'test-results/ui-pipeline-run.png' });

  await page.getByRole('link', { name: 'Schedules' }).click();
  await page.getByRole('button', { name: 'New schedule' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Every weekday');
  await page.getByRole('button', { name: 'Create schedule' }).click();
  const row = page.getByRole('row', { name: /Every weekday/ });
  await expect(row).toContainText('Monday, Tuesday, Wednesday, Thursday, Friday at 02:00');
  await page.getByRole('button', { name: 'Pause Every weekday' }).click();
  await expect(row).toContainText('Paused');
  await page.screenshot({ path: 'test-results/ui-schedules.png' });
  expect(await page.locator('mat-sidenav-content').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  expect(errors).toEqual([]);
});
