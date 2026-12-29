import type { AppConfig } from '../config.js';
import { EDITOR_CLIENT } from './auth.guard.js';

/**
 * Creates the public sign-in client for editor extensions. Existing installations need it too, and Keycloak imports the
 * realm file only once, so the init job does this for both. Uses the Keycloak administrator, which only that job knows.
 */
export async function ensureEditorClient(config: AppConfig, adminPassword: string | undefined): Promise<string> {
  const login = await fetch(`${config.keycloakUrl}/realms/master/protocol/openid-connect/token`, {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: adminPassword ?? '' }),
  });
  if (!login.ok) return `not checked, because KEYCLOAK_ADMIN_PASSWORD was not accepted (${login.status}). Editors can sign in only if the client ${EDITOR_CLIENT} exists`;
  const { access_token: token } = (await login.json()) as { access_token: string };
  const clients = `${config.keycloakUrl}/admin/realms/${config.keycloakRealm}/clients`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  await followAddress(clients, headers, config.publicUrl);
  const existing = await fetch(`${clients}?clientId=${EDITOR_CLIENT}`, { headers, signal: AbortSignal.timeout(10_000) });
  if (!existing.ok) throw new Error(`Keycloak did not list its clients (${existing.status})`);
  if (((await existing.json()) as unknown[]).length) return 'already present';
  const created = await fetch(clients, {
    method: 'POST', headers, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      clientId: EDITOR_CLIENT, name: 'TestiQ editor extension', publicClient: true, standardFlowEnabled: true, implicitFlowEnabled: false,
      directAccessGrantsEnabled: false, fullScopeAllowed: false,
      // Keycloak accepts any port for this loopback address (RFC 8252). The extension listens there during sign-in.
      redirectUris: ['http://127.0.0.1/callback'], webOrigins: [], attributes: { 'pkce.code.challenge.method': 'S256' },
      protocolMappers: [{
        name: 'qorvex-api-audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
        config: { 'included.custom.audience': 'qorvex-api', 'access.token.claim': 'true', 'id.token.claim': 'false' },
      }],
    }),
  });
  if (!created.ok) throw new Error(`Keycloak did not create the editor client (${created.status})`);
  return 'created';
}

/** The realm file is imported once with the first address. When TestiQ gets another one, such as with HTTPS, the browser sign-in has to accept it. */
async function followAddress(clients: string, headers: Record<string, string>, publicUrl: string): Promise<void> {
  const found = await fetch(`${clients}?clientId=qorvex-web`, { headers, signal: AbortSignal.timeout(10_000) });
  const [web] = found.ok ? (await found.json()) as { id: string; redirectUris: string[]; attributes: Record<string, string> }[] : [];
  if (!web || (web.redirectUris.length === 1 && web.redirectUris[0] === `${publicUrl}/*`)) return;
  const saved = await fetch(`${clients}/${web.id}`, {
    method: 'PUT', headers, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ ...web, redirectUris: [`${publicUrl}/*`], webOrigins: [publicUrl], attributes: { ...web.attributes, 'post.logout.redirect.uris': `${publicUrl}/*` } }),
  });
  if (!saved.ok) throw new Error(`Keycloak did not accept the new address (${saved.status})`);
  console.log(`sign-in address: now ${publicUrl}`);
}
