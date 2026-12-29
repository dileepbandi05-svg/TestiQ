import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { CONFIG, type AppConfig } from '../config.js';

export interface NewIdentity {
  email: string;
  displayName: string;
  temporaryPassword: string;
}

/** Minimal client for the Keycloak admin REST API. Passwords pass through and are never stored or logged here. */
@Injectable()
export class KeycloakAdmin {
  private token?: { value: string; expiresAt: number };

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  async createUser(user: NewIdentity): Promise<string> {
    const res = await this.call('POST', '/users', {
      username: user.email, email: user.email, emailVerified: true, enabled: true,
      firstName: user.displayName, requiredActions: ['UPDATE_PASSWORD'],
      credentials: [{ type: 'password', value: user.temporaryPassword, temporary: true }],
    });
    if (res.status === 409) throw new ConflictException('An account with this email already exists.');
    await this.expectOk(res);
    return res.headers.get('location')!.split('/').pop()!;
  }

  async findByEmail(email: string): Promise<string | undefined> {
    const res = await this.call('GET', `/users?exact=true&email=${encodeURIComponent(email)}`);
    await this.expectOk(res);
    return ((await res.json()) as { id: string }[])[0]?.id;
  }

  async setEnabled(subject: string, enabled: boolean): Promise<void> {
    await this.expectOk(await this.call('PUT', `/users/${subject}`, { enabled }));
    if (!enabled) await this.expectOk(await this.call('POST', `/users/${subject}/logout`));
  }

  async resetPassword(subject: string, temporaryPassword: string): Promise<void> {
    await this.expectOk(await this.call('PUT', `/users/${subject}/reset-password`,
      { type: 'password', value: temporaryPassword, temporary: true }));
    await this.expectOk(await this.call('POST', `/users/${subject}/logout`));
  }

  async endSession(session: string): Promise<void> {
    const res = await this.call('DELETE', `/sessions/${encodeURIComponent(session)}`);
    if (res.status !== 404) await this.expectOk(res); // it may have ended already
  }

  async deleteUser(subject: string): Promise<void> {
    await this.expectOk(await this.call('DELETE', `/users/${subject}`));
  }

  private async expectOk(res: Response): Promise<void> {
    if (res.ok) return;
    const body = (await res.json().catch(() => ({}))) as { errorMessage?: string; error_description?: string };
    const message = body.errorMessage ?? body.error_description;
    if (res.status === 400 && message) throw new ConflictException(`The sign-in service refused this: ${message}`);
    throw new Error(`Keycloak admin API answered ${res.status}${message ? `: ${message}` : ''}`);
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${this.config.keycloakUrl}/admin/realms/${this.config.keycloakRealm}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    const res = await fetch(
      `${this.config.keycloakUrl}/realms/${this.config.keycloakRealm}/protocol/openid-connect/token`, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'client_credentials', client_id: 'qorvex-backend', client_secret: this.config.keycloakClientSecret,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    if (!res.ok) throw new Error(`Keycloak refused the backend service account (${res.status})`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: json.access_token, expiresAt: Date.now() + (json.expires_in - 15) * 1000 };
    return this.token.value;
  }
}
