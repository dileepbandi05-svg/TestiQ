import { expect, test } from '@playwright/test';
import { inflateRawSync } from 'node:zlib';
import { client, compose, signIn, sql } from './support.ts';

// The Playwright framework of a project: choice, page objects, data, keywords, feature files, reports and conventions. Runs after phase1.spec.ts.
test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
const SECRET = 'S@mple "pass" 1';
const MEMBER = `Mem ${Date.now().toString(36)}`;
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
let admin: Call, senior: Call, junior: Call;
let p: string;
test.beforeEach(({ request }) => { admin = client(request, tokens['admin']!); senior = client(request, tokens['senior']!); junior = client(request, tokens['junior']!); });

const framework = async () => (await senior('GET', `${p}/automation/framework`)).body;
const script = async (path: string, content: string, more: object = {}): Promise<string> => {
  const res = await senior('POST', `${p}/automation/scripts`, { path, content, ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect((await senior('PATCH', `${p}/automation/scripts/${res.body.id}`, { baseVersion: 1, status: 'approved' })).status).toBe(200);
  return res.body.id;
};
const scripts = async (): Promise<{ id: string; path: string; version: number; status: string; source: string }[]> => (await senior('GET', `${p}/automation/scripts?pageSize=100`)).body.items;
const change = async (path: string, edit: (content: string) => string) => {
  const s = (await senior('GET', `${p}/automation/scripts/${(await scripts()).find((x) => x.path === path)!.id}`)).body;
  expect((await senior('PATCH', `${p}/automation/scripts/${s.id}`, { baseVersion: s.version, content: edit(s.content), status: 'approved' })).status).toBe(200);
};
const logs = async (id: string): Promise<string> => (await senior('GET', `${p}/jobs/${id}/logs`)).body.map((l: { stream: string; message: string }) => `${l.stream} ${l.message}`).join('\n');
const run = async (body: object) => {
  const res = await senior('POST', `${p}/jobs/runs`, { environmentId: ids['env'], ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const url = `${p}/jobs/${res.body.id}`;
  await expect.poll(async () => (await senior('GET', url)).body.finishedAt, { timeout: 55_000, intervals: [500] }).not.toBeNull();
  return (await senior('GET', url)).body;
};
function unzip(zip: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  for (let at = zip.readUInt32LE(zip.length - 6); zip.readUInt32LE(at) === 0x02014b50;) {
    const [method, size, name, extra, comment, start] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)];
    const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const raw = zip.subarray(data, data + size);
    out[zip.toString('utf8', at + 46, at + 46 + name)] = method ? inflateRawSync(raw) : raw;
    at += 46 + name + extra + comment;
  }
  return out;
}
/** Everything readable in a report: files, traces inside it, and data that is stored as base64. */
const texts = (zip: Buffer): string => Object.entries(unzip(zip)).map(([name, data]) => {
  if (name.endsWith('.zip')) return texts(data);
  const text = data.toString('utf8');
  return text + (text.match(/[A-Za-z0-9+/]{200,}={0,2}/g) ?? []).map((b) => { const raw = Buffer.from(b, 'base64'); return raw.toString('latin1', 0, 2) === 'PK' ? texts(raw) : raw.toString('utf8'); }).join('\n');
}).join('\n');

test('set-up: a project with a test account and an application map', async ({ browser, request }) => {
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => { const c = await browser.newContext(); tokens[person] = await signIn(await c.newPage(), person); await c.close(); }));
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  p = `projects/${(await admin('POST', 'projects', { key: `F${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Framework ${Date.now()}` })).body.id}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) if (/senior|junior/.test(u.email)) await admin('PUT', `${p}/members/${u.id}`);
  ids['env'] = (await admin('POST', `${p}/environments`, { name: 'Sample', kind: 'testing', baseUrl: 'http://sample-site:4000', loginUrl: 'http://sample-site:4000/login', authUsername: 'sample.user', authPassword: SECRET })).body.id;
  for (const [key, title] of [['tc1', 'Sign in'], ['tc2', 'Add a member'], ['tc3', 'Open the home page']]) ids[key!] = (await senior('POST', `${p}/test-cases`, { title, steps: [{ action: title, expectedResult: 'It works' }] })).body.id;
  const map = (await senior('POST', `${p}/jobs/explorations`, { environmentId: ids['env'], signIn: true, maxPages: 10 })).body.id;
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${map}`)).body.finishedAt, { timeout: 55_000, intervals: [500] }).not.toBeNull();
  ids['map'] = (await senior('GET', `${p}/application-versions`)).body.items[0].id;
});

test('a project has no framework until someone chooses one, and Cucumber only if it is wanted', async () => {
  expect(await framework()).toMatchObject({ approach: 'plain', bdd: false, parts: null });
  const url = `${p}/automation/framework`;
  expect((await junior('PUT', url, { approach: 'hybrid', bdd: false, reports: [] })).status).toBe(403);
  expect((await senior('PUT', url, { approach: 'plain', bdd: true, reports: [] })).status).toBe(400);
  expect((await senior('PUT', url, { approach: 'other', bdd: false, reports: [] })).status).toBe(400);
  const first = (await senior('PUT', url, { approach: 'data_driven', bdd: false, reports: ['html', 'allure'] })).body.added;
  expect(first).toContain('framework/data.ts');
  expect(first.filter((f: string) => /bdd|feature|keyword/.test(f))).toEqual([]);
  expect((await senior('GET', `${p}/automation/project`)).body.dependencies).toEqual({ allure: expect.any(String), 'allure-playwright': expect.any(String) });
  await change('pages/home.page.ts', (c) => `${c}// ours\n`);
  const { added, updated } = (await senior('PUT', url, { approach: 'hybrid', bdd: true, reports: ['html', 'allure'] })).body;
  expect(added).toEqual(expect.arrayContaining(['framework/keywords.ts', 'framework/bdd.ts', 'features/home.feature', 'keywords/library.ts']));
  expect(updated).toEqual([]);
  expect((await senior('PUT', url, { approach: 'hybrid', bdd: true, reports: ['html', 'allure'] })).body).toEqual({ added: [], updated: [] });
  expect(await framework()).toMatchObject({ approach: 'hybrid', bdd: true, outdated: false, problems: [] });
  const all = await scripts();
  const home = (await senior('GET', `${p}/automation/scripts/${all.find((s) => s.path === 'pages/home.page.ts')!.id}`)).body;
  expect(home.content, 'a changed file stays as it is').toContain('// ours');
  const shared = all.find((s) => s.path === 'framework/actions.ts')!;
  expect(shared).toMatchObject({ source: 'framework', status: 'approved' });
  expect((await senior('PATCH', `${p}/automation/scripts/${shared.id}`, { baseVersion: 1, content: 'x' })).status, 'shared files are not edited').toBe(409);
  expect(all.filter((s) => s.path.endsWith('.spec.ts')).every((s) => s.status === 'draft'), 'example tests wait for approval').toBe(true);
});

test('page objects come from the application map, once', async () => {
  const pages = (await senior('GET', `${p}/application-versions/${ids['map']}`)).body.pages as { id: string; route: string }[];
  for (const [name, route] of [['Login', '/login'], ['Members', '/members']]) {
    const res = await senior('POST', `${p}/automation/framework/pages`, { name, mapPageId: pages.find((x) => x.route === route)!.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
  const f = await framework();
  expect(f.problems).toEqual([]);
  const methods = (name: string) => f.parts.pages.find((x: { name: string }) => x.name === name).methods.map((m: { name: string }) => m.name);
  expect(methods('LoginPage')).toEqual(expect.arrayContaining(['enterUserName', 'enterPassword', 'pressSignIn']));
  expect(methods('MembersPage')).toEqual(expect.arrayContaining(['enterFullName', 'chooseLevel', 'pressAddMember', 'membersContains', 'showsMembers']));
  const again = await senior('POST', `${p}/automation/framework/pages`, { name: 'Sign in', path: '/login' });
  expect(again.status).toBe(409);
  expect(JSON.stringify(again.body)).toContain('There is already LoginPage');
});

test('UI, API, data, keyword and feature tests run together on a phone, with evidence, reports and links to test cases', async () => {
  test.setTimeout(120_000);
  await script('pages/account.page.ts', `import { LoginPage } from './login.page';
export class AccountPage extends LoginPage {
  async signIn(user: string, password: string): Promise<void> { await this.open(); await this.enterUserName(user); await this.enterPassword(password); await this.pressSignIn(); }
}
`);
  await script('data/members.csv', `name,level\n"${MEMBER} A, junior",Gold\n${MEMBER} B,Basic\n`);
  await script('tests/members.spec.ts', `import { csv, resolve } from '../framework/data';
import { environment, expect, test } from '../fixtures/test';
import { AccountPage } from '../pages/account.page';
import { MembersPage } from '../pages/members.page';
for (const row of csv('data/members.csv')) {
  test(\`adds \${row.name} [TC-2]\`, async ({ on, api, isMobile }) => {
    expect(isMobile).toBe(true);
    expect(environment.name).toBe('Sample');
    await on(AccountPage).signIn('{{username}}', '{{password}}');
    const members = on(MembersPage);
    await members.enterFullName(row.name!);
    await members.chooseLevel(row.level!);
    await members.pressAddMember();
    await members.membersContains(row.name!);
    const token = await api.get('/api/token', { basic: { username: resolve('{{username}}'), password: resolve('{{password}}') } });
    api.useToken(token.body.access_token);
    const { status, body } = await api.get('/api/members');
    expect(status).toBe(200);
    expect(body.members.map((m: { name: string }) => m.name)).toContain(row.name);
  });
}
`, { tags: ['sanity'], testCaseId: ids['tc1'] });
  await change('keywords/library.ts', (c) => c.replace("import { HomePage }", "import { loginLocators } from '../locators/login.locators';\nimport { HomePage }").replace('home: homeLocators', 'home: homeLocators, login: loginLocators'));
  await script('keywords/login.csv', `test,keyword,target,value\nSign in with keywords [TC-1],open,/login,\n,type,login.userName,{{username}}\n,type,login.password,{{password}}\n,click,login.signInButton,\n,at,/members,\n`);
  await script('tests/login-keywords.spec.ts', `import { test } from '../fixtures/test';\nimport { keywordTests } from '../framework/keywords';\nimport { library } from '../keywords/library';\nkeywordTests(test, 'keywords/login.csv', library);\n`, { tags: ['sanity'] });
  await change('features/home.feature', (c) => c.replace('  Scenario:', '  @TC-3\n  Scenario:') + `\n  Scenario Outline: Opening <path>\n    When a visitor opens the home page\n    Then the page shows its content\n    Examples:\n      | path |\n      | /    |\n      | /x   |\n`);
  const feature = (await scripts()).find((s) => s.path === 'tests/home.feature.spec.ts')!;
  expect((await senior('PATCH', `${p}/automation/scripts/${feature.id}`, { baseVersion: feature.version, status: 'approved', tags: ['sanity'] })).status).toBe(200);
  expect((await framework()).problems).toEqual([]);

  const phone = { name: 'Phone', browsers: ['chromium', 'webkit'], width: 1280, height: 720, timeoutMs: 30000, retries: 1, workers: 3, screenshot: 'on', video: 'off', trace: 'retain-on-failure', device: 'Pixel 7', fullyParallel: true };
  expect((await senior('POST', `${p}/automation/configurations`, { ...phone, name: 'F', browsers: ['firefox'] })).status, 'Firefox cannot imitate a phone').toBe(400);
  ids['phone'] = (await senior('POST', `${p}/automation/configurations`, phone)).body.id;
  const job = await run({ tag: 'sanity', configurationId: ids['phone'] });
  expect(job, `${job.error}\n${await logs(job.id)}`).toMatchObject({ status: 'passed', kind: 'sanity', passed: 12, failed: 0 });
  expect(new Set(job.results.map((r: { filePath: string }) => r.filePath)), 'tests belong to their own file, not to shared code').toEqual(new Set(['tests/members.spec.ts', 'tests/login-keywords.spec.ts', 'tests/home.feature.spec.ts']));
  expect(job.results.find((r: { title: string }) => r.title.includes('with keywords')).steps.map((s: { title: string }) => s.title)).toContain('click login.signInButton');
  // TC-2 in the title wins over the link of the file, which says TC-1.
  expect(job.executions.map((e: { title: string; status: string }) => `${e.title} ${e.status}`).sort()).toEqual(['Add a member passed', 'Open the home page passed', 'Sign in passed']);

  const files = (await senior('GET', `${p}/evidence?jobId=${job.id}`)).body as { id: string; fileName: string }[];
  expect(await logs(job.id)).not.toContain('S@mple');
  for (const kind of ['html', 'allure']) {
    const file = files.find((f) => f.fileName === `${kind}-report.zip`)!;
    expect(file, `${kind}\n${await logs(job.id)}`).toBeTruthy();
    const { raw } = await senior('GET', `${p}/evidence/${file.id}/content`);
    expect(Object.keys(unzip(raw))).toContain('index.html');
    const text = texts(raw);
    expect(text).toContain(`${MEMBER} B`);
    for (const form of [SECRET, JSON.stringify(SECRET).slice(1, -1), encodeURIComponent(SECRET), 'googletagmanager']) expect(text.includes(form), `${kind} contains ${form}`).toBe(false);
  }
});

test('a changed page is repaired in one place, the central locator', async () => {
  await change('locators/members.locators.ts', (c) => c.replace("name: 'Add member'", "name: 'Add new member'"));
  await change('data/members.csv', () => `name,level\n${MEMBER} C,Basic\n`);
  const config = { name: 'Quick', browsers: ['chromium'], width: 1280, height: 720, timeoutMs: 6000, retries: 0, workers: 1, screenshot: 'on', video: 'off', trace: 'retain-on-failure', device: 'Pixel 7' };
  const configurationId = (await senior('POST', `${p}/automation/configurations`, config)).body.id;
  const scriptIds = [(await scripts()).find((s) => s.path === 'tests/members.spec.ts')!.id];
  const job = await run({ scriptIds, configurationId });
  expect(job).toMatchObject({ status: 'failed', failed: 1 });
  expect(job.results[0].errorStack).toContain('pages/members.page.ts');
  const files = (await senior('GET', `${p}/evidence?jobId=${job.id}`)).body as { id: string; fileName: string }[];
  expect(files.some((f) => f.fileName.startsWith('page-state')), 'the hook says where the page was').toBe(true);
  const html = texts((await senior('GET', `${p}/evidence/${files.find((f) => f.fileName === 'html-report.zip')!.id}/content`)).raw);
  expect(html, 'the trace of the failure is in the report').toContain('sample.user');
  expect(html.includes('S@mple')).toBe(false);
  const [advice] = job.recommendations;
  expect((await scripts()).find((s) => s.id === advice.fileId)?.path).toBe('locators/members.locators.ts');
  expect(advice.newLocator).toContain('Add member');
  expect((await senior('POST', `${p}/automation/recommendations/${advice.id}/decision`, { decision: 'approved' })).status).toBeLessThan(300);
  const locators = (await scripts()).find((s) => s.path === 'locators/members.locators.ts')!;
  await senior('PATCH', `${p}/automation/scripts/${locators.id}`, { baseVersion: locators.version, status: 'approved' });
  expect(await run({ scriptIds, configurationId })).toMatchObject({ status: 'passed', passed: 1 });
});

test('scripts that leave the conventions are listed, and such an AI script is not accepted', async () => {
  const bad = `import { test } from '@playwright/test';\ntest('x', async ({ page }) => {\n  await page.getByLabel('User name').fill('Asha');\n});\n`;
  const id = (await senior('POST', `${p}/automation/scripts`, { path: 'tests/bad.spec.ts', content: bad })).body.id;
  const { problems } = await framework();
  expect(problems.map((x: { path: string; line: number; message: string }) => `${x.path}:${x.line} ${x.message}`)).toEqual([expect.stringMatching(/bad\.spec\.ts:1 Import test/), expect.stringMatching(/bad\.spec\.ts:3 Write locators only/)]);
  await senior('PATCH', `${p}/automation/scripts/${id}`, { baseVersion: 1, status: 'archived' });

  // No model runs here: the suggestions are written as the AI would store them.
  const suggestion = (n: number, content: object) => {
    const q = (v: unknown) => `'${(typeof v === 'string' ? v : JSON.stringify(v)).replaceAll("'", "''")}'`;
    const pid = p.split('/')[1]!;
    return sql('postgres', `WITH a AS (INSERT INTO ai_analysis (project_id, created_by, task, title, model, request, status, output, started_at, finished_at, test_case_id) SELECT ${q(pid)}, id, 'script_generation', 'Script ${n}', 'none', '{}', 'completed', '{"problems":[]}', now(), now(), ${q(ids['tc3']!)} FROM users WHERE email = 'senior@example.test' RETURNING id)
      INSERT INTO ai_recommendations (analysis_id, project_id, position, kind, original, content) SELECT id, ${q(pid)}, 1, 'script', ${q(content)}, ${q(content)} FROM a RETURNING id`).split('\n')[0]!;
  };
  const decide = (s: string) => senior('POST', `${p}/ai/suggestions/${s}/decision`, { decision: 'accepted' });
  const refused = await decide(suggestion(1, { path: 'tests/ai-bad.spec.ts', code: bad }));
  expect(refused.status, JSON.stringify(refused.body)).toBe(400);
  expect(JSON.stringify(refused.body)).toContain('does not follow the framework');
  const twice = { path: 'pages/again.page.ts', code: `import { BasePage } from '../framework/base-page';\nexport class AgainPage extends BasePage { readonly path = '/login'; }\n` };
  const spec = (cls: string, file: string) => `import { test } from '../fixtures/test';\nimport { ${cls} } from '../pages/${file}.page';\ntest('x', async ({ on }) => { await on(${cls}).open(); });\n`;
  expect(JSON.stringify((await decide(suggestion(2, { path: 'tests/ai-twice.spec.ts', code: spec('AgainPage', 'again'), files: [twice] }))).body)).toContain('There is already');
  expect((await scripts()).some((s) => /ai-|again/.test(s.path)), 'nothing is created halfway').toBe(false);
  const good = await decide(suggestion(3, { path: 'tests/ai-events.spec.ts', code: spec('EventsPage', 'events'), files: [{ path: 'pages/events.page.ts', code: twice.code.replace('AgainPage', 'EventsPage').replace('/login', '/events') }] }));
  expect(good.status, JSON.stringify(good.body)).toBe(200);
  expect((await scripts()).filter((s) => /events/.test(s.path)).map((s) => `${s.path} ${s.source} ${s.status}`).sort()).toEqual(['pages/events.page.ts ai draft', 'tests/ai-events.spec.ts ai draft']);
  expect((await framework()).problems).toEqual([]);
});

test('a project with its own folder framework keeps it, and other projects are not affected', async () => {
  const other = `projects/${(await admin('POST', 'projects', { key: `G${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Plain ${Date.now()}` })).body.id}`;
  await admin('POST', `${other}/automation/scripts`, { path: 'framework/test.ts', content: 'export {};\n' });
  const res = await admin('PUT', `${other}/automation/framework`, { approach: 'hybrid', bdd: false, reports: [] });
  expect(res.status).toBe(409);
  expect((await admin('GET', `${other}/automation/framework`)).body.approach, 'nothing is changed halfway').toBe('plain');
  expect((await admin('GET', `${other}/automation/scripts`)).body.total).toBe(1);
  expect((await senior('GET', `${other}/automation/framework`)).status).toBe(404);
});

test('the pages: choose a framework, create page objects from the map, see what can be used', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'admin');
  const id = (await admin('POST', 'projects', { key: `H${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Framework UI ${Date.now()}` })).body.id;
  await page.goto(`/p/${id}/scripts`);
  await page.getByRole('link', { name: 'Framework' }).click();
  await expect(page.getByText('Playwright without a framework')).toBeVisible();
  await page.getByRole('button', { name: 'Choose a framework' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('All followed')).toBeVisible();
  await expect(page.getByRole('link', { name: 'HomePage' })).toBeVisible();
  await page.getByRole('button', { name: 'New page object' }).click();
  await page.getByLabel('Name of the page').fill('Contact us');
  await page.getByLabel('Path').fill('/contact');
  await page.getByRole('button', { name: 'Create page object' }).click();
  await expect(page.getByRole('heading', { name: 'pages/contact-us.page.ts' })).toBeVisible();
  await page.goto(`/${p.replace('projects', 'p')}/framework`);
  await expect(page.getByRole('link', { name: 'MembersPage' })).toBeVisible();
  await page.screenshot({ path: 'test-results/ui-framework.png', fullPage: true });
  await page.goto(`/${p.replace('projects', 'p')}/application-map/${ids['map']}`);
  await page.getByRole('button', { name: 'Create page object' }).click();
  await page.getByLabel('Name of the page').press('Enter');
  await expect(page.getByText(/There is already HomePage/)).toBeVisible();
  expect(errors.filter((e) => !e.includes('409'))).toEqual([]);
});
