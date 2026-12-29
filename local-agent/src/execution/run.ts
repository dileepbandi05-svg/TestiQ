import { once } from 'node:events';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Reporter } from '../../../workers/browser-worker/src/api.js';
import { RunResults, testArguments } from '../../../workers/browser-worker/src/results.js';
import { maven } from '../discovery/java.js';
import { packageFile, playwrightCli, requireNode } from '../discovery/tools.js';
import type { AgentEvent, LocalRun } from '../protocol.js';
import { inside } from '../security/paths.js';
import { runJava } from './java.js';
import { start, stop } from './processes.js';

const REPORTER = join(__dirname, 'reporter.mjs');
interface End { outcome: 'completed' | 'cancelled' | 'error'; error?: string }
const active = new Map<string, Reporter>();

/** Runs tests of this computer and reports them to TEST IQ with the job's own token, like a worker does. */
export async function startRun(root: string, run: LocalRun, send: (event: AgentEvent) => void): Promise<void> {
  if (active.size) throw new Error('Tests are already running. Wait for them to end, or stop them.');
  const node = run.java ? '' : requireNode();
  const cli = run.java ? maven(root, [])[0] : playwrightCli(root);
  const files = run.files.map((f) => inside(root, f));
  if (!files.length) throw new Error('Choose at least one test.');
  const jobId = run.job.id;
  const reporter = new Reporter(run.serverUrl, run.job, [run.environment.password, ...Object.values(run.java?.secrets ?? {})]);
  active.set(jobId, reporter);
  void work().catch((e: unknown): End => {
    const error = e instanceof Error ? e.message : String(e);
    reporter.finish({ outcome: 'error', error }).catch(() => {});
    return { outcome: 'error', error: reporter.redact(error) };
  }).then((end) => {
    reporter.close();
    active.delete(jobId);
    send({ event: 'finished', jobId, ...end });
  });

  async function stopped(): Promise<End> {
    if (reporter.stop.signal.reason === 'lost') throw new Error('TEST IQ could not be reached, or it already ended this run.');
    await reporter.finish({ outcome: 'cancelled' });
    return { outcome: 'cancelled' };
  }
  async function work(): Promise<End> {
    const scratch = await mkdtemp(join(tmpdir(), 'qorvex-'));
    try {
      const log = reporter.log.bind(reporter);
      reporter.log = (stream, message) => { log(stream, message); send({ event: 'log', jobId, stream, message: reporter.redact(message) }); };
      reporter.log('system', `Running ${files.length} test ${files.length === 1 ? 'file' : 'files'} ${run.java ? 'with Rest Assured ' : ''}on this computer against ${run.environment.name} (${run.environment.baseUrl})`);
      if (run.java) {
        if (run.java.readOnly) reporter.log('system', 'This is production, and changes were not allowed for this run. Requests that change data are refused.');
        const problem = await runJava(root, run.files, run.java, run.environment, reporter, scratch, (result) => send({ event: 'result', jobId, result: JSON.parse(reporter.redact(JSON.stringify(result))) as typeof result }));
        if (reporter.stop.signal.aborted) return stopped();
        await reporter.finish({ outcome: 'completed', error: problem || undefined });
        return { outcome: 'completed', error: problem ? reporter.redact(problem) : undefined };
      }
      const child = start(node, [
        cli, ...testArguments(files, run.titles), `--reporter=${['line', 'html', ...(packageFile(root, 'allure-playwright', 'package.json') ? ['allure-playwright'] : []), REPORTER].join(',')}`, '--trace=on',
        ...(run.browsers ?? []).map((b) => `--project=${b}`), ...(run.headed ? ['--headed'] : []),
      ], root, {
        QORVEX_BASE_URL: run.environment.baseUrl, QORVEX_LOGIN_URL: run.environment.loginUrl ?? '', QORVEX_USERNAME: run.environment.username ?? '', QORVEX_PASSWORD: run.environment.password ?? '',
        QORVEX_ENVIRONMENT: run.environment.name, PLAYWRIGHT_HTML_OPEN: 'never',
      }, ['ignore', 'pipe', 'pipe', 'pipe']);
      const end = () => stop(child);
      reporter.stop.signal.addEventListener('abort', end, { once: true });
      if (reporter.stop.signal.aborted) end();

      const results = new RunResults(reporter, run.trace, (result, event) => send({
        event: 'result', jobId, result: JSON.parse(reporter.redact(JSON.stringify(result))) as typeof result, trace: event.attachments.find((a) => a.name === 'trace')?.path,
      }));
      const read = (stream: number, each: (line: string) => void) => once(createInterface({ input: child.stdio[stream] as NodeJS.ReadableStream }).on('line', each), 'close');
      const reading = [read(1, (line) => results.output('stdout', line)), read(2, (line) => results.output('stderr', line)), read(3, (line) => results.event(line))];
      const [code] = await once(child, 'exit') as [number | null];
      stop(child); // browsers a test left open would keep the pipes open
      await Promise.all(reading);
      if (reporter.stop.signal.aborted) return stopped();
      if (code && !results.ended.length) results.failure ||= 'Playwright could not run these tests. See the log.';
      let copies = 0;
      // Uploads work on copies: the password is masked in them, while the files of the project stay as they are.
      await results.collect(async (path) => {
        const copy = join(scratch, `copy-${copies++}${extname(path)}`);
        try { await copyFile(inside(root, path), copy); return copy; } catch { return undefined; }
      }, scratch);
      await reporter.finish({ outcome: 'completed', error: results.failure || undefined });
      return { outcome: 'completed', error: results.failure ? reporter.redact(results.failure) : undefined };
    } finally { await rm(scratch, { recursive: true, force: true }); }
  }
}

export function stopRun(jobId: string): boolean {
  const reporter = active.get(jobId);
  if (reporter && !reporter.stop.signal.aborted) reporter.stop.abort('cancelled');
  return !!reporter;
}
export const activeRuns = (): number => active.size;
