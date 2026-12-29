import { expect, test, type Page } from '@playwright/test';
import { client, compose, signIn } from './support.ts';

// The same features through the web application. Runs after phase1.spec.ts.
test.describe.configure({ mode: 'serial' });
const site = (path: string) => compose('exec', '-T', 'sample-site', 'node', '-e', `fetch('http://127.0.0.1:4000${path}').then(r=>r.text()).then(console.log)`);
let project: string;

test('set-up', async ({ page, request }) => {
  const admin = client(request, await signIn(page, 'admin'));
  const key = `U${Date.now().toString(36).slice(-7).toUpperCase()}`;
  project = (await admin('POST', 'projects', { key, name: `Browser UI ${key}` })).body.id;
  const senior = (await admin('GET', 'users?search=senior')).body.items[0].id;
  await admin('PUT', `projects/${project}/members/${senior}`);
  const env = await admin('POST', `projects/${project}/environments`, { name: 'Sample', kind: 'testing', baseUrl: 'http://sample-site:4000', loginUrl: 'http://sample-site:4000/login', authUsername: 'sample.user', authPassword: 'S@mple "pass" 1' });
  expect(env.status).toBe(201);
});

const problems = (page: Page) => { const all: string[] = []; page.on('console', (m) => { if (m.type() === 'error') all.push(m.text()); }); page.on('pageerror', (e) => all.push(e.message)); return all; };

test('write, approve and run a script, and watch it live', async ({ page }) => {
  const errors = problems(page);
  await signIn(page, 'senior');
  await page.goto(`/p/${project}/scripts`);
  await page.getByRole('button', { name: 'New script' }).click();
  await page.getByLabel('File').fill('tests/home.spec.ts');
  await page.getByRole('button', { name: 'Create script' }).click();
  const editor = page.getByRole('textbox', { name: 'Script' });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(`import { expect, test } from '@playwright/test';
test('home page', async ({ page }) => {
  await page.goto('/');
  console.log('looking at the heading');
  await expect(page.getByRole('heading')).toHaveText('Welcome');
  await page.waitForTimeout(1500);
});
`);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Version 2,')).toBeVisible();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/ui-script.png', fullPage: true });
  await page.getByRole('button', { name: 'Run test' }).click();
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page.getByRole('heading', { name: /^JOB-1 / })).toBeVisible();
  // Without reloading the page: status, log and evidence arrive over the live connection.
  await expect(page.getByRole('log')).toContainText('looking at the heading', { timeout: 20_000 });
  await expect(page.getByText('1 passed, 0 failed')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/^screenshot-home-page-chromium\.png$/)).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'View' }).first().click();
  await page.screenshot({ path: 'test-results/ui-run.png', fullPage: true });
  await page.goto(`/p/${project}/browser-runs`);
  await expect(page.getByRole('link', { name: 'JOB-1' })).toBeVisible();
  await expect(page.getByText(/Playwright 1\.\d+/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('record a sign-in in the browser on the page, save it, and replay it', async ({ page, context, request }) => {
  // Where the fields are, from the same page at the same size.
  const copy = await context.newPage();
  await copy.setViewportSize({ width: 1280, height: 720 });
  await copy.setContent(site('/login'));
  const middle = async (label: string, role: 'textbox' | 'button' | 'heading' = 'textbox') => {
    const box = (await copy.getByRole(role, { name: label }).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const [user, password, button] = [await middle('User name'), await middle('Password'), await middle('Sign in', 'button')];
  await copy.close();

  const token = await signIn(page, 'senior');
  await page.goto(`/p/${project}/scripts`);
  await page.getByRole('button', { name: 'Record a test' }).click();
  await page.getByLabel('Start page').fill('/login');
  await page.getByRole('button', { name: 'Open browser' }).click();
  const screen = page.getByRole('application');
  await expect(screen).toBeVisible({ timeout: 20_000 });
  const click = async (at: { x: number; y: number }) => {
    const box = (await screen.boundingBox())!;
    await screen.click({ position: { x: at.x * box.width / 1280, y: at.y * box.height / 720 } });
  };
  const steps = page.getByRole('listitem');
  await click(user);
  await page.keyboard.type('sample.user');
  await expect(steps.last()).toHaveText('Enter the test account user name in textbox "User name"');
  await click(password);
  await page.getByRole('button', { name: 'Type test password' }).click();
  await expect(steps.last()).toHaveText('Enter the test account password in textbox "Password"');
  await click(button);
  await expect(page.getByLabel('Address')).toHaveValue(/\/members$/);
  await page.getByRole('radio', { name: 'Check visible' }).click();
  await click({ x: 40, y: 60 }); // the heading of the members page
  await expect(steps.last()).toHaveText(/is visible$/);
  await page.screenshot({ path: 'test-results/ui-recorder.png', fullPage: true });
  await page.getByRole('button', { name: 'Finish recording' }).click();
  await expect(page.getByText('Ready to save')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Save as script' }).click();
  await page.getByLabel('File').fill('tests/recorded.spec.ts');
  await page.getByLabel('Test case title').fill('Sign in as a member');
  await page.getByRole('button', { name: 'Save script' }).click();
  await expect(page.getByRole('heading', { name: 'tests/recorded.spec.ts' })).toBeVisible();

  const senior = client(request, token);
  const saved = (await senior('GET', `projects/${project}/automation/scripts?search=recorded`)).body.items[0];
  const { content, testCaseId } = (await senior('GET', `projects/${project}/automation/scripts/${saved.id}`)).body;
  expect(content).toContain(`page.goto('/login')`);
  expect(content).toContain('process.env.QORVEX_PASSWORD!');
  expect(content).not.toMatch(/S@mple|sample\.user|sample-site/);
  expect((await senior('GET', `projects/${project}/test-cases/${testCaseId}`)).body.steps.at(-1)).toMatchObject({ action: 'Click button "Sign in"', expectedResult: expect.stringContaining('is visible') });

  await page.getByRole('button', { name: 'Run test' }).click();
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page.getByText('1 passed, 0 failed')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole('link', { name: /RUN-1 Sign in as a member/ })).toBeVisible();
});

test('explore the application and read its map', async ({ page }) => {
  const errors = problems(page);
  await signIn(page, 'senior');
  await page.goto(`/p/${project}/application-map`);
  await page.getByRole('button', { name: 'Explore application' }).click();
  await page.getByLabel('Application version').fill('1.0');
  await page.getByRole('button', { name: 'Start exploring' }).click();
  await page.getByRole('link', { name: 'Open map' }).click({ timeout: 40_000 });
  await page.getByRole('button', { name: /^\/members,/ }).click();
  await expect(page.getByText('Needs sign-in')).toBeVisible();
  await expect(page.getByRole('cell', { name: "getByLabel('Full name')" })).toBeVisible();
  await page.screenshot({ path: 'test-results/ui-map.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByRole('heading', { name: 'Map 1, version 1.0' })).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('main')!.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('a junior tester sees no automation pages', async ({ page }) => {
  await signIn(page, 'junior');
  await expect(page.getByRole('link', { name: 'Defects' })).toBeVisible();
  for (const name of ['Automation', 'Browser Testing', 'Application Explorer']) await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  await page.goto(`/p/${project}/scripts`);
  await expect(page).toHaveURL(/dashboard/);
});
