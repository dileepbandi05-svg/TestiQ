export interface AppConfig {
  port: number;
  publicUrl: string;
  databaseUrl: string;
  /** Issuer exactly as it appears in tokens, i.e. the URL the browser uses. */
  issuer: string;
  /** Keycloak base URL reachable from the API, e.g. http://keycloak:8080/auth */
  keycloakUrl: string;
  keycloakRealm: string;
  keycloakClientSecret: string;
  encryptionKey: Buffer;
  /** Private folder for evidence files. */
  evidenceDir: string;
  /** Valkey, e.g. redis://:password@valkey:6379 */
  queueUrl: string;
  /** Shared secret with which worker containers claim jobs. */
  workerToken: string;
  /** The local AI engine. Absent when this installation runs without it. */
  ai?: { url: string; token: string };
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export function loadConfig(): AppConfig {
  const encryptionKey = Buffer.from(requireEnv('QORVEX_ENCRYPTION_KEY'), 'hex');
  if (encryptionKey.length !== 32) throw new Error('QORVEX_ENCRYPTION_KEY must be 64 hex characters (32 bytes)');
  const publicUrl = requireEnv('QORVEX_PUBLIC_URL').replace(/\/$/, '');
  const keycloakRealm = process.env['KEYCLOAK_REALM'] ?? 'qorvex';
  return {
    port: Number(process.env['PORT'] ?? 3000),
    publicUrl,
    databaseUrl: requireEnv('DATABASE_URL'),
    issuer: process.env['OIDC_ISSUER'] ?? `${publicUrl}/auth/realms/${keycloakRealm}`,
    keycloakUrl: requireEnv('KEYCLOAK_URL').replace(/\/$/, ''),
    keycloakRealm,
    keycloakClientSecret: requireEnv('KEYCLOAK_BACKEND_SECRET'),
    encryptionKey,
    evidenceDir: process.env['EVIDENCE_DIR'] ?? '/data/evidence',
    queueUrl: requireEnv('QUEUE_URL'),
    workerToken: requireEnv('QORVEX_WORKER_TOKEN'),
    ...(process.env['QORVEX_AI_TOKEN'] && { ai: { url: process.env['QORVEX_AI_URL'] ?? 'http://ai-engine:8000', token: process.env['QORVEX_AI_TOKEN'] } }),
  };
}

export const CONFIG = Symbol('CONFIG');
