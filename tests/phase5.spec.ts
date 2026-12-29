import { expect, test, type Page } from '@playwright/test';
import { client, compose, signIn, sql } from './support.ts';

// API and database tests against tests/sample-site and two real databases. Runs after phase1.spec.ts.
test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
const SECRET = 'S@mple "pass" 1';
const DB_PASSWORD = 'S@mple db 1';
const KEY = 'key-"1"-for tests';
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
let admin: Call, senior: Call, junior: Call;
let p: string;

test.beforeEach(({ request }) => {
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  junior = client(request, tokens['junior']!);
});

const api = (d: object) => ({ api: { method: 'GET', path: '/', headers: [], auth: 'none', bodyType: 'none', body: '', timeoutMs: 5000, followRedirects: true, verifyCertificate: true, checks: [{ type: 'status', operator: 'equals', value: '200' }], extract: [], ...d } });
const query = (text: string, checks: object[], d: object = {}) => ({ database: { sql: text, timeoutMs: 5000, checks, extract: [], ...d } });
const rows = (n: number) => [{ type: 'rows', operator: 'equals', value: String(n) }];
const bearer = [{ name: 'Authorization', value: 'Bearer {{accessToken}}' }];
const collection = async (kind: string, name: string, tests: [string, object][], more: object = {}): Promise<string> => {
  const made = await senior('POST', `${p}/services/collections`, { kind, name, ...more });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  for (const [title, d] of tests) {
    const res = await senior('POST', `${p}/services/collections/${made.body.id}/tests`, { name: title, ...d });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
  return made.body.id;
};
const run = async (collectionId: string, more: object = {}) => {
  const res = await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['env'], collectionId, ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return finished(res.body.id);
};
const finished = async (id: string) => {
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.finishedAt, { timeout: 40_000, intervals: [300] }).not.toBeNull();
  return (await senior('GET', `${p}/jobs/${id}`)).body;
};
const outcome = (job: { results: { title: string; status: string }[] }) => Object.fromEntries(job.results.map((r) => [r.title, r.status]));
const message = (job: { results: { title: string; errorMessage: string }[] }, title: string) => job.results.find((r) => r.title === title)!.errorMessage;
/** Everything readable that a run left behind. */
const traces = async (id: string): Promise<string> => {
  const files = (await senior('GET', `${p}/evidence?jobId=${id}`)).body as { id: string }[];
  const contents = await Promise.all(files.map(async (f) => (await senior('GET', `${p}/evidence/${f.id}/content`)).raw.toString()));
  return [JSON.stringify((await senior('GET', `${p}/jobs/${id}`)).body), JSON.stringify((await senior('GET', `${p}/jobs/${id}/logs`)).body), ...contents].join('\n');
};

test('set-up: a project with an environment, a secret and two database connections', async ({ browser, request }) => {
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => {
    const context = await browser.newContext();
    tokens[person] = await signIn(await context.newPage(), person);
    await context.close();
  }));
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  p = `projects/${(await admin('POST', 'projects', { key: `S${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Services ${Date.now()}` })).body.id}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) if (/senior|junior/.test(u.email)) expect((await admin('PUT', `${p}/members/${u.id}`)).status).toBe(204);
  ids['env'] = (await admin('POST', `${p}/environments`, { name: 'Sample', kind: 'testing', baseUrl: 'http://sample-site:4000/', authUsername: 'sample.user', authPassword: SECRET })).body.id;
  ids['live'] = (await admin('POST', `${p}/environments`, { name: 'Live', kind: 'production', baseUrl: 'http://sample-site:4000' })).body.id;
  expect((await admin('PUT', `${p}/services/secrets/${ids['env']}/apiKey`, { value: KEY })).status).toBe(204);
  for (const [name, engine, host, port] of [['shop', 'postgresql', 'sample-postgres', 5432], ['shop-mysql', 'mysql', 'sample-mysql', 3306]] as const) {
    const res = await admin('POST', `${p}/services/connections`, { environmentId: ids['env'], name, engine, host, port, database: 'shop', username: 'shop', password: DB_PASSWORD, tls: 'off' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    ids[name] = res.body.id;
  }
  await expect.poll(async () => (await senior('GET', `${p}/jobs/workers`)).body.some((w: { kind: string }) => w.kind === 'services'), { timeout: 30_000 }).toBe(true);
});

test('API tests run in order, sign in, keep a token, and are recorded for a test case', async () => {
  const testCase = (await senior('POST', `${p}/test-cases`, { title: 'Members can be read' })).body.id;
  const name = `Devi ${Date.now()}`;
  ids['api'] = await collection('api', 'Members', [
    ['sign in', api({ path: '/api/token', auth: 'basic', checks: [{ type: 'json', target: 'user.name', operator: 'equals', value: '{{username}}' }], extract: [{ name: 'accessToken', from: 'json', path: 'access_token' }] })],
    ['add', api({ method: 'POST', path: '/api/members', headers: bearer, bodyType: 'json', body: `{"name": "${name}"}`, checks: [{ type: 'status', operator: 'equals', value: '201' }], extract: [{ name: 'memberId', from: 'json', path: 'id' }] })],
    ['read', { ...api({ path: '/api/members/{{memberId}}', headers: bearer, checks: [{ type: 'json', target: 'name', operator: 'equals', value: name }, { type: 'header', target: 'Content-Type', operator: 'contains', value: 'json' }, { type: 'time', operator: 'less', value: '3000' }] }), testCaseId: testCase }],
    ['secret', api({ path: '/api/echo', headers: [{ name: 'X-Api-Key', value: '{{apiKey}}' }], checks: [{ type: 'json', target: "headers['x-api-key']", operator: 'equals', value: '{{apiKey}}' }] })],
    ['needs a sign-in', api({ path: '/api/members', checks: [{ type: 'status', operator: 'equals', value: '401' }] })],
  ]);
  const job = await run(ids['api'], { kind: 'smoke' });
  expect(job, `${job.error} ${JSON.stringify(job.results)}`).toMatchObject({ status: 'passed', type: 'api.run', kind: 'smoke', passed: 5, failed: 0, total: 5 });
  expect(job.executions).toEqual([expect.objectContaining({ title: 'Members can be read', status: 'passed' })]);
  expect((await senior('GET', `${p}/test-cases/${testCase}`)).body.automationStatus).toBe('automated');
  // The password, the secret and the received token were used, but can be read nowhere.
  const text = await traces(job.id);
  expect(text).toContain('sample.user');
  expect(text).toContain('********');
  for (const value of [SECRET, KEY, Buffer.from(`sample.user:${SECRET}`).toString('base64')]) for (const form of [value, JSON.stringify(value).slice(1, -1)]) expect(text).not.toContain(form);

  const again = await finished((await senior('POST', `${p}/jobs/${job.id}/rerun`, {})).body.id);
  expect(again).toMatchObject({ status: 'passed', total: 5, kind: 'smoke' });
});

test('a wrong answer, a missing field, a missing value, a time-out and no server are failures with their reason', async () => {
  const id = await collection('api', 'Failures', [
    ['wrong status', api({ path: '/api/members' })],
    ['mistyped field', api({ path: '/api/echo', checks: [{ type: 'json', target: 'metod', operator: 'not_equals', value: 'POST' }] })],
    ['unknown value', api({ path: '/api/members/{{nobody}}' })],
    ['too slow', api({ path: '/api/slow', timeoutMs: 500 })],
    ['still runs', api({ path: '/api/echo' })],
  ]);
  const job = await run(id);
  expect(job).toMatchObject({ status: 'failed', passed: 1, failed: 4 });
  expect(outcome(job)).toEqual({ 'wrong status': 'failed', 'mistyped field': 'failed', 'unknown value': 'failed', 'too slow': 'timed_out', 'still runs': 'passed' });
  expect(message(job, 'wrong status')).toContain('it was 401');
  expect(message(job, 'mistyped field')).toContain('it was nothing');
  expect(message(job, 'unknown value')).toContain('{{nobody}} has no value');
  ids['closed'] = (await admin('POST', `${p}/environments`, { name: 'Closed', kind: 'testing', baseUrl: 'http://sample-site:4999' })).body.id;
  const closed = await run(id, { environmentId: ids['closed'] });
  expect(closed.status).toBe('failed');
  expect(message(closed, 'still runs')).toContain('nothing answers at this address');
});

test('TEST IQ itself and the worker cannot be reached by a test', async () => {
  const id = await collection('api', 'Inside', [['home', api({ timeoutMs: 30_000 })]]);
  for (const [baseUrl, reason] of [['http://backend:3000', 'part of TEST IQ'], ['http://valkey:6379', 'part of TEST IQ'], ['http://127.0.0.1:3000', 'host.docker.internal'], ['http://postgres:5432', 'cannot be found'], ['http://keycloak:8080', 'cannot be found']] as const) {
    const env = (await admin('POST', `${p}/environments`, { name: baseUrl, kind: 'testing', baseUrl })).body.id;
    const job = await run(id, { environmentId: env });
    expect(job.status, baseUrl).toBe('failed');
    expect(message(job, 'home'), baseUrl).toContain(reason);
  }
});

for (const connection of ['shop', 'shop-mysql']) {
  test(`database tests read ${connection}, and nothing they do can change it`, async () => {
    const id = await collection('database', connection, [
      ['paid orders', query(`SELECT id, customer, amount, note FROM orders WHERE state = 'paid' ORDER BY id;`, [...rows(2), { type: 'value', target: 'customer', operator: 'equals', value: 'Asha' }, { type: 'value', target: 'amount', operator: 'equals', value: '12.50' }, { type: 'value', target: 'note', operator: 'not_exists' }], { extract: [{ name: 'orderId', from: 'column', path: 'id' }] })],
      ['by variable', query('SELECT customer FROM orders WHERE id = {{orderId}}', [{ type: 'every', target: 'CUSTOMER', operator: 'equals', value: 'Asha' }])],
      ['every row', query('SELECT state FROM orders ORDER BY id', [{ type: 'every', target: 'state', operator: 'equals', value: 'paid' }])],
      ['delete', query('DELETE FROM orders', rows(0))],
      ['two statements', query('SELECT 1; DELETE FROM orders', rows(1))],
      ['commit first', query('COMMIT', rows(0))],
      ['lock', query('SELECT * FROM orders FOR UPDATE', rows(3))],
      ['drop', query('DROP TABLE orders', rows(0))],
      ['many rows', query('SELECT n FROM numbers', rows(1980))],
      ['many rows, bounded', query('SELECT n FROM numbers', [{ type: 'rows', operator: 'greater', value: '500' }])],
      ['too slow', query(connection === 'shop' ? 'SELECT pg_sleep(30)' : 'SELECT count(*) FROM numbers a, numbers b, numbers c WHERE a.n + b.n + c.n > 0', rows(1), { timeoutMs: 500 })],
      ['slow function', query(connection === 'shop' ? 'SELECT pg_sleep(3)' : 'SELECT SLEEP(3)', rows(1), { timeoutMs: 500 })],
      ['afterwards', query('SELECT count(*) AS n FROM orders', [{ type: 'value', target: 'n', operator: 'equals', value: '3' }])],
    ], { connection });
    const job = await run(id);
    const result = outcome(job);
    // MySQL lets a read-only transaction take locks, which change no data.
    delete result['lock'];
    expect(result, JSON.stringify(job.results.map((r: { title: string; errorMessage: string }) => [r.title, r.errorMessage]))).toEqual({
      'paid orders': 'passed', 'by variable': 'passed', 'every row': 'failed', delete: 'failed', 'two statements': 'failed', 'commit first': 'failed', drop: 'failed',
      'many rows': 'failed', 'many rows, bounded': 'passed', 'too slow': 'timed_out', 'slow function': 'timed_out', afterwards: 'passed',
    });
    expect(message(job, 'every row')).toContain('row 3 has open');
    expect(message(job, 'many rows')).toContain('more than 1000 rows');
    expect(await traces(job.id)).not.toContain(DB_PASSWORD);
  });
}

test('a run can be cancelled, and a connection that does not work is explained', async () => {
  const slow = await collection('api', 'Slow', [['wait', api({ path: '/api/slow', timeoutMs: 60_000 })]]);
  const { id } = (await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['env'], collectionId: slow })).body;
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.status, { timeout: 15_000 }).toBe('running');
  await senior('POST', `${p}/jobs/${id}/cancel`);
  expect((await finished(id)).status).toBe('cancelled');

  const other = await collection('database', 'Elsewhere', [['one', query('SELECT 1 AS one', rows(1))]], { connection: 'broken' });
  const missing = await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['env'], collectionId: other });
  expect(missing.status).toBe(409);
  expect(missing.body.detail).toContain('no database connection named "broken"');
  await admin('POST', `${p}/services/connections`, { environmentId: ids['env'], name: 'Broken', engine: 'postgresql', host: 'sample-postgres', port: 5432, database: 'shop', username: 'shop', password: 'wrong-password', tls: 'off' });
  const job = await run(other);
  expect(message(job, 'one')).toMatch(/Cannot connect to sample-postgres:5432: password authentication failed/);
});

test('roles, secrets and definitions are guarded', async () => {
  const url = `${p}/services/collections`;
  expect((await junior('GET', `${url}?kind=api`)).status).toBe(403);
  expect((await junior('POST', `${p}/jobs/service-runs`, { environmentId: ids['env'], collectionId: ids['api'] })).status).toBe(403);
  expect((await senior('PUT', `${p}/services/secrets/${ids['env']}/apiKey`, { value: 'x' })).status).toBe(403);
  expect((await senior('DELETE', `${p}/services/connections/${ids['shop']}`)).status).toBe(403);
  const seen = JSON.stringify([(await admin('GET', `${p}/services/secrets`)).body, (await admin('GET', `${p}/services/connections`)).body]);
  expect(seen).toContain('apiKey');
  for (const value of [KEY, 'key-', DB_PASSWORD]) expect(seen).not.toContain(value);
  expect(sql('postgres', `SELECT count(*) FROM audit_logs WHERE details::text LIKE '%S@mple%' OR details::text LIKE '%key-%'`)).toBe('0');
  // A stored password is not sent to another server.
  const { id, environmentName, hasPassword, ...connection } = (await admin('GET', `${p}/services/connections`)).body.find((c: { name: string }) => c.name === 'shop');
  expect((await admin('PUT', `${p}/services/connections/${id}`, { ...connection, host: 'elsewhere' })).status).toBe(400);
  expect((await admin('PUT', `${p}/services/connections/${id}`, connection)).status).toBe(204);

  const add = async (d: object) => (await senior('POST', `${url}/${ids['api']}/tests`, { name: 'x', ...d })).status;
  expect(await add(api({ checks: [] }))).toBe(400);
  expect(await add(api({ path: '//evil.test/' }))).toBe(400);
  expect(await add(api({ path: 'http://evil.test/' }))).toBe(400);
  expect(await add(api({ headers: [{ name: 'Host', value: 'x' }] }))).toBe(400);
  expect(await add(api({ checks: [{ type: 'body', operator: 'matches', value: '(' }] }))).toBe(400);
  expect(await add(api({ extract: [{ name: 'password', from: 'json', path: 'a' }] }))).toBe(400);
  expect(await add(query('SELECT 1', rows(1)))).toBe(400);

  expect((await senior('POST', `${p}/jobs/service-runs`, { environmentId: ids['live'], collectionId: ids['api'] })).status).toBe(403);
  expect((await admin('POST', `${p}/jobs/service-runs`, { environmentId: ids['live'], collectionId: ids['api'] })).status).toBe(400);
});

test('project isolation holds in the API and directly in the database', async () => {
  const other = `projects/${(await admin('POST', 'projects', { key: `Z${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Other ${Date.now()}` })).body.id}`;
  expect((await senior('GET', `${other}/services/collections?kind=api`)).status).toBe(404);
  expect((await admin('GET', `${other}/services/collections/${ids['api']}`)).status).toBe(404);
  const user = sql('postgres', `SELECT id FROM users WHERE email = 'junior@example.test'`);
  for (const table of ['environment_secrets', 'database_connections', 'service_collections', 'service_tests']) {
    expect(sql('postgres', `SELECT count(*) > 0 FROM ${table}`), table).toBe('t');
    expect(compose('exec', '-T', 'postgres', 'psql', '-U', 'qorvex_app', '-d', 'qorvex', '-qAt', '-c', `SET app.user_id = '${user}'`, '-c', `SELECT count(*) FROM ${table}`), table).toBe('0');
  }
});

const problems = (page: Page) => { const all: string[] = []; page.on('console', (m) => { if (m.type() === 'error') all.push(m.text()); }); page.on('pageerror', (e) => all.push(e.message)); return all; };

test('on screen: write an API test, run it, read the failure, correct it', async ({ page }) => {
  const errors = problems(page);
  await signIn(page, 'senior');
  await page.goto(`/p/${p.split('/')[1]}/api-tests`);
  await expect(page.getByRole('link', { name: 'API Testing' })).toBeVisible();
  await expect(page.getByText('apiKey', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New collection' }).click();
  await page.getByLabel('Name').fill('Written on screen');
  await page.getByRole('button', { name: 'Create collection' }).click();
  await expect(page.getByRole('heading', { name: 'Written on screen' })).toBeVisible();
  await page.getByRole('button', { name: 'New test' }).click();
  await page.getByLabel('Test name').fill('echo');
  await page.getByLabel('Path').fill('/api/echo');
  await page.getByRole('button', { name: 'Add header' }).click();
  await page.getByLabel('Header name').fill('X-Colour');
  await page.getByLabel('Header value').fill('blue');
  await page.getByRole('button', { name: 'Add check' }).click();
  const second = page.getByRole('group', { name: 'Check 2' });
  await second.getByLabel('Look at').click();
  await page.getByRole('option', { name: 'JSON field' }).click();
  await second.getByLabel(/^Field/).fill('headers.x-colour');
  await second.getByLabel('Expected value').fill('red');
  await page.screenshot({ path: 'test-results/ui-api-editor.png', fullPage: true });
  await page.getByRole('button', { name: 'Save test' }).click();
  await expect(page.getByText('GET /api/echo')).toBeVisible();

  await page.getByRole('button', { name: 'Run all tests' }).click();
  await page.getByLabel('Environment').click();
  await page.getByRole('option', { name: 'Sample (testing)' }).click();
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page.getByText('0 passed, 1 failed').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/headers\.x-colour equals red: it was blue/).first()).toBeVisible();
  await page.getByRole('button', { name: 'View' }).click({ timeout: 10_000 });
  await expect(page.getByText(/"x-colour":"blue"/)).toBeVisible();
  // Long lines wrap, so nothing is wider than the window.
  expect(await page.locator('mat-sidenav-content').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await page.screenshot({ path: 'test-results/ui-api-run.png', fullPage: true });

  await page.getByRole('link', { name: 'Written on screen' }).click();
  await page.getByRole('button', { name: 'Edit echo' }).click();
  await expect(page.getByLabel('Header value')).toHaveValue('blue');
  await page.getByRole('group', { name: 'Check 2' }).getByLabel('Expected value').fill('blue');
  await page.getByRole('button', { name: 'Save test' }).click();
  await page.getByRole('button', { name: 'Run echo' }).click();
  await page.getByLabel('Environment').click();
  await page.getByRole('option', { name: 'Sample (testing)' }).click();
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page.getByText('1 passed, 0 failed').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Run again' }).click();
  await expect(page.getByText('1 passed, 0 failed').first()).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test('on screen: an admin adds a connection, and a database test runs', async ({ page }) => {
  const errors = problems(page);
  await signIn(page, 'admin');
  await page.goto(`/p/${p.split('/')[1]}/database-tests`);
  await page.getByRole('button', { name: 'Add connection' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('screen');
  await dialog.getByLabel('Environment').click();
  await page.getByRole('option', { name: 'Sample (testing)' }).click();
  await dialog.getByLabel('Server').fill('sample-postgres');
  await dialog.getByLabel('Database name').fill('shop');
  await dialog.getByLabel('Database user').fill('shop');
  await dialog.getByLabel('Password').fill(DB_PASSWORD);
  await dialog.getByRole('button', { name: 'Add connection' }).click();
  await expect(page.getByRole('cell', { name: 'screen', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New collection' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Orders on screen');
  await dialog.getByLabel('Database connection').click();
  await page.getByRole('option', { name: 'screen', exact: true }).click();
  await dialog.getByRole('button', { name: 'Create collection' }).click();
  await page.getByRole('button', { name: 'New test' }).click();
  await page.getByLabel('Test name').fill('one open order');
  await page.getByLabel('Query').fill(`SELECT * FROM orders WHERE state = 'open'`);
  await page.getByRole('button', { name: 'Save test' }).click();
  await page.getByRole('button', { name: 'Run all tests' }).click();
  await dialog.getByLabel('Environment').click();
  await page.getByRole('option', { name: 'Sample (testing)' }).click();
  await dialog.getByRole('button', { name: 'Start run' }).click();
  await expect(page.getByText('1 passed, 0 failed').first()).toBeVisible({ timeout: 20_000 });
  await page.goto(`/p/${p.split('/')[1]}/database-tests`);
  await expect(page.getByText('Orders on screen').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/ui-database.png', fullPage: true });
  expect(errors).toEqual([]);
});
