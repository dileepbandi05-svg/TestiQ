import * as vscode from 'vscode';
import { Session } from './session';

export interface Page<T> { items: T[]; total: number }
export interface Project { id: string; key: string; name: string; status: string }
export interface Environment { id: string; name: string; kind: string; baseUrl: string; loginUrl: string | null; authUsername: string | null; hasPassword: boolean }
export interface Configuration { id: string; name: string; browsers: string[]; trace: string }
export interface ServerFile { id: string; path: string; version: number; status: string; tags: string[]; content: string }
export interface ProjectExport { dependencies?: Record<string, string>; configuration: { path: string; content: string }; files: ServerFile[] }
export interface Result {
  filePath: string; title: string; browser: string; status: string; attempts: number; durationMs: number; errorMessage: string; errorStack: string;
  steps: { title: string; durationMs: number; error?: string }[];
  /** The requests of an API test in Java. */
  calls?: { method: string; path: string; status: number; durationMs: number }[];
}
/** A result as the server keeps it. */
export interface StoredResult extends Result { id: string }
export interface Job {
  id: string; number: number; type: string; title: string; kind: string; status: string; runner: string; error: string; environmentName: string | null; createdBy: string | null; createdAt: string;
  finishedAt: string | null; passed: number; failed: number; skipped: number; total: number;
}
export interface JobDetail extends Job { results: StoredResult[] }
export interface Evidence { id: string; fileName: string; contentType: string; sizeBytes: number }

/** An answer of the server that is meant for the user. */
export class ServerError extends Error { constructor(message: string, readonly status: number) { super(message); } }

export class Api {
  constructor(private readonly session: Session) {}
  get url(): string { return this.session.url; }

  get<T>(path: string): Promise<T> { return this.request('GET', path); }
  send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> { return this.request(method, path, body); }
  async download(path: string): Promise<Uint8Array> { return new Uint8Array(await (await this.fetch('GET', path)).arrayBuffer()); }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const text = await (await this.fetch(method, path, body)).text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
  private async fetch(method: string, path: string, body?: unknown): Promise<Response> {
    const token = await this.session.token();
    let res: Response;
    try {
      res = await fetch(`${this.session.url}/api/v1/${path}`, {
        method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000),
      });
    } catch { throw new Error(`TEST IQ does not answer at ${this.session.url}. Check that it is running.`); }
    if (res.ok) return res;
    const problem = await res.json().catch(() => ({})) as { detail?: string; errors?: string[] };
    const message = problem.errors?.join('. ') || problem.detail || `The server answered ${res.status}.`;
    if (res.status === 401) { await this.session.forget(); void vscode.window.showWarningMessage(`TEST IQ: ${message}`); }
    throw new ServerError(message, res.status);
  }
}
