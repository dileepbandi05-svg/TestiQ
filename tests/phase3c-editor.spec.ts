import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { _electron, expect, test, type Browser, type ElectronApplication, type Page } from '@playwright/test';
import { client, people, PASSWORD, ROOT, signIn, sql } from './support.ts';

// The extension in a real desktop editor. QORVEX_TEST_EDITOR is the path of its program, e.g. /usr/share/code/code,
// QORVEX_TEST_VSIX the packaged extension. Without them only the server side is tested.
const EDITOR = process.env['QORVEX_TEST_EDITOR'];
const VSIX = process.env['QORVEX_TEST_VSIX'] ?? join(ROOT, 'vscode-extension/qa-assistant.vsix');
const SECRET = 'S@mple "pass" 1';
test.describe.configure({ mode: 'serial' });

let admin: ReturnType<typeof client>, dashboard: Page, pid: string, p: string, home: string, folder: string, app: ElectronApplication, code: Page;
const NAME = `Editor sample ${Date.now()}`;
const DEVICE = `test-computer-${Date.now()}`;
const ids: Record<string, string> = {};
let adminToken = '';
test.beforeEach(({ request }) => { admin = client(request, adminToken); });
test.afterAll(async () => {
  await app?.close().catch(() => {});
  if (home) rmSync(home, { recursive: true, force: true });
});

test('set-up: a project like DSP Yuvatha, with a smoke test on the server', async ({ browser, request }) => {
  dashboard = await (await browser.newContext()).newPage();
  adminToken = await signIn(await (await browser.newContext()).newPage(), 'admin');
  await signIn(dashboard, 'senior');
  admin = client(request, adminToken);
  for (const e of (await admin('GET', 'editors')).body) if (!e.revokedAt) await admin('DELETE', `editors/${e.id}`); // left by an interrupted run
  pid = (await admin('POST', 'projects', { key: `E${Date.now().toString(36).slice(-7).toUpperCase()}`, name: NAME })).body.id;
  p = `projects/${pid}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) if (/senior/.test(u.email)) await admin('PUT', `${p}/members/${u.id}`);
  for (const [name, baseUrl] of [['This computer', 'http://localhost:18081'], ['Worker', 'http://sample-site:4000']]) {
    ids[name!] = (await admin('POST', `${p}/environments`, { name, kind: 'testing', baseUrl, loginUrl: `${baseUrl}/login`, authUsername: 'sample.user', authPassword: SECRET })).body.id;
  }
  await admin('POST', `${p}/automation/scripts`, { path: 'helpers/sign-in.ts', content: `import type { Page } from '@playwright/test';

export async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('User name').fill(process.env.QORVEX_USERNAME!);
  await page.getByLabel('Password').fill(process.env.QORVEX_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
` });
  ids['case'] = (await admin('POST', `${p}/test-cases`, { title: 'Members can sign in' })).body.id;
  ids['script'] = (await admin('POST', `${p}/automation/scripts`, { path: 'tests/login.spec.ts', tags: ['smoke'], testCaseId: ids['case'], content: `import { expect, test } from '@playwright/test';
import { signIn } from '../helpers/sign-in';

test('a member can sign in', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
});
` })).body.id;
  expect((await admin('PATCH', `${p}/automation/scripts/${ids['script']}`, { baseVersion: 1, status: 'approved' })).status).toBe(200);
});

/** Does what the extension does during sign-in, without an editor. */
async function editorTokens(browser: Browser): Promise<{ access_token: string; refresh_token: string }> {
  const verifier = randomBytes(32).toString('base64url');
  const page = await (await browser.newContext()).newPage();
  const redirect = 'http://127.0.0.1:45871/callback';
  let code = '';
  const server = createServer((req, res) => { code ||= new URL(req.url!, redirect).searchParams.get('code') ?? ''; res.end('ok'); }).listen(45871, '127.0.0.1');
  await page.goto(`/auth/realms/qorvex/protocol/openid-connect/auth?${new URLSearchParams({ client_id: 'qorvex-editor', response_type: 'code', scope: 'openid', redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })}`);
  await page.locator('#username').fill(people.senior.email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect.poll(() => code).not.toBe('');
  const tokens = await (await page.request.post('/auth/realms/qorvex/protocol/openid-connect/token', { form: { client_id: 'qorvex-editor', grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier } })).json();
  await page.context().close();
  server.close();
  return tokens;
}

test('an editor must register, can be disconnected, and stays disconnected', async ({ browser, request }) => {
  const tokens = await editorTokens(browser);
  const editor = client(request, tokens.access_token);
  expect((await editor('GET', 'me')).status, 'before it registered').toBe(403);
  const about = { editor: 'Test editor', editorVersion: '1', extensionVersion: '1', deviceName: DEVICE, platform: 'linux x64' };
  const { id } = (await editor('POST', 'editors', about)).body;
  expect((await editor('POST', 'editors', about)).body.id, 'registering twice').toBe(id);
  expect((await editor('GET', 'me')).body).not.toHaveProperty('editorSession');
  expect((await editor('PUT', 'editors/agent', { version: '1', capabilities: { node: 'v22' } })).status).toBe(200);
  expect((await admin('POST', 'editors', about)).status, 'a web session is not an editor').toBe(400);

  // A local run says which files were not the stored ones, and does not count for test cases then.
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const project = (await editor('GET', `${p}/automation/project`)).body;
  const files = (change: boolean) => [
    { path: 'playwright.config.ts', sha256: sha(project.configuration.content), run: false },
    ...project.files.map((f: { path: string; content: string }) => ({ path: f.path, sha256: sha(f.content + (change && f.path.startsWith('tests/') ? '//' : '')), run: f.path.startsWith('tests/') })),
  ];
  const local = async (localFiles: object[]) => {
    const { status, body } = await editor('POST', `${p}/jobs/runs`, { runner: 'local', origin: 'editor', environmentId: ids['This computer'], localFiles });
    expect(status).toBe(201);
    const post = (path: string, data: object) => request.post(`/api/v1/runner/${body.id}/${path}`, { headers: { 'x-job-token': body.token }, data });
    await post('report', { logs: [], results: [{ key: '1', filePath: 'tests/login.spec.ts', title: 'a member can sign in', browser: 'chromium', status: 'passed', attempts: 1, durationMs: 5 }] });
    expect((await (await post('finish', { outcome: 'completed' })).json()).status).toBe('passed');
    return (await editor('GET', `${p}/jobs/${body.id}`)).body;
  };
  const same = await local(files(false));
  expect(same.deviceName).toBe(DEVICE);
  expect(same.executions).toHaveLength(1);
  const changed = await local([...files(true), { path: 'tests/only-here.spec.ts', sha256: sha('x'), run: false }]);
  expect(changed.executions).toHaveLength(0);
  expect(changed.settings.files.filter((f: { localChanges?: boolean }) => f.localChanges).map((f: { path: string }) => f.path)).toEqual(['tests/login.spec.ts', 'tests/only-here.spec.ts']);
  expect((await editor('POST', `${p}/jobs/runs`, { environmentId: ids['Worker'], localFiles: files(false) })).status, 'a worker takes no local files').toBe(400);

  // Others neither see nor disconnect it, except an Admin Tester.
  expect(sql('qorvex_app', 'SELECT count(*) FROM editor_integrations')).toBe('0');
  await dashboard.goto('/settings/editors');
  const row = dashboard.getByRole('row', { name: DEVICE });
  await row.getByRole('button', { name: 'Disconnect' }).click();
  await dashboard.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(row).toContainText('Disconnected');
  expect((await editor('GET', 'me')).status).toBe(401);
  expect((await editor('POST', 'editors', about)).status, 'cannot register again').toBe(401);
  expect((await request.post('/auth/realms/qorvex/protocol/openid-connect/token', { form: { client_id: 'qorvex-editor', grant_type: 'refresh_token', refresh_token: tokens.refresh_token } })).status()).toBe(400);
});

const box = () => code.locator('.quick-input-widget:not([style*="display: none"])');
const typed = () => box().locator('input').first();
const dialog = () => code.locator('.monaco-dialog-box');
/** Types into the palette. A notification or a new view can take the focus and close it, so this tries again. */
const palette = (key: string, text: string, row: string) => expect(async () => {
  if (!await typed().isVisible()) await code.keyboard.press(key);
  await typed().fill(text, { timeout: 1_000 });
  await box().locator('.monaco-list-row', { hasText: row }).first().click({ timeout: 2_000 });
}).toPass({ timeout: 20_000 });
const command = (title: string) => palette('F1', `>TEST IQ: ${title}`, `TEST IQ: ${title}`);
const pick = (text: string | RegExp) => box().locator('.monaco-list-row', { hasText: text }).first().click();
const answer = async (value: string) => { await expect(typed()).toBeVisible(); await typed().fill(value); await code.keyboard.press('Enter'); };
const openFile = (path: string) => palette('Control+KeyP', path, path.split('/').pop()!.split(':')[0]!);
const note = (text: string | RegExp) => code.locator('.notification-toast', { hasText: text });
const shot = (name: string) => code.screenshot({ path: join(ROOT, `tests/test-results/editor-${name}.png`) });
/** Opens every level of the Testing view. */
const expandTests = async () => {
  await code.getByRole('tab', { name: 'Testing' }).first().click();
  const closed = code.locator('.test-explorer .monaco-tl-twistie.collapsible.collapsed');
  await expect(code.locator('.test-explorer .monaco-list-row').first()).toBeVisible();
  for (let n = 0; n < 20 && await closed.count(); n++) await closed.first().click();
};
const jobs = async () => (await admin('GET', `${p}/jobs?type=browser.run`)).body.items;

test.describe('in the editor', () => {
  test.skip(!EDITOR, 'QORVEX_TEST_EDITOR is not set, so the extension itself is not tested');
  test.setTimeout(150_000);

  test('connect with the browser, choose project and environment', async ({ browser }) => {
    home = mkdtempSync(join(realpathSync.native(tmpdir()), 'qorvex-editor-')); // Windows can give a shortened path here
    folder = join(home, 'my tests');
    mkdirSync(folder);
    mkdirSync(join(home, 'data/User'), { recursive: true });
    writeFileSync(join(home, 'data/User/settings.json'), JSON.stringify({
      'window.dialogStyle': 'custom', 'files.simpleDialog.enable': true, 'security.workspace.trust.enabled': false, 'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoCheckUpdates': false,
      'workbench.startupEditor': 'none', 'workbench.secondarySideBar.defaultVisibility': 'hidden', 'chat.disableAIFeatures': true, 'qorvex.serverUrl': 'http://localhost:18080', 'window.titleBarStyle': 'custom',
    }));
    const args = [`--user-data-dir=${join(home, 'data')}`, `--extensions-dir=${join(home, 'extensions')}`, '--no-sandbox', '--password-store=basic'];
    const windows = process.platform === 'win32';
    const cli = join(EDITOR!, '../bin', windows ? `${basename(EDITOR!, '.exe').toLowerCase()}.cmd` : basename(EDITOR!));
    // A .cmd file needs the shell on Windows, and the shell needs quotes around paths with spaces.
    const quoted = (text: string) => (windows ? `"${text}"` : text);
    execFileSync(quoted(existsSync(cli) ? cli : EDITOR!), [...args, '--install-extension', VSIX].map(quoted), { stdio: 'pipe', shell: windows });
    app = await _electron.launch({ executablePath: EDITOR!, args: [...args, '--disable-gpu', '--skip-welcome', '--skip-release-notes', folder], timeout: 60_000 });
    code = await app.firstWindow();
    await code.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
    // Pages the extension opens go to this test instead of a browser window.
    await app.evaluate(({ shell }) => { const g = globalThis as unknown as { opened: string[] }; g.opened = []; shell.openExternal = async (url: string) => { g.opened.push(url); }; });
    await code.getByRole('tab', { name: 'TEST IQ' }).first().click();
    await expect(code.getByText('Connect to your TEST IQ server')).toBeVisible({ timeout: 30_000 });
    await shot('1-start');

    await command('Connect to Server');
    await answer('http://localhost:18080');
    const url = await opened(/openid-connect\/auth/);
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    await page.locator('#username').fill(people.senior.email);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('#kc-login').click();
    await expect(page.getByRole('heading', { name: 'You are signed in' })).toBeVisible();
    await page.context().close();
    await expect(typed()).toBeVisible();
    await pick(NAME);
    await pick('This computer');
    await expect(code.locator('.statusbar-item', { hasText: `${NAME}, This computer` })).toBeVisible();
    await shot('2-connected');
  });

  test('set up a Playwright project from the server, after asking', async () => {
    await command('Set Up Playwright Project');
    await answer('');
    await expect(dialog()).toContainText('Pair this editor with a local agent?');
    await shot('3-pairing');
    await dialog().getByRole('button', { name: 'Start and Pair' }).click();
    await expect(dialog()).toContainText('Install Playwright in this project?', { timeout: 30_000 });
    await dialog().getByRole('button', { name: 'Install', exact: true }).click();
    await expect(note('The Playwright project is ready.')).toBeVisible({ timeout: 90_000 });
    expect(readFileSync(join(folder, 'tests/login.spec.ts'), 'utf8')).toContain('a member can sign in');
    expect(readFileSync(join(folder, '.gitignore'), 'utf8')).toContain('.auth/');
    await expect(code.locator('.monaco-list-row', { hasText: 'login.spec.ts' }).first()).toContainText('approved, @smoke');
  });

  test('run the smoke tests here, see the results, and open the same run in the dashboard', async () => {
    await command('Run Smoke Tests');
    await answer('sample.user');
    await answer(SECRET);
    await expect(note(/JOB-\d+ passed: 1 passed, 0 failed/)).toBeVisible({ timeout: 60_000 });
    await shot('4-passed');
    const [job] = await jobs();
    expect(job).toMatchObject({ status: 'passed', runner: 'local', origin: 'editor', kind: 'smoke', passed: 1 });
    const evidence = (await admin('GET', `${p}/evidence?jobId=${job.id}`)).body.map((e: { contentType: string }) => e.contentType);
    expect(evidence).toContain('image/png');
    expect((await admin('GET', `${p}/jobs/${job.id}`)).body.executions).toHaveLength(1);
    await note(/JOB-\d+ passed/).getByRole('button', { name: 'Open in Dashboard' }).click();
    const url = await opened(/browser-runs/);
    expect(url).toContain(job.id);
    await dashboard.goto(url);
    await expect(dashboard.getByRole('heading', { name: new RegExp(`JOB-${job.number}`) })).toBeVisible();
    await expect(dashboard.locator('dd', { hasText: /^Passed$/ })).toBeVisible();
  });

  test('a new failing test: failure at its line, run failed tests, then send it to the server', async () => {
    writeFileSync(join(folder, 'tests/members.spec.ts'), `import { expect, test } from '@playwright/test';
import { signIn } from '../helpers/sign-in';

test('shows both members', { tag: '@regression' }, async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading')).toHaveText('Wrong title', { timeout: 1000 });
});
`);
    await command('Run Regression Tests');
    await expect(note(/JOB-\d+ failed: 0 passed, 1 failed/)).toBeVisible({ timeout: 60_000 });
    let [job] = await jobs();
    expect(job.kind).toBe('regression');
    await expandTests();
    await expect(code.locator('.test-explorer .monaco-list-row', { hasText: 'shows both members' })).toBeVisible();
    await shot('5-failed');
    await openFile('tests/members.spec.ts');
    await expect(code.locator('.editor-instance .view-lines').first()).toContainText('Wrong title');
    writeFileSync(join(folder, 'tests/members.spec.ts'), readFileSync(join(folder, 'tests/members.spec.ts'), 'utf8').replace('Wrong title', 'Members'));
    await command('Run Failed Tests');
    await expect(note(/JOB-\d+ passed: 1 passed, 0 failed/)).toBeVisible({ timeout: 60_000 });
    [job] = await jobs();
    expect(job).toMatchObject({ status: 'passed', kind: 'regression', total: 1 });

    await code.getByRole('tab', { name: 'TEST IQ' }).first().click();
    await expect(code.locator('.monaco-list-row', { hasText: /members\.spec\.ts.*only here/ })).toBeVisible();
    await command('Send Changed Scripts to Server');
    await expect(box()).toContainText('tests/members.spec.ts');
    await code.keyboard.press('Enter');
    await expect(note('1 script sent to the server.')).toBeVisible();
    const scripts = (await admin('GET', `${p}/automation/scripts?search=members`)).body.items;
    expect(scripts).toMatchObject([{ path: 'tests/members.spec.ts', source: 'editor', status: 'draft', version: 1 }]);
  });

  test('run on the server from the editor', async () => {
    await command('Select Environment');
    await pick('Worker');
    await command('Run on Server');
    await pick('@smoke');
    await expect.poll(async () => (await jobs())[0]).toMatchObject({ runner: 'worker', origin: 'editor' });
    await expect.poll(async () => (await jobs())[0].status, { timeout: 60_000 }).toBe('passed');
    await command('Select Environment');
    await pick('This computer');
  });

  test('what happens in the dashboard shows up here: messages, notifications, scripts and runs', async () => {
    if (!await code.locator('.pane-header').first().isVisible()) await code.getByRole('tab', { name: 'TEST IQ' }).first().click();
    const row = (text: string | RegExp) => code.locator('.monaco-list-row', { hasText: text });
    // The server run of the test before this one.
    const heading = code.locator('.pane-header', { hasText: 'Notifications' });
    await expect(heading).toBeVisible();
    if (await heading.getAttribute('aria-expanded') === 'false') await heading.click();
    await expect(row(/JOB-\d+ passed/).first()).toBeVisible({ timeout: 30_000 });
    await expect(note(/^TEST IQ: JOB-/), 'its end was already told by the command that started it').toHaveCount(0);
    // Someone else assigns a test and adds a script. Nobody touches the editor.
    const senior = (await admin('GET', 'users?pageSize=100')).body.items.find((u: { email: string }) => u.email === people.senior.email);
    await admin('PATCH', `${p}/test-cases/${ids['case']}`, { status: 'approved' });
    expect((await admin('POST', `${p}/executions`, { testCaseIds: [ids['case']], assignedTo: senior.id })).status).toBe(201);
    const script = (await admin('POST', `${p}/automation/scripts`, { path: 'tests/from-dashboard.spec.ts', content: `import { test } from '@playwright/test';\ntest('later', async () => {});\n` })).body.id;
    await expect(note(/RUN-\d+ is assigned to you/)).toBeVisible({ timeout: 30_000 });
    await expect(row(/RUN-\d+ is assigned to you/)).toBeVisible();
    await expect(row('from-dashboard.spec.ts')).toBeVisible();
    await shot('6-notifications');
    await note(/RUN-\d+ is assigned to you/).getByRole('button', { name: 'Open' }).click();
    expect(await opened(/\/executions\//)).toContain(`/p/${pid}/executions/`);
    await command('Mark All Notifications as Read');
    await expect.poll(() => sql('postgres', `SELECT count(*) FROM notifications WHERE user_id = '${senior.id}' AND read_at IS NULL`)).toBe('0');
    await command('Open Command Center in Dashboard');
    expect(await opened(/command-center/)).toContain(`/p/${pid}/command-center`);
    await admin('DELETE', `${p}/automation/scripts/${script}`);
  });

  test('stop a run', async () => {
    writeFileSync(join(folder, 'tests/slow.spec.ts'), `import { test } from '@playwright/test';\ntest('waits', async ({ page }) => { test.setTimeout(0); await page.goto('/'); await new Promise(() => {}); });\n`);
    await openFile('tests/slow.spec.ts');
    await expect(code.locator('.editor-instance .view-lines').first()).toContainText('waits');
    await command('Run Current Test');
    await expect.poll(async () => (await jobs())[0]).toMatchObject({ title: 'tests/slow.spec.ts', status: 'running' });
    await command('Stop Run');
    await expect.poll(async () => (await jobs())[0].status, { timeout: 30_000 }).toBe('cancelled');
    rmSync(join(folder, 'tests/slow.spec.ts'));
  });

  test('debug with a breakpoint, continue, and see the result', async () => {
    const before = (await jobs()).length;
    await openFile('tests/login.spec.ts:6');
    await expect(code.locator('.editor-instance .view-lines').first()).toContainText('a member can sign in');
    await code.keyboard.press('F9');
    await palette('F1', '>Test: Debug Test at Cursor', 'Debug Test at Cursor');
    await expect(code.locator('.debug-toolbar')).toBeVisible({ timeout: 40_000 });
    await expect(code.locator('.debug-top-stack-frame-line, .debug-top-stack-frame-column').first()).toBeAttached({ timeout: 40_000 });
    await shot('7-paused');
    await code.keyboard.press('F5');
    await expect(code.locator('.debug-toolbar')).toBeHidden({ timeout: 40_000 });
    await expandTests();
    await expect(code.locator('.test-explorer .monaco-list-row', { hasText: 'a member can sign in' }).locator('.codicon-testing-passed-icon')).toBeVisible();
    expect((await jobs()).length, 'debug runs stay on this computer').toBe(before);
  });

  test('record a test and save it', async () => {
    await command('Start Browser Automation');
    await answer('/login');
    await code.getByRole('tab', { name: 'TEST IQ' }).first().click();
    await expect(code.getByText('Recording. Use the browser window that opened')).toBeVisible();
    const recorder = process.platform === 'win32'
      ? ['powershell', '-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='node.exe' OR Name='Code.exe'\" | Where-Object CommandLine -match ' codegen ' | ForEach-Object ProcessId"]
      : ['pgrep', '-f', 'codegen'];
    await expect.poll(() => spawnSync(recorder[0]!, recorder.slice(1), { encoding: 'utf8' }).stdout.trim(), { timeout: 20_000 }).not.toBe('');
    await code.waitForTimeout(6_000); // Playwright's window has no sign for "ready"
    await command('Stop Recording');
    await answer('tests/recorded.spec.ts');
    await expect.poll(() => existsSync(join(folder, 'tests/recorded.spec.ts'))).toBe(true);
    const recorded = readFileSync(join(folder, 'tests/recorded.spec.ts'), 'utf8');
    expect(recorded).toContain("await page.goto('/login')");
    expect(recorded).not.toContain('localhost');
  });

  test('evidence, reports and the check of this computer', async () => {
    // The last run was cancelled and has no evidence. The extension says so.
    await command('View Evidence');
    await expect(note(/JOB-\d+ has no evidence/)).toBeVisible();
    await command('Run Smoke Tests');
    await expect(note(/JOB-\d+ passed: 1 passed, 0 failed/).last()).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => (await jobs())[0]).toMatchObject({ kind: 'smoke', runner: 'local', status: 'passed' });
    await command('View Evidence');
    await expect(box()).toContainText('.png');
    await pick('.png');
    await expect(code.locator('.tab', { hasText: '.png' })).toBeVisible();
    await command('Generate Test Report');
    await pick('Smoke');
    await pick('HTML');
    await answer(join(folder, 'smoke.html'));
    await expect.poll(() => existsSync(join(folder, 'smoke.html'))).toBe(true);
    expect(readFileSync(join(folder, 'smoke.html'), 'utf8')).toContain('Members can sign in');
    await command('Check This Computer');
    await expect(code.locator('.view-lines', { hasText: 'Playwright: 1.66.1' })).toBeVisible();
    await shot('6-check');
  });

  const javaJobs = async () => (await admin('GET', `${p}/jobs?type=java.run`)).body.items;
  const JAVA_TEST = 'api/src/test/java/tests/HealthTest.java';

  test('API tests in Java: set up, create, run a suite, see the failure, run one test, and run on the server', async () => {
    test.setTimeout(400_000);
    await command('Set Up API Tests');
    await box().locator('.monaco-list-row', { hasText: 'Java tests' }).first().click();
    await expect(dialog()).toContainText('Download the Java libraries of the API tests?', { timeout: 40_000 });
    await dialog().getByRole('button', { name: 'Download', exact: true }).click();
    await expect(note('The API tests are ready.')).toBeVisible({ timeout: 200_000 });
    expect(existsSync(join(folder, 'api/pom.xml'))).toBe(true);
    expect((await admin('GET', `${p}/api-automation`)).body.framework).not.toBeNull();

    await command('Create API Test');
    await answer('HealthTest');
    await expect(code.locator('.editor-instance .view-lines').first()).toContainText('HealthTest');
    const java = (expected: string) => writeFileSync(join(folder, JAVA_TEST), `package tests;

import static org.hamcrest.Matchers.equalTo;

import framework.ApiTest;
import framework.Call;
import framework.Endpoint;
import org.testng.annotations.Test;

public class HealthTest extends ApiTest {
  @Test(description = "The shop is alive", groups = {"smoke"})
  public void alive() {
    Call.to(Endpoint.get("/shop/health")).send().status(200).field("status", equalTo("${expected}"));
  }

  @Test(description = "Orders need a sign-in", groups = {"negative"})
  public void needsSignIn() {
    Call.to(Endpoint.get("/shop/orders")).withoutAuth().send().status(401);
  }
}
`);
    java('down');
    await command('Run API Suite');
    await pick('Smoke');
    await expect(note(/JOB-\d+ failed: 2 passed, 1 failed/).last()).toBeVisible({ timeout: 120_000 }); // two of them are the starter HomeTest
    let [job] = await javaJobs();
    expect(job).toMatchObject({ status: 'failed', runner: 'local', origin: 'editor' });
    await expandTests();
    await expect(code.locator('.test-explorer .monaco-list-row', { hasText: 'Orders need a sign-in' })).toBeVisible();
    await expect(code.locator('.test-explorer .monaco-list-row', { hasText: 'The shop is alive' }).locator('.codicon-testing-failed-icon')).toBeVisible();
    await shot('12-java-failed');

    java('up');
    await openFile(`${JAVA_TEST}:13`);
    await expect(code.locator('.editor-instance .view-lines').first()).toContainText('"up"');
    await palette('F1', '>Test: Run Test at Cursor', 'Run Test at Cursor');
    await expect.poll(async () => (await javaJobs())[0], { timeout: 120_000 }).toMatchObject({ status: 'passed', total: 1, passed: 1 });
    [job] = await javaJobs();
    const detail = (await admin('GET', `${p}/jobs/${job.id}`)).body;
    expect(detail.settings.files.some((f: { path: string; localChanges?: boolean }) => f.path === JAVA_TEST && f.localChanges)).toBe(true);
    await command('Run All API Tests');
    await expect(note(/JOB-\d+ passed: 4 passed, 0 failed/).last()).toBeVisible({ timeout: 120_000 });
    [job] = await javaJobs();
    await dashboard.goto(`/p/${pid}/api-automation/runs/${job.id}`);
    await expect(dashboard.getByText('The shop is alive').first()).toBeVisible();
    await expect(dashboard.getByText('/shop/health').first()).toBeAttached(); // folded away below a passed test

    // Debugging Java needs an extension of the editor. Without it, a message says so and nothing starts.
    const before = (await javaJobs()).length;
    await openFile(`${JAVA_TEST}:13`);
    await palette('F1', '>Test: Debug Test at Cursor', 'Debug Test at Cursor');
    await expect(note('needs the extension "Debugger for Java"')).toBeVisible();
    expect((await javaJobs()).length).toBe(before);

    // The same test, sent to the server, approved, and run there.
    await command('Send Changed Scripts to Server');
    await expect(box()).toContainText('HealthTest.java');
    await code.keyboard.press('Enter');
    await expect(note(/sent to the server\./).last()).toBeVisible();
    const sent = (await admin('GET', `${p}/automation/scripts?search=HealthTest`)).body.items[0];
    expect(sent).toMatchObject({ path: JAVA_TEST, source: 'editor', status: 'draft' });
    expect((await admin('PATCH', `${p}/automation/scripts/${sent.id}`, { baseVersion: sent.version, status: 'approved' })).status).toBe(200);
    await command('Select Environment');
    await pick('Worker');
    await command('Run API Tests on Server');
    await pick('Smoke');
    await expect.poll(async () => (await javaJobs())[0], { timeout: 120_000 }).toMatchObject({ runner: 'worker', status: 'passed', passed: 1 }); // the starter tests are still drafts there
    await command('Select Environment');
    await pick('This computer');
  });

  test('the AI assistant: generate, explain, change and run in plain words, always after asking', async () => {
    const ai = (await admin('GET', 'ai/status')).body;
    test.skip(!ai.available, `The local AI is not available: ${ai.reason}`);
    test.setTimeout(600_000);
    const preview = (name: RegExp) => code.locator('.tab', { hasText: name }).last();
    const suggestion = async () => (await admin('GET', `${p}/ai/analyses`)).body.items[0];
    // A generated test is only shown. Saving it makes a file here and a draft on the server.
    await command('Generate Test Using AI');
    await pick('Describe the test');
    await answer('Open the sign-in page and check that the user name field is visible');
    await expect(note('Review this test')).toBeVisible({ timeout: 240_000 });
    await expect(code.locator('.editor-instance .view-lines').last()).toContainText('@playwright/test');
    await shot('8-ai-test');
    expect(await suggestion()).toMatchObject({ task: 'script_generation', origin: 'editor', open: 1 });
    expect((await admin('GET', `${p}/automation/scripts?search=ai-login`)).body.items).toEqual([]);
    await note('Review this test').getByRole('button', { name: 'Save as Draft' }).click();
    await answer('tests/ai-login.spec.ts');
    await expect(note('is saved here and as a draft on the server')).toBeVisible();
    expect(existsSync(join(folder, 'tests/ai-login.spec.ts'))).toBe(true);
    await expect(code.locator('.tab', { hasText: 'Untitled' })).toHaveCount(0);
    const [script] = (await admin('GET', `${p}/automation/scripts?search=ai-login`)).body.items;
    expect(script).toMatchObject({ status: 'draft', source: 'ai' });
    expect((await admin('GET', `${p}/automation/scripts/${script.id}`)).body.content).toBe(readFileSync(join(folder, 'tests/ai-login.spec.ts'), 'utf8'));

    // A question about code: passwords in it do not leave the editor.
    const file = join(folder, 'tests/greeting.spec.ts');
    const before = `import { expect, test } from '@playwright/test';\n\ntest('greeting', { tag: '@regression' }, async ({ page }) => {\n  await page.goto('/login');\n  await page.getByLabel('Password').fill('Typed-By-Mistake-1');\n  await expect(page.getByRole('heading')).toHaveText('Wrong title', { timeout: 1000 });\n});\n`;
    writeFileSync(file, before);
    await openFile('tests/greeting.spec.ts');
    await expect(code.locator('.editor-instance .view-lines').first()).toContainText('Wrong title');
    await command('Ask AI About This Code');
    await pick('Explain this code');
    await expect(preview(/answer-\d+\.md/)).toBeVisible({ timeout: 240_000 });
    await openFile('tests/greeting.spec.ts');
    await command('Ask AI About This Code');
    await pick('Ask something else...');
    await answer("Change the expected heading from 'Wrong title' to 'Sign in'. Change nothing else.");
    await expect(code.getByRole('button', { name: 'Apply' })).toBeVisible({ timeout: 240_000 });
    await shot('9-ai-change');
    expect(readFileSync(file, 'utf8'), 'nothing changes before Apply').toBe(before);
    await code.getByRole('button', { name: 'Apply' }).click();
    await code.keyboard.press('Control+S');
    await expect.poll(() => readFileSync(file, 'utf8')).toContain("'Sign in'");
    expect(readFileSync(file, 'utf8'), 'the password is back in its place').toContain("fill('Typed-By-Mistake-1')");
    expect(sql('postgres', `SELECT count(*) FROM ai_analysis a LEFT JOIN ai_execution_logs l ON l.analysis_id = a.id WHERE a.request::text LIKE '%Typed-By-Mistake%' OR l.prompt LIKE '%Typed-By-Mistake%'`)).toBe('0');

    // A failure of a run on this computer.
    writeFileSync(file, before);
    await command('Run Regression Tests');
    await expect(note(/JOB-\d+ failed/).last()).toBeVisible({ timeout: 90_000 });
    await command('Analyze Failure');
    await expect(preview(/failure-\d+\.md/)).toBeVisible({ timeout: 240_000 });
    await shot('10-ai-failure');
    rmSync(file);

    // A sentence.
    await command('Run Tests in Plain Words');
    await answer('Run the smoke tests for login');
    await expect(box()).toContainText('tests/login.spec.ts', { timeout: 120_000 });
    const runs = (await jobs()).length;
    await shot('11-ai-words');
    await code.keyboard.press('Enter');
    await pick('On this computer');
    await expect.poll(async () => (await jobs())[0], { timeout: 60_000 }).toMatchObject({ kind: 'smoke', runner: 'local', status: 'passed', title: 'tests/login.spec.ts' });
    expect((await jobs()).length).toBe(runs + 1);
  });

  test('a security scan starts from the editor, once an Admin Tester has permitted it', async ({ request }) => {
    const [project, environment] = sql('postgres', "SELECT project_id || ' ' || id FROM environments ORDER BY created_at DESC LIMIT 1").split(' ') as [string, string];
    sql('postgres', `DELETE FROM security_permits WHERE environment_id = '${environment}'`);
    await command('Start Security Scan');
    await expect(note(/Nothing in this project may be scanned yet/)).toBeVisible({ timeout: 20_000 });
    sql('postgres', `INSERT INTO security_permits (environment_id, project_id, base_url, active, reason, valid_until, permitted_by) SELECT e.id, e.project_id, e.base_url, false, 'Test site', current_date + 5, u.id FROM environments e, users u WHERE e.id = '${environment}' AND u.role_key = 'admin_tester' LIMIT 1`);
    await command('Start Security Scan');
    await pick(/look at the website/);
    await expect(note(/The security scan has started/)).toBeVisible({ timeout: 20_000 });
    const job = () => sql('postgres', `SELECT origin || ' ' || status FROM automation_jobs WHERE type = 'security.run' AND project_id = '${project}' ORDER BY number DESC LIMIT 1`);
    await expect.poll(job, { timeout: 120_000 }).toMatch(/^editor (passed|failed)$/);
    await command('Open Security Testing in Dashboard');
    await opened(/\/security$/);
  });

  test('disconnecting ends the sign-in, and nothing can be started', async () => {
    await code.getByRole('tab', { name: 'TEST IQ' }).first().click();
    await command('Disconnect');
    await expect(code.locator('.statusbar-item', { hasText: 'TEST IQ' })).toBeVisible();
    await expect(code.getByText('Connect to your TEST IQ server')).toBeVisible();
    await dashboard.goto('/settings/editors');
    await expect(dashboard.getByRole('row', { name: /Visual Studio Code|VSCodium/ }).first()).toContainText('Disconnected');
    const found = readdirSync(join(home, 'data'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))
      .filter((f) => { try { return readFileSync(f).includes('S@mple'); } catch { return false; } }); // the editor holds a few files open
    expect(found, 'the password in plain text').toEqual([]);
  });
});

async function opened(what: RegExp): Promise<string> {
  let url: string | undefined;
  await expect.poll(async () => { url = (await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).findLast((u) => what.test(u)); return url; }, { timeout: 20_000 }).toBeTruthy();
  return url!;
}
