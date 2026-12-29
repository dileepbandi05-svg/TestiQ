// Creates .env with random secrets. In an existing .env it only adds settings that a newer version needs.
// Usage: node scripts/setup.mjs <admin-email> ["Admin name"] [port]
// QORVEX_ENV_FILE writes to another file name; the acceptance tests use this.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const secret = (bytes = 24) => randomBytes(bytes).toString('hex');
/** Settings added after the first version, so that existing installations can be updated. */
const added = {
  QORVEX_QUEUE_PASSWORD: secret(), QORVEX_WORKER_TOKEN: secret(32), QORVEX_AI_TOKEN: secret(32),
  // Starts the local AI. Empty: run without it.
  COMPOSE_PROFILES: 'ai',
};
const file = join(import.meta.dirname, '..', process.env.QORVEX_ENV_FILE ?? '.env');
if (existsSync(file)) {
  const now = readFileSync(file, 'utf8');
  const missing = Object.entries(added).filter(([k]) => !new RegExp(`^${k}=`, 'm').test(now));
  if (missing.length) appendFileSync(file, `${now.endsWith('\n') ? '' : '\n'}${missing.map(([k, v]) => `${k}=${v}\n`).join('')}`);
  console.log(missing.length ? `.env updated. Added: ${missing.map(([k]) => k).join(', ')}. Nothing else was changed.` : '.env is up to date. Nothing was changed.');
  process.exit(0);
}

const [email, name = 'Admin Tester', port = '8080'] = process.argv.slice(2);
if (!/^[^\s@"'$]+@[^\s@"'$]+\.[^\s@"'$]+$/.test(email ?? '') || /["\\$\n]/.test(name) || !/^\d{2,5}$/.test(port)) {
  console.error('Usage: node scripts/setup.mjs <admin-email> ["Admin name"] [port]');
  process.exit(2);
}
const adminPassword = randomBytes(12).toString('base64url');
const env = {
  QORVEX_PUBLIC_URL: `http://localhost:${port}`,
  QORVEX_PORT: port,
  QORVEX_BIND: '127.0.0.1',
  QORVEX_ENCRYPTION_KEY: secret(32),
  POSTGRES_PASSWORD: secret(),
  QORVEX_OWNER_PASSWORD: secret(),
  QORVEX_APP_PASSWORD: secret(),
  KEYCLOAK_DB_PASSWORD: secret(),
  KEYCLOAK_ADMIN_PASSWORD: secret(),
  KEYCLOAK_BACKEND_SECRET: secret(),
  ...added,
  BOOTSTRAP_ADMIN_EMAIL: email,
  BOOTSTRAP_ADMIN_NAME: `"${name}"`,
  BOOTSTRAP_ADMIN_PASSWORD: adminPassword,
};
writeFileSync(file, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(''), { flag: 'wx', mode: 0o600 });
console.log(`.env created.
Start:    docker compose up -d --build
Open:     ${env.QORVEX_PUBLIC_URL}
Sign in:  ${email}
Password: ${adminPassword}   (temporary, you choose a new one at first sign-in)`);
