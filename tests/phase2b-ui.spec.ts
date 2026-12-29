import { expect, test, type Page } from '@playwright/test';
import { client, signIn } from './support.ts';

// The Phase 2 acceptance flow, done by two people through the screens.
test('requirement to retest: a senior and a junior tester complete the whole flow', async ({ browser, request }) => {
  test.setTimeout(120_000);
  const problems: string[] = [];
  const open = async (person: 'admin' | 'senior' | 'junior') => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    const token = await signIn(page, person);
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`${person}: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`${person}: ${e.message}`));
    return { page, call: client(request, token) };
  };
  const admin = await open('admin');
  const id = (await admin.call('POST', 'projects', { key: 'FLOW', name: 'Flow shop' })).body.id;
  const users = (await admin.call('GET', 'users?pageSize=100')).body.items as { id: string; email: string }[];
  for (const person of ['senior', 'junior']) await admin.call('PUT', `projects/${id}/members/${users.find((u) => u.email.startsWith(person))!.id}`);

  const [{ page: senior }, { page: junior }] = [await open('senior'), await open('junior')];
  const choose = async (page: Page, field: string, option: RegExp | string) => {
    await page.getByRole('combobox', { name: field }).click();
    await page.getByRole('option', { name: option }).click();
  };
  const go = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
  const dialog = (page: Page) => page.getByRole('dialog');
  await choose(senior, 'Project', 'Flow shop');
  await choose(junior, 'Project', 'Flow shop');

  // Requirement
  await go(senior, 'Requirements');
  await senior.getByRole('button', { name: 'New requirement' }).click();
  await dialog(senior).getByLabel('Title').fill('A customer can pay');
  await dialog(senior).getByRole('button', { name: 'Create requirement' }).click();
  await expect(senior.getByRole('heading', { name: 'REQ-1 A customer can pay' })).toBeVisible();

  // Test case with a step, linked and approved
  await go(senior, 'Test Cases');
  await senior.getByRole('link', { name: 'New test case' }).click();
  await senior.getByLabel('Title').fill('Pay by card');
  await senior.getByRole('combobox', { name: 'Requirements' }).click();
  await senior.getByRole('option', { name: /REQ-1/ }).click();
  await senior.keyboard.press('Escape');
  await senior.getByRole('button', { name: 'Add step' }).click();
  await senior.getByLabel('Action').fill('Pay with a valid card');
  await senior.getByLabel('Expected result').fill('A receipt is shown');
  await senior.getByRole('button', { name: 'Create test case' }).click();
  await expect(senior.getByRole('heading', { name: 'TC-1 Pay by card' })).toBeVisible();
  await senior.getByRole('button', { name: 'Approve' }).click();
  await expect(senior.getByText('Approved. Only approved cases')).toBeVisible();
  await senior.screenshot({ path: 'test-results/test-case.png' });

  // Plan, assigned to the junior tester
  await go(senior, 'Test Planner');
  await senior.getByRole('button', { name: 'New plan' }).click();
  await dialog(senior).getByLabel('Name').fill('Release smoke');
  await dialog(senior).getByRole('button', { name: 'Create plan' }).click();
  await senior.getByRole('checkbox', { name: 'Select Pay by card' }).check();
  await senior.getByRole('button', { name: 'Save selection' }).click();
  await senior.getByRole('button', { name: 'Assign runs' }).click();
  await choose(senior, 'Tester', /Test junior/);
  await dialog(senior).getByRole('button', { name: 'Assign' }).click();
  await expect(senior.getByRole('link', { name: 'RUN-1' })).toBeVisible();

  // The junior tester fails it, adds evidence and reports a defect
  await expect(junior.getByRole('link', { name: 'Requirements' })).toHaveCount(0);
  await go(junior, 'Manual Testing');
  await junior.getByRole('link', { name: 'RUN-1' }).click();
  const step = junior.getByRole('group', { name: 'Step 1' });
  await step.getByLabel('Actual result').fill('Blank page');
  await step.getByRole('button', { name: 'Failed' }).click();
  await expect(step.getByRole('button', { name: 'Failed' })).toHaveAttribute('aria-pressed', 'true');
  const chooser = junior.waitForEvent('filechooser');
  await step.getByRole('button', { name: 'Add evidence' }).click();
  await (await chooser).setFiles({ name: 'blank.png', mimeType: 'image/png', buffer: await junior.screenshot() });
  await expect(junior.getByText('blank.png')).toBeVisible();
  await junior.getByRole('button', { name: 'View' }).click();
  await expect.poll(() => junior.getByRole('img', { name: 'blank.png' }).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await junior.screenshot({ path: 'test-results/run.png', fullPage: true });
  await junior.getByRole('button', { name: 'Finish run' }).click();
  await dialog(junior).getByLabel('Browser or device').fill('Chrome');
  await dialog(junior).getByRole('button', { name: 'Finish run' }).click();
  await expect(junior.getByText('Finished', { exact: true })).toBeVisible();
  await junior.getByRole('button', { name: 'Report defect' }).click();
  await expect(dialog(junior).getByLabel('Actual result')).toHaveValue('Blank page');
  await dialog(junior).getByLabel('Title').fill('Payment shows a blank page');
  await dialog(junior).getByRole('button', { name: 'Submit defect' }).click();
  await expect(junior.getByRole('heading', { name: 'DEF-1 Payment shows a blank page' })).toBeVisible();
  await expect(junior.getByRole('button', { name: 'Change status' })).toHaveCount(0);

  // The senior tester resolves it and requests a retest, which passes
  await go(senior, 'Defects');
  await senior.getByRole('link', { name: 'Payment shows a blank page' }).click();
  await senior.getByRole('button', { name: 'Change status' }).click();
  await choose(senior, 'New status', 'Resolved');
  await dialog(senior).getByLabel('Resolution').fill('Template fixed');
  await dialog(senior).getByRole('button', { name: 'Change status' }).click();
  await senior.getByRole('button', { name: 'Request retest' }).click();
  await dialog(senior).getByRole('button', { name: 'Request retest' }).click();
  await expect(senior.getByRole('link', { name: /RUN-2/ })).toBeVisible();
  await go(junior, 'Manual Testing');
  await junior.getByRole('link', { name: 'RUN-2' }).click();
  await step.getByRole('button', { name: 'Passed' }).click();
  await expect(step.getByRole('button', { name: 'Passed' })).toHaveAttribute('aria-pressed', 'true');
  await junior.getByRole('button', { name: 'Finish run' }).click();
  await dialog(junior).getByRole('button', { name: 'Finish run' }).click();
  await expect(junior.getByText('Finished', { exact: true })).toBeVisible();
  await senior.reload();
  await expect(senior.locator('dd').getByText('Closed')).toBeVisible();
  await senior.screenshot({ path: 'test-results/defect.png', fullPage: true });

  // Report
  await go(senior, 'Reports');
  await expect(senior.getByRole('cell', { name: 'RUN-2' })).toBeVisible();
  await expect(senior.getByText('50%')).toBeVisible();
  await senior.screenshot({ path: 'test-results/report.png' });
  const download = senior.waitForEvent('download');
  await senior.getByRole('button', { name: 'Excel' }).click();
  expect((await download).suggestedFilename()).toBe('execution-report.xlsx');
  await senior.setViewportSize({ width: 390, height: 800 });
  for (const section of ['test-cases', 'executions', 'defects', 'reports', 'requirements', 'test-plans']) {
    await senior.goto(`/p/${id}/${section}`);
    await expect(senior.locator('h1')).toBeVisible();
    expect(await senior.evaluate(() => document.documentElement.scrollWidth), section).toBeLessThanOrEqual(390);
  }
  expect(problems).toEqual([]);
});
