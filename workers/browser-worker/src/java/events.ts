import { createHash } from 'node:crypto';
import type { Reporter, Result } from '../api.js';

/** What the listener of the Java framework writes, one JSON object a line. */
interface Event { type: string; key: string; file: string; title: string; status: Result['status']; durationMs?: number; message?: string; stack?: string; steps?: Result['steps']; calls?: Result['calls']; evidence?: string; value?: string }
const STATUSES = ['running', 'passed', 'failed', 'timed_out', 'skipped'];
const METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Turns the events of a run into results. The test code is not trusted, so a line that does not fit is left out. */
export class JavaResults {
  readonly ended = new Map<string, Result['status']>();
  private rest = '';
  constructor(private readonly reporter: Pick<Reporter, 'hide' | 'result'>, private readonly evidence: (key: string, title: string, text: string) => void) {}

  /** Takes the next part of the file, which can end in the middle of a line. */
  read(part: string): void {
    const lines = (this.rest + part).split('\n');
    this.rest = lines.pop()!;
    for (const line of lines) {
      let e: Event;
      try { e = JSON.parse(line) as Event; } catch { continue; }
      if (e.type === 'hide' && typeof e.value === 'string' && e.value.length >= 3) this.reporter.hide(e.value);
      else if (['begin', 'end'].includes(e.type) && STATUSES.includes(e.status) && typeof e.key === 'string') this.result(e);
    }
  }

  private result(e: Event): void {
    const key = e.key.length <= 200 ? e.key : createHash('sha256').update(e.key).digest('hex');
    const title = String(e.title ?? '').slice(0, 1000);
    const steps = Array.isArray(e.steps) ? e.steps.slice(0, 500).map((s) => ({ title: String(s.title).slice(0, 2000), durationMs: whole(s.durationMs), ...(s.error && { error: String(s.error).slice(0, 5000) }) })) : undefined;
    const calls = Array.isArray(e.calls) ? e.calls.filter((c) => METHODS.includes(c.method) && /^\//.test(c.path) && c.status >= 100 && c.status < 600).slice(0, 1000).map((c) => ({ method: c.method, path: c.path.slice(0, 500), status: c.status, durationMs: whole(c.durationMs) })) : undefined;
    this.reporter.result({
      key, filePath: String(e.file ?? '').slice(0, 200), title, browser: 'API', status: e.status, attempts: 1, durationMs: whole(e.durationMs),
      ...(e.message && { errorMessage: String(e.message).slice(0, 15_000) }), ...(e.stack && { errorStack: String(e.stack).slice(0, 15_000) }), ...(steps && { steps }), ...(calls?.length && { calls }),
    });
    if (e.type !== 'end') return;
    this.ended.set(key, e.status);
    if (e.evidence) this.evidence(key, title, String(e.evidence));
  }
}
const whole = (n: unknown): number => Math.max(0, Math.round(Number(n) || 0));

/** What Maven says when nothing could run, without the folders of the worker. */
export function mavenProblem(output: string[]): string {
  const errors = output.filter((l) => l.startsWith('[ERROR]')).map((l) => l.slice(7).trim().replace(/^.*?\/(api\/src\/\S+?):\[(\d+),\d+\]/, '$1, line $2:'));
  const compile = errors.filter((l) => /^api\/\S+, line \d+:/.test(l) || /^\s*(?:symbol|location):/.test(l));
  if (compile.length) return `The Java files could not be compiled.\n${[...new Set(compile)].slice(0, 40).join('\n')}`;
  const testng = errors.find((l) => /is depending on|Cannot find class in classpath|DependencyResolution/.test(l));
  if (testng) return `TestNG refused this suite: ${testng}`;
  return errors.length ? `Maven could not run these tests.\n${errors.filter(Boolean).slice(0, 15).join('\n')}` : '';
}
