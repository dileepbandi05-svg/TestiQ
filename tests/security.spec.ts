import { expect, test, type Page } from '@playwright/test';
import { client, compose, signIn, sql } from './support.ts';

// Security scans with the real scanners against a site and a repository with planted mistakes. Runs after phase1.spec.ts.
test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
const tokens: Record<string, string> = {}, ids: Record<string, string> = {};
const WEAK = 'http://weak-site:4100', KEY = ['AK', 'IA', 'QYLPMN5HFIQR7XYA'].join(''), GIT_TOKEN = 'weak-git-token-1';
let admin: Call, senior: Call, junior: Call, p: string, page: Page;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const site = (path: string) => JSON.parse(compose('exec', '-T', 'weak-site', 'node', '-e', `fetch('http://127.0.0.1:4100/_test/${path}').then(r=>r.text()).then(t=>console.log(t))`)) as { asked: { method: string; path: string; query: string; key: string | null }[] };

// A token lasts five minutes and these tests take longer, so the open pages keep them fresh.
const open: Record<string, Page> = {};
test.beforeEach(async ({ request }) => { for (const [person, at] of Object.entries(open)) tokens[person] = (await at.evaluate(() => sessionStorage.getItem('access_token')))!; admin = client(request, tokens['admin']!); senior = client(request, tokens['senior']!); junior = client(request, tokens['junior']!); });
const ended = async (jobId: string) => { let job: any; await expect.poll(async () => { job = (await senior('GET', `${p}/jobs/${jobId}`)).body; return job.finishedAt; }, { timeout: 280_000, intervals: [1000] }).not.toBeNull(); return job; };
const scan = async (call: Call, body: object) => {
  const res = await call('POST', `${p}/security/scans`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.jobId).not.toBeNull();
  const job = await ended(res.body.jobId);
  expect(['passed', 'failed'], `${job.error}`).toContain(job.status);
  return { ...(await senior('GET', `${p}/security/scans/${res.body.id}`)).body, job };
};
const findings = async (query = ''): Promise<any[]> => (await senior('GET', `${p}/security/findings?pageSize=100${query}`)).body.items;
const permit = (environmentId: string, body: object = {}) => admin('PUT', `${p}/security/permits/${environmentId}`, { active: true, reason: 'Allowed by the owner of the shop', validUntil: day(30), ...body });

test('set-up', async ({ browser, request }) => {
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => { const at = await (await browser.newContext()).newPage(); tokens[person] = await signIn(at, person); open[person] = at; }));
  page = open['admin']!;
  [admin, senior, junior] = ['admin', 'senior', 'junior'].map((x) => client(request, tokens[x]!)) as [Call, Call, Call];
  p = `projects/${(await admin('POST', 'projects', { key: `S${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Security ${Date.now()}` })).body.id}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) for (const who of ['senior', 'junior']) if (u.email.startsWith(who)) { ids[who] = u.id; await admin('PUT', `${p}/members/${u.id}`); }
  for (const [name, kind] of [['Shop', 'testing'], ['Live', 'production']]) ids[name!] = (await admin('POST', `${p}/environments`, { name, kind, baseUrl: WEAK })).body.id;
  site('fix?on=0'); site('plant'); site('clear');
  // Before the first scan the page does not show zeros, which would look like "nothing wrong".
  const id = p.slice(9);
  await page.goto(`/projects/${id}`); await page.goto(`/p/${id}/security`);
  await expect(page.getByText('Not scanned yet. Nothing is known')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Findings to deal with' })).toHaveCount(0);
});

test('nothing is scanned without a permit that fits', async () => {
  const refused = async (body: object, text: RegExp, status = 409, call = senior) => { const res = await call('POST', `${p}/security/scans`, body); expect(res.status, JSON.stringify(res.body)).toBe(status); expect(res.body.detail).toMatch(text); };
  const web = { kind: 'web', environmentId: ids['Shop'] };
  await refused(web, /Nobody has permitted/);
  expect((await senior('PUT', `${p}/security/permits/${ids['Shop']}`, { active: false, reason: 'I say so', validUntil: day(9) })).status).toBe(403);
  expect((await permit(ids['Shop']!, { validUntil: day(500) })).status).toBe(400);
  expect((await permit(ids['Shop']!, { active: false })).status).toBe(204);
  await refused({ ...web, kind: 'web_active' }, /only scans that look at pages/);
  // The permit is for one address and one period.
  sql('postgres', `UPDATE security_permits SET valid_until = current_date - 1 WHERE environment_id = '${ids['Shop']}'`);
  await refused(web, /has ended/);
  await permit(ids['Shop']!);
  expect((await admin('PATCH', `${p}/environments/${ids['Shop']}`, { baseUrl: `${WEAK}/x` })).status).toBeLessThan(300);
  await refused(web, /address of Shop has changed/);
  await admin('PATCH', `${p}/environments/${ids['Shop']}`, { baseUrl: WEAK });
  // Production: looking needs an Admin Tester who confirms, attacking never happens.
  expect((await permit(ids['Live']!)).status).toBe(400);
  expect((await permit(ids['Live']!, { active: false })).status).toBe(204);
  await refused({ kind: 'web', environmentId: ids['Live'] }, /Only an Admin Tester/, 403);
  await refused({ kind: 'web', environmentId: ids['Live'] }, /Confirm the run explicitly/, 400, admin);
  await refused({ kind: 'web_active', environmentId: ids['Live'], confirmProduction: true, confirmActive: true }, /never run against production/, 400, admin);
  await refused({ kind: 'web_active', environmentId: ids['Shop'] }, /Confirm it explicitly/, 400, admin);
  await refused({ kind: 'image', image: '--help' }, /Enter the image/, 400);
  for (const [method, path] of [['GET', 'overview'], ['GET', 'findings'], ['GET', 'components'], ['POST', 'scans']] as const) expect((await junior(method, `${p}/security/${path}`, method === 'POST' ? web : undefined)).status).toBe(403);
  expect(site('state').asked, 'the site was not touched').toEqual([]);
});

test('a scan that looks sends no attack and no form, and finds what is missing', async () => {
  test.setTimeout(300_000);
  const s = await scan(senior, { kind: 'web', environmentId: ids['Shop'] });
  const { asked } = site('state');
  expect(asked.length).toBeGreaterThan(3);
  expect(new Set(asked.map((a) => a.method))).toEqual(new Set(['GET']));
  expect(asked.filter((a) => /script|%3c|alert/i.test(a.query))).toEqual([]);
  expect(asked.filter((a) => a.path === '/logout')).toEqual([]);
  const found = await findings();
  expect(found.map((f) => f.title)).toEqual(expect.arrayContaining(['Content Security Policy (CSP) Header Not Set', 'Cookie No HttpOnly Flag', 'Missing Anti-clickjacking Header']));
  expect(found.filter((f) => f.title.startsWith('Cross Site Scripting'))).toEqual([]);
  expect(found.every((f) => f.status === 'open')).toBe(true);
  // Medium does not fail the usual policy.
  expect(s.job.status).toBe('passed');
  expect(s.summary).toMatchObject({ failOn: 'high', new: found.length, tools: { 'OWASP ZAP': '2.17.1' } });
  expect((await senior('GET', `${p}/evidence?jobId=${s.jobId}`)).body.map((e: { fileName: string }) => e.fileName).sort()).toEqual(['zap-report.json', 'zap-report.zip']);
  ids['csp'] = found.find((f) => f.title.startsWith('Content Security')).id;
});

test('a scan that attacks waits for an Admin Tester, also in the database', async () => {
  test.setTimeout(300_000);
  const ask = async () => (await senior('POST', `${p}/security/scans`, { kind: 'web_active', environmentId: ids['Shop'], minutes: 3 })).body;
  const first = await ask();
  expect(first.jobId).toBeNull();
  expect((await admin('GET', 'notifications')).body.items[0]).toMatchObject({ title: expect.stringMatching(/^SCAN-\d+ waits for your approval$/) });
  expect((await senior('POST', `${p}/security/scans/${first.id}/decision`, { approve: true })).status).toBe(403);
  const as = (statement: string) => sql('qorvex_app', `SET app.user_id = '${ids['senior']}'; ${statement}`);
  const job = sql('postgres', `SELECT job_id FROM security_scans WHERE job_id IS NOT NULL LIMIT 1`);
  expect(as(`UPDATE security_scans SET state = 'started', job_id = '${job}' WHERE id = '${first.id}'`)).toContain('needs the approval of an Admin Tester');
  expect(as(`UPDATE vulnerabilities SET status = 'accepted', accepted_until = current_date WHERE id = '${ids['csp']}'`)).toContain('Only an Admin Tester accepts');
  expect((await admin('POST', `${p}/security/scans/${first.id}/decision`, { approve: false })).status).toBe(400);
  expect((await admin('POST', `${p}/security/scans/${first.id}/decision`, { approve: false, note: 'Not during the demo' })).status).toBe(200);
  expect((await senior('GET', 'notifications')).body.items[0]).toMatchObject({ bad: true, title: expect.stringMatching(/was rejected$/), body: 'Not during the demo' });
  expect((await admin('POST', `${p}/security/scans/${first.id}/decision`, { approve: true })).status).toBe(409);

  const second = await ask();
  const { jobId } = (await admin('POST', `${p}/security/scans/${second.id}/decision`, { approve: true })).body;
  expect((await ended(jobId)).status).toBe('failed');
  const xss = (await findings('&severity=high')).find((f) => f.title.startsWith('Cross Site Scripting'));
  expect(xss.location).toContain('/search');
  ids['xss'] = xss.id;
  expect(site('state').asked.filter((a) => a.path === '/logout')).toEqual([]);
  // Both hear of the end: who approved and who asked.
  await expect.poll(async () => (await senior('GET', 'notifications')).body.items[0]).toMatchObject({ bad: true, body: expect.stringMatching(/high finding(s are| is) open/) });
});

test('a finding has its own life, and only a scan can say that it is gone', async () => {
  test.setTimeout(400_000);
  const at = `${p}/security/findings`;
  const change = async (id: string, body: object, call = senior) => (await call('PATCH', `${at}/${id}`, body)).status;
  expect(await change(ids['xss']!, { status: 'verified' })).toBe(400);
  expect(await change(ids['xss']!, { status: 'resolved' }), 'without a word').toBe(400);
  expect(await change(ids['csp']!, { status: 'accepted', note: 'Later', acceptedUntil: day(20) })).toBe(403);
  expect(await change(ids['csp']!, { status: 'accepted', note: 'Later', acceptedUntil: day(900) }, admin)).toBe(400);
  expect(await change(ids['csp']!, { status: 'accepted', note: 'Moves with the redesign', acceptedUntil: day(20) }, admin)).toBe(204);
  expect(await change(ids['xss']!, { assignedTo: ids['senior'], status: 'confirmed', note: 'Seen in the browser' }, admin)).toBe(204);
  expect((await senior('GET', 'notifications')).body.items[0]).toMatchObject({ title: expect.stringMatching(/^VUL-\d+ is assigned to you$/) });
  // Said to be repaired, but it is not.
  expect(await change(ids['xss']!, { status: 'resolved', note: 'Escaped the text' })).toBe(204);
  const again = async () => { const res = await admin('POST', `${at}/${ids['xss']}/retest`, { confirmActive: true }); expect(res.status, JSON.stringify(res.body)).toBe(201); return ended(res.body.jobId); };
  await again();
  expect((await senior('GET', `${at}/${ids['xss']}`)).body.status).toBe('reopened');
  site('fix?on=1');
  await change(ids['xss']!, { status: 'resolved', note: 'Really escaped the text' });
  // A scan that only looks cannot see an attack, so it proves nothing.
  await scan(senior, { kind: 'web', environmentId: ids['Shop'] });
  expect((await senior('GET', `${at}/${ids['xss']}`)).body.status).toBe('resolved');
  await again();
  const { status, events } = (await senior('GET', `${at}/${ids['xss']}`)).body;
  expect(status).toBe('verified');
  expect(events.map((e: any) => e.status)).toEqual(['open', 'confirmed', 'resolved', 'reopened', 'resolved', 'verified']);
  expect(events.at(-1)).toMatchObject({ by: null, scan: expect.any(Number) });
  expect((await senior('GET', `${at}/${ids['csp']}`)).body, 'accepted stays accepted').toMatchObject({ status: 'accepted', missing: true });
  site('fix?on=0');
});

test('an API is scanned from its document, signed in with a stored secret', async () => {
  test.setTimeout(300_000);
  expect((await admin('PUT', `${p}/services/secrets/${ids["Shop"]}/API_KEY`, { value: 'shop-key-77' })).status).toBeLessThan(300);
  const s = await scan(admin, { kind: 'api', environmentId: ids['Shop'], openApiPath: '/openapi.json', minutes: 2, confirmActive: true, header: { name: 'X-Api-Key', prefix: '', secret: 'API_KEY' } });
  const asked = site('state').asked.filter((a) => a.path === '/api/items');
  expect(asked.length).toBeGreaterThan(10);
  expect(asked.some((a) => a.key === 'shop-key-77')).toBe(true);
  expect((await findings(`&scanId=${s.id}`)).map((f) => f.location).join()).toContain('/api/items');
  const everything = JSON.stringify([s, await findings(), (await senior('GET', `${p}/jobs/${s.jobId}/logs`)).body]);
  expect(everything).not.toContain('shop-key-77');
});

test('a repository: weak libraries, careless settings and a key that was deleted but stays in the history', async () => {
  test.setTimeout(400_000); // the lists of known weaknesses are fetched the first time
  const repo = await admin('POST', `${p}/git/repositories`, { provider: 'github', apiUrl: `${WEAK}/gh`, path: 'team/weak', token: GIT_TOKEN });
  expect(repo.status, JSON.stringify(repo.body)).toBe(201);
  ids['repository'] = repo.body.id;
  const first = await scan(senior, { kind: 'repository', repositoryId: ids['repository'] });
  expect(first.job.status).toBe('failed');
  const all = await findings(`&scanId=${first.id}`);
  const lodash = all.find((f) => f.rule === 'CVE-2019-10744'), key = all.find((f) => f.category === 'secret');
  expect(lodash, 'although the repository says that this should be ignored').toMatchObject({ severity: 'critical', category: 'dependency' });
  expect(key).toMatchObject({ rule: 'aws-access-token', location: expect.stringMatching(/^config\.py, line 1, commit /) });
  expect(all.some((f) => f.category === 'configuration' && f.location.startsWith('Dockerfile'))).toBe(true);
  // Neither the key nor the token of the repository is stored anywhere.
  const files = (await senior('GET', `${p}/evidence?jobId=${first.jobId}`)).body as { id: string; fileName: string }[];
  expect(files.map((f) => f.fileName).sort()).toEqual(['gitleaks-report.json', 'sbom.cdx.json', 'trivy-report.json']);
  const contents = await Promise.all(files.map(async (f) => (await senior('GET', `${p}/evidence/${f.id}/content`)).raw.toString()));
  for (const text of [...contents, JSON.stringify([first, all, (await senior('GET', `${p}/jobs/${first.jobId}/logs`)).body])]) { expect(text).not.toContain(KEY); expect(text).not.toContain(GIT_TOKEN); }
  expect(JSON.parse(contents[files.findIndex((f) => f.fileName === 'sbom.cdx.json')]!).bomFormat).toBe('CycloneDX');
  const parts = (await senior('GET', `${p}/security/components?search=lodash`)).body.items;
  expect(parts).toMatchObject([{ name: 'lodash', version: '4.17.4', licences: ['MIT'], worst: 'critical' }]);

  await senior('PATCH', `${p}/security/findings/${key.id}`, { status: 'resolved', note: 'Key withdrawn at AWS' });
  site('update');
  const second = await scan(senior, { kind: 'repository', repositoryId: ids['repository'] });
  expect(second.summary.gone).toBeGreaterThan(3);
  expect((await senior('GET', `${p}/security/findings/${lodash.id}`)).body.status).toBe('verified');
  expect((await senior('GET', `${p}/security/findings/${key.id}`)).body.status, 'still in the history, but withdrawn').toBe('resolved');
  expect((await senior('GET', `${p}/security/components?search=lodash`)).body.items).toMatchObject([{ version: '4.18.1' }]);
});

test('the policy decides, and a pipeline has a gate for it', async () => {
  test.setTimeout(300_000);
  expect((await senior('PUT', `${p}/security/policy`, { failOn: 'low' })).status).toBe(403);
  const body = { name: 'Security gate', environmentId: ids['Shop'], minPassRate: 100, steps: [{ type: 'security', scan: 'repository' }] };
  expect((await senior('POST', `${p}/pipelines`, body)).body.detail).toMatch(/Choose the repository/);
  const pipeline = await senior('POST', `${p}/pipelines`, { ...body, repositoryId: ids['repository'] });
  expect(pipeline.status, JSON.stringify(pipeline.body)).toBe(201);
  const gate = async () => {
    const { id } = (await senior('POST', `${p}/pipelines/${pipeline.body.id}/runs`, {})).body;
    await expect.poll(async () => (await senior('GET', `${p}/pipelines/runs/${id}`)).body.finishedAt, { timeout: 120_000 }).not.toBeNull();
    return (await senior('GET', `${p}/pipelines/runs/${id}`)).body.status;
  };
  const open = (await findings('&status=to_do')).filter((f) => f.target.endsWith('weak.git') && ['high', 'critical'].includes(f.severity));
  for (const f of open) expect((await senior('PATCH', `${p}/security/findings/${f.id}`, { status: 'false_positive', note: 'Test image only' })).status).toBe(204);
  expect(await gate()).toBe('passed');
  expect((await admin('PUT', `${p}/security/policy`, { failOn: 'low' })).status).toBe(204);
  expect(await gate()).toBe('failed');
});

test('the screens: from the menu to a finding, on a computer and a phone', async () => {
  test.setTimeout(120_000);
  const id = p.slice(9);
  await page.goto(`/projects/${id}`); await page.goto(`/p/${id}/command-center`);
  const readiness = page.locator('section', { has: page.getByRole('heading', { name: 'Release readiness' }) });
  await expect(readiness.locator('header')).toContainText('Not ready');
  await expect(readiness.locator('a', { hasText: 'Security' })).toContainText('In the way');
  await expect(readiness.locator('a', { hasText: 'Requirements' })).toContainText('Not known');
  // A scan is not a test.
  await expect(readiness.locator('a', { hasText: 'Automated tests' })).toContainText('Not known');
  await expect(page.locator('dl div', { hasText: 'Pass rate, last 7 days' })).toContainText('No results');
  await page.getByRole('link', { name: 'Security Testing', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Security testing' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Findings to deal with' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('overview.png'), fullPage: true });
  // A permit, given on the screen.
  await page.getByRole('tab', { name: 'Permits and rules' }).click();
  await page.getByRole('button', { name: 'Change Shop' }).click();
  await page.getByLabel('Who agreed, and why').fill('The shop team, by mail');
  await page.screenshot({ path: test.info().outputPath('permit.png') });
  await page.getByRole('button', { name: 'Permit', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'The shop team, by mail' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('permits.png'), fullPage: true });
  await page.getByRole('button', { name: 'Change Live' }).click();
  await page.getByRole('combobox', { name: 'Permitted' }).click();
  await expect(page.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Cancel' }).click();
  // A scan that attacks asks once more, and can still be left.
  await page.getByRole('button', { name: 'New scan' }).click();
  await page.getByRole('combobox', { name: 'What to scan' }).click();
  await page.screenshot({ path: test.info().outputPath('start.png') });
  await page.getByRole('option', { name: 'Shop: attack the website' }).click();
  await page.getByRole('button', { name: 'Start scan' }).click();
  await expect(page.getByRole('heading', { name: 'Attack this target?' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).last().click();
  await expect(page.getByRole('alert').filter({ hasText: 'Not started.' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('tab', { name: 'Software' }).click();
  await expect(page.getByRole('cell', { name: 'lodash' })).toBeVisible();
  await page.getByRole('tab', { name: 'Scans' }).click();
  await page.getByRole('link', { name: /^SCAN-/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Result' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('scan.png'), fullPage: true });
  await page.getByRole('link', { name: 'Open the run and its log' }).click();
  await expect(page.getByRole('heading', { name: /^JOB-/ })).toBeVisible();
  await page.goto(`/p/${id}/security/findings/${ids['xss']}`);
  await expect(page.getByText('Verified as gone').first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('finding.png'), fullPage: true });
  await page.goto(`/p/${id}/security/findings/${ids['csp']}`);
  await page.getByRole('button', { name: 'Add note' }).click();
  await page.getByRole('textbox', { name: 'Note' }).fill('Planned for spring');
  await page.getByRole('button', { name: 'Add note' }).last().click();
  await expect(page.getByRole('cell', { name: 'Planned for spring' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['command-center', 'security', `security/findings/${ids['csp']}`]) {
    await page.goto(`/p/${id}/${path}`); await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
    await page.screenshot({ path: test.info().outputPath(`phone-${path.split('/').at(0)}-${path.length}.png`), fullPage: true });
  }
});

test('the security report in all formats, and an AI request only for those who may see findings', async () => {
  const report = (await senior('GET', `${p}/reports/security?format=json`)).body;
  expect(report.columns).toContain('Accepted until');
  expect(report.rows.length).toBeGreaterThan(10);
  expect(report.summary.find((s: any) => s.label === 'Risk accepted').value).toBeGreaterThan(0);
  for (const format of ['pdf', 'xlsx', 'csv', 'html']) expect((await senior('GET', `${p}/reports/security?format=${format}`)).raw.length).toBeGreaterThan(500);
  expect((await junior('GET', `${p}/reports/security?format=json`)).status).toBe(400);
  expect((await junior('POST', `${p}/ai/analyses`, { task: 'security_finding', vulnerabilityId: ids['csp'] })).status).toBe(403);
});

test('an image, and a server that is part of TEST IQ', async () => {
  test.setTimeout(300_000);
  const s = await scan(senior, { kind: 'image', image: 'alpine:3.10' });
  expect(s.summary.components).toBeGreaterThan(5);
  const own = await senior('POST', `${p}/security/scans`, { kind: 'image', image: 'backend:3000/x:1' });
  const job = await ended(own.body.jobId);
  expect(job).toMatchObject({ status: 'error', error: expect.stringContaining('part of TEST IQ') });
});

test('a scan can be stopped, and another project sees nothing', async () => {
  test.setTimeout(120_000);
  const { jobId } = (await admin('POST', `${p}/security/scans`, { kind: 'web_active', environmentId: ids['Shop'], minutes: 5, confirmActive: true })).body;
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${jobId}`)).body.status, { timeout: 60_000 }).toBe('running');
  await senior('POST', `${p}/jobs/${jobId}/cancel`);
  expect((await ended(jobId)).status).toBe('cancelled');
  await expect.poll(() => compose('exec', '-T', 'security-worker', 'sh', '-c', 'ps -eo user,comm 2>/dev/null | grep -c java || true').trim(), { timeout: 15_000 }).toBe('0');
  const other = (await admin('POST', 'projects', { key: `T${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Other ${Date.now()}` })).body.id;
  expect((await senior('GET', `projects/${other}/security/findings`)).status).toBe(404);
  expect((await admin('GET', `projects/${other}/security/findings/${ids['xss']}`)).status).toBe(404);
  expect(sql('qorvex_app', `SET app.user_id = '${ids['junior']}'; SELECT count(*) FROM vulnerabilities`)).toBe('0');
});
