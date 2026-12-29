import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { suiteXml } from '../../../backend/src/api-framework/suite.js';
import type { Reporter, Result } from '../../../workers/browser-worker/src/api.js';
import { mavenProblem } from '../../../workers/browser-worker/src/java/events.js';
import { followJava } from '../../../workers/browser-worker/src/java/follow.js';
import { redactor } from '../../../workers/browser-worker/src/redact.js';
import { maven } from '../discovery/java.js';
import type { AgentEvent, JavaDebug, JavaPart, RunEnvironment } from '../protocol.js';
import { inside } from '../security/paths.js';
import { start, stop } from './processes.js';

const CLASS = /^api\/src\/test\/java\/(tests\/(?:\w+\/)*\w+Test)\.java$/;
/** The full class names of test files. */
function classes(root: string, files: string[]): string[] {
  return files.map((file) => {
    const name = CLASS.exec(file)?.[1];
    if (!name) throw new Error(`${file} is not a Java test class.`);
    inside(root, file);
    return name.replaceAll('/', '.');
  });
}

async function launch(root: string, files: string[], java: JavaPart, environment: RunEnvironment, scratch: string, more: string[] = []): Promise<{ child: ChildProcess; events: string }> {
  const suite = join(scratch, 'testiq-run.xml');
  const events = join(scratch, 'events.jsonl');
  await writeFile(suite, suiteXml(java.suite ?? 'run', java.threads, { group: java.suite, classes: classes(root, files) }));
  // Every run has a report of its own.
  await rm(join(root, 'api', 'target', 'allure-results'), { recursive: true, force: true });
  await mkdir(join(root, 'api', 'target'), { recursive: true });
  const [program, args] = maven(root, ['test', `-Dsuite=${suite}`, ...more]);
  return {
    events,
    child: start(program, args, join(root, 'api'), {
      QORVEX_BASE_URL: environment.baseUrl, QORVEX_USERNAME: environment.username ?? '', QORVEX_PASSWORD: environment.password ?? '', QORVEX_ENVIRONMENT: environment.name,
      QORVEX_SECRETS: JSON.stringify(java.secrets), QORVEX_READ_ONLY: String(java.readOnly !== false), QORVEX_EVENTS_FILE: events, QORVEX_ONLY: java.only ? JSON.stringify(java.only) : '',
    }),
  };
}

/** Runs Java API tests of this computer with its own Maven. Resolves to the reason why nothing could run, if there is one. */
export async function runJava(root: string, files: string[], java: JavaPart, environment: RunEnvironment, reporter: Reporter, scratch: string, onResult: (result: Result) => void): Promise<string> {
  const { child, events } = await launch(root, files, java, environment, scratch);
  const end = () => stop(child);
  reporter.stop.signal.addEventListener('abort', end, { once: true });
  if (reporter.stop.signal.aborted) end();
  const { code, results, said } = await followJava(child, events, scratch, reporter, end, onResult);
  const failed = [...results.ended.values()].some((s) => s !== 'passed' && s !== 'skipped');
  return code !== 0 && !failed ? mavenProblem(said) || `Maven ended with code ${code}. See the log.` : '';
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, 'close');
  return port;
}
/** A waiting Java program accepts the next connection after one that closes without a word. */
const answers = (port: number): Promise<boolean> => new Promise((resolve) => {
  const socket = connect(port, '127.0.0.1', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});

const debugging = new Map<string, ChildProcess>();
/** Starts tests that wait for a debugger. Nothing is reported to the server. */
export async function debugJava(root: string, run: JavaDebug, send: (event: AgentEvent) => void): Promise<{ started: true }> {
  if (debugging.size) throw new Error('Tests are already being debugged.');
  const scratch = await mkdtemp(join(tmpdir(), 'qorvex-'));
  const port = await freePort();
  let started: Awaited<ReturnType<typeof launch>>;
  try {
    started = await launch(root, run.files, { ...run.java, threads: 1 }, run.environment, scratch, [`-Dmaven.surefire.debug=-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:${port}`]);
  } catch (e) { await rm(scratch, { recursive: true, force: true }); throw e; }
  const { child, events } = started;
  debugging.set(run.id, child);
  const secrets = [run.environment.password, ...Object.values(run.java.secrets)];
  let redact = redactor(secrets);
  // Maven shows the line about the waiting debugger only at the end, so the port itself is asked.
  void (async () => {
    while (child.exitCode === null && child.signalCode === null) {
      if (await answers(port)) { send({ event: 'debugger', jobId: run.id, port }); return; }
      await new Promise((r) => { setTimeout(r, 300); });
    }
  })();
  void followJava(child, events, scratch, {
    hide: (v) => { secrets.push(v); redact = redactor(secrets); }, redact: (t) => redact(t), evidence: async () => {},
    log: (stream, message) => send({ event: 'log', jobId: run.id, stream, message: redact(message) }),
    result: (r) => send({ event: 'result', jobId: run.id, result: JSON.parse(redact(JSON.stringify(r))) as Result }),
  }, () => stop(child)).then(({ code, results, said }) => ({ outcome: 'completed' as const, error: code !== 0 && !results.ended.size ? mavenProblem(said) || undefined : undefined }), (e: Error) => ({ outcome: 'error' as const, error: e.message }))
    .then(async (end) => { debugging.delete(run.id); await rm(scratch, { recursive: true, force: true }); send({ event: 'finished', jobId: run.id, ...end }); });
  return { started: true };
}
export function stopDebug(id: string): boolean { const child = debugging.get(id); if (child) stop(child); return !!child; }
