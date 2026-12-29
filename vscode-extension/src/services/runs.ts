import * as vscode from 'vscode';
import type { AgentEvent, Browser, JavaPart, LocalRun, RunEnvironment } from '../../../local-agent/src/protocol';
import { requireTools } from '../api-automation/setup';
import type { Agent } from './agent';
import type { Api, Environment, Job, JobDetail, Result } from './api';
import { API_POM, CONFIG_FILE, isJava, type Workspace } from './workspace';

export interface Selection {
  files: string[]; titles?: string[]; kind?: string;
  /** For Java: single tests of these classes, or only the tests of one suite. */
  only?: { class: string; title: string }[]; suite?: string;
}
export const classOf = (path: string): string => path.replace(/^api\/src\/test\/java\/|\.java$/g, '').replaceAll('/', '.');
/** What a run tells while it goes on. */
export interface Follower {
  started?(job: { id: string }): void;
  result(result: Result): void;
  log(line: string): void;
}
export class Cancelled extends vscode.CancellationError {}
const FINAL = ['passed', 'failed', 'timed_out', 'skipped', 'interrupted'];

/** Starts tests through the server's job service, on this computer or on a worker, and follows them. */
export class Runs {
  /** The job that is running now, if this editor started it. */
  current?: { id: string; projectId: string; local: boolean };
  /** Traces of the last run on this computer. */
  readonly traces = new Map<string, string>();
  last?: Job;
  private readonly changed = new vscode.EventEmitter<Job | undefined>();
  readonly onChange = this.changed.event;
  /** Runs that were followed here. Their end is told where they were started, so no notification pops up as well. */
  readonly followed = new Set<string>();

  constructor(private readonly api: Api, private readonly agent: Agent, private readonly workspace: Workspace, private readonly secrets: vscode.SecretStorage, private readonly output: vscode.OutputChannel) {}

  target(): { projectId: string; environment: Environment } {
    const { project, environment } = this.workspace;
    if (!project) throw new Error('Select a project first, with "TEST IQ: Select Project".');
    if (!environment) throw new Error('Select an environment first, with "TEST IQ: Select Environment".');
    return { projectId: project.id, environment };
  }

  /** The account, secrets and limits for Java tests on this computer. */
  async java(selection: Selection): Promise<{ java: JavaPart; environment: RunEnvironment; confirm: { confirmProduction?: true; allowChanges?: boolean } }> {
    const { environment } = this.target();
    const account = await this.credentials(environment);
    const secrets = await this.apiSecrets(environment);
    const confirm = await confirmApiProduction(environment);
    const threads = Number(/thread-count="(\d+)"/.exec(await this.workspace.read('api/suites/all.xml') ?? '')?.[1] ?? 4);
    return { confirm, environment: account, java: { suite: selection.suite ?? null, only: selection.only, threads, secrets, readOnly: environment.kind === 'production' && !confirm.allowChanges } };
  }

  /** Secrets that the Java files use by name. The server never hands out what it stores, so they are typed once per computer. */
  private async apiSecrets(environment: Environment, askAgain = false): Promise<Record<string, string>> {
    const names = (await this.api.get<{ environmentId: string; name: string }[]>(`projects/${this.target().projectId}/services/secrets`)).filter((s) => s.environmentId === environment.id).map((s) => s.name);
    const files = (await this.workspace.scripts()).filter((f) => isJava(f.path) && !f.path.includes('/framework/'));
    const used = names.filter((n) => files.some((f) => f.content.includes(n)));
    const key = `qorvex.apiSecrets.${environment.id}`;
    const known = askAgain ? {} : JSON.parse(await this.secrets.get(key) ?? '{}') as Record<string, string>;
    for (const name of used.filter((n) => !(n in known))) {
      const value = await vscode.window.showInputBox({ title: `Secret ${name} of ${environment.name}`, prompt: 'For runs on this computer. It stays in this editor\'s secret storage.', password: true, ignoreFocusOut: true });
      if (value === undefined) throw new Cancelled();
      known[name] = value;
    }
    await this.secrets.store(key, JSON.stringify(known));
    return Object.fromEntries(used.map((n) => [n, known[n]!]));
  }
  async changeAccount(): Promise<void> {
    const { environment } = this.target();
    await this.credentials(environment, true);
    if (await this.workspace.exists(API_POM)) await this.apiSecrets(environment, true);
  }

  async local(selection: Selection, headed: boolean, follow: Follower): Promise<JobDetail> {
    if (isJava(selection.files[0]!)) return this.localJava(selection, follow);
    const { projectId, environment } = this.target();
    const folder = this.workspace.requireFolder().fsPath;
    const credentials = await this.credentials(environment);
    const confirm = await confirmProduction(environment);
    const configuration = this.workspace.configuration;
    await this.agent.call(folder, 'environment.check', {}); // pairs first, so that no job starts without an agent
    const job = await this.api.send<{ id: string; token: string }>('POST', `projects/${projectId}/jobs/runs`, {
      runner: 'local', origin: 'editor', environmentId: environment.id, configurationId: configuration?.id, kind: selection.kind, titles: selection.titles,
      localFiles: await this.workspace.runFiles(new Set(selection.files)), ...confirm,
    });
    return this.onAgent(folder, projectId, job, {
      serverUrl: this.api.url, job, files: selection.files, titles: selection.titles, headed, trace: configuration?.trace ?? 'retain-on-failure',
      browsers: vscode.workspace.getConfiguration('qorvex').get<Browser[]>('browsers', []), environment: credentials,
    }, follow);
  }

  private async localJava(selection: Selection, follow: Follower): Promise<JobDetail> {
    const { projectId, environment } = this.target();
    const folder = this.workspace.requireFolder().fsPath;
    requireTools(await this.agent.call(folder, 'environment.check', {}));
    const { java, environment: account, confirm } = await this.java(selection);
    const job = await this.api.send<{ id: string; token: string }>('POST', `projects/${projectId}/api-automation/runs`, {
      runner: 'local', origin: 'editor', environmentId: environment.id, suite: selection.suite, tests: selection.only, localFiles: await this.workspace.runFiles(new Set(selection.files), true), ...confirm,
    });
    return this.onAgent(folder, projectId, job, { serverUrl: this.api.url, job, files: selection.files, java, headed: false, trace: 'off', environment: account }, follow);
  }

  private onAgent(folder: string, projectId: string, job: { id: string; token: string }, run: LocalRun, follow: Follower): Promise<JobDetail> {
    this.traces.clear();
    return this.track({ id: job.id, projectId, local: true }, follow, (seen, finished, failed) => {
      const listen = this.agent.onEvent((e: AgentEvent) => {
        if (!('jobId' in e) || e.jobId !== job.id) return;
        if (e.event === 'log') follow.log(e.message);
        else if (e.event === 'finished') { if (e.error) follow.log(e.error); finished(); }
        else if (e.event === 'result') { if (e.trace) this.traces.set(`${e.result.title} (${e.result.browser})`, e.trace); seen(e.result as Result); }
      });
      const lost = this.agent.onLost(() => failed(new Error('The local agent stopped during the run.')));
      this.agent.call(folder, 'run.start', run).catch(failed);
      return () => { listen.dispose(); lost.dispose(); };
    });
  }

  async server(selection: { scriptIds?: string[]; tag?: string; titles?: string[]; java?: true; suite?: string; tests?: Selection['only'] }, follow: Follower): Promise<JobDetail> {
    const { projectId, environment } = this.target();
    const { java, ...what } = selection;
    const job = java ? await this.api.send<{ id: string }>('POST', `projects/${projectId}/api-automation/runs`, { origin: 'editor', environmentId: environment.id, ...what, ...await confirmApiProduction(environment) }) : await this.api.send<{ id: string }>('POST', `projects/${projectId}/jobs/runs`, {
      origin: 'editor', environmentId: environment.id, configurationId: this.workspace.configuration?.id, ...selection, ...await confirmProduction(environment),
    });
    return this.track({ id: job.id, projectId, local: false }, follow, (seen, finished, failed) => {
      let line = 0;
      let stopped = false;
      let misses = 0;
      const poll = async (): Promise<void> => {
        try {
          const now = await this.api.get<JobDetail>(`projects/${projectId}/jobs/${job.id}`);
          const lines = await this.api.get<{ id: number; message: string }[]>(`projects/${projectId}/jobs/${job.id}/logs?after=${line}`);
          for (const l of lines) { line = l.id; follow.log(l.message); }
          now.results.forEach(seen);
          misses = 0;
          if (now.finishedAt) { if (now.error) follow.log(now.error); finished(); return; }
        } catch (e) {
          if (++misses > 10) { failed(e as Error); return; } // a short outage does not end the run on the server
        }
        if (!stopped) setTimeout(() => void poll(), 1000);
      };
      void poll();
      return () => { stopped = true; };
    });
  }

  async stop(): Promise<void> {
    const job = this.current;
    if (!job) return;
    await this.api.send('POST', `projects/${job.projectId}/jobs/${job.id}/cancel`);
    if (job.local) await this.agent.call(this.workspace.requireFolder().fsPath, 'run.stop', { jobId: job.id });
  }

  private async track(
    job: NonNullable<Runs['current']>, follow: Follower, listen: (seen: (r: Result) => void, finished: () => void, failed: (e: Error) => void) => () => void,
  ): Promise<JobDetail> {
    if (this.current) throw new Error('Tests are already running. Wait for them to end, or stop them.');
    this.current = job; this.followed.add(job.id);
    this.changed.fire(undefined);
    void vscode.commands.executeCommand('setContext', 'qorvex.running', true);
    follow.started?.(job);
    const told = new Map<string, string>();
    let end = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        end = listen((r) => {
          const key = `${r.filePath}\n${r.title}\n${r.browser}`;
          const now = `${r.status} ${r.attempts}`;
          if (told.get(key) !== now) { told.set(key, now); follow.result(r); }
        }, resolve, reject);
      });
    } finally {
      end();
      this.current = undefined;
      void vscode.commands.executeCommand('setContext', 'qorvex.running', false);
      this.changed.fire(undefined);
    }
    const detail = await this.api.get<JobDetail>(`projects/${job.projectId}/jobs/${job.id}`);
    this.last = detail;
    this.output.appendLine(`JOB-${detail.number} ${detail.status}: ${detail.passed} passed, ${detail.failed} failed, ${detail.skipped} skipped`);
    this.changed.fire(detail);
    return detail;
  }

  /** The test account for runs on this computer. The server never hands out the stored password. */
  async credentials(environment: Environment, askAgain = false): Promise<RunEnvironment> {
    const base = { name: environment.name, baseUrl: environment.baseUrl, loginUrl: environment.loginUrl };
    if (!environment.authUsername && !askAgain) return { ...base, username: null, password: null };
    const key = `qorvex.account.${environment.id}`;
    const saved = askAgain ? undefined : await this.secrets.get(key);
    if (saved) return { ...base, ...JSON.parse(saved) as { username: string; password: string } };
    const username = await vscode.window.showInputBox({ title: `Test account for ${environment.name}`, prompt: 'User name for runs on this computer', value: environment.authUsername ?? '', ignoreFocusOut: true });
    if (username === undefined) throw new Cancelled();
    const password = await vscode.window.showInputBox({ title: `Test account for ${environment.name}`, prompt: `Password of ${username}. It stays in this editor's secret storage.`, password: true, ignoreFocusOut: true });
    if (password === undefined) throw new Cancelled();
    await this.secrets.store(key, JSON.stringify({ username, password }));
    return { ...base, username, password };
  }

  /** Files whose tests carry the tag on the server or in the code. Tests that carry it only in the code run alone. */
  async tagged(tag: string): Promise<Selection> {
    const folder = this.workspace.requireFolder().fsPath;
    const { projectId } = this.target();
    const [{ files }, found] = await Promise.all([
      this.api.get<{ files: { path: string; tags: string[] }[] }>(`projects/${projectId}/automation/project`), this.agent.call(folder, 'tests.discover', {}),
    ]);
    if (found.errors.length && !found.tests.length) throw new Error(found.errors[0]);
    const whole = new Set(files.filter((f) => f.tags.includes(tag)).map((f) => f.path));
    const tests = found.tests.filter((t) => t.engine === 'playwright' && (whole.has(t.file) || t.tags.includes(tag)));
    if (!tests.length) throw new Error(`No test has the tag ${tag}. Add it to a script in the dashboard, or write { tag: '@${tag}' } in the test.`);
    const everything = found.tests.filter((t) => tests.some((x) => x.file === t.file)).length === tests.length;
    return { files: [...new Set(tests.map((t) => t.file))], titles: everything ? undefined : [...new Set(tests.map((t) => t.title))], kind: tag };
  }
  /** Java tests of a suite, or all of them. */
  async apiSuite(suite?: string): Promise<Selection> {
    const { tests } = await this.agent.call(this.workspace.requireFolder().fsPath, 'tests.discover', {});
    const files = [...new Set(tests.filter((t) => t.engine === 'java' && (!suite || t.tags.includes(suite))).map((t) => t.file))];
    if (!files.length) throw new Error(suite ? `No Java test belongs to the suite ${suite}. Write groups = {"${suite}"} in its @Test.` : 'This folder has no Java API tests yet.');
    return { files, suite, kind: suite };
  }
  async all(): Promise<Selection> {
    const files = (await this.workspace.scripts()).map((f) => f.path).filter((p) => p.endsWith('.spec.ts'));
    if (!files.length) throw new Error('This folder has no tests yet.');
    return { files };
  }
  async requireApi(): Promise<void> {
    if (!await this.workspace.exists(API_POM)) throw new Error('This folder has no API tests yet. Run "TEST IQ: Set Up API Tests".');
  }
  async requireProject(): Promise<void> {
    if (!await this.workspace.exists(CONFIG_FILE)) throw new Error('This folder has no Playwright project yet. Run "TEST IQ: Set Up Playwright Project".');
  }
}

export async function confirmProduction(environment: Environment): Promise<{ confirmProduction?: true }> {
  if (environment.kind !== 'production') return {};
  const yes = 'Run Against Production';
  const answer = await vscode.window.showWarningMessage(`${environment.name} is a production environment.`, { modal: true, detail: `The tests will act on ${environment.baseUrl}.` }, yes);
  if (answer !== yes) throw new Cancelled();
  return { confirmProduction: true };
}
/** The production question for API tests. Requests that change data need a decision of their own. */
export async function confirmApiProduction(environment: Environment): Promise<{ confirmProduction?: true; allowChanges?: boolean }> {
  if (environment.kind !== 'production') return {};
  const [read, change] = ['Refuse Changes', 'Allow Changes to Real Data'];
  const answer = await vscode.window.showWarningMessage(`${environment.name} is a production environment.`, { modal: true, detail: `The requests go to ${environment.baseUrl}. POST, PUT, PATCH and DELETE change real data. They are refused unless you allow them for this run.` }, read!, change!);
  if (!answer) throw new Cancelled();
  if (answer === change) {
    const typed = await vscode.window.showInputBox({ title: 'Allow changes to real data', prompt: `Type ${environment.name} to allow them for this run`, ignoreFocusOut: true });
    if (typed !== environment.name) throw new Cancelled();
  }
  return { confirmProduction: true, allowChanges: answer === change };
}
export const isFinal = (status: string): boolean => FINAL.includes(status);
