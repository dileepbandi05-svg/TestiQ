import type { APIRequestContext } from '@playwright/test';

export interface ApiAnswer<T> { status: number; headers: Record<string, string>; body: T }
export interface ApiOptions { headers?: Record<string, string>; query?: Record<string, string | number | boolean>; basic?: { username: string; password: string } }

/** Requests to the application's API, to prepare data, or to check what the page has saved. */
export class ApiClient {
  private token = '';
  constructor(private readonly request: APIRequestContext) {}

  /** Sends this token with every following request. */
  useToken(token: string): void { this.token = token; }

  get<T = any>(path: string, options?: ApiOptions): Promise<ApiAnswer<T>> { return this.send('GET', path, undefined, options); }
  post<T = any>(path: string, body?: unknown, options?: ApiOptions): Promise<ApiAnswer<T>> { return this.send('POST', path, body, options); }
  put<T = any>(path: string, body?: unknown, options?: ApiOptions): Promise<ApiAnswer<T>> { return this.send('PUT', path, body, options); }
  patch<T = any>(path: string, body?: unknown, options?: ApiOptions): Promise<ApiAnswer<T>> { return this.send('PATCH', path, body, options); }
  delete<T = any>(path: string, options?: ApiOptions): Promise<ApiAnswer<T>> { return this.send('DELETE', path, undefined, options); }

  private async send<T>(method: string, path: string, body: unknown, { headers, query, basic }: ApiOptions = {}): Promise<ApiAnswer<T>> {
    if (/^\w+:\/\//.test(path)) throw new Error('Give a path such as /api/members. The address comes from the environment.');
    const authorization = basic ? `Basic ${Buffer.from(`${basic.username}:${basic.password}`).toString('base64')}` : this.token && `Bearer ${this.token}`;
    const answer = await this.request.fetch(path, { method, headers: { ...(authorization && { authorization }), ...headers }, ...(query && { params: query }), ...(body !== undefined && { data: body }) });
    const text = await answer.text();
    let value: unknown = text;
    if (/json/i.test(answer.headers()['content-type'] ?? '') && text) value = JSON.parse(text);
    return { status: answer.status(), headers: answer.headers(), body: value as T };
  }
}
