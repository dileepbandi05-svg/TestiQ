import { expect, test } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { client, signIn, sql } from './support.ts';

// Backup, recovery and HTTPS. Runs last, because it replaces the whole test installation.
test.describe.configure({ mode: 'serial' });
const root = join(import.meta.dirname, '..');
const FILES = ['-f', 'docker-compose.yml', '-f', 'tests/compose.yml'];
const env = { ...process.env, QORVEX_ENV_FILE: '.env.acceptance', QORVEX_COMPOSE: ['-p', 'qorvex-acceptance', ...FILES].join(' ') };
const backup = (...args: string[]) => { const r = spawnSync('node', ['scripts/backup.mjs', ...args], { cwd: root, env, encoding: 'utf8' }); return { code: r.status, text: `${r.stdout}${r.stderr}` }; };
const docker = (args: string[], more: Record<string, string> = {}) => execFileSync('docker', ['compose', '-p', 'qorvex-acceptance', '--env-file', '.env.acceptance', ...args], { cwd: root, env: { ...process.env, ...more }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const folder = mkdtempSync(join(tmpdir(), 'testiq-'));
let saved = '', project = '', evidence = '';
const FACTS = `SELECT (SELECT count(*) FROM audit_logs) || ' ' || (SELECT count(*) FROM users) || ' ' || (SELECT count(*) FROM test_evidence) || ' ' || (SELECT string_agg(checksum, '' ORDER BY checksum) FROM schema_history)`;

test.afterAll(() => rmSync(folder, { recursive: true, force: true }));

test('a backup is complete, and a changed one is refused', async ({ page, request }) => {
  test.setTimeout(180_000);
  const admin = client(request, await signIn(page, 'admin'));
  project = (await admin('POST', 'projects', { key: `R${Date.now().toString(36).slice(-7).toUpperCase()}`, name: `Recovery ${Date.now()}` })).body.id;
  const defect = (await admin('POST', `projects/${project}/defects`, { title: 'Kept', severity: 'low', priority: 'low' })).body.id;
  evidence = (await admin('POST', `projects/${project}/evidence?defectId=${defect}`, undefined, { name: 'proof.txt', mimeType: 'text/plain', buffer: Buffer.from('The proof') })).body.id;
  const made = backup('--to', folder);
  expect(made.code, made.text).toBe(0);
  saved = join(folder, readdirSync(folder)[0]!);
  expect(readdirSync(saved).sort()).toEqual(['backup.json', 'evidence.tar.gz', 'keycloak.dump', 'qorvex.dump', 'settings.env']);
  expect(backup('verify', saved).text).toContain('Complete and unchanged');
  const broken = join(folder, 'broken');
  cpSync(saved, broken, { recursive: true }); chmodSync(join(broken, 'qorvex.dump'), 0o600); appendFileSync(join(broken, 'qorvex.dump'), 'x');
  const refused = backup('restore', broken, '--replace');
  expect(refused.code).toBe(1); expect(refused.text).toContain('qorvex.dump is missing or was changed');
  rmSync(broken, { recursive: true });
  expect(backup('restore', saved).text, 'nothing is overwritten without being asked').toContain('already has projects');
});

test('--keep removes only older backups that this program made', () => {
  test.setTimeout(120_000);
  const older = join(folder, '2020-01-01-000000'), foreign = join(folder, 'my-notes'), unfinished = join(folder, '2020-01-02-000000');
  cpSync(saved, older, { recursive: true }); mkdirSync(foreign); mkdirSync(unfinished);
  expect(backup('--to', folder, '--keep', '2').code).toBe(0);
  expect([older, saved, foreign, unfinished].map((f) => existsSync(f))).toEqual([false, true, true, true]);
});

test('after losing everything, the backup brings back people, records and files', async ({ page, request }) => {
  test.setTimeout(400_000);
  const facts = sql('postgres', FACTS);
  docker([...FILES, 'down', '-v']);
  const done = backup('restore', saved);
  expect(done.code, done.text).toBe(0);
  // Also with all migrations run again and every service started, as after moving to another computer.
  docker([...FILES, 'up', '-d', '--wait', 'web']);
  expect(sql('postgres', FACTS)).toBe(facts);
  const admin = client(request, await signIn(page, 'admin')); // the same password as before
  expect((await admin('GET', `projects/${project}`)).body.name).toContain('Recovery');
  expect((await admin('GET', `projects/${project}/evidence/${evidence}/content`)).raw.toString()).toBe('The proof');
  // The rules of the database are there too.
  expect(sql('qorvex_app', 'SELECT count(*) FROM projects')).toBe('0');
});

test('HTTPS with an own certificate', async ({ browser }) => {
  test.setTimeout(300_000);
  const tls = join(folder, 'tls');
  mkdirSync(tls);
  const pem = docker([...FILES, 'exec', '-T', 'postgres', 'sh', '-c', 'cd /tmp && openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout k.pem -out c.pem 2>/dev/null && cat c.pem && echo ---- && cat k.pem && rm c.pem k.pem']);
  const [cert, key] = pem.split('----\n-----BEGIN PRIVATE') as [string, string];
  writeFileSync(join(tls, 'fullchain.pem'), cert); writeFileSync(join(tls, 'privkey.pem'), `-----BEGIN PRIVATE${key}`);
  const https = { QORVEX_PUBLIC_URL: 'https://localhost:18443', QORVEX_HTTPS_PORT: '18443', QORVEX_TLS_DIR: tls };
  docker([...FILES, '-f', 'docker-compose.https.yml', 'up', '-d', '--wait', 'web'], https);
  try {
    const context = await browser.newContext({ baseURL: 'https://localhost:18443', ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const plain = await context.request.get('http://localhost:18080/projects?x=1', { maxRedirects: 0 });
    expect([plain.status(), plain.headers()['location']]).toEqual([301, 'https://localhost/projects?x=1']);
    expect((await context.request.get('/')).headers()['strict-transport-security']).toBe('max-age=31536000');
    await signIn(page, 'admin');
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    expect(page.url()).toMatch(/^https:\/\/localhost:18443\//);
    expect((await context.cookies()).filter((c) => c.name.startsWith('KEYCLOAK_IDENTITY')).every((c) => c.secure)).toBe(true);
    await context.close();
  } finally { docker([...FILES, 'up', '-d', '--wait', 'web']); }
  const back = await browser.newPage();
  await signIn(back, 'admin');
});
