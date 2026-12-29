import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { record, stopRecording } from './browser/recorder.js';
import { showReport, showTrace } from './browser/viewers.js';
import { AgentServer, type Handler } from './communication/server.js';
import { maven } from './discovery/java.js';
import { discover } from './discovery/tests.js';
import { checkEnvironment, npmCli, playwrightCli, requireNode, VERSION } from './discovery/tools.js';
import { debugJava, stopDebug } from './execution/java.js';
import { finish, start, stopAll } from './execution/processes.js';
import { activeRuns, startRun, stopRun } from './execution/run.js';
import type { Action, Actions, Browser, Greeting } from './protocol.js';
import { inside } from './security/paths.js';

// Usage: node agent.cjs <test project folder>. The editor starts it and reads port and key from its first line.
const root = process.argv[2] ?? '';
if (!existsSync(root) || !statSync(root).isDirectory()) { console.error('Usage: agent <test project folder>'); process.exit(2); }
const BROWSERS: Browser[] = ['chromium', 'firefox', 'webkit'];

/** Without an editor the agent finishes a running test run and ends. */
function gone(): void {
  stopRecording();
  setInterval(() => { if (!activeRuns()) { stopAll(); process.exit(0); } }, 500);
}

const actions: { [A in Action]: (params: Actions[A]['params']) => Promise<Actions[A]['result']> } = {
  'environment.check': () => checkEnvironment(root),
  'project.install': async () => {
    const npm = npmCli();
    if (!npm) throw new Error('npm was not found. Install Node.js 20 or newer from nodejs.org.');
    return installed(await finish(start(requireNode(), [npm, 'install', '--no-fund', '--no-audit'], root), output));
  },
  'browsers.install': async ({ browsers }) => {
    if (!browsers.length || !browsers.every((b) => BROWSERS.includes(b))) throw new Error('Unknown browser.');
    return installed(await finish(start(requireNode(), [playwrightCli(root), 'install', ...browsers], root), output, 30));
  },
  'tests.discover': () => discover(root),
  'java.prepare': async () => { const [program, args] = maven(root, ['test-compile']); return installed(await finish(start(program, args, join(root, 'api')), output, 30)); },
  'java.debug': (run) => debugJava(root, run, (event) => server.send(event)),
  'run.start': async (run) => { await startRun(root, run, (event) => server.send(event)); return { started: true }; },
  'run.stop': async ({ jobId }) => ({ stopping: stopRun(jobId) || stopDebug(jobId) }),
  'record.start': ({ url, environment }) => record(root, url, environment),
  'record.stop': async () => ({ stopping: stopRecording() }),
  'trace.show': async ({ path }) => { showTrace(root, inside(root, path)); return { opened: true }; },
  'report.show': async ({ kind }) => ({ opened: true, url: await showReport(root, kind) }),
};
const output = (message: string) => server.send({ event: 'output', message });
function installed(end: { code: number | null; out: string; err: string }): { output: string } {
  if (end.code !== 0) throw new Error((end.err || end.out).trim().slice(-2000) || 'The installation failed.');
  return { output: end.out.slice(-2000) };
}

const server = new AgentServer(new Map(Object.entries(actions) as [string, Handler][]), gone);
void server.listen().then(() => {
  console.log(JSON.stringify({ port: server.port, key: server.key, version: VERSION } satisfies Greeting));
  // An editor that never connects has crashed.
  setTimeout(() => { if (!server.paired) process.exit(0); }, 30_000);
});
process.stdout.on('error', () => {});
