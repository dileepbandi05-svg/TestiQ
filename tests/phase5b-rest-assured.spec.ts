import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { client, compose, signIn } from './support.ts';

// API tests in Java: every run below is Maven, TestNG and Rest Assured in the worker, sending real requests to the sample shop. Runs after phase1.spec.ts.
test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
const SECRET = 'S@mple "pass" 1';
const API_KEY = 'key-5550199-shop';
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
let admin: Call, senior: Call, junior: Call;
let p: string;
test.beforeEach(({ request }) => { admin = client(request, tokens['admin']!); senior = client(request, tokens['senior']!); junior = client(request, tokens['junior']!); });

const JAVA = 'api/src/test/java/';
const overview = async () => (await senior('GET', `${p}/api-automation`)).body;
const scripts = async (): Promise<{ id: string; path: string; version: number; status: string; source: string }[]> => {
  const all = [];
  for (let page = 1; ; page++) { const { items, total } = (await senior('GET', `${p}/automation/scripts?engine=java&pageSize=100&page=${page}`)).body; all.push(...items); if (all.length >= total || !items.length) return all; }
};
const idOf = async (path: string): Promise<string> => (await scripts()).find((s) => s.path === path)!.id;
const approve = async (path: string) => { const s = (await scripts()).find((x) => x.path === path)!; expect((await senior('PATCH', `${p}/automation/scripts/${s.id}`, { baseVersion: s.version, status: 'approved' })).status, path).toBe(200); };
const add = async (path: string, content: string): Promise<string> => {
  const res = await senior('POST', `${p}/automation/scripts`, { path, content });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await approve(path);
  return res.body.id;
};
const edit = async (path: string, change: (content: string) => string) => {
  const s = (await senior('GET', `${p}/automation/scripts/${await idOf(path)}`)).body;
  const res = await senior('PATCH', `${p}/automation/scripts/${s.id}`, { baseVersion: s.version, content: change(s.content), status: 'approved' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const finished = async (id: string) => {
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.finishedAt, { timeout: 90_000, intervals: [700] }).not.toBeNull();
  return (await senior('GET', `${p}/jobs/${id}`)).body;
};
const run = async (body: object = {}, who = senior) => {
  const res = await who('POST', `${p}/api-automation/runs`, { environmentId: ids['env'], ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return finished(res.body.id);
};
const logs = async (id: string): Promise<string> => (await senior('GET', `${p}/jobs/${id}/logs`)).body.map((l: { message: string }) => l.message).join('\n');
const evidence = async (jobId: string): Promise<{ id: string; fileName: string }[]> => (await senior('GET', `${p}/evidence?jobId=${jobId}`)).body;
const content = async (id: string) => (await senior('GET', `${p}/evidence/${id}/content`)).raw;
/** Asks the sample shop itself, from inside its network, past everything that is tested here. */
const shop = (path: string, body?: object) => JSON.parse(compose('exec', '-T', 'sample-site', 'node', '-e',
  `fetch('http://localhost:4000/shop${path}'${body ? `,{method:'POST',body:${JSON.stringify(JSON.stringify(body)).replaceAll("'", '')}}` : ''}).then((r)=>r.text()).then((t)=>console.log(t))`));
function unzip(zip: Buffer): string {
  const out: string[] = [];
  for (let at = zip.readUInt32LE(zip.length - 6); zip.readUInt32LE(at) === 0x02014b50;) {
    const [method, size, name, extra, comment, start] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)];
    const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const raw = zip.subarray(data, data + size);
    out.push((method ? inflateRawSync(raw) : raw).toString('utf8'));
    at += 46 + name + extra + comment;
  }
  const text = out.join('\n');
  return text + (text.match(/[A-Za-z0-9+/]{60,}={0,2}/g) ?? []).map((b) => Buffer.from(b, 'base64').toString('utf8')).join('\n');
}
const summary = (job: { results: { title: string; status: string; errorMessage: string }[] }) => job.results.filter((r) => r.status !== 'passed').map((r) => `${r.title}: ${r.status} ${r.errorMessage}`).join('\n');

test('set-up: a project with a shop, an account and a secret', async ({ browser, request }) => {
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => { const c = await browser.newContext(); tokens[person] = await signIn(await c.newPage(), person); await c.close(); }));
  admin = client(request, tokens['admin']!);
  p = `projects/${(await admin('POST', 'projects', { key: `R${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Rest Assured ${Date.now()}` })).body.id}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) if (/senior|junior/.test(u.email)) await admin('PUT', `${p}/members/${u.id}`);
  const account = { authUsername: 'sample.user', authPassword: SECRET, baseUrl: 'http://sample-site:4000' };
  ids['env'] = (await admin('POST', `${p}/environments`, { name: 'Sample', kind: 'testing', ...account })).body.id;
  ids['prod'] = (await admin('POST', `${p}/environments`, { name: 'Live', kind: 'production', ...account })).body.id;
  for (const e of ['env', 'prod']) expect((await admin('PUT', `${p}/services/secrets/${ids[e]}/apiKey`, { value: API_KEY })).status).toBe(204);
  shop('/bug', { on: false });
});

test('a project gets the framework when someone chooses it, and Cucumber only if it is wanted', async () => {
  expect((await overview()).framework).toBeNull();
  expect((await senior('POST', `${p}/api-automation/runs`, { environmentId: ids['env'] })).status).toBe(409);
  expect((await junior('PUT', `${p}/api-automation`, { cucumber: false, threads: 4 })).status).toBe(403);
  expect((await senior('PUT', `${p}/api-automation`, { cucumber: false, threads: 99 })).status).toBe(400);
  const { added } = (await senior('PUT', `${p}/api-automation`, { cucumber: false, threads: 4 })).body;
  expect(added).toEqual(expect.arrayContaining(['api/pom.xml', 'api/suites/smoke.xml', `${JAVA}framework/Specs.java`, `${JAVA}framework/Auth.java`, `${JAVA}tests/HomeTest.java`]));
  expect(added.filter((f: string) => /feature/i.test(f))).toEqual([]);
  expect((await senior('PUT', `${p}/api-automation`, { cucumber: false, threads: 4 })).body).toEqual({ added: [], updated: [] });
  const all = await scripts();
  expect(all.filter((s) => s.path.startsWith(`${JAVA}tests/`)).every((s) => s.status === 'draft'), 'examples wait for approval').toBe(true);
  const pom = all.find((s) => s.path === 'api/pom.xml')!;
  expect((await senior('PATCH', `${p}/automation/scripts/${pom.id}`, { baseVersion: 1, content: 'x' })).status, 'files of the framework are not edited').toBe(409);
  expect((await overview()).problems).toEqual([]);
  // How this shop signs in: a token for the account, asked for once and sent with every request.
  await edit('api/src/test/resources/config/environments.json', () => JSON.stringify({ default: { auth: { type: 'login', path: '/api/token', credentials: 'basic', token: 'access_token' } } }));
});

test('the OpenAPI document fills the endpoint inventory', async () => {
  const document = JSON.stringify(shop('/openapi.json'));
  expect((await junior('POST', `${p}/api-automation/openapi`, { document })).status).toBe(403);
  expect((await senior('POST', `${p}/api-automation/openapi`, { document: 'no: [document' })).status).toBe(400);
  expect((await senior('POST', `${p}/api-automation/openapi`, { document })).body).toMatchObject({ title: 'Sample Shop', prefix: '/shop', endpoints: 6, removed: [] });
  expect((await senior('POST', `${p}/api-automation/openapi`, { document })).body).toMatchObject({ added: [], changed: [], removed: [] });
  const { endpoints, coverage, advice } = await overview();
  expect(coverage).toMatchObject({ endpoints: 7, called: 0 }); // the start page is known from the example
  expect(advice.length).toBeGreaterThan(0);
  const create = endpoints.find((e: { method: string; path: string }) => e.method === 'POST' && e.path === '/shop/orders');
  const detail = (await senior('GET', `${p}/api-automation/endpoints/${create.id}`)).body;
  expect(detail.payload).toMatchObject({ size: 'small', quantity: expect.any(Number) });
  expect(new Set(detail.scenarios.map((s: { kind: string }) => s.kind))).toEqual(new Set(['positive', 'negative']));
  ids['document'] = endpoints.filter((e: { id: string | null }) => e.id).map((e: { id: string }) => e.id).join(',');
});

test('tests generated for all endpoints pass against the real shop, in parallel, with every request on record', async () => {
  test.setTimeout(150_000);
  const { created, kept } = (await senior('POST', `${p}/api-automation/generate`, { endpointIds: ids['document']!.split(',') })).body;
  expect(created.map((c: { path: string }) => c.path)).toEqual(expect.arrayContaining([`${JAVA}tests/OrdersTest.java`, `${JAVA}services/OrdersService.java`, `${JAVA}payloads/OrdersPayloads.java`, 'api/src/test/resources/data/orders/create-an-order.json']));
  expect(kept).toEqual([]);
  expect((await senior('POST', `${p}/api-automation/runs`, { environmentId: ids['env'] })).status, 'drafts do not run').toBe(400);
  for (const { path } of created) if (path.endsWith('Test.java')) await approve(path);
  for (const name of ['HomeTest', 'KeywordTest']) await approve(`${JAVA}tests/${name}.java`);
  const before = shop('/count');
  const job = await run();
  expect(job.status, `${job.error}\n${summary(job)}`).toBe('passed');
  expect(job.total).toBeGreaterThan(35);
  expect(shop('/count').last, 'the shop received orders').toBeGreaterThan(before.last);
  const call = job.results.flatMap((r: { calls: { method: string; path: string; status: number; durationMs: number }[] }) => r.calls).find((c: { method: string; status: number }) => c.method === 'POST' && c.status === 400);
  expect(call).toMatchObject({ path: '/shop/orders' });
  const { coverage, endpoints } = await overview();
  expect(coverage).toMatchObject({ endpoints: 7, called: 7 });
  expect(coverage.seenStatuses, 'documented answers that were seen').toBeGreaterThanOrEqual(coverage.statuses - 1);
  const list = endpoints.find((e: { method: string; path: string }) => e.method === 'GET' && e.path === '/shop/orders');
  expect(list.lastStatus).toBeGreaterThanOrEqual(200);
  expect(list.averageMs).toBeGreaterThanOrEqual(0);
  ids['all'] = job.id;
});

test('evidence and the Allure report show requests and answers, but no secret', async () => {
  const files = await evidence(ids['all']!);
  expect(files.map((f) => f.fileName)).toContain('allure-report.zip');
  const request = files.filter((f) => f.fileName.endsWith('.txt'));
  expect(request.length).toBeGreaterThan(20);
  const texts = [await logs(ids['all']!), unzip(await content(files.find((f) => f.fileName === 'allure-report.zip')!.id)), ...(await Promise.all(request.slice(0, 40).map((f) => content(f.id)))).map(String), JSON.stringify((await senior('GET', `${p}/jobs/${ids['all']}`)).body)];
  expect(texts.slice(2).join('\n')).toMatch(/POST .*\/shop\/orders/);
  expect(texts[1]).toContain('Create an order');
  for (const text of texts) for (const secret of [SECRET, JSON.stringify(SECRET).slice(1, -1), API_KEY, Buffer.from(`sample.user:${SECRET}`).toString('base64')]) expect(text.includes(secret), `leaked ${secret.slice(0, 4)}`).toBe(false);
  for (const text of texts) expect(text).not.toMatch(/Bearer (?!\*)[\w-]{8,}/);
});

test('suites run only their own tests, and single tests can be chosen', async () => {
  const [smoke, negative] = await Promise.all([run({ suite: 'smoke' }), run({ suite: 'negative' })]);
  for (const job of [smoke, negative]) expect(job.status, summary(job)).toBe('passed');
  expect(smoke.total).toBeLessThan(negative.total);
  expect(smoke.kind).toBe('smoke');
  expect(smoke.results.flatMap((r: { calls: { status: number }[] }) => r.calls).every((c: { status: number }) => c.status < 400)).toBe(true);
  expect(negative.results.flatMap((r: { calls: { status: number }[] }) => r.calls).some((c: { status: number }) => c.status === 400)).toBe(true);
  const row = negative.results.find((r: { title: string }) => r.title.startsWith('Create an order'))!.title;
  const one = await run({ tests: [{ class: 'tests.OrdersTest', title: row }] });
  expect(one.results.map((r: { title: string }) => r.title)).toEqual([row]);
  expect((await senior('POST', `${p}/api-automation/runs`, { environmentId: ids['env'], suite: 'other' })).status).toBe(400);
  expect((await junior('POST', `${p}/api-automation/runs`, { environmentId: ids['env'] })).status).toBe(403);
});

test('chained requests, a secret by name, a CSV table, a schema and own checks in one class', async () => {
  await add('api/src/test/resources/data/sizes.csv', 'name,size,quantity\nlargest order,large,10\nsmallest order,small,1\n');
  await add(`${JAVA}tests/ChainTest.java`, `package tests;

import static org.hamcrest.Matchers.equalTo;

import framework.ApiConfig;
import framework.ApiResponse;
import framework.ApiTest;
import framework.Call;
import framework.Endpoint;
import framework.Payload;
import org.testng.annotations.DataProvider;
import org.testng.annotations.Test;

public class ChainTest extends ApiTest {
  private static final Endpoint CREATE = Endpoint.post("/shop/orders"), ONE = Endpoint.get("/shop/orders/{orderId}"), CANCEL = Endpoint.delete("/shop/orders/{orderId}");

  @Test(description = "an order can be read back and cancelled", groups = {"regression"})
  public void chain() {
    System.out.println("the key is " + ApiConfig.secret("apiKey"));
    ApiResponse made = Call.to(CREATE).body(Payload.empty().set("email", "asha@example.test").set("size", "large").set("quantity", 3)).send().status(201);
    Object id = made.value("id");
    Call.to(ONE).path("orderId", id).send().status(200).field("quantity", equalTo(3));
    Call.to(CANCEL).path("orderId", id).send().status(204);
    Call.to(ONE).path("orderId", id).send().status(404);
  }

  @DataProvider public Object[][] sizes() { return framework.TestData.csv("data/sizes.csv"); }
  @Test(description = "orders of every size", dataProvider = "sizes", groups = {"regression"})
  public void sizes(framework.TestData.Row row) {
    Call.to(CREATE).body(Payload.empty().set("email", "asha@example.test").set("size", row.get("size")).set("quantity", Integer.parseInt(row.get("quantity")))).send().status(201).field("size", equalTo(row.get("size")));
  }
}
`);
  const job = await run({ scriptIds: [await idOf(`${JAVA}tests/ChainTest.java`)] });
  expect(job.status, `${job.error}\n${summary(job)}`).toBe('passed');
  expect(job.total).toBe(3);
  const chain = job.results.find((r: { title: string }) => r.title === 'an order can be read back and cancelled');
  expect(chain.calls.filter((c: { path: string }) => c.path !== '/api/token').map((c: { method: string; path: string; status: number }) => `${c.method} ${c.path} ${c.status}`)).toEqual(['POST /shop/orders 201', 'GET /shop/orders/{orderId} 200', 'DELETE /shop/orders/{orderId} 204', 'GET /shop/orders/{orderId} 404']);
  const text = await logs(job.id);
  expect(text).toMatch(/the key is \*+/);
  expect(text).not.toContain(API_KEY);
});

test('a real fault of the shop is found, becomes a defect, and is confirmed as fixed by running only the failed tests', async () => {
  test.setTimeout(150_000);
  shop('/bug', { on: true });
  const job = await run({ scriptIds: [await idOf(`${JAVA}tests/OrdersTest.java`)] });
  shop('/bug', { on: false });
  expect(job.status).toBe('failed');
  const failed = job.results.filter((r: { status: string }) => r.status === 'failed');
  expect(failed.length).toBeGreaterThan(0);
  expect(failed.every((r: { title: string }) => /quantity|List orders/i.test(r.title)), summary(job)).toBe(true);
  const wrong = failed.find((r: { title: string }) => /above 10/.test(r.title));
  expect(wrong.errorMessage).toMatch(/400[\s\S]*20[01]|20[01][\s\S]*400/);
  const defect = await senior('POST', `${p}/defects`, { title: 'Too many items can be ordered', severity: 'high', automationResultId: wrong.id });
  expect(defect.status, JSON.stringify(defect.body)).toBe(201);
  expect((await senior('GET', `${p}/defects/${defect.body.id}`)).body.automation).toMatchObject({ jobId: job.id, title: wrong.title });
  const { failing, advice } = await overview();
  expect(failing.find((f: { resultId: string }) => f.resultId === wrong.id).defects).toHaveLength(1);
  expect(advice.some((a: { scriptIds: string[] }) => a.scriptIds.length)).toBe(true);
  const again = await senior('POST', `${p}/jobs/${job.id}/rerun`, { failedOnly: true });
  expect(again.status, JSON.stringify(again.body)).toBe(201);
  const second = await finished(again.body.id);
  expect(second.status, summary(second)).toBe('passed');
  expect(second.total).toBe(failed.length);
  expect((await overview()).failing).toEqual([]);
});

test('production needs a confirmation, and refuses requests that change data without a second one', async () => {
  test.setTimeout(150_000);
  const body = { environmentId: ids['prod'], scriptIds: [await idOf(`${JAVA}tests/ChainTest.java`)] };
  expect((await senior('POST', `${p}/api-automation/runs`, { ...body, confirmProduction: true })).status, 'only administrators run in production').toBe(403);
  expect((await admin('POST', `${p}/api-automation/runs`, body)).status).toBe(400);
  const before = shop('/count').last;
  const refused = await run({ ...body, confirmProduction: true }, admin);
  expect(refused.status).toBe('failed');
  expect(refused.settings.readOnly).toBe(true);
  expect(summary(refused)).toMatch(/production/i);
  expect(shop('/count').last, 'nothing was created').toBe(before);
  const allowed = await run({ ...body, confirmProduction: true, allowChanges: true }, admin);
  expect(allowed.status, summary(allowed)).toBe('passed');
  expect(shop('/count').last).toBe(before + 3);
});

test('a file that does not compile stops the run with its name and line', async () => {
  const id = await add(`${JAVA}tests/BrokenTest.java`, `package tests;\n\nimport framework.ApiTest;\nimport org.testng.annotations.Test;\n\npublic class BrokenTest extends ApiTest {\n  @Test(description = "broken", groups = {"smoke"})\n  public void broken() { nothing.here(); }\n}\n`);
  expect((await overview()).problems.some((x: { path: string; kind: string }) => x.path.endsWith('BrokenTest.java') && x.kind === 'assertion'), 'and the missing check is reported').toBe(true);
  const job = await run({ scriptIds: [id] });
  expect(job.status).toBe('error');
  expect(job.error).toMatch(/could not be compiled[\s\S]*BrokenTest\.java, line 8/);
  const s = (await senior('GET', `${p}/automation/scripts/${id}`)).body;
  expect((await senior('PATCH', `${p}/automation/scripts/${id}`, { baseVersion: s.version, status: 'archived' })).status).toBe(200);
});

test('Cucumber can be added and taken away again', async () => {
  const { added } = (await senior('PUT', `${p}/api-automation`, { cucumber: true, threads: 4 })).body;
  expect(added).toContain('api/src/test/resources/features/home.feature');
  await approve(`${JAVA}tests/FeaturesTest.java`);
  const job = await run({ scriptIds: [await idOf(`${JAVA}tests/FeaturesTest.java`)] });
  expect(job.status, `${job.error}\n${summary(job)}`).toBe('passed');
  expect(job.results[0].title).toContain('Scenario › ');
  expect((await senior('PUT', `${p}/api-automation`, { cucumber: false, threads: 4 })).status).toBe(200);
  const features = async () => (await scripts()).find((s) => s.path === `${JAVA}tests/FeaturesTest.java`)?.status;
  expect(await features(), 'archived, because it would not compile').toBeUndefined();
  expect((await run({ suite: 'smoke' })).status, 'the others still compile').toBe('passed');
  expect((await senior('PUT', `${p}/api-automation`, { cucumber: true, threads: 4 })).status).toBe(200);
  expect(await features()).toBe('draft');
  expect((await senior('PUT', `${p}/api-automation`, { cucumber: false, threads: 4 })).status).toBe(200);
});

test('tests cannot reach the server, its token or another job', async () => {
  await add(`${JAVA}tests/NosyTest.java`, `package tests;

import framework.ApiTest;
import java.nio.file.Files;
import java.nio.file.Path;
import org.testng.Assert;
import org.testng.annotations.Test;

public class NosyTest extends ApiTest {
  @Test(description = "looks around", groups = {"functional"})
  public void look() {
    Assert.assertFalse(System.getenv().containsKey("QORVEX_WORKER_TOKEN"), "token in the environment");
    Assert.assertThrows(java.io.IOException.class, () -> Files.readString(Path.of("/proc/1/environ")));
    Assert.assertThrows(java.io.IOException.class, () -> Files.writeString(Path.of("/opt/m2/x"), "x"));
  }
}
`);
  const job = await run({ scriptIds: [await idOf(`${JAVA}tests/NosyTest.java`)] });
  expect(job.status, `${job.error}\n${summary(job)}`).toBe('passed');
});

test('a run can be cancelled', async () => {
  const res = await senior('POST', `${p}/api-automation/runs`, { environmentId: ids['env'] });
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${res.body.id}`)).body.status, { timeout: 30_000 }).toBe('running');
  expect((await senior('POST', `${p}/jobs/${res.body.id}/cancel`)).status).toBeLessThan(300);
  expect((await finished(res.body.id)).status).toBe('cancelled');
});

test('a pipeline runs a suite', async () => {
  const made = await senior('POST', `${p}/pipelines`, { name: 'API smoke', environmentId: ids['env'], steps: [{ type: 'java', suite: 'smoke' }] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const started = await senior('POST', `${p}/pipelines/${made.body.id}/runs`, {});
  expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
  await expect.poll(async () => (await senior('GET', `${p}/pipelines/runs/${started.body.id}`)).body.finishedAt, { timeout: 90_000, intervals: [1000] }).not.toBeNull();
  expect((await senior('GET', `${p}/pipelines/runs/${started.body.id}`)).body.status).toBe('passed');
  const { items } = (await senior('GET', `${p}/jobs?type=java.run&pageSize=1`)).body;
  expect(items[0]).toMatchObject({ kind: 'smoke', status: 'passed' });
});

test('a run on a tester\'s computer is kept with what differs from the server', async () => {
  const path = `${JAVA}tests/ChainTest.java`;
  const sha256 = createHash('sha256').update('something else').digest('hex');
  const res = await senior('POST', `${p}/api-automation/runs`, { runner: 'local', origin: 'editor', environmentId: ids['env'], localFiles: [{ path, sha256, run: true }] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.token).toBeTruthy();
  const job = (await senior('GET', `${p}/jobs/${res.body.id}`)).body;
  expect(job.runner).toBe('local');
  expect(job.settings.files).toEqual([expect.objectContaining({ path, localChanges: true })]);
  await senior('POST', `${p}/jobs/${res.body.id}/cancel`);
});

test('the dashboard shows coverage, endpoints, suites, runs and starts a suite', async ({ page }) => {
  await signIn(page, 'senior');
  await page.goto(`/${p.replace('projects', 'p')}/api-automation`);
  await expect(page.getByRole('heading', { name: 'API automation', exact: true })).toBeVisible();
  await expect(page.getByText('7 of 7 (100%)')).toBeVisible();
  await page.getByRole('tab', { name: /Endpoints/ }).click();
  await page.getByRole('link', { name: 'POST /shop/orders' }).click();
  await expect(page.getByRole('heading', { name: 'POST /shop/orders' })).toBeVisible();
  await expect(page.getByText('Recommended scenarios')).toBeVisible();
  await page.getByRole('link', { name: 'API automation' }).last().click();
  await page.getByRole('tab', { name: 'Suites and tests' }).click();
  await page.getByRole('button', { name: 'Run smoke' }).click();
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page).toHaveURL(/api-automation\/runs\//);
  await expect(page.getByText('Passed', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/ms$/).first()).toBeAttached();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/${p.replace('projects', 'p')}/api-automation`);
    await expect(page.getByText('7 of 7 (100%)')).toBeVisible();
    for (const [n, tab] of ['Overview', /Endpoints/, 'Suites and tests', 'Runs', 'Framework'].entries()) {
      await page.getByRole('tab', { name: tab, exact: typeof tab === 'string' }).click();
      await page.screenshot({ path: test.info().outputPath(`api-${width}-${n}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'nothing is wider than the page').toBeLessThanOrEqual(0);
    }
  }
});
