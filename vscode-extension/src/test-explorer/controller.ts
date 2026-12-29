import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { FoundTest } from '../../../local-agent/src/protocol';
import { packageFile } from '../../../local-agent/src/discovery/tools';
import { testArguments } from '../../../workers/browser-worker/src/results';
import type { RunnerEvent } from '../../../workers/browser-worker/src/reporter';
import type { Agent } from '../services/agent';
import type { Api, JobDetail, Result, ServerFile } from '../services/api';
import { classOf, isFinal, type Runs, type Selection } from '../services/runs';
import { API_POM, CONFIG_FILE, isJava, type Workspace } from '../services/workspace';

const SEPARATOR = ' › ';

/** The editor's own test view: project, files, suites and test cases, with run and debug. */
export class TestExplorer {
  readonly controller = vscode.tests.createTestController('qorvex', 'TEST IQ');
  private readonly known = new WeakMap<vscode.TestItem, { file: string; title?: string }>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly context: vscode.ExtensionContext, private readonly api: Api, private readonly agent: Agent, private readonly workspace: Workspace, private readonly runs: Runs,
  ) {
    const { Run, Debug } = vscode.TestRunProfileKind;
    this.controller.createRunProfile('Run on this computer', Run, (request, token) => this.run(request, token, 'local'), true);
    this.controller.createRunProfile('Run with visible browser', Run, (request, token) => this.run(request, token, 'headed'));
    this.controller.createRunProfile('Run on TEST IQ server', Run, (request, token) => this.run(request, token, 'server'));
    this.controller.createRunProfile('Debug', Debug, (request, token) => this.debug(request, token), true);
    this.controller.refreshHandler = () => this.discover();
    context.subscriptions.push(this.controller, workspace.onFiles(() => this.discoverSoon()));
  }

  /** After a short pause, and only when the agent may run without asking. */
  discoverSoon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (this.workspace.folder && this.agent.mayStart(this.workspace.folder.fsPath)) this.discover().catch(() => {}); }, 800);
  }

  async discover(): Promise<void> {
    if (!this.workspace.folder || !await this.workspace.exists(CONFIG_FILE) && !await this.workspace.exists(API_POM)) { this.controller.items.replace([]); return; }
    const { tests, errors } = await this.agent.call(this.workspace.folder.fsPath, 'tests.discover', {});
    this.show(tests);
    if (errors.length) {
      const item = this.controller.createTestItem('error', 'Some tests could not be read');
      item.error = errors.join('\n\n');
      this.controller.items.add(item);
    }
  }

  private show(tests: FoundTest[]): void {
    const root = this.controller.createTestItem('project', this.workspace.project?.name ?? 'Tests', this.workspace.folder);
    for (const t of tests) {
      const uri = this.workspace.uri(t.file);
      let parent = this.child(root, t.file, isJava(t.file) ? classOf(t.file) : t.file, uri, { file: t.file });
      const titles = t.title.split(SEPARATOR);
      titles.forEach((title, n) => {
        parent = this.child(parent, `${t.file}\n${titles.slice(0, n + 1).join(SEPARATOR)}`, title, uri, { file: t.file, title: titles.slice(0, n + 1).join(SEPARATOR) });
      });
      parent.range = new vscode.Range(t.line - 1, 0, t.line - 1, 0);
      parent.tags = t.tags.map((tag) => new vscode.TestTag(tag));
      parent.description = t.tags.map((tag) => `@${tag}`).join(' ');
    }
    this.controller.items.replace(root.children.size ? [root] : []);
  }
  private child(parent: vscode.TestItem, id: string, label: string, uri: vscode.Uri, known: { file: string; title?: string }): vscode.TestItem {
    let item = parent.children.get(id);
    if (!item) { item = this.controller.createTestItem(id, label, uri); parent.children.add(item); this.known.set(item, known); }
    return item;
  }

  /** The test cases below these items. */
  private leaves(items: Iterable<vscode.TestItem>, exclude: readonly vscode.TestItem[] = []): vscode.TestItem[] {
    const out = new Map<string, vscode.TestItem>();
    const visit = (item: vscode.TestItem) => {
      if (exclude.includes(item)) return;
      if (item.children.size) item.children.forEach(visit); else if (this.known.get(item)?.title) out.set(item.id, item);
    };
    for (const item of items) visit(item);
    return [...out.values()];
  }
  private everything(): vscode.TestItem[] { const items: vscode.TestItem[] = []; this.controller.items.forEach((i) => items.push(i)); return this.leaves(items); }
  private select(leaves: vscode.TestItem[]): Selection {
    const chosen = leaves.map((l) => this.known.get(l)!);
    const files = [...new Set(chosen.map((c) => c.file))];
    const whole = this.everything().filter((l) => files.includes(this.known.get(l)!.file)).length === leaves.length;
    if (whole) return { files };
    return isJava(files[0]!) ? { files, only: chosen.map((c) => ({ class: classOf(c.file), title: c.title! })) } : { files, titles: [...new Set(chosen.map((c) => c.title!))] };
  }
  /** Browser tests and Java tests run with different tools, so they are separate runs. */
  private kinds(leaves: vscode.TestItem[]): vscode.TestItem[][] {
    const java = (l: vscode.TestItem) => isJava(this.known.get(l)!.file);
    return [leaves.filter((l) => !java(l)), leaves.filter(java)].filter((x) => x.length);
  }

  private async run(request: vscode.TestRunRequest, token: vscode.CancellationToken, how: 'local' | 'headed' | 'server'): Promise<void> {
    const leaves = request.include ? this.leaves(request.include, request.exclude) : this.leaves(this.everything(), request.exclude);
    for (const part of this.kinds(leaves)) if (!token.isCancellationRequested) await this.execute(this.select(part), how, request, token);
  }

  /** Runs a selection and shows it in the Testing view, whoever asked for it. */
  async execute(selection: Selection, how: 'local' | 'headed' | 'server', request = new vscode.TestRunRequest(), token?: vscode.CancellationToken): Promise<JobDetail | undefined> {
    const run = this.controller.createTestRun(request, undefined, true);
    const wanted = new Map(this.everything().flatMap((i) => {
      const { file, title } = this.known.get(i)!;
      return selection.files.includes(file) && (!selection.titles || selection.titles.includes(title!)) && (!selection.only || selection.only.some((o) => o.title === title && o.class === classOf(file))) && (!selection.suite || i.tags.some((t) => t.id === selection.suite)) ? [[`${file}\n${title}`, i]] : [];
    }));
    wanted.forEach((i) => run.enqueued(i));
    const failed = new Set<string>();
    const done = new Set<string>();
    const stop = [run.token, ...(token ? [token] : [])].map((t) => t.onCancellationRequested(() => void this.runs.stop()));
    const follow = {
      started: () => { if (run.token.isCancellationRequested || token?.isCancellationRequested) void this.runs.stop(); },
      log: (line: string) => run.appendOutput(`${line.replace(/\r?\n/g, '\r\n')}\r\n`),
      result: (r: Result) => {
        const key = `${r.filePath}\n${r.title}`;
        const item = wanted.get(key) ?? this.row(wanted, r, done);
        if (item) this.report(run, item, r, failed, done, key);
      },
    };
    try {
      const job = how === 'server' ? await this.runs.server(await this.onServer(selection), follow) : await this.runs.local(selection, how === 'headed' || vscode.workspace.getConfiguration('qorvex').get('headed', false), follow);
      // Whatever did not report a result has none. It must not look as if it had passed.
      for (const [key, item] of wanted) if (!done.has(key)) { if (job.status === 'cancelled' || selection.suite && !job.error) run.skipped(item); else run.errored(item, new vscode.TestMessage(job.error || 'This test did not run.')); }
      return job;
    } catch (e) {
      if (e instanceof vscode.CancellationError) return undefined;
      for (const [key, item] of wanted) if (!done.has(key)) run.errored(item, new vscode.TestMessage((e as Error).message));
      throw e;
    } finally { stop.forEach((s) => s.dispose()); run.end(); }
  }

  /** Java tests with data have a result for each row. Rows are known only once they ran. */
  private row(wanted: Map<string, vscode.TestItem>, r: Result, done: Set<string>): vscode.TestItem | undefined {
    if (!isJava(r.filePath)) return undefined;
    const parts = r.title.split(SEPARATOR);
    for (let n = parts.length - 1; n > 0; n--) {
      const key = `${r.filePath}\n${parts.slice(0, n).join(SEPARATOR)}`;
      const parent = wanted.get(key);
      if (!parent) continue;
      done.add(key);
      return this.child(parent, `${r.filePath}\n${r.title}`, parts.slice(n).join(SEPARATOR), parent.uri!, { file: r.filePath, title: r.title });
    }
    return undefined;
  }

  /** With several browsers a test failed if it failed in one of them. */
  private report(run: vscode.TestRun, item: vscode.TestItem, r: Result, failed: Set<string>, done: Set<string>, key: string): void {
    if (!isFinal(r.status)) { if (!done.has(key)) run.started(item); return; }
    done.add(key);
    r.steps.forEach((s) => run.appendOutput(`  ${s.error ? 'failed' : 'ok'}  ${s.title} (${s.durationMs} ms)\r\n`, undefined, item));
    r.calls?.forEach((c) => run.appendOutput(`  ${c.method} ${c.path}: ${c.status} (${c.durationMs} ms)\r\n`, undefined, item));
    if (r.status === 'failed' || r.status === 'timed_out') {
      failed.add(key);
      const message = new vscode.TestMessage(`${r.browser}: ${r.errorMessage || r.status}`);
      const line = isJava(r.filePath) ? new RegExp(`\\(${r.filePath.split('/').at(-1)!.replace('.', '\\.')}:(\\d+)()\\)`).exec(r.errorStack) : new RegExp(`${r.filePath.split('/').join('[\\\\/]').replace(/\./g, '\\.')}:(\\d+):(\\d+)`).exec(r.errorStack);
      message.location = item.uri && new vscode.Location(item.uri, line ? new vscode.Position(Number(line[1]) - 1, Math.max(0, Number(line[2]) - 1)) : item.range ?? new vscode.Position(0, 0));
      run.failed(item, message, r.durationMs);
    } else if (failed.has(key)) return;
    else if (r.status === 'passed') run.passed(item, r.durationMs);
    else if (r.status === 'skipped') run.skipped(item);
    else run.errored(item, new vscode.TestMessage('The test was interrupted.'));
  }

  /** The server runs its own copies, so a test must be there and be the same. */
  private async onServer(selection: Selection): Promise<{ scriptIds?: string[]; titles?: string[]; java?: true; tests?: Selection['only']; suite?: string }> {
    const { projectId } = this.runs.target();
    const { files } = await this.api.get<{ files: ServerFile[] }>(`projects/${projectId}/automation/project`);
    const local = await this.workspace.scripts();
    const different = this.workspace.compare(local, files).filter((d) => isJava(d.path) === isJava(selection.files[0]!));
    const java = isJava(selection.files[0]!);
    const missing = selection.files.filter((f) => !files.some((s) => s.path === f));
    if (missing.length || different.length) throw new Error(`Send your changes to the server first, so that it runs the same tests: ${[...new Set([...missing, ...different.map((d) => d.path)])].slice(0, 5).join(', ')}`);
    if (java && selection.only) return { java: true, tests: selection.only };
    return { ...(java && { java: true as const, suite: selection.suite }), scriptIds: selection.files.map((f) => files.find((s) => s.path === f)!.id), titles: selection.titles };
  }

  /** Java tests wait for the debugger of the Java extension. They send real requests, but no result goes to the server. */
  private async debugJava(leaves: vscode.TestItem[], request: vscode.TestRunRequest, token: vscode.CancellationToken): Promise<void> {
    if (!vscode.extensions.getExtension('vscjava.vscode-java-debug')) {
      const show = 'Show Extension';
      if (await vscode.window.showErrorMessage('TEST IQ: Debugging Java tests needs the extension "Debugger for Java".', show) === show) await vscode.commands.executeCommand('workbench.extensions.search', 'vscjava.vscode-java-debug');
      return;
    }
    const folder = this.workspace.requireFolder().fsPath;
    const selection = this.select(leaves);
    const { java, environment } = await this.runs.java(selection);
    const run = this.controller.createTestRun(request, undefined, false);
    const id = randomUUID();
    const wanted = new Map(leaves.map((l) => { const k = this.known.get(l)!; return [`${k.file}\n${k.title}`, l]; }));
    const [failed, done] = [new Set<string>(), new Set<string>()];
    leaves.forEach((l) => run.enqueued(l));
    let session: vscode.DebugSession | undefined;
    const name = `TEST IQ: ${leaves.length === 1 ? leaves[0]!.label : `${leaves.length} tests`}`;
    const listeners: vscode.Disposable[] = [vscode.debug.onDidStartDebugSession((s) => { if (s.name === name) session = s; }), token.onCancellationRequested(() => void this.agent.call(folder, 'run.stop', { jobId: id }))];
    let problem: string | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        listeners.push(this.agent.onLost(() => reject(new Error('The local agent stopped during the run.'))), this.agent.onEvent((e) => {
          if (!('jobId' in e) || e.jobId !== id) return;
          if (e.event === 'log') run.appendOutput(`${e.message.replace(/\r?\n/g, '\r\n')}\r\n`);
          else if (e.event === 'finished') { problem = e.error; resolve(); }
          else if (e.event === 'debugger') {
            void vscode.debug.startDebugging(this.workspace.root, { type: 'java', request: 'attach', name, hostName: '127.0.0.1', port: e.port }, { testRun: run }).then((ok) => { if (!ok) void this.agent.call(folder, 'run.stop', { jobId: id }); });
          } else {
            const r = e.result as Result;
            const key = `${r.filePath}\n${r.title}`;
            const item = wanted.get(key) ?? this.row(wanted, r, done);
            if (item) this.report(run, item, r, failed, done, key);
          }
        }));
        this.agent.call(folder, 'java.debug', { id, files: selection.files, java, environment }).catch(reject);
      });
      for (const [key, item] of wanted) if (!done.has(key)) { if (problem) run.errored(item, new vscode.TestMessage(problem)); else run.skipped(item); }
    } finally { listeners.forEach((l) => l.dispose()); if (session) void vscode.debug.stopDebugging(session); run.end(); }
  }

  /** Runs in the editor's debugger with breakpoints, pause and single steps. Stays on this computer. */
  private async debug(request: vscode.TestRunRequest, token: vscode.CancellationToken): Promise<void> {
    const leaves = this.leaves(request.include ?? this.everything(), request.exclude);
    const java = leaves.filter((l) => isJava(this.known.get(l)!.file));
    if (java.length && java.length < leaves.length) throw new Error('Debug browser tests and Java tests one after the other.');
    if (java.length) { await this.debugJava(java, request, token); return; }
    if (!leaves.length) return;
    const folder = this.workspace.requireFolder().fsPath;
    const cli = packageFile(folder, '@playwright/test', 'cli.js');
    if (!cli) throw new Error('Playwright is not installed in this test project. Run "TEST IQ: Set Up Playwright Project".');
    const account = await this.runs.credentials(this.runs.target().environment);
    const selection = this.select(leaves);
    const browser = vscode.workspace.getConfiguration('qorvex').get<string[]>('browsers', [])[0] ?? this.workspace.configuration?.browsers[0] ?? 'chromium';
    const run = this.controller.createTestRun(request, undefined, false);
    const dir = await mkdtemp(join(tmpdir(), 'qorvex-debug-'));
    const events = join(dir, 'events.jsonl');
    const name = `TEST IQ: ${leaves.length === 1 ? leaves[0]!.label : `${leaves.length} tests`}`;
    const wanted = new Map(leaves.map((l) => { const k = this.known.get(l)!; return [`${k.file}\n${k.title}`, l]; }));
    const failed = new Set<string>();
    const done = new Set<string>();
    leaves.forEach((l) => run.enqueued(l));
    let read = 0;
    const update = async () => {
      const lines = (await readFile(events, 'utf8').catch(() => '')).split('\n').slice(0, -1);
      for (const line of lines.slice(read)) {
        const e = JSON.parse(line) as RunnerEvent;
        if (e.type === 'error') { run.appendOutput(`${e.message.replace(/\r?\n/g, '\r\n')}\r\n`); continue; }
        const key = `${e.file}\n${e.title}`;
        const item = wanted.get(key);
        if (item) this.report(run, item, {
          filePath: e.file, title: e.title, browser: e.browser, attempts: e.attempt, durationMs: e.durationMs, steps: e.steps,
          status: e.type === 'begin' || !e.final ? 'running' : e.status === 'timedOut' ? 'timed_out' : e.status,
          errorMessage: e.errors.map((x) => x.message).join('\n\n').replace(/\u001b\[[0-9;]*m/g, ''), errorStack: e.errors.map((x) => x.stack).join('\n'),
        }, failed, done, key);
      }
      read = lines.length;
    };
    const timer = setInterval(() => void update(), 500);
    try {
      let session: vscode.DebugSession | undefined;
      const ended = new Promise<void>((resolve) => {
        const begin = vscode.debug.onDidStartDebugSession((s) => { if (s.name === name && !s.parentSession) session = s; });
        const end = vscode.debug.onDidTerminateDebugSession((s) => { if (s === session) { begin.dispose(); end.dispose(); resolve(); } });
      });
      token.onCancellationRequested(() => void vscode.debug.stopDebugging(session));
      const started = await vscode.debug.startDebugging(this.workspace.root, {
        type: 'node', request: 'launch', name, program: cli, cwd: folder, console: 'internalConsole', skipFiles: ['<node_internals>/**', '**/node_modules/**'], internalConsoleOptions: 'neverOpen',
        args: [...testArguments(selection.files.map((f) => join(folder, ...f.split('/'))), selection.titles), '--headed', '--workers=1', '--timeout=0', '--retries=0', `--project=${browser}`, `--reporter=line,${this.context.asAbsolutePath('dist/reporter.mjs')}`],
        env: {
          QORVEX_EVENTS_FILE: events, QORVEX_ENVIRONMENT: account.name, QORVEX_BASE_URL: account.baseUrl, QORVEX_LOGIN_URL: account.loginUrl ?? '', QORVEX_USERNAME: account.username ?? '', QORVEX_PASSWORD: account.password ?? '',
        },
      }, { testRun: run });
      if (started) await ended;
      await update();
      leaves.forEach((l) => { const k = this.known.get(l)!; if (!done.has(`${k.file}\n${k.title}`)) run.skipped(l); });
    } finally { clearInterval(timer); run.end(); await rm(dir, { recursive: true, force: true }); }
  }
}
