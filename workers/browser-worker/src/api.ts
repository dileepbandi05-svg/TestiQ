import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import { redactor } from './redact.js';

export type Stream = 'system' | 'stdout' | 'stderr' | 'console' | 'network';
export interface Result {
  key: string; filePath: string; title: string; browser: string; status: 'running' | 'passed' | 'failed' | 'timed_out' | 'skipped' | 'interrupted';
  attempts: number; durationMs: number; errorMessage?: string; errorStack?: string; steps?: { title: string; durationMs: number; error?: string }[];
  metrics?: Metrics;
  /** Requests that a Java test sent. */
  calls?: { method: string; path: string; status: number; durationMs: number }[];
  locatorFailure?: { file: string; line: number; locator: string; candidates: Candidate[] };
}
/** What a load test measured. Times in ms, `errors` in percent, `throughput` in requests per second. */
export interface Metrics {
  users: number; requests: number; failed: number; average: number | null; median: number | null; p95: number | null; p99: number | null; max: number | null; errors: number | null; throughput: number;
  series?: { second: number; throughput: number; failed: number; p95: number | null }[];
}
export interface Candidate { locator: string; score: number; reason: string }
export interface Job {
  id: string; number: number; projectId: string; type: 'browser.run' | 'browser.record' | 'browser.explore' | 'api.run' | 'database.run' | 'performance.run' | 'visual.run' | 'android.run' | 'java.run' | 'security.run'; token: string;
  settings: any; files: { path: string; content: string }[];
  environment: { name: string; baseUrl: string; loginUrl: string | null; username: string | null; password: string | null };
  /** Only for API, database, load and Java tests and security scans. */
  secrets?: Record<string, string>;
  /** Places where an earlier scan found something. */
  known?: { url: string; method: string }[];
  connection?: { engine: 'postgresql' | 'mysql'; host: string; port: number; database: string; username: string; password: string | null; tls: 'off' | 'require' | 'verify' } | null;
}

const REPORT_EVERY = 1_000;
const HEARTBEAT = 5_000;
const LINE_LIMIT = 8_000;

async function request(url: string, init: RequestInit, attempts = 4): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    let failure: string;
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
      if (res.ok) return res.status === 204 ? undefined : await res.json();
      failure = `${res.status} ${(await res.text()).slice(0, 300)}`;
      if (res.status < 500) throw Object.assign(new Error(failure), { final: true });
    } catch (e) {
      if ((e as { final?: boolean }).final) throw e;
      failure = e instanceof Error ? e.message : String(e);
    }
    if (attempt >= attempts) throw new Error(`TestiQ did not answer: ${failure}`);
    await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
  }
}

/** Worker-level calls. */
export class Server {
  constructor(readonly url: string, private readonly token: string) {}
  private post(path: string, body: unknown): Promise<any> {
    return request(`${this.url}/api/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-token': this.token }, body: JSON.stringify(body) });
  }
  hello(worker: object): Promise<void> { return this.post('worker/hello', worker); }
  async claim(jobId: string, worker: string): Promise<Job | null> { return (await this.post('worker/claim', { jobId, worker })).job; }
}

/** Reports one job. Everything textual passes the redactor, so the test account's password never leaves the worker. */
export class Reporter {
  private logs: { at: string; stream: Stream; message: string }[] = [];
  private results = new Map<string, Result>();
  private sending: Promise<void> = Promise.resolve();
  private readonly timer: NodeJS.Timeout;
  private lastSent = 0;
  redact: (text: string) => string;
  /** Aborts when the user cancels or the server no longer accepts this job. */
  readonly stop = new AbortController();

  constructor(readonly url: string, readonly job: Pick<Job, 'id' | 'token'>, private readonly secrets: (string | null)[]) {
    this.redact = redactor(secrets);
    this.timer = setInterval(() => {
      if (this.logs.length || this.results.size || Date.now() - this.lastSent >= HEARTBEAT) this.flush().catch(() => {});
    }, REPORT_EVERY);
    this.flush().catch(() => {});
  }

  /** Masks one more value from now on, for example a token that a test received. */
  hide(secret: string): void {
    if (this.secrets.includes(secret)) return;
    this.secrets.push(secret);
    this.redact = redactor(this.secrets);
  }
  log(stream: Stream, message: string): void {
    const clean = this.redact(message).replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trimEnd();
    if (clean) this.logs.push({ at: new Date().toISOString(), stream, message: clean.slice(0, LINE_LIMIT) });
  }
  result(result: Result): void {
    this.results.set(result.key, JSON.parse(this.redact(JSON.stringify(result))) as Result);
  }

  flush(): Promise<void> {
    this.sending = this.sending.catch(() => {}).then(async () => {
      do {
        const body = { logs: this.logs.splice(0, 200), results: [...this.results.values()].slice(0, 50) };
        for (const r of body.results) if (this.results.get(r.key) === r) this.results.delete(r.key);
        this.lastSent = Date.now();
        try {
          if ((await this.post('report', body)).cancel) this.stop.abort('cancelled');
        } catch (e) {
          if (!this.stop.signal.aborted) this.stop.abort('lost');
          throw e;
        }
      } while (this.logs.length || this.results.size);
    });
    return this.sending;
  }

  async evidence(path: string, name = basename(path), resultKey?: string): Promise<void> {
    await this.flush(); // the result must exist before its files
    const form = new FormData();
    form.append('file', await openAsBlob(path), name);
    await request(`${this.path('evidence')}${resultKey ? `?resultKey=${encodeURIComponent(resultKey)}` : ''}`, { method: 'POST', headers: { 'x-job-token': this.job.token }, body: form });
  }

  /** Where Appium can fetch the app of an Android run. */
  async appLink(): Promise<string> {
    const { url } = await this.post('app', {});
    this.hide(url);
    return url;
  }

  /** The approved picture of a page test, if there is one. */
  async baseline(testId: string): Promise<Buffer | undefined> {
    const res = await fetch(this.path(`baselines/${testId}`), { headers: { 'x-job-token': this.job.token }, signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) { await res.body?.cancel(); return undefined; }
    if (!res.ok) throw new Error(`The approved picture could not be read: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async finish(end: { outcome: 'completed' | 'cancelled' | 'error'; error?: string; recording?: object; map?: object; scan?: object }): Promise<void> {
    clearInterval(this.timer);
    await this.flush();
    await this.post('finish', JSON.parse(this.redact(JSON.stringify({ ...end, error: end.error?.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').slice(0, 15_000) }))));
  }
  close(): void { clearInterval(this.timer); }

  private path(action: string): string { return `${this.url}/api/v1/runner/${this.job.id}/${action}`; }
  private post(action: string, body: unknown): Promise<any> {
    return request(this.path(action), { method: 'POST', headers: { 'content-type': 'application/json', 'x-job-token': this.job.token }, body: JSON.stringify(body) });
  }
}
