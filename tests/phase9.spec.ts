import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { client, ROOT, signIn, sql } from './support.ts';

// Command center, notifications, PDF reports and what keeps editors in step. Runs after phase1.spec.ts.
test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
type Note = { id: number; kind: string; bad: boolean; title: string; body: string; link: string; projectId: string; readAt: string | null };
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
const NAME = `Ninth ${Date.now()}`;
let admin: Call, senior: Call, junior: Call;
let p: string;
let page: Page, juniorPage: Page;

test.beforeEach(({ request }) => { admin = client(request, tokens['admin']!); senior = client(request, tokens['senior']!); junior = client(request, tokens['junior']!); });
const made = async (call: Call, path: string, body: object): Promise<string> => { const res = await call('POST', `${p}/${path}`, body); expect(res.status, JSON.stringify(res.body)).toBe(201); return res.body.id; };
/** The notifications of this project, newest first. Other suites leave their own. */
const notes = async (call: Call): Promise<Note[]> => (await call('GET', 'notifications?pageSize=100')).body.items.filter((n: Note) => n.projectId === ids['project']);
const run = async (pipeline: string): Promise<string> => {
  const { id } = (await senior('POST', `${p}/pipelines/${pipeline}/runs`, {})).body;
  await expect.poll(async () => (await senior('GET', `${p}/pipelines/runs/${id}`)).body.finishedAt, { timeout: 40_000 }).not.toBeNull();
  return id;
};
const problems: string[] = [];

test('set-up: a project with tests that pass and fail', async ({ browser, request }) => {
  const people = ['admin', 'senior', 'junior'] as const;
  await Promise.all(people.map(async (person) => {
    const at = await (await browser.newContext()).newPage();
    tokens[person] = await signIn(at, person);
    if (person === 'senior') page = at; else if (person === 'junior') juniorPage = at; else await at.context().close();
  }));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  [admin, senior, junior] = people.map((x) => client(request, tokens[x]!)) as [Call, Call, Call];
  ids['project'] = (await admin('POST', 'projects', { key: `N${Date.now().toString(36).slice(-7).toUpperCase()}`, name: NAME })).body.id;
  p = `projects/${ids['project']}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) for (const who of ['senior', 'junior']) if (u.email.startsWith(who)) { ids[who] = u.id; expect((await admin('PUT', `${p}/members/${u.id}`)).status).toBe(204); }
  ids['env'] = await made(admin, 'environments', { name: 'Sample', kind: 'testing', baseUrl: 'http://sample-site:4000' });
  ids['requirement'] = await made(senior, 'requirements', { title: 'Members can sign in' });
  await made(senior, 'requirements', { title: 'Nobody has tested this' });
  ids['case'] = await made(senior, 'test-cases', { title: 'Sign in works', requirementIds: [ids['requirement']] });
  for (const [name, path] of [['good', '/api/echo'], ['bad', '/nowhere']] as const) {
    ids[name] = await made(senior, 'services/collections', { kind: 'api', name });
    await made(senior, `services/collections/${ids[name]}/tests`, { name: `get ${path}`, api: { method: 'GET', path, headers: [], auth: 'none', bodyType: 'none', body: '', timeoutMs: 5000, followRedirects: true, verifyCertificate: true, checks: [{ type: 'status', operator: 'equals', value: '200' }], extract: [] } });
    ids[`pipe ${name}`] = await made(senior, 'pipelines', { name: `Gate ${name}`, environmentId: ids['env'], steps: [{ type: 'collection', collectionId: ids[name] }], minPassRate: 100 });
  }
});

test('a run that ends is told to the person who started it, at once and only to them', async () => {
  await page.goto('/dashboard');
  const bell = page.getByRole('button', { name: /^Notifications/ });
  await expect(bell).toBeVisible();
  const before = (await senior('GET', 'notifications')).body.unread;
  const failed = await run(ids['pipe bad']!);
  await run(ids['pipe good']!);
  // Without loading the page again. It would also ask by itself, but only once a minute.
  await expect(bell).toHaveAccessibleName(`Notifications, ${before + 2} unread`, { timeout: 5_000 });
  const mine = await notes(senior);
  expect(mine).toMatchObject([
    { kind: 'run', bad: false, title: 'Pipeline Gate good passed its gate', body: 'Pass rate 100%, needed 100%' },
    { kind: 'run', bad: true, title: 'Pipeline Gate bad did not pass its gate', body: 'Pass rate 0%, needed 100%', link: `/p/${ids['project']}/pipelines/runs/${failed}`, readAt: null },
  ]);
  expect(await notes(junior)).toEqual([]);
  expect(await notes(admin)).toEqual([]);

  // A single run, not part of a pipeline.
  const job = (await senior('POST', `${p}/jobs/service-runs`, { collectionId: ids['bad'], environmentId: ids['env'] }));
  expect(job.status, JSON.stringify(job.body)).toBe(201);
  await expect.poll(async () => (await notes(senior))[0]!.title, { timeout: 30_000 }).toMatch(/^JOB-\d+ failed: /);
  expect((await notes(senior))[0]).toMatchObject({ body: '0 of 1 tests passed', link: `/p/${ids['project']}/api-tests/runs/${job.body.id}` });

  await bell.click();
  await page.getByRole('menuitem', { name: new RegExp(`Gate bad did not pass.*${NAME}`) }).click();
  await expect(page).toHaveURL(new RegExp(`/pipelines/runs/${failed}$`));
  await expect(bell).toHaveAccessibleName(`Notifications, ${before + 2} unread`);
});

test('what starts by itself is told to the whole team, but only when it goes wrong', async () => {
  const start = async (name: string) => {
    const schedule = await made(senior, 'schedules', { name: `Every ${name}`, pipelineId: ids[`pipe ${name}`], everyMinutes: 60, timezone: 'Asia/Kolkata', enabled: true });
    sql('postgres', `UPDATE schedules SET next_run_at = now() WHERE id = '${schedule}'`);
    await expect.poll(async () => (await senior('GET', `${p}/schedules`)).body.find((s: { id: string }) => s.id === schedule).lastStatus, { timeout: 40_000 }).toMatch(/passed|failed/);
    return schedule;
  };
  const count = (await notes(senior)).length;
  const [, bad] = await Promise.all([start('good'), start('bad')]);
  await expect.poll(async () => (await notes(senior)).length).toBe(count + 1);
  expect((await notes(senior))[0]).toMatchObject({ kind: 'automatic', bad: true, title: 'Pipeline Gate bad did not pass its gate' });
  expect(await notes(junior), 'a junior cannot open pipelines').toEqual([]);

  // A planned time that is left out: told once, not again for the same reason.
  for (let i = 0; i < 2; i++) {
    sql('postgres', `UPDATE schedules SET next_run_at = now() - interval '2 hours' WHERE id = '${bad}'`);
    await expect.poll(() => sql('postgres', `SELECT next_run_at > now() FROM schedules WHERE id = '${bad}'`), { timeout: 20_000 }).toBe('t');
    await expect.poll(async () => (await notes(senior)).filter((n) => n.title === 'Schedule Every bad did not start').length).toBe(1);
  }
});

test('assigned tests are counted together, defects tell those concerned, and nobody hears of their own change', async () => {
  await junior('POST', 'notifications/read', {});
  const cases = await Promise.all(Array.from({ length: 12 }, (_, i) => made(senior, 'test-cases', { title: `Case ${i + 1}` })));
  for (const id of [ids['case']!, ...cases]) expect((await senior('PATCH', `${p}/test-cases/${id}`, { status: 'approved' })).status).toBeLessThan(300);
  const assign = async (testCaseIds: string[], assignedTo: string) => expect((await senior('POST', `${p}/executions`, { testCaseIds, assignedTo })).status).toBe(201);
  await assign([ids['case']!], ids['junior']!);
  expect((await notes(junior))[0]).toMatchObject({ kind: 'assigned', title: expect.stringMatching(/^RUN-\d+ is assigned to you$/), body: 'Sign in works' });
  await assign(cases, ids['junior']!);
  await assign([ids['case']!], ids['senior']!);
  expect((await notes(junior)).map((n) => n.title)).toEqual(['13 tests are assigned to you']);
  expect((await notes(senior)).filter((n) => n.kind === 'assigned'), 'assigned by themselves').toEqual([]);

  ids['defect'] = await made(junior, 'defects', { title: 'Sign-in hangs', severity: 'critical' });
  expect((await senior('PATCH', `${p}/defects/${ids['defect']}`, { assignedTo: ids['senior'], status: 'in_progress' })).status).toBe(204);
  expect((await notes(junior))[0]).toMatchObject({ kind: 'defect', title: expect.stringMatching(/^DEF-\d+ is now in progress$/), link: `/p/${ids['project']}/defects/${ids['defect']}` });
  expect((await junior('POST', `${p}/defects/${ids['defect']}/comments`, { body: 'It happens in Firefox too.\nSecond line' })).status).toBe(201);
  expect((await notes(senior))[0]).toMatchObject({ title: expect.stringMatching(/ commented on DEF-\d+$/), body: 'It happens in Firefox too.' });
  expect((await notes(junior)).filter((n) => n.title.includes('commented'))).toEqual([]);
});

test('an answer of the AI is told to the person who asked', async () => {
  // Without a model: the analysis is finished in the database, as the server does it.
  const row = sql('postgres', `INSERT INTO ai_analysis (project_id, number, task, title, status, origin, request, model, created_by) SELECT '${ids['project']}', 900 + n, 'failure_analysis', 'Why did it fail', 'running', o, '{}', 'none', '${ids['senior']}' FROM unnest(ARRAY['dashboard', 'editor']) WITH ORDINALITY x(o, n) RETURNING id`).split('\n')[0]!.trim();
  sql('postgres', `UPDATE ai_analysis SET status = 'completed', output = '{}', finished_at = now() WHERE project_id = '${ids['project']}'`);
  const told = (await notes(senior)).filter((n) => n.kind === 'ai');
  expect(told).toMatchObject([{ bad: false, title: 'The AI has answered: Why did it fail', link: `/p/${ids['project']}/ai/${row}` }]);
});

test('notifications belong to one person, and disappear with the access to the project', async () => {
  const [note] = await notes(junior);
  await senior('POST', 'notifications/read', { ids: [note!.id] });
  expect((await notes(junior))[0]!.readAt).toBeNull();
  // The application itself cannot write or change one, whatever happens in its code.
  const as = (statement: string) => sql('qorvex_app', `SET app.user_id = '${ids['junior']}'; ${statement}`);
  expect(as('SELECT count(*) > 0 FROM notifications')).toBe('t');
  expect(as(`SELECT count(*) FROM notifications WHERE user_id = '${ids['senior']}'`)).toBe('0');
  expect(as(`UPDATE notifications SET title = 'x'`)).toContain('permission denied');
  expect(as('DELETE FROM notifications')).toContain('permission denied');
  expect(as(`SELECT app.notify_user('${ids['junior']}', '${ids['project']}', 'run', false, 'x', '', '/p/x')`)).toContain('permission denied');
  expect(sql('qorvex_app', 'SELECT count(*) FROM notifications')).toBe('0');

  expect((await admin('DELETE', `${p}/members/${ids['junior']}`)).status).toBe(204);
  expect(await notes(junior)).toEqual([]);
  await senior('PATCH', `${p}/defects/${ids['defect']}`, { status: 'resolved', resolution: 'Fixed' });
  expect((await admin('PUT', `${p}/members/${ids['junior']}`)).status).toBe(204);
  expect((await notes(junior)).some((n) => n.title.includes('resolved')), 'not told while outside').toBe(false);
});

test('each person chooses what they are told about', async () => {
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /commented on DEF-/ }).first()).toBeVisible();
  const wish = page.getByRole('switch', { name: 'My defects change, or someone comments on them' });
  await wish.click();
  await expect(wish).not.toBeChecked();
  await expect.poll(async () => (await senior('GET', 'notifications/settings')).body).toEqual({ muted: ['defect'] });
  const count = (await notes(senior)).length;
  await junior('POST', `${p}/defects/${ids['defect']}/comments`, { body: 'Not heard' });
  expect((await notes(senior)).length).toBe(count);
  await wish.click();
  await expect.poll(async () => (await senior('GET', 'notifications/settings')).body).toEqual({ muted: [] });
  expect((await senior('PUT', 'notifications/settings', { muted: ['everything'] })).status).toBe(400);

  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Unread' }).click();
  await expect(page.getByText('You have read everything.')).toBeVisible();
});

test('the command center shows what is going on, and follows it', async () => {
  const c = (await senior('GET', `${p}/command-center`)).body;
  const { automation: a } = c;
  // Counted again from the raw results.
  const [passed, failed] = sql('postgres', `SELECT count(*) FILTER (WHERE status = 'passed') || ',' || count(*) FILTER (WHERE status = 'failed') FROM automation_results WHERE project_id = '${ids['project']}'`).split(',').map(Number);
  expect(a.days).toHaveLength(14);
  expect(a.days.at(-1)).toMatchObject({ passed, failed });
  expect(passed! + failed!).toBeGreaterThanOrEqual(5);
  const [tests, bad] = sql('postgres', `SELECT count(*) || ',' || count(*) FILTER (WHERE status = 'failed') FROM (SELECT DISTINCT ON (r.key) r.status FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id JOIN service_tests t ON t.id::text = r.key WHERE r.project_id = '${ids['project']}' AND j.status IN ('passed', 'failed') ORDER BY r.key, j.finished_at DESC) x`).split(',').map(Number);
  expect(a.latest).toMatchObject({ ran: tests, failing: bad });
  expect(bad, 'a failed test counts for the readiness').toBeGreaterThan(0);
  expect(a.requirements).toEqual({ total: 2, covered: 1 });
  expect(a.pipelines.map((x: { name: string; status: string }) => [x.name, x.status])).toEqual([['Gate bad', 'failed'], ['Gate good', 'passed']]);
  expect(a.workers.map((w: { kind: string }) => w.kind)).toEqual(expect.arrayContaining(['browser', 'services', 'java']));
  expect(c.defects).toEqual([{ severity: 'critical', open: 1 }]);

  await page.goto(`/p/${ids['project']}/command-center`);
  const figure = (name: string) => page.locator('dl.facts > div', { hasText: name }).locator('dd').first();
  await expect(figure('Pass rate, last 7 days')).toHaveText(`${Math.floor(passed! / (passed! + failed!) * 1000) / 10}%`);
  await expect(figure('Release gates not passed')).toHaveText('1 of 2');
  await expect(figure('Open defects')).toHaveText('1');
  await expect(page.getByRole('link', { name: /1 critical defect is open/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /1 requirement has no approved test case/ })).toBeVisible();
  await expect(page.getByText('Updates by itself')).toBeVisible();
  for (const worker of ['Browser and visual tests', 'API, database and load tests', 'API tests in Java']) await expect(figure(worker)).toHaveText(/^Ready$|busy/);
  // A run that someone else starts appears while it runs and is gone when it has ended.
  const slow = await made(senior, 'services/collections', { kind: 'performance', name: 'slow' });
  await made(senior, `services/collections/${slow}/tests`, { name: 'long', performance: { method: 'GET', path: '/api/echo', headers: [], auth: 'none', bodyType: 'none', body: '', timeoutMs: 2000, followRedirects: true, verifyCertificate: true, users: 1, durationSeconds: 10, rampUpSeconds: 0, pauseMs: 100, checks: [{ type: 'errors', operator: 'less', value: '1' }] } });
  const job = await admin('POST', `${p}/jobs/service-runs`, { collectionId: slow, environmentId: ids['env'] });
  expect(job.status, JSON.stringify(job.body)).toBe(201);
  const running = page.locator('section', { has: page.getByRole('heading', { name: 'Running now' }) });
  await expect(running.getByRole('link', { name: /slow/ })).toBeVisible({ timeout: 8_000 });
  await expect(figure('Running now')).toHaveText('1');
  await expect(running.getByText('Nothing is running.')).toBeVisible({ timeout: 25_000 });

  for (const [width, height] of [[1280, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('heading', { name: 'Results of the last 14 days' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `no sideways scrolling at ${width}`).toBeLessThanOrEqual(0);
    // Drawn at its real size: small letters on a phone were a mistake once.
    await expect.poll(() => page.locator('q-day-chart svg').evaluate((e: SVGSVGElement) => e.getScreenCTM()!.a)).toBeCloseTo(1, 1);
    await expect(page.locator('mat-sidenav')).toBeVisible({ visible: width > 600 });
    await page.mouse.move(5, 5);
    await page.locator('q-day-chart').scrollIntoViewIfNeeded();
    const bar = (await page.locator('q-day-chart path').last().boundingBox())!;
    if (width > 600) { await page.mouse.move(bar.x + bar.width / 2, bar.y + 5); await expect(page.locator('.tip')).toContainText(/passed, \d+ failed/); }
    await page.screenshot({ path: join(ROOT, `tests/test-results/command-center-${width}.png`) });
    await page.locator('mat-sidenav-content').evaluate((e) => e.scrollTo(0, 620));
    await page.screenshot({ path: join(ROOT, `tests/test-results/command-center-${width}-2.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(problems).toEqual([]);
});

test('a junior sees the own work and nothing of the automation', async () => {
  const c = (await junior('GET', `${p}/command-center`)).body;
  expect(c.automation).toBeNull();
  expect(c.mine.testsTotal).toBe(13);
  await juniorPage.goto(`/p/${ids['project']}/command-center`);
  await expect(juniorPage.getByRole('link', { name: /All 13 tests assigned to you/ })).toBeVisible();
  await expect(juniorPage.getByRole('heading', { name: 'Workers' })).toHaveCount(0);
  await expect(juniorPage.getByRole('button', { name: /^Notifications/ })).toBeVisible();
  // The start page says in one line how each project is doing.
  await page.goto('/dashboard');
  const row = page.getByRole('link', { name: new RegExp(NAME) });
  await expect(row).toContainText('1 gate not passed');
  await expect(row).toContainText('1 critical defect');
  const other = (await admin('POST', 'projects', { key: `X${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Closed ${Date.now()}` })).body.id;
  expect((await senior('GET', `projects/${other}/command-center`)).status).toBe(404);
  expect((await senior('GET', 'overview')).body.map((o: { projectId: string }) => o.projectId)).not.toContain(other);
});

test('reports as PDF', async () => {
  await made(senior, 'defects', { title: 'లాగిన్ పేజీ తెరవదు, लॉगिन नहीं खुलता', severity: 'high' });
  await page.goto(`/p/${ids['project']}/reports`);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF' }).click()]);
  expect(file.suggestedFilename()).toBe('execution-report.pdf');
  const pdf = await senior('GET', `${p}/reports/defects?format=pdf`);
  expect(pdf.headers['content-type']).toBe('application/pdf');
  expect(pdf.raw.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.raw.toString('latin1')).toContain('NotoSansTelugu');
  writeFileSync(join(ROOT, 'tests/test-results/defects.pdf'), pdf.raw);
});

test('an editor learns with one small question what has changed', async () => {
  const sync = async (after?: number) => (await senior('GET', `sync?projectId=${ids['project']}${after === undefined ? '' : `&after=${after}`}`)).body;
  const first = await sync();
  expect(first).toMatchObject({ news: [], running: 0 });
  expect((await sync(first.latest))).toMatchObject({ news: [], runs: first.runs, scripts: first.scripts });
  await made(senior, 'automation/scripts', { path: 'tests/new.spec.ts', content: `import { test } from '@playwright/test';\ntest('x', async () => {});\n` });
  await run(ids['pipe bad']!);
  await expect.poll(async () => (await sync(first.latest)).news.map((n: Note) => n.title)).toEqual(['Pipeline Gate bad did not pass its gate']);
  const now = await sync(first.latest);
  expect(now.runs).not.toBe(first.runs);
  expect(now.scripts).not.toBe(first.scripts);
  expect((await junior('GET', `sync?projectId=${ids['project']}`)).body, 'a junior sees no runs').toMatchObject({ runs: '0/0/0', running: 0 });
});
