import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Job, Reporter } from '../api.js';
import { storeAllure } from '../reports.js';
import { killAll, run, workspace, writeProject } from '../sandbox.js';
import { mavenProblem } from './events.js';
import { followJava } from './follow.js';

const REPOSITORY = process.env['QORVEX_MAVEN_REPOSITORY'] ?? '/opt/m2';

/** Compiles the Java files of the job and runs them with Maven, TestNG and Rest Assured. Every request and every result is a real one. */
export async function runJavaTests(job: Job, reporter: Reporter): Promise<void> {
  const dir = await workspace(job.id);
  const { settings } = job;
  try {
    await writeProject(dir, job.files);
    const events = join(dir, 'project', 'events.jsonl');
    const tests = (settings.files as { run: boolean }[]).filter((f) => f.run).length;
    reporter.log('system', `Running ${settings.only ? `${settings.only.length} chosen tests` : `${tests} test ${tests === 1 ? 'class' : 'classes'}${settings.suite ? ` of the suite ${settings.suite}` : ''}`} with Rest Assured against ${job.environment.name} (${job.environment.baseUrl})`);
    if (settings.readOnly) reporter.log('system', 'This is production, and changes were not allowed for this run. Requests that change data are refused.');
    const home = join(dir, 'home');
    const child = run(dir, [
      '-o', '-B', '-ntp', 'test', `-Dsuite=${settings.suiteFile ? settings.suiteFile.replace(/^api\//, '') : 'suites/testiq-run.xml'}`,
      `-Dmaven.repo.local=${join(home, 'm2')}`, `-Dmaven.repo.local.tail=${REPOSITORY}`, '-Dmaven.repo.local.tail.ignoreAvailability=true', `-DargLine=-Xmx384m -Djava.io.tmpdir=${home}`,
    ], {
      JAVA_HOME: process.env['JAVA_HOME'], MAVEN_OPTS: `-Xmx256m -Djava.io.tmpdir=${home} -Duser.home=${home}`,
      QORVEX_BASE_URL: job.environment.baseUrl, QORVEX_USERNAME: job.environment.username, QORVEX_PASSWORD: job.environment.password, QORVEX_ENVIRONMENT: job.environment.name,
      QORVEX_SECRETS: JSON.stringify(job.secrets ?? {}), QORVEX_READ_ONLY: String(settings.readOnly !== false), QORVEX_EVENTS_FILE: events,
      ...(settings.only && { QORVEX_ONLY: JSON.stringify(settings.only) }),
    }, ['ignore', 'pipe', 'pipe'], 'mvn', 'api');
    const stop = () => { child.kill('SIGKILL'); void killAll(child); };
    reporter.stop.signal.addEventListener('abort', stop, { once: true });
    if (reporter.stop.signal.aborted) stop();

    const { code, results, said } = await followJava(child, events, dir, reporter, () => killAll(child));
    if (reporter.stop.signal.aborted) return;
    const failed = [...results.ended.values()].some((s) => s !== 'passed' && s !== 'skipped');
    // Without a failed test, an exit code means that something else went wrong.
    const error = code !== 0 && !failed ? mavenProblem(said) || `Maven ended with code ${code}. See the log.` : '';
    if (results.ended.size) await storeAllure(dir, join(dir, 'project', 'api', 'target', 'allure-results'), reporter);
    if (reporter.stop.signal.aborted) return;
    await reporter.finish({ outcome: 'completed', error: error || undefined });
  } finally {
    await killAll();
    await rm(dir, { recursive: true, force: true });
  }
}
