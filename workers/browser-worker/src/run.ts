import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Job, Reporter } from './api.js';
import { RunResults, testArguments } from './results.js';
import { blobFile, storeReports } from './reports.js';
import { APP, killAll, ownFile, run, workspace, writeProject } from './sandbox.js';

/** Runs the job's Playwright tests and reports every test, its output and its evidence. */
export async function runTests(job: Job, reporter: Reporter): Promise<void> {
  const dir = await workspace(job.id);
  const project = join(dir, 'project');
  try {
    await writeProject(dir, job.files);
    const files = (job.settings.files as { path: string; run: boolean }[]).filter((f) => f.run).map((f) => join(project, f.path));
    const titles = job.settings.titles as string[] | undefined;
    reporter.log('system', `Running ${files.length} test ${files.length === 1 ? 'file' : 'files'} against ${job.environment.name} (${job.environment.baseUrl}) in ${job.settings.configuration.browsers.join(', ')}`);
    const reports = (job.settings.reports ?? []) as string[];
    const child = run(dir, [
      join(APP, 'node_modules', '@playwright', 'test', 'cli.js'), ...testArguments(files, titles), `--reporter=line,${join(APP, 'dist', 'reporter.js')}${reports.length ? ',blob' : ''}`, '--trace=on',
    ], {
      QORVEX_BASE_URL: job.environment.baseUrl, QORVEX_LOGIN_URL: job.environment.loginUrl,
      QORVEX_USERNAME: job.environment.username, QORVEX_PASSWORD: job.environment.password,
      QORVEX_ENVIRONMENT: job.environment.name, PLAYWRIGHT_BLOB_OUTPUT_FILE: blobFile(dir),
    }, ['ignore', 'pipe', 'pipe', 'pipe']);
    const stop = () => { child.kill('SIGKILL'); };
    reporter.stop.signal.addEventListener('abort', stop, { once: true });
    if (reporter.stop.signal.aborted) stop();

    const results = new RunResults(reporter, job.settings.configuration.trace);
    const read = (stream: number, each: (line: string) => void) => once(createInterface({ input: child.stdio[stream] as NodeJS.ReadableStream }).on('line', each), 'close');
    const reading = [read(1, (line) => results.output('stdout', line)), read(2, (line) => results.output('stderr', line)), read(3, (line) => results.event(line))];
    const [code] = await once(child, 'exit') as [number | null];
    await killAll(child);
    await Promise.all(reading);
    if (reporter.stop.signal.aborted) return;
    if (code && !results.ended.length) results.failure ||= 'Playwright could not run these tests. See the log.';
    // Only now, when no script runs any more, are the files read.
    await results.collect((path) => ownFile(dir, path), dir);
    if (reports.length && results.ended.length) await storeReports(dir, reports, job.settings.configuration.trace, reporter);
    if (reporter.stop.signal.aborted) return;
    await reporter.finish({ outcome: 'completed', error: results.failure || undefined });
  } finally {
    await killAll();
    await rm(dir, { recursive: true, force: true });
  }
}
