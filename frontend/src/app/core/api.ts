import { HttpClient, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { AuthConfig, OAuthService } from 'angular-oauth2-oidc';
import { firstValueFrom } from 'rxjs';

export type Role = 'admin_tester' | 'senior_tester' | 'junior_tester';
export const ROLES: { key: Role; name: string }[] = [
  { key: 'admin_tester', name: 'Admin Tester' },
  { key: 'senior_tester', name: 'Senior Tester' },
  { key: 'junior_tester', name: 'Junior Tester' },
];
export const roleName = (key: string) => ROLES.find((r) => r.key === key)?.name ?? key;

export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }
export interface Me { id: string; email: string; displayName: string; role: Role; permissions: string[] }
export interface User { id: string; email: string; displayName: string; role: Role; isActive: boolean; createdAt: string }
export interface Project {
  id: string; key: string; name: string; description: string; applicationUrl: string | null; status: 'active' | 'archived';
  timezone: string; memberCount: number; environmentCount: number; createdAt: string; updatedAt: string;
}
export interface Environment {
  id: string; name: string; kind: string; baseUrl: string; loginUrl: string | null;
  authUsername: string | null; hasPassword: boolean; updatedAt: string;
}
export interface Member { userId: string; displayName: string; email: string; role: Role; isActive: boolean }
export interface AuditRecord {
  id: string; occurredAt: string; actorName: string | null; projectName: string | null; action: string;
  entityType: string; entityId: string | null; outcome: 'success' | 'denied'; details: Record<string, unknown>; requestId: string | null;
}

export type Level = 'low' | 'medium' | 'high' | 'critical';
export const LEVELS = options(['low', 'medium', 'high', 'critical']);
export function label(key: string): string { return key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()); }
export function options(keys: string[]): { value: string; label: string }[] { return keys.map((value) => ({ value, label: label(value) })); }
/** Colour for a status or level. */
export function tone(key: string): '' | 'ok' | 'bad' {
  if (['passed', 'approved', 'closed', 'completed'].includes(key)) return 'ok';
  return ['failed', 'critical', 'retest_required', 'reopened', 'blocked', 'timed_out', 'interrupted', 'error'].includes(key) ? 'bad' : '';
}

/** A problem whose message is meant for the user. */
export class Notice extends Error {}

/** The message to show for a failed request, taken from the API's problem+json body. */
export function errorText(error: unknown): string {
  if (error instanceof Notice) return error.message;
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'The server cannot be reached. Check that TestiQ is running.';
    const body = error.error as { detail?: string; errors?: string[]; requestId?: string } | null;
    if (body?.errors?.length) return body.errors.join('. ');
    if (body?.detail) return error.status >= 500 ? `${body.detail} (${body.requestId})` : body.detail;
  }
  return 'Something went wrong. Try again.';
}

@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);

  get<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
    const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== '')) as Record<string, string | number>;
    return firstValueFrom(this.http.get<T>(`/api/v1/${path}`, { params: clean }));
  }
  /** Sends a file as multipart form data. */
  upload<T>(path: string, file: File, params: Record<string, string | number> = {}, fields: Record<string, string> = {}): Promise<T> {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.append(name, value);
    body.append('file', file);
    return firstValueFrom(this.http.post<T>(`/api/v1/${path}`, body, { params }));
  }
  /** Downloads need the bearer token, so they cannot be plain links. */
  async blob(path: string, params: Record<string, string> = {}): Promise<Blob> {
    const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v));
    try {
      return await firstValueFrom(this.http.get(`/api/v1/${path}`, { params: clean, responseType: 'blob' }));
    } catch (e) {
      // Error bodies arrive as a blob too.
      if (e instanceof HttpErrorResponse && e.error instanceof Blob) {
        throw new HttpErrorResponse({ status: e.status, error: await e.error.text().then((t) => JSON.parse(t) as unknown).catch(() => null) });
      }
      throw e;
    }
  }
  async save(path: string, fileName: string, params: Record<string, string> = {}): Promise<void> {
    const url = URL.createObjectURL(await this.blob(path, params));
    const link = Object.assign(document.createElement('a'), { href: url, download: fileName });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
    return firstValueFrom(this.http.request<T>(method, `/api/v1/${path}`, { body }));
  }
}

@Injectable({ providedIn: 'root' })
export class Session {
  private readonly oauth = inject(OAuthService);
  private readonly api = inject(Api);
  readonly me = signal<Me | null>(null);
  readonly problem = signal<string | null>(null);

  can(permission: string): boolean {
    return this.me()?.permissions.includes(permission) ?? false;
  }

  /** Signs in (redirecting if needed) before the first route renders. */
  async start(): Promise<void> {
    const config: AuthConfig = {
      issuer: `${location.origin}/auth/realms/qorvex`,
      clientId: 'qorvex-web', responseType: 'code', scope: 'openid profile email',
      redirectUri: `${location.origin}/`, postLogoutRedirectUri: `${location.origin}/`,
      requireHttps: 'remoteOnly',
    };
    this.oauth.configure(config);
    try {
      await this.oauth.loadDiscoveryDocumentAndTryLogin();
      if (!this.oauth.hasValidAccessToken()) {
        this.oauth.initCodeFlow(location.pathname + location.search);
        await new Promise(() => {}); // the browser is leaving this page
      }
      this.oauth.setupAutomaticSilentRefresh();
      this.me.set(await this.api.get<Me>('me'));
    } catch (error) {
      this.problem.set(errorText(error));
    }
  }

  /** The page the user asked for before signing in. */
  returnUrl(): string | null {
    const url = decodeURIComponent(this.oauth.state ?? '');
    return /^\/(?!\/)/.test(url) ? url : null;
  }
  signOut(): void { this.oauth.logOut(); }
  signIn(): void { this.oauth.initCodeFlow(location.pathname); }
  token(): string { return this.oauth.getAccessToken(); }
}

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith('/api/')) return next(req);
  return next(req.clone({ setHeaders: { Authorization: `Bearer ${inject(OAuthService).getAccessToken()}` } }));
};
