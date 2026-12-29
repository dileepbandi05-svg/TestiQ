// Runs inside Playwright's process and writes one JSON line per event to file descriptor 3, or to a file while debugging in an editor.
import type { FullConfig, Reporter, Suite, TestCase, TestError, TestResult, TestStep } from '@playwright/test/reporter';
import { openSync, writeSync } from 'node:fs';
import { relative, sep } from 'node:path';

const portable = (path: string) => path.split(sep).join('/');
const target = process.env['QORVEX_EVENTS_FILE'] ? openSync(process.env['QORVEX_EVENTS_FILE'], 'a') : 3;
const send = (event: object) => {
  const line = Buffer.from(`${JSON.stringify(event)}\n`);
  for (let sent = 0; sent < line.length;) {
    try { sent += writeSync(target, line, sent); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EAGAIN') throw e; }
  }
};

export interface TestEvent {
  type: 'begin' | 'end'; key: string; file: string; title: string; browser: string; attempt: number; final: boolean; status: TestResult['status'];
  durationMs: number; errors: { message: string; stack: string; file?: string; line?: number }[];
  steps: { title: string; durationMs: number; error?: string }[];
  attachments: { name: string; path?: string; body?: string; contentType: string }[];
}
export type RunnerEvent = TestEvent | { type: 'error'; message: string };

/** The test file. A test of a keyword or feature file is declared in shared code, so its own location is not the test file. */
function fileOf(test: TestCase): string {
  let suite: Suite | undefined = test.parent;
  while (suite && suite.type !== 'file') suite = suite.parent;
  return suite?.location?.file ?? test.location.file;
}

export default class EventReporter implements Reporter {
  private root = '';
  onBegin(config: FullConfig, _suite: Suite): void { this.root = config.configFile ? config.configFile.replace(/[\\/][^\\/]+$/, '') : config.rootDir; }
  onTestBegin(test: TestCase, result: TestResult): void { send(this.event('begin', test, result)); }
  onTestEnd(test: TestCase, result: TestResult): void { send(this.event('end', test, result)); }
  onError(error: TestError): void { send({ type: 'error', message: error.stack ?? error.message ?? String(error.value) }); }
  printsToStdio(): boolean { return false; }

  private event(type: 'begin' | 'end', test: TestCase, result: TestResult): TestEvent {
    const [, browser = '', , ...titles] = test.titlePath();
    return {
      type, key: `${test.id}`, file: portable(relative(this.root, fileOf(test))), title: titles.join(' › '), browser, attempt: result.retry + 1,
      final: type === 'end' && (result.status === test.expectedStatus || result.retry >= test.retries || result.status === 'interrupted'),
      status: result.status === test.expectedStatus && test.expectedStatus === 'failed' ? 'passed' : result.status,
      durationMs: Math.round(result.duration),
      errors: result.errors.map((e) => ({
        message: e.message ?? e.value ?? '', stack: e.stack ?? '', file: e.location && portable(relative(this.root, e.location.file)), line: e.location?.line,
      })),
      steps: type === 'end' ? this.steps(result.steps) : [],
      attachments: type === 'end' ? result.attachments.map((a) => ({ name: a.name, path: a.path, body: a.body?.toString('base64'), contentType: a.contentType })) : [],
    };
  }
  /** What the test did, without Playwright's own set-up and clean-up. */
  private steps(steps: TestStep[]): TestEvent['steps'] {
    return steps.filter((s) => s.category !== 'hook' && s.category !== 'fixture').slice(0, 200)
      .map((s) => ({ title: s.title.slice(0, 500), durationMs: Math.round(s.duration), error: s.error?.message?.slice(0, 1000) }));
  }
}
