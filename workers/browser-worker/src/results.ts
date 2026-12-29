import { readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { Reporter, Result } from './api.js';
import { missingLocator, recommend, snapshotElements } from './heal.js';
import { redactTrace } from './redact.js';
import type { RunnerEvent, TestEvent } from './reporter.js';

// Shared by the worker container and the local agent, so that both report a run in the same way.

const STATUS: Record<TestEvent['status'], Result['status']> = { passed: 'passed', failed: 'failed', timedOut: 'timed_out', skipped: 'skipped', interrupted: 'interrupted' };
const ACCEPTED = ['.png', '.jpg', '.jpeg', '.webp', '.webm', '.mp4', '.zip', '.txt', '.log', '.json', '.pdf', '.har'];
const strip = (text: string) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Arguments of `playwright test` for exactly these files (absolute paths) and, if given, these full titles. */
export function testArguments(files: string[], titles?: string[]): string[] {
  return ['test', ...files.map((f) => `^${f.split(/[\\/]/).map(escape).join('[\\\\/]')}$`), ...(titles ? ['--grep', `(${titles.map((t) => escape(t.replaceAll(' › ', ' '))).join('|')})( @\\S+)*$`] : [])]; // Playwright adds the tags to the title
}

/** Reads the events of our Playwright reporter and passes them on. */
export class RunResults {
  readonly ended: TestEvent[] = [];
  /** An error outside of any test, e.g. a syntax error. */
  failure = '';

  constructor(private readonly reporter: Reporter, private readonly keep: string, private readonly onResult?: (result: Result, event: TestEvent) => void) {}

  output(stream: 'stdout' | 'stderr', line: string): void {
    // Playwright's progress counter, which our own events replace.
    if (!/^\s*\[\d+\/\d+\]/.test(strip(line))) this.reporter.log(stream, line);
  }

  event(line: string): void {
    let event: RunnerEvent;
    try { event = JSON.parse(line) as RunnerEvent; } catch { return; }
    if (event.type === 'error') { this.failure ||= strip(event.message); return; }
    if (event.type === 'end') this.ended.push(event);
    const status = event.type === 'begin' || !event.final ? 'running' : STATUS[event.status];
    if (event.type === 'end') this.reporter.log('system', `${status === 'running' ? 'Retrying' : status.replace('_', ' ').replace(/^./, (c) => c.toUpperCase())}: ${event.title} (${event.browser}, ${event.durationMs} ms)`);
    const result = toResult(event, status);
    this.reporter.result(result);
    this.onResult?.(result, event);
  }

  /** Uploads the evidence. `own` gives a path this process may read and change, or nothing if the file is refused. */
  async collect(own: (path: string) => string | undefined | Promise<string | undefined>, scratch: string): Promise<void> {
    for (const event of this.ended) await collect(this.reporter, this.keep, own, scratch, event);
  }
}

function toResult(e: TestEvent, status: Result['status']): Result {
  const error = e.errors.map((x) => strip(x.message)).join('\n\n');
  return {
    key: `${e.browser}:${e.key}`.slice(0, 200), filePath: e.file.slice(0, 200), title: e.title.slice(0, 1000), browser: e.browser, status, attempts: e.attempt, durationMs: e.durationMs,
    errorMessage: error.slice(0, 15_000), errorStack: e.errors.map((x) => strip(x.stack)).join('\n\n').slice(0, 15_000),
    steps: e.steps.map((s) => ({ ...s, error: s.error && strip(s.error) })),
  };
}

async function collect(reporter: Reporter, trace: string, own: (path: string) => string | undefined | Promise<string | undefined>, scratch: string, event: TestEvent): Promise<void> {
  const failed = event.status !== 'passed' && event.status !== 'skipped';
  const keepTrace = trace === 'on' || (trace === 'retain-on-failure' && failed);
  const key = `${event.browser}:${event.key}`.slice(0, 200);
  const base = `${event.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 80)}-${event.browser}${event.attempt > 1 ? `-attempt-${event.attempt}` : ''}`;
  for (const [index, a] of event.attachments.entries()) {
    let path: string | undefined;
    if (a.path) path = await own(a.path);
    else if (a.body !== undefined) {
      path = join(scratch, `attachment-${index}`);
      await writeFile(path, Buffer.from(a.body, 'base64'), { flag: 'w' });
    }
    if (!path) { reporter.log('system', `Skipped the attachment ${a.name}: the file is missing or not part of this run.`); continue; }
    const extension = a.name === 'error-context' ? '.txt' : a.path ? extname(a.path).toLowerCase() : ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'application/json': '.json' }[a.contentType] ?? '.txt');
    if (!ACCEPTED.includes(extension)) { reporter.log('system', `Skipped the attachment ${a.name}: files of type ${extension} are not stored.`); continue; }
    try {
      if (a.name === 'trace') {
        browserLogs(await redactTrace(path, reporter.redact), reporter, event.browser);
        if (!keepTrace) continue;
      } else if (['.txt', '.log', '.json', '.har'].includes(extension)) {
        const text = await readFile(path, 'utf8');
        if (a.name === 'error-context') suggest(reporter, event, text);
        await writeFile(path, reporter.redact(text));
      }
      await reporter.evidence(path, `${a.name === 'error-context' ? 'page-content' : a.name.replace(/[^\p{L}\p{N}-]+/gu, '-').slice(0, 60)}-${base}${extension}`, key);
    } catch (e) {
      reporter.log('system', `Could not store ${a.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** Console messages and failed requests, taken from the trace. */
function browserLogs(entries: Record<string, Uint8Array>, reporter: Reporter, browser: string): void {
  for (const [name, data] of Object.entries(entries)) {
    if (!/\.(trace|network)$/.test(name)) continue;
    for (const line of Buffer.from(data).toString('utf8').split('\n')) {
      if (!line) continue;
      let e: any;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type === 'console') reporter.log('console', `${browser} ${e.messageType}: ${e.text}`);
      else if (e.type === 'event' && e.method === 'pageError') reporter.log('console', `${browser} page error: ${e.params?.error?.error?.message ?? ''}`);
      else if (e.type === 'resource-snapshot' && (e.snapshot?.response?.status >= 400 || e.snapshot?.response?._failureText)) {
        reporter.log('network', `${browser} ${e.snapshot.request.method} ${e.snapshot.request.url} ${e.snapshot.response._failureText ?? e.snapshot.response.status}`);
      }
    }
  }
}

function suggest(reporter: Reporter, event: TestEvent, pageContent: string): void {
  if (!event.final || event.status === 'passed') return;
  for (const error of event.errors) {
    const locator = missingLocator(strip(error.message));
    const candidates = locator ? recommend(locator, snapshotElements(pageContent)) : [];
    if (locator && candidates.length && error.file && error.line) {
      reporter.result({ ...toResult(event, STATUS[event.status]), locatorFailure: { file: error.file, line: error.line, locator, candidates } });
      return;
    }
  }
}
