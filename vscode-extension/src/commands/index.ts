import { basename, join } from 'node:path';
import { hostname } from 'node:os';
import * as vscode from 'vscode';
import type { Browser } from '../../../local-agent/src/protocol';
import type { Analysis } from '../ai/answers';
import { Assistant } from '../ai/assistant';
import { type ApiSetup, starter, SUITES } from '../api-automation/setup';
import type { Agent } from '../services/agent';
import type { News, Sync } from '../services/sync';
import type { Api, Configuration, Environment, Evidence, Job, JobDetail, Page, Project, ServerFile, StoredResult } from '../services/api';
import { classOf, type Runs, type Selection } from '../services/runs';
import type { Session } from '../services/session';
import { API_POM, isJava, isTest, type Workspace } from '../services/workspace';
import type { TestExplorer } from '../test-explorer/controller';
import type { Node } from '../views/trees';
import type { ProjectSetup } from '../web-automation/setup';

export interface Me { displayName: string; role: string; permissions: string[] }
export interface Services {
  context: vscode.ExtensionContext; session: Session; api: Api; agent: Agent; workspace: Workspace; runs: Runs; tests: TestExplorer; setup: ProjectSetup; apiSetup: ApiSetup; sync: Sync; output: vscode.OutputChannel; assistant?: Assistant;
  me?: Me; refresh: () => void;
}

/** Registers this editor with the server and reads who is signed in. */
export async function welcome(s: Services): Promise<void> {
  await s.api.send('POST', 'editors', {
    editor: vscode.env.appName, editorVersion: vscode.version, extensionVersion: (s.context.extension.packageJSON as { version: string }).version, deviceName: hostname().slice(0, 100) || 'computer', platform: `${process.platform} ${process.arch}`,
  });
  s.me = await s.api.get<Me>('me');
  s.session.announce();
}

export function registerCommands(s: Services): void {
  const { session, api, agent, workspace, runs, tests, setup, apiSetup, output, sync } = s;
  const folder = () => workspace.requireFolder().fsPath;
  const project = (): Project => { if (!workspace.project) throw new Error('Select a project first, with "TEST IQ: Select Project".'); return workspace.project; };
  const register = (name: string, work: (...args: any[]) => Promise<unknown>) => s.context.subscriptions.push(vscode.commands.registerCommand(`qorvex.${name}`, async (...args: unknown[]) => {
    try { return await work(...args); } catch (e) {
      if (e instanceof vscode.CancellationError) return undefined;
      const message = (e as Error).message;
      output.appendLine(`Error: ${message}`);
      void vscode.window.showErrorMessage(`TEST IQ: ${message.split('\n')[0]}`, ...(message.includes('\n') ? ['Show Details'] : [])).then((a) => { if (a) output.show(); });
      return undefined;
    }
  }));
  const allowed = (permission: string) => { if (!s.me?.permissions.includes(permission)) throw new Error('Your role does not allow this action.'); };

  register('connect', async () => {
    const settings = vscode.workspace.getConfiguration('qorvex');
    const typed = await vscode.window.showInputBox({
      title: 'Connect to TEST IQ', prompt: 'Address of your server', value: settings.get('serverUrl', ''), ignoreFocusOut: true,
      validateInput: (v) => { try { return /^https?:$/.test(new URL(v).protocol) ? undefined : 'Use an address that starts with http:// or https://'; } catch { return 'Use an address such as http://localhost:8080'; } },
    });
    if (!typed) return;
    const url = typed.replace(/\/+$/, '');
    const { protocol, hostname: host } = new URL(url);
    if (protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
      const yes = 'Connect Anyway';
      if (await vscode.window.showWarningMessage('This connection is not encrypted.', { modal: true, detail: `Others on the network could read what is sent to ${url}. Ask for an https address.` }, yes) !== yes) return;
    }
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Sign in to TEST IQ in your browser', cancellable: true }, (_, cancel) => session.signIn(url, cancel));
    if (url !== settings.get('serverUrl')) await settings.update('serverUrl', url, vscode.ConfigurationTarget.Global);
    try { await welcome(s); } catch (e) { await session.forget(); throw e; }
    if (!workspace.project) await vscode.commands.executeCommand('qorvex.selectProject');
    else void vscode.window.showInformationMessage(`Connected as ${s.me!.displayName}.`);
  });
  register('disconnect', async () => {
    const current = (await api.get<{ id: string; current: boolean }[]>('editors').catch(() => [])).find((e) => e.current);
    if (current) await api.send('DELETE', `editors/${current.id}`).catch(() => {});
    agent.dispose();
    s.me = undefined;
    await session.forget();
    void vscode.window.showInformationMessage('Disconnected from TEST IQ.');
  });

  register('selectProject', async (chosen?: Project) => {
    const { items } = await api.get<Page<Project>>('projects?pageSize=100&status=active');
    if (!items.length) throw new Error('You are not a member of any project yet. Ask an Admin Tester to add you.');
    const pick = chosen?.id ? chosen : (await vscode.window.showQuickPick(items.map((p) => ({ label: p.name, description: p.key, p })), { title: 'Select project', ignoreFocusOut: true }))?.p;
    if (!pick) return;
    await workspace.choose({ project: { id: pick.id, key: pick.key, name: pick.name, status: pick.status } });
    if (!workspace.environment) await vscode.commands.executeCommand('qorvex.selectEnvironment');
    tests.discoverSoon();
  });
  register('selectEnvironment', async () => {
    const all = await api.get<Environment[]>(`projects/${project().id}/environments`);
    if (!all.length) throw new Error('This project has no environment yet. Add one in the dashboard.');
    const pick = all.length === 1 ? { e: all[0]! } : await vscode.window.showQuickPick(all.map((e) => ({ label: e.name, description: e.kind, detail: e.baseUrl, e })), { title: 'Select environment', ignoreFocusOut: true });
    if (pick) await workspace.choose({ environment: pick.e });
  });
  register('selectConfiguration', async () => {
    const all = await api.get<Configuration[]>(`projects/${project().id}/automation/configurations`);
    const pick = await vscode.window.showQuickPick([{ label: 'Default', description: 'chromium', c: null }, ...all.map((c) => ({ label: c.name, description: c.browsers.join(', '), c }))], { title: 'Select browser configuration', ignoreFocusOut: true });
    if (!pick) return;
    await workspace.choose({ configuration: pick.c });
    if (await workspace.exists('playwright.config.ts')) await setup.download();
  });

  const ready = async () => { await s.refresh(); await tests.discover(); };
  register('setUpProject', async () => { if (await setup.run()) { await ready(); void vscode.window.showInformationMessage('The Playwright project is ready.'); } });
  register('checkEnvironment', async () => {
    const t = await setup.check();
    const rows = [
      ['Node.js', t.node ?? 'not found'], ['npm', t.npm ? 'found' : 'not found'], ['Playwright', t.playwright ?? 'not installed in this project'],
      ...Object.entries(t.browsers).map(([b, there]) => [`Browser ${b}`, there ? 'installed' : 'not installed']), ['Allure', t.allure ? 'installed' : 'not installed (optional)'], ['Java', t.java ?? 'not found (only for API tests)'], ['Maven', t.maven ?? 'not found (only for API tests)'], ['Local agent', `${t.agent} on ${t.platform}`],
    ];
    output.appendLine(`\n${rows.map(([a, b]) => `${a}: ${b}`).join('\n')}`);
    output.show();
    return t;
  });
  register('installBrowsers', async () => {
    const t = await setup.check();
    if (!t.playwright) { await setup.install(); return; }
    const pick = await vscode.window.showQuickPick((Object.keys(t.browsers) as Browser[]).map((b) => ({ label: b as string, description: t.browsers[b] ? 'installed' : '', picked: !t.browsers[b] && b === 'chromium', b })), { canPickMany: true, title: 'Browsers to install', ignoreFocusOut: true });
    if (pick?.length) await setup.browsers(pick.map((p) => p.b));
  });
  const anyProject = async () => { if (!await workspace.exists(API_POM)) await runs.requireProject(); };
  register('setUpApi', async () => { if (await apiSetup.run(!!s.me?.permissions.includes('automation.manage'))) { await ready(); void vscode.window.showInformationMessage('The API tests are ready.'); } });
  register('downloadScripts', async () => { await anyProject(); const n = await setup.download(); await ready(); void vscode.window.showInformationMessage(n ? `${n} ${n === 1 ? 'file' : 'files'} updated from the server.` : 'Your scripts are up to date.'); });
  register('uploadScripts', async () => { allowed('automation.manage'); const n = await setup.upload(); if (n) { s.refresh(); void vscode.window.showInformationMessage(`${n} ${n === 1 ? 'script' : 'scripts'} sent to the server.`); } });

  const askPath = (title: string, value: string) => vscode.window.showInputBox({
    title, value, valueSelection: [6, value.length - 8], prompt: 'Path in the Playwright project', ignoreFocusOut: true,
    validateInput: async (v) => (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.spec\.ts$/.test(v) ? 'Use a path such as tests/login.spec.ts' : await workspace.exists(v) ? 'This file already exists.' : undefined),
  });
  const openNew = async (path: string, content: string) => { await workspace.write(path, content); await vscode.window.showTextDocument(workspace.uri(path)); await ready(); };
  register('createTest', async () => {
    await runs.requireProject();
    const path = await askPath('Create test', 'tests/new-test.spec.ts');
    if (path) await openNew(path, `import { expect, test } from '@playwright/test';\n\ntest('${basename(path, '.spec.ts').replace(/[-_.]+/g, ' ')}', async ({ page }) => {\n  await page.goto('/');\n  await expect(page).toHaveTitle(/./);\n});\n`);
  });

  register('createApiTest', async () => {
    await runs.requireApi();
    const name = await vscode.window.showInputBox({
      title: 'Create API test', prompt: 'Name of the test class', value: 'ItemsTest', valueSelection: [0, 5], ignoreFocusOut: true,
      validateInput: async (v) => (!/^[A-Z][A-Za-z0-9]*Test$/.test(v) ? 'Use a name such as OrdersTest' : await workspace.exists(`api/src/test/java/tests/${v}.java`) ? 'This class already exists.' : undefined),
    });
    if (name) await openNew(`api/src/test/java/tests/${name}.java`, starter(name));
  });

  /** Runs, then says how it ended and where to look. */
  const go = async (select: () => Promise<Selection>, how: 'local' | 'server' = 'local') => {
    allowed('automation.run');
    await anyProject();
    await vscode.workspace.saveAll(false);
    if (workspace.folder && !agent.mayStart(workspace.folder.fsPath)) await setup.check();
    await tests.discover();
    const job = await tests.execute(await select(), how);
    if (job) tell(job);
    return job;
  };
  const tell = (job: JobDetail) => {
    const text = `JOB-${job.number} ${job.status}: ${job.passed} passed, ${job.failed} failed${job.skipped ? `, ${job.skipped} skipped` : ''}`;
    const actions = ['Open in Dashboard', 'View Evidence', ...(job.failed && s.me?.permissions.includes('ai.use') ? ['Analyze Failure'] : [])];
    void (job.status === 'passed' ? vscode.window.showInformationMessage(text, ...actions) : vscode.window.showWarningMessage(`${text}${job.error ? `. ${job.error.split('\n')[0]}` : ''}`, ...actions)).then((a) => {
      if (a === actions[0]) void vscode.commands.executeCommand('qorvex.viewResults', { job });
      if (a === actions[1]) void vscode.commands.executeCommand('qorvex.viewEvidence', { job });
      if (a && a === actions[2]) void vscode.commands.executeCommand('qorvex.analyzeFailure', { job });
    });
  };
  /** The test file of a tree row, an editor button or the active editor. */
  const file = (from?: Node | vscode.Uri): string => {
    const path = from instanceof vscode.Uri ? workspace.relative(from) : from?.path ?? (vscode.window.activeTextEditor && workspace.relative(vscode.window.activeTextEditor.document.uri));
    if (!path || !isTest(path)) throw new Error('Open a test file of this project first: a .spec.ts file, or a Java class whose name ends in Test.');
    return path;
  };
  register('runCurrentTest', async (from?: Node | vscode.Uri) => { const path = file(from); return go(async () => ({ files: [path] })); });
  register('runAllTests', () => go(() => runs.all()));
  register('runApiTests', async () => { await runs.requireApi(); return go(() => runs.apiSuite()); });
  register('runApiSuite', async (from?: { suite?: string }) => {
    await runs.requireApi();
    const suite = from?.suite ?? (await vscode.window.showQuickPick(SUITES.map((x) => ({ label: x.replace(/^./, (c) => c.toUpperCase()), x })), { title: 'Run which API suite?', ignoreFocusOut: true }))?.x;
    return suite ? go(() => runs.apiSuite(suite)) : undefined;
  });
  register('runApiOnServer', async () => {
    allowed('automation.run');
    const pick = await vscode.window.showQuickPick([{ label: 'All approved tests', suite: undefined as string | undefined }, ...SUITES.map((x) => ({ label: x.replace(/^./, (c) => c.toUpperCase()), suite: x }))], { title: 'Run Java API tests on the TEST IQ server', ignoreFocusOut: true });
    if (!pick) return undefined;
    output.show(true);
    const job = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Running API tests on the server' }, () => runs.server({ java: true, suite: pick.suite }, { log: (line) => output.appendLine(line), result: () => {} }));
    tell(job);
    return job;
  });
  register('showApiAllureReport', () => apiSetup.report());
  register('runSmokeTests', () => go(() => runs.tagged('smoke')));
  register('runRegressionTests', () => go(() => runs.tagged('regression')));
  /** The latest run of browser tests or Java API tests. */
  const newest = async (): Promise<Job | undefined> => (await Promise.all(['browser.run', 'java.run'].map((type) => api.get<Page<Job>>(`projects/${project().id}/jobs?type=${type}&pageSize=1`)))).flatMap((p) => p.items).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  register('runFailedTests', () => go(async () => {
    const last = await newest();
    const job = last && await api.get<JobDetail>(`projects/${project().id}/jobs/${last.id}`);
    const failed = (job?.results ?? []).filter((r) => r.status !== 'passed' && r.status !== 'skipped');
    if (!failed.length) throw new Error(job ? `No test failed in the last run, JOB-${job.number}.` : 'There is no run yet.');
    if (job!.type === 'java.run') return { files: [...new Set(failed.map((r) => r.filePath))], only: failed.map((r) => ({ class: classOf(r.filePath), title: r.title })) };
    return { files: [...new Set(failed.map((r) => r.filePath))], titles: [...new Set(failed.map((r) => r.title))], kind: job!.kind };
  }));
  register('runOnServer', async (from?: Node) => {
    allowed('automation.run');
    if (from?.path) { const path = from.path; return go(async () => ({ files: [path] }), 'server'); }
    const { files } = await api.get<{ files: ServerFile[] }>(`projects/${project().id}/automation/project`);
    const approved = files.filter((f) => f.path.endsWith('.spec.ts') && f.status === 'approved');
    const tags = [...new Set(approved.flatMap((f) => f.tags))].sort();
    const pick = await vscode.window.showQuickPick([{ label: 'All approved tests', description: `${approved.length}`, tag: undefined as string | undefined }, ...tags.map((tag) => ({ label: `@${tag}`, description: `${approved.filter((f) => f.tags.includes(tag)).length} approved`, tag }))], { title: 'Run on the TEST IQ server', ignoreFocusOut: true });
    if (!pick) return undefined;
    output.show(true);
    const job = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Running tests on the server' }, () => runs.server({ tag: pick.tag }, { log: (line) => output.appendLine(line), result: () => {} }));
    tell(job);
    return job;
  });
  register('stopRun', () => runs.stop());

  register('startBrowserAutomation', async () => {
    await runs.requireProject();
    const { environment } = runs.target();
    const account = await runs.credentials(environment);
    const start = await vscode.window.showInputBox({ title: 'Record a test', prompt: `Start page in ${environment.name}, ${environment.baseUrl}`, value: '/', ignoreFocusOut: true, validateInput: (v) => (/^\/(?!\/)/.test(v) ? undefined : 'Start with one slash, e.g. /login') });
    if (!start) return;
    const recording = (on: boolean) => vscode.commands.executeCommand('setContext', 'qorvex.recording', on);
    await recording(true);
    let code: string;
    try { ({ code } = await agent.call(folder(), 'record.start', { url: new URL(start, environment.baseUrl).href, environment: account })); } finally { await recording(false); }
    const path = await askPath('Save the recording', 'tests/recorded-test.spec.ts');
    // Without a path the code is still there to look at.
    if (path) await openNew(path, code);
    else await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'typescript', content: code }));
  });
  register('stopRecording', () => agent.call(folder(), 'record.stop', {}));

  const jobOf = async (from?: { job?: Job }): Promise<Job> => {
    const job = from?.job ?? runs.last ?? await newest();
    if (!job) throw new Error('There is no run yet.');
    return job;
  };
  const browse = async (path: string) => vscode.env.openExternal(vscode.Uri.parse(`${session.url}${path}`, true));
  register('viewResults', async (from?: { job?: Job }) => { const job = await jobOf(from); await browse(`/p/${project().id}/${job.type === 'java.run' ? 'api-automation/runs' : 'browser-runs'}/${job.id}`); });
  register('openNotification', async (from: News | { news?: News }) => { const n = 'link' in from ? from : from.news!; await browse(n.link); if (!n.readAt) await s.sync.read([n.id]); });
  register('readNotifications', () => s.sync.read());
  register('openCommandCenter', () => browse(`/p/${project().id}/command-center`));
  register('openSecurity', () => browse(`/p/${project().id}/security`));
  register('startSecurityScan', async () => {
    allowed('security.scan');
    const base = `projects/${project().id}`;
    const [{ permits }, repositories] = await Promise.all([api.get<{ permits: { environmentId: string; name: string; kind: string; baseUrl: string; active: boolean | null; valid: boolean }[] }>(`${base}/security/overview`), api.get<{ id: string; path: string; branch: string }[]>(`${base}/git/repositories`)]);
    const targets = [
      ...permits.filter((e) => e.valid).flatMap((e) => [{ label: `${e.name}: look at the website`, detail: e.baseUrl, body: { kind: 'web', environmentId: e.environmentId }, e }, ...(e.active ? [{ label: `${e.name}: attack the website`, detail: e.baseUrl, body: { kind: 'web_active', environmentId: e.environmentId }, e }] : [])]),
      ...repositories.map((r) => ({ label: `Repository ${r.path}`, detail: `Branch ${r.branch}, as it is at the Git host`, body: { kind: 'repository', repositoryId: r.id }, e: undefined })),
    ];
    if (!targets.length) throw new Error('Nothing in this project may be scanned yet. An Admin Tester permits environments on the page Security Testing of the dashboard.');
    const pick = await vscode.window.showQuickPick(targets, { title: 'Security scan on the TEST IQ server', ignoreFocusOut: true });
    if (!pick) return undefined;
    const attacks = pick.body.kind === 'web_active', approves = !!s.me?.permissions.includes('security.approve');
    const sure = async (question: string, detail: string, yes: string) => { if (await vscode.window.showWarningMessage(question, { modal: true, detail }, yes) !== yes) throw new vscode.CancellationError(); };
    if (pick.e?.kind === 'production') await sure('Scan the production environment?', `The scan opens the pages of ${pick.e.baseUrl}. It sends no attacks and no forms.`, 'Scan Production');
    if (attacks && approves) await sure('Attack this target?', `The scan sends real attacks to ${pick.e!.baseUrl}. It fills in forms, so it creates and changes data there.`, 'Start Attacks');
    const made = await api.send<{ id: string; jobId: string | null }>('POST', `${base}/security/scans`, { ...pick.body, origin: 'editor', ...(pick.e?.kind === 'production' && { confirmProduction: true }), ...(attacks && approves && { confirmActive: true }) });
    void vscode.window.showInformationMessage(made.jobId ? 'The security scan has started. You are told when it is done.' : 'An Admin Tester was asked to approve this scan.', 'Open in Dashboard').then((a) => { if (a) void browse(`/p/${project().id}/security/scans/${made.id}`); });
    sync.soon(1000);
    return made;
  });
  register('openApiDashboard', () => browse(`/p/${project().id}/api-automation`));
  register('openDashboard', () => browse(workspace.project ? `/p/${workspace.project.id}/browser-runs` : '/'));
  register('viewEvidence', async (from?: { job?: Job }) => {
    const job = await jobOf(from);
    const all = await api.get<Evidence[]>(`projects/${project().id}/evidence?jobId=${job.id}`);
    if (!all.length) throw new Error(`JOB-${job.number} has no evidence.`);
    const pick = await vscode.window.showQuickPick(all.map((e) => ({ label: e.fileName, description: `${Math.max(1, Math.round(e.sizeBytes / 1024))} KB`, e })), { title: `Evidence of JOB-${job.number}`, ignoreFocusOut: true });
    if (!pick) return undefined;
    if (/^(html|allure)-report\.zip$/.test(pick.e.fileName)) { await vscode.commands.executeCommand('qorvex.viewResults', { job }); return undefined; } // the dashboard shows it
    // Below test-results, which Playwright and Git treat as temporary.
    const target = workspace.uri(`test-results/qorvex/JOB-${job.number}/${pick.e.id.slice(0, 8)}-${pick.e.fileName.replace(/[^\w.-]+/g, '-')}`);
    await vscode.workspace.fs.writeFile(target, await api.download(`projects/${project().id}/evidence/${pick.e.id}/content`));
    if (pick.e.fileName.endsWith('.zip')) await agent.call(folder(), 'trace.show', { path: target.fsPath });
    else await vscode.commands.executeCommand('vscode.open', target);
    return target;
  });
  register('showTrace', async () => {
    if (!runs.traces.size) throw new Error('There is no trace yet. Run tests on this computer first.');
    const pick = runs.traces.size === 1 ? { path: [...runs.traces.values()][0]! } : await vscode.window.showQuickPick([...runs.traces].map(([label, path]) => ({ label, path })), { title: 'Show trace', ignoreFocusOut: true });
    if (pick) await agent.call(folder(), 'trace.show', { path: pick.path });
  });
  register('showHtmlReport', () => agent.call(folder(), 'report.show', { kind: 'html' }));
  register('showAllureReport', () => agent.call(folder(), 'report.show', { kind: 'allure' }));
  register('generateReport', async () => {
    allowed('report.view');
    const kinds = ['execution', 'smoke', 'sanity', 'regression', 'functional', 'negative', 'release', 'retest', 'defects', 'coverage'];
    const kind = await vscode.window.showQuickPick(kinds.map((k) => ({ label: k.replace(/^./, (c) => c.toUpperCase()), k })), { title: 'Which report?', ignoreFocusOut: true });
    const format = kind && await vscode.window.showQuickPick([{ label: 'HTML', f: 'html' }, { label: 'Excel', f: 'xlsx' }, { label: 'CSV', f: 'csv' }], { title: 'Format', ignoreFocusOut: true });
    if (!format) return undefined;
    const name = `${project().key}-${kind.k}-report.${format.f}`;
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(join(folder(), name)), title: 'Save report' });
    if (!target) return undefined;
    await vscode.workspace.fs.writeFile(target, await api.download(`projects/${project().id}/reports/${kind.k}?format=${format.f}`));
    if (await vscode.window.showInformationMessage(`Report saved: ${basename(target.fsPath)}`, 'Open') === 'Open') await vscode.env.openExternal(target);
    return target;
  });

  const ai = s.assistant = new Assistant(api, workspace, askPath);
  s.context.subscriptions.push(ai, ai.onChange(() => s.refresh()));
  register('generateAiTest', async () => { allowed('ai.use'); await runs.requireProject(); await ai.generateTest(); });
  register('generateApiScenarios', async () => { allowed('ai.use'); const id = await ai.apiScenarios(); if (id) await browse(`/p/${project().id}/ai/${id}`); });
  register('analyzeFailure', async (from?: { result?: StoredResult; job?: Job }) => { allowed('ai.use'); await ai.analyzeFailure(from?.result, () => jobOf(from)); });
  register('askAi', async () => { allowed('ai.use'); await ai.askAboutCode(); });
  register('runInWords', async () => {
    allowed('ai.use');
    await runs.requireProject();
    const chosen = await ai.inWords(() => ai.analyzeFailure(undefined, () => jobOf()));
    if (!chosen) return undefined;
    if (chosen.how === 'local') return go(async () => ({ files: chosen.tests.map((t) => t.path), kind: chosen.kind }));
    allowed('automation.run');
    output.show(true);
    const job = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Running tests on the server' }, () => runs.server({ scriptIds: chosen.tests.map((t) => t.id) }, { log: (line) => output.appendLine(line), result: () => {} }));
    tell(job);
    return job;
  });
  register('openAiRequest', async (a: Analysis) => { if (!await ai.open(a)) await browse(`/p/${project().id}/ai/${a.id}`); });

  register('changeCredentials', () => runs.changeAccount());
  register('refresh', async () => { s.refresh(); tests.discoverSoon(); });
}
