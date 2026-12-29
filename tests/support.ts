import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const ROOT = join(import.meta.dirname, '..');
export const env = Object.fromEntries(
  readFileSync(join(ROOT, '.env.acceptance'), 'utf8').trim().split('\n').map((line) => {
    const [key, ...rest] = line.split('=');
    return [key!, rest.join('=').replace(/^"|"$/g, '')];
  }));
export const PASSWORD = 'Acceptance-Pass-2026';
export const people = {
  admin: { email: env['BOOTSTRAP_ADMIN_EMAIL']!, first: env['BOOTSTRAP_ADMIN_PASSWORD']! },
  senior: { email: 'senior@example.test', first: 'Temporary-Pass-1' },
  junior: { email: 'junior@example.test', first: 'Temporary-Pass-1' },
};
export type Person = keyof typeof people;

/** Signs in through the real Keycloak page and returns the access token the application received. */
export async function signIn(page: Page, person: Person): Promise<string> {
  await page.goto('/');
  const user = people[person];
  const submit = async (password: string) => {
    await page.locator('#username').fill(user.email);
    await page.locator('#password').fill(password);
    await page.locator('#kc-login').click();
  };
  await submit(PASSWORD);
  if (await page.locator('#username').isVisible()) await submit(user.first);
  if (await page.locator('#password-new').isVisible()) {
    await page.locator('#password-new').fill(PASSWORD);
    await page.locator('#password-confirm').fill(PASSWORD);
    await page.locator('[type=submit]').first().click();
  }
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  return (await page.evaluate(() => sessionStorage.getItem('access_token')))!;
}

export function client(request: APIRequestContext, token: string) {
  return async (method: string, path: string, data?: unknown, file?: { name: string; mimeType: string; buffer: Buffer }) => {
    const res = await request.fetch(`/api/v1/${path}`, { method, data, multipart: file ? { file } : undefined, headers: { Authorization: `Bearer ${token}` } });
    const raw = await res.body();
    const json = /json/.test(res.headers()['content-type'] ?? '') && raw.length > 0;
    return { status: res.status(), body: json ? JSON.parse(raw.toString()) : null, raw, headers: res.headers() };
  };
}

/** Runs a command in the disposable installation. Returns its output, or the error text when it fails. */
export function compose(...args: string[]): string {
  try {
    return execFileSync('docker', ['compose', '-p', 'qorvex-acceptance', '--env-file', '.env.acceptance', ...args],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    return (error as { stderr: string }).stderr;
  }
}

/** Runs SQL inside the test database, bypassing the API. */
export function sql(role: 'qorvex_app' | 'postgres', query: string): string {
  return compose('exec', '-T', 'postgres', 'psql', '-U', role, '-d', 'qorvex', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', query);
}
