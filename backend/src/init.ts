/**
 * One-shot job run before the API starts: migrations, seed data and the first Admin Tester.
 * Safe to run on every deployment.
 */
import { join } from 'node:path';
import pg from 'pg';
import { KeycloakAdmin } from './auth/keycloak-admin.js';
import { loadConfig, requireEnv } from './config.js';
import { applySql } from './db/migrations.js';
import { ensureEditorClient } from './auth/editor-client.js';

const config = loadConfig();
const databaseDir = process.env['DATABASE_DIR'] ?? join(import.meta.dirname, '../../database');
const client = new pg.Client({ connectionString: requireEnv('DATABASE_OWNER_URL') });
await client.connect();
try {
  for (const kind of ['migration', 'seed'] as const) {
    const applied = await applySql(client, join(databaseDir, `${kind}s`), kind);
    console.log(`${kind}s: ${applied.length ? applied.join(', ') : 'nothing to apply'}`);
  }
  const { rows } = await client.query(`SELECT 1 FROM users WHERE role_key = 'admin_tester' AND is_active LIMIT 1`);
  if (rows.length) {
    console.log('first admin: already present');
  } else {
    const email = requireEnv('BOOTSTRAP_ADMIN_EMAIL').toLowerCase();
    const name = process.env['BOOTSTRAP_ADMIN_NAME'] || 'Admin Tester';
    const keycloak = new KeycloakAdmin(config);
    const subject = (await keycloak.findByEmail(email))
      ?? (await keycloak.createUser({ email, displayName: name, temporaryPassword: requireEnv('BOOTSTRAP_ADMIN_PASSWORD') }));
    await client.query(
      `INSERT INTO users (auth_subject, email, display_name, role_key) VALUES ($1, $2, $3, 'admin_tester')`,
      [subject, email, name]);
    console.log(`first admin: created ${email}; the password must be changed at first sign-in`);
  }
  console.log(`editor sign-in: ${await ensureEditorClient(config, process.env['KEYCLOAK_ADMIN_PASSWORD'])}`);
} finally {
  await client.end();
}
