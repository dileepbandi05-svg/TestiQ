import { createHmac } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { client, compose, people, signIn, sql } from './support.ts';

test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
let admin: Call, senior: Call, junior: Call;
let adminToken: string;
const ids: Record<string, string> = {};

test('clean installation: migrations applied, seeds loaded, three roles only', () => {
  expect(sql('postgres', `SELECT count(*) FROM schema_history WHERE kind = 'migration'`)).toBe('15');
  expect(sql('postgres', 'SELECT string_agg(name, $$, $$ ORDER BY name) FROM roles')).toBe('Admin Tester, Junior Tester, Senior Tester');
  expect(sql('postgres', 'SELECT string_agg(name, $$, $$ ORDER BY name) FROM projects')).toBe('Burger House, DSP Yuvatha');
  expect(sql('postgres', `INSERT INTO roles VALUES ('owner', 'Owner', '')`)).toContain('violates check constraint');
});

test('the first admin signs in, must change the password, and sees the seeded projects', async ({ page, request }) => {
  adminToken = await signIn(page, 'admin');
  admin = client(request, adminToken);
  await expect(page.getByRole('link', { name: /Burger House/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /DSP Yuvatha/ })).toBeVisible();
  expect((await admin('GET', 'me')).body).toMatchObject({ role: 'admin_tester', email: people.admin.email });
});

test('the admin creates users, and they sign in with their own roles', async ({ browser, request }) => {
  admin = client(request, adminToken);
  for (const person of ['senior', 'junior'] as const) {
    const res = await admin('POST', 'users', {
      email: people[person].email, displayName: `Test ${person}`, role: `${person}_tester`, temporaryPassword: people[person].first,
    });
    expect(res.status).toBe(201);
    ids[person] = res.body.id;
  }
  const tokens = await Promise.all((['senior', 'junior'] as const).map(async (person) => {
    const context = await browser.newContext();
    const token = await signIn(await context.newPage(), person);
    await context.close();
    return token;
  }));
  ids['seniorToken'] = tokens[0]!;
  ids['juniorToken'] = tokens[1]!;
});

test.describe('with three signed-in roles', () => {
  test.beforeEach(({ request }) => {
    admin = client(request, adminToken);
    senior = client(request, ids['seniorToken']!);
    junior = client(request, ids['juniorToken']!);
  });

  test('requests without a valid token are refused', async ({ request }) => {
    expect((await request.get('/api/v1/projects')).status()).toBe(401);
    expect((await client(request, 'not-a-token')('GET', 'me')).status).toBe(401);
    // Same claims, signed with something other than Keycloak's key.
    const [, payload] = adminToken.split('.');
    const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
    const forged = `${header}.${payload}.${createHmac('sha256', 'x').update(`${header}.${payload}`).digest('base64url')}`;
    expect((await client(request, forged)('GET', 'me')).status).toBe(401);
  });

  test('projects can be created, and invalid or duplicate ones are refused', async () => {
    const created = await admin('POST', 'projects', { key: 'ALPHA', name: 'Alpha', applicationUrl: 'http://localhost:4200' });
    expect(created.status).toBe(201);
    ids['alpha'] = created.body.id;
    expect((await admin('POST', 'projects', { key: 'ALPHA', name: 'Other' })).status).toBe(409);
    const invalid = await admin('POST', 'projects', { key: 'a', name: '', applicationUrl: 'javascript:alert(1)', extra: 1 });
    expect(invalid.status).toBe(400);
    expect(invalid.body.errors.length).toBeGreaterThanOrEqual(4);
    expect(invalid.body.requestId).toBeTruthy();
  });

  test('role restrictions hold in the API', async () => {
    for (const call of [senior, junior]) {
      expect((await call('POST', 'projects', { key: 'NOPE', name: 'Nope' })).status).toBe(403);
      expect((await call('POST', 'users', { email: 'x@example.test', displayName: 'x', role: 'admin_tester', temporaryPassword: 'x'.repeat(12) })).status).toBe(403);
      expect((await call('PATCH', `users/${ids['junior']}`, { role: 'admin_tester' })).status).toBe(403);
      expect((await call('PUT', `projects/${ids['alpha']}/members/${ids['junior']}`)).status).toBe(403);
      expect((await call('GET', 'audit-logs')).status).toBe(403);
    }
    expect((await senior('GET', 'users')).status).toBe(200);
    expect((await junior('GET', 'users')).status).toBe(403);
  });

  test('project isolation holds in the API', async () => {
    expect((await senior('GET', 'projects')).body.total).toBe(0);
    expect((await admin('PUT', `projects/${ids['alpha']}/members/${ids['senior']}`)).status).toBe(204);
    expect((await senior('GET', 'projects')).body.items.map((p: { key: string }) => p.key)).toEqual(['ALPHA']);
    expect((await junior('GET', `projects/${ids['alpha']}`)).status).toBe(404);
    expect((await junior('GET', `projects/${ids['alpha']}/environments`)).status).toBe(404);
    const burger = (await admin('GET', 'projects?search=burger')).body.items[0].id;
    expect((await senior('GET', `projects/${burger}`)).status).toBe(404);
  });

  test('stored test credentials are encrypted and never returned', async () => {
    const res = await admin('POST', `projects/${ids['alpha']}/environments`, {
      name: 'Local', kind: 'testing', baseUrl: 'http://localhost:4200', authUsername: 'qa', authPassword: 'Sup3r-s3cret-value',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ hasPassword: true, authUsername: 'qa' });
    ids['env'] = res.body.id;
    const everything = JSON.stringify([res.body, (await senior('GET', `projects/${ids['alpha']}/environments`)).body, (await admin('GET', 'audit-logs?pageSize=100')).body]);
    expect(everything).not.toContain('Sup3r-s3cret-value');
    expect(sql('postgres', `SELECT position('Sup3r'::bytea IN auth_password_enc) FROM environments`)).toBe('0');
    // An environment cannot be reached through another project's URL.
    const burger = (await admin('GET', 'projects?search=burger')).body.items[0].id;
    expect((await admin('DELETE', `projects/${burger}/environments/${ids['env']}`)).status).toBe(404);
  });

  test('the database enforces isolation and roles without the API', () => {
    const as = (person: string, query: string) => sql('qorvex_app', `BEGIN; SET LOCAL app.user_id = '${ids[person]}'; ${query}; ROLLBACK`);
    expect(sql('qorvex_app', 'SELECT count(*) FROM projects')).toBe('0');
    expect(as('junior', 'SELECT count(*) FROM projects')).toBe('0');
    expect(as('junior', 'SELECT count(*) FROM environments')).toBe('0');
    expect(as('senior', 'SELECT string_agg(key, $$,$$) FROM projects')).toBe('ALPHA');
    expect(as('senior', `INSERT INTO projects (key, name) VALUES ('EVIL', 'Evil')`)).toContain('row-level security');
    expect(as('junior', `INSERT INTO project_members (project_id, user_id) VALUES ('${ids['alpha']}', '${ids['junior']}')`)).toContain('row-level security');
    expect(as('junior', `UPDATE users SET role_key = 'admin_tester' WHERE id = '${ids['junior']}' RETURNING 'changed'`)).toBe('');
    expect(sql('qorvex_app', `UPDATE audit_logs SET action = 'x'`)).toContain('permission denied');
    expect(sql('postgres', 'DELETE FROM audit_logs')).toContain('append-only');
    expect(sql('qorvex_app', 'ALTER TABLE projects DISABLE ROW LEVEL SECURITY')).toContain('must be owner');
  });

  test('changes and refused attempts are in the audit log', async () => {
    const actions = (await admin('GET', 'audit-logs?pageSize=100')).body.items as { action: string; outcome: string; actorName: string }[];
    for (const action of ['user.created', 'project.created', 'member.added', 'environment.created']) {
      expect(actions.some((a) => a.action === action && a.actorName === 'Test Admin'), action).toBe(true);
    }
    expect(actions.some((a) => a.outcome === 'denied' && a.actorName === 'Test junior')).toBe(true);
  });

  test('the last admin cannot be removed, and a deactivated user loses access at once', async () => {
    const me = (await admin('GET', 'me')).body.id;
    expect((await admin('PATCH', `users/${me}`, { isActive: false })).status).toBe(409);
    expect((await admin('PATCH', `users/${me}`, { role: 'junior_tester' })).status).toBe(409);
    expect((await admin('PATCH', `users/${ids['junior']}`, { isActive: false })).status).toBe(200);
    expect((await junior('GET', 'me')).status).toBe(403); // the token itself has not expired yet
    expect((await admin('PATCH', `users/${ids['junior']}`, { isActive: true })).status).toBe(200);
  });

  test('a failed user creation leaves no sign-in account behind', async () => {
    const body = { email: 'weak@example.test', displayName: 'Weak', role: 'junior_tester', temporaryPassword: 'weak@example.test' };
    expect((await admin('POST', 'users', body)).status).toBe(409); // password equals the email
    expect((await admin('POST', 'users', { ...body, temporaryPassword: 'Another-Pass-123' })).status).toBe(201);
    expect((await admin('POST', 'users', { ...body, temporaryPassword: 'Another-Pass-123' })).status).toBe(409);
  });

  test('the Keycloak admin console is not reachable from outside', async ({ request }) => {
    expect((await request.get('/auth/admin/')).status()).toBe(404);
    expect((await request.get('/auth/realms/master/protocol/openid-connect/certs')).status()).toBe(404);
  });
});

test('the web application: create a project, environment and member, dark theme, phone layout', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await signIn(page, 'admin');
  problems.length = 0; // the sign-in page's own failed first attempt
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Beta shop');
  await page.getByLabel('Key').fill('BETA');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('link', { name: 'Beta shop' }).click();
  await page.getByRole('button', { name: 'Add environment' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Staging');
  await page.getByLabel('Base URL').fill('https://staging.example.test');
  await page.getByLabel('Test account password').fill('ui-secret');
  await page.getByRole('dialog').getByRole('button', { name: 'Add environment' }).click();
  await expect(page.getByRole('cell', { name: 'https://staging.example.test' })).toBeVisible();
  await page.getByRole('button', { name: 'Add member' }).click();
  await page.getByRole('dialog').getByRole('combobox').click();
  await page.getByRole('option', { name: /Test senior/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add member' }).click();
  await expect(page.getByRole('cell', { name: 'senior@example.test' })).toBeVisible();
  await page.screenshot({ path: 'test-results/project-light.png' });
  await page.getByRole('button', { name: 'Use dark theme' }).click();
  await page.goto('/settings/audit'); // a deep link survives a reload
  await expect(page.getByRole('cell', { name: 'environment.created' }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/audit-dark.png' });
  await page.goto('/settings/users');
  await expect(page.getByRole('cell', { name: 'junior@example.test' })).toBeVisible();
  await page.screenshot({ path: 'test-results/users-dark.png' });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/dashboard');
  await expect(page.getByRole('link', { name: /Beta shop/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'test-results/dashboard-phone.png' });
  expect(problems).toEqual([]);
});

test('a junior tester sees only what the role allows, and can sign out', async ({ page }) => {
  await signIn(page, 'junior');
  await expect(page.getByText('You are not a member of any project yet')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await page.goto('/settings/users');
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.getByRole('button', { name: /Test junior/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.locator('#username, #kc-logout').first()).toBeVisible();
});

test('running the init job again changes nothing', () => {
  const output = compose('run', '--rm', '--no-deps', '-T', 'init');
  expect(output).toContain('migrations: nothing to apply');
  expect(output).toContain('seeds: nothing to apply');
  expect(output).toContain('first admin: already present');
});
