import { expect, test } from '@playwright/test';
import { signIn, sql } from './support';

// The v1 edition (frontend/src/app/core/edition.ts) shows only the primary features.
const SHOWN = [
  'Dashboard', 'Command Center', 'Projects', 'Application Explorer', 'Requirements',
  'Test Planner', 'Test Cases', 'Manual Testing', 'Automation', 'Browser Testing',
  'Defects', 'Reports', 'Users', 'Audit log',
];
const HIDDEN = [
  'Android Testing', 'API Testing', 'API Automation', 'Database Testing',
  'Performance Testing', 'Visual Testing', 'Security Testing',
  'Git Intelligence', 'CI/CD Pipelines', 'AI Intelligence', 'Schedules',
];

function projectId(): string {
  const id = sql('postgres', 'select id from projects order by created_at limit 1').trim();
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  return id;
}

test('v1 edition: the menu shows every v1 feature and none of the hidden ones', async ({ page }) => {
  await signIn(page, 'admin');
  // Open a project so the project-scoped menu items render.
  await page.goto(`/p/${projectId()}/test-cases`);
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const label of SHOWN) {
    await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
  }
  for (const label of HIDDEN) {
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveCount(0);
  }
});

test('v1 edition: hidden section URLs redirect to the dashboard, kept ones open', async ({ page }) => {
  await signIn(page, 'admin');
  const pid = projectId();
  for (const section of ['security', 'ai', 'android-tests', 'api-tests', 'pipelines', 'git', 'schedules']) {
    await page.goto(`/p/${pid}/${section}`);
    await expect(page, `hidden section "${section}" must redirect`).toHaveURL(/\/dashboard$/);
  }
  // A kept section still opens normally.
  await page.goto(`/p/${pid}/defects`);
  await expect(page).toHaveURL(new RegExp(`/p/${pid}/defects$`));
  await page.goto(`/p/${pid}/scripts`); // Automation, incl. the framework
  await expect(page).toHaveURL(new RegExp(`/p/${pid}/scripts$`));
});
