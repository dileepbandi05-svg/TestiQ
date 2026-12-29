import * as vscode from 'vscode';
import { isFailed, type Analysis } from '../ai/answers';
import { type ApiSetup, SUITES } from '../api-automation/setup';
import type { Agent } from '../services/agent';
import type { Api, Job, JobDetail, Page, Project, ServerFile, StoredResult } from '../services/api';
import type { Runs } from '../services/runs';
import type { News, Sync } from '../services/sync';
import type { Session } from '../services/session';
import { API_POM, isJava, isTest, type Difference, type Workspace } from '../services/workspace';

export interface Node {
  label: string; description?: string; tooltip?: string; icon?: string; color?: string; context?: string; command?: [string, ...unknown[]]; children?: () => Node[] | Promise<Node[]>; open?: boolean;
  /** For commands on this row. */
  job?: Job; path?: string; result?: StoredResult;
}

/** A native tree whose rows come from one function. */
export class Tree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly view: vscode.TreeView<Node>;
  constructor(id: string, private readonly load: () => Node[] | Promise<Node[]>, subscriptions: vscode.Disposable[], private readonly count?: () => number) {
    this.view = vscode.window.createTreeView(id, { treeDataProvider: this });
    subscriptions.push(this.view);
  }
  refresh(): void {
    this.changed.fire();
    if (this.count) { const n = this.count(); this.view.badge = n ? { value: n, tooltip: `${n} unread ${n === 1 ? 'notification' : 'notifications'}` } : undefined; }
  }
  async getChildren(node?: Node): Promise<Node[]> {
    try { return await (node ? node.children?.() ?? [] : this.load()); }
    catch (e) { return [{ label: (e as Error).message, icon: 'warning' }]; }
  }
  getTreeItem(n: Node): vscode.TreeItem {
    const { None, Collapsed, Expanded } = vscode.TreeItemCollapsibleState;
    const item = new vscode.TreeItem(n.label, n.children ? (n.open ? Expanded : Collapsed) : None);
    item.description = n.description;
    item.tooltip = n.tooltip ?? (n.description ? `${n.label}: ${n.description}` : n.label);
    item.contextValue = n.context;
    if (n.icon) item.iconPath = new vscode.ThemeIcon(n.icon, n.color ? new vscode.ThemeColor(n.color) : undefined);
    if (n.command) item.command = { command: n.command[0], title: 'Open', arguments: n.command.slice(1) };
    return item;
  }
}

const words = (key: string) => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
function look(status: string): Pick<Node, 'icon' | 'color'> {
  if (status === 'passed') return { icon: 'pass', color: 'testing.iconPassed' };
  if (['failed', 'timed_out', 'error', 'interrupted'].includes(status)) return { icon: 'error', color: 'testing.iconFailed' };
  if (['skipped', 'cancelled'].includes(status)) return { icon: 'circle-slash', color: 'testing.iconSkipped' };
  return { icon: status === 'queued' ? 'watch' : 'loading~spin' };
}
const seconds = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);

export function resultNode(r: StoredResult): Node {
  return {
    label: r.title, description: `${r.browser}, ${words(r.status).toLowerCase()}, ${seconds(r.durationMs)}`, tooltip: r.errorMessage || r.filePath, ...look(r.status), result: r, context: isFailed(r) ? 'failure' : undefined,
    children: () => [
      ...(r.errorMessage ? [{ label: r.errorMessage.split('\n')[0]!, icon: 'comment', tooltip: r.errorMessage }] : []),
      ...(r.calls ?? []).map((c): Node => ({ label: `${c.method} ${c.path}`, description: `${c.status}, ${seconds(c.durationMs)}`, icon: 'arrow-swap' })),
      ...r.steps.map((s): Node => ({ label: s.title, description: seconds(s.durationMs), tooltip: s.error, icon: s.error ? 'close' : 'check' })),
    ],
  };
}

export function createViews(
  subscriptions: vscode.Disposable[], session: Session, api: Api, agent: Agent, workspace: Workspace, runs: Runs, apiSetup: ApiSetup, sync: Sync, user: () => { displayName: string; role: string; permissions: string[] } | undefined, requests: () => Promise<Analysis[]>,
): { refresh: () => void } {
  const on = <T>(rows: () => T): T | [] => (session.connected ? rows() : []);
  const jobs = (query: string) => api.get<Page<Job>>(`projects/${workspace.project!.id}/jobs?${query}`);
  const jobNode = (j: Job): Node => ({
    label: `JOB-${j.number} ${j.title}`, description: `${words(j.status)}${j.total ? `, ${j.passed} of ${j.total} passed` : ''}`, tooltip: `${j.environmentName ?? ''}\n${new Date(j.createdAt).toLocaleString()}\n${j.createdBy ?? ''}${j.error ? `\n${j.error}` : ''}`,
    ...look(j.status), context: 'job', job: j,
    children: async () => { const d = await api.get<JobDetail>(`projects/${workspace.project!.id}/jobs/${j.id}`); return d.results.length ? d.results.map(resultNode) : [{ label: d.error || 'No results yet', icon: 'info' }]; },
  });

  const dashboard = new Tree('qorvex.dashboard', () => on(async () => {
    const last = workspace.project && user()?.role !== 'junior_tester' ? (await jobs('pageSize=1')).items[0] : undefined;
    return [
      { label: user()?.displayName ?? '', description: words(user()?.role ?? ''), icon: 'account' },
      { label: 'Server', description: session.url, icon: 'server', command: ['qorvex.openDashboard'] },
      { label: 'Project', description: workspace.project?.name ?? 'Not selected', icon: 'project', command: ['qorvex.selectProject'] },
      { label: 'Environment', description: workspace.environment?.name ?? 'Not selected', icon: 'globe', command: ['qorvex.selectEnvironment'] },
      { label: 'Browser configuration', description: workspace.configuration?.name ?? 'Default', icon: 'browser', command: ['qorvex.selectConfiguration'] },
      ...(workspace.project ? [{ label: 'Command Center', description: 'open in the dashboard', icon: 'pulse', command: ['qorvex.openCommandCenter'] }] as Node[] : []),
      ...(last ? [{ ...jobNode(last), label: `Last run: JOB-${last.number}` }] : []),
    ] as Node[];
  }), subscriptions);

  /** Its number shows on the icon of TEST IQ, as in the mail program of a phone. */
  const newsTree = new Tree('qorvex.notifications', () => on(async () => {
    const { items } = await api.get<Page<News>>('notifications?pageSize=30');
    return items.length ? items.map((n): Node => ({
      label: n.title, description: n.readAt ? n.projectName : `new, ${n.projectName}`, tooltip: `${n.title}${n.body ? `\n${n.body}` : ''}\n${n.projectName}, ${new Date(n.createdAt).toLocaleString()}`,
      icon: n.bad ? 'error' : n.readAt ? 'mail-read' : 'mail', color: n.bad ? 'testing.iconFailed' : undefined, command: ['qorvex.openNotification', n],
    })) : [{ label: 'No notifications yet', icon: 'info' }];
  }), subscriptions, () => sync.unread);

  const projects = new Tree('qorvex.projects', () => on(async () => (await api.get<Page<Project>>('projects?pageSize=100&status=active')).items.sort((a, b) => Number(b.id === workspace.project?.id) - Number(a.id === workspace.project?.id)).map((p): Node => ({
    label: p.name, description: p.key, icon: p.id === workspace.project?.id ? 'pass-filled' : 'project', command: ['qorvex.selectProject', p],
  }))), subscriptions);

  /** Rows for the files of one kind, here and on the server. */
  const fileRows = async (java: boolean): Promise<{ tests: Node[]; others: Node[] }> => {
    const [here, there] = await Promise.all([workspace.scripts(), api.get<{ files: ServerFile[] }>(`projects/${workspace.project!.id}/automation/project`)]);
    const [local, files] = [here.filter((f) => isJava(f.path) === java), there.files.filter((f) => isJava(f.path) === java)];
    const different = new Map(workspace.compare(local, files).map((d) => [d.path, d.kind]));
    const server = new Map(files.map((f) => [f.path, f]));
    const say: Record<Difference['kind'], string> = { new: 'only here', changed: 'changed here', conflict: 'changed here and on the server' };
    const row = (path: string): Node => {
      const s = server.get(path);
      const kind = different.get(path);
      const here = local.some((f) => f.path === path);
      return {
        label: path.replace(/^api\/(src\/test\/(java|resources)\/)?/, ''), description: [here ? kind && say[kind] : 'only on the server', s && words(s.status).toLowerCase(), ...(s?.tags.map((t) => `@${t}`) ?? [])].filter(Boolean).join(', '),
        icon: isTest(path) ? 'beaker' : 'file-code', context: here && isTest(path) ? 'test' : 'file', path, command: here ? ['vscode.open', workspace.uri(path)] : ['qorvex.downloadScripts'],
      };
    };
    const paths = [...new Set([...local.map((f) => f.path), ...server.keys()])].sort();
    return { tests: paths.filter(isTest).map(row), others: paths.filter((p) => !isTest(p)).map(row) };
  };
  const tests = new Tree('qorvex.tests', () => on(async () => {
    if (!workspace.project || !workspace.folder || !await workspace.exists('playwright.config.ts')) return [];
    const { tests: specs, others } = await fileRows(false);
    return [
      ...specs, ...(others.length ? [{ label: 'Helpers and data', icon: 'folder', children: () => others }] : []),
      ...(specs.length || others.length ? [] : [{ label: 'No tests yet. Create or record one.', icon: 'info' }]),
    ];
  }), subscriptions);
  const apiTests = new Tree('qorvex.api', () => on(async (): Promise<Node[]> => {
    if (!workspace.project || !workspace.folder || !await workspace.exists(API_POM)) return [];
    const [{ tests: classes, others }, overview] = await Promise.all([fileRows(true), apiSetup.overview()]);
    const { coverage: c, endpoints, problems } = overview;
    return [
      ...(([['Create a test', 'new-file', 'createApiTest'], ['Run all tests', 'run-all', 'runApiTests'], ['Run on server', 'server-process', 'runApiOnServer'], ['Allure report', 'preview', 'showApiAllureReport']] as const).map(([label, icon, command]): Node => ({ label, icon, command: [`qorvex.${command}`] }))),
      { label: 'Suites', icon: 'folder', children: () => SUITES.map((suite) => ({ label: suite.replace(/^./, (x) => x.toUpperCase()), icon: 'run-all', command: ['qorvex.runApiSuite', { suite }] })) },
      { label: 'Test classes', icon: 'folder', open: true, children: () => classes }, { label: 'Services, payloads and data', icon: 'folder', children: () => others },
      { label: 'Endpoints', description: `${c.called} of ${c.endpoints} called by tests`, icon: 'symbol-interface', children: () => endpoints.length ? endpoints.map((e) => ({ label: `${e.method} ${e.path}`, description: e.lastStatus ? `last answer ${e.lastStatus}, ${e.averageMs} ms on average` : 'not tested', icon: e.lastStatus ? 'pass' : 'circle-outline', command: ['qorvex.openApiDashboard'] })) : [{ label: 'Import the OpenAPI document in the dashboard', icon: 'link-external', command: ['qorvex.openApiDashboard'] }] },
      ...(problems.length ? [{ label: 'Missing checks and conventions', description: String(problems.length), icon: 'warning', children: (): Node[] => problems.map((p) => ({ label: p.message, description: `${p.path.split('/').at(-1)}, line ${p.line}`, icon: 'warning', command: ['vscode.open', workspace.uri(p.path), { selection: new vscode.Range(p.line - 1, 0, p.line - 1, 0) }] })) }] : []),
      { label: 'Runs', icon: 'history', children: async () => { const { items } = await jobs('pageSize=20&type=java.run'); return items.length ? items.map(jobNode) : [{ label: 'No runs yet', icon: 'info' }]; } },
    ];
  }), subscriptions);

  const web = new Tree('qorvex.web', () => on(() => (([
    ['Record a test', 'record', 'startBrowserAutomation'], ['Create a test', 'new-file', 'createTest'], ['Run all tests', 'run-all', 'runAllTests'], ['Run smoke tests', 'run-all', 'runSmokeTests'],
    ['Run regression tests', 'run-all', 'runRegressionTests'], ['Run failed tests', 'debug-rerun', 'runFailedTests'], ['Run on server', 'server-process', 'runOnServer'], ['Set up Playwright project', 'folder-library', 'setUpProject'],
    ['Check this computer', 'tools', 'checkEnvironment'], ['Start a security scan', 'shield', 'startSecurityScan'],
  ] as const).map(([label, icon, command]): Node => ({ label, icon, command: [`qorvex.${command}`] })))), subscriptions);

  const recorder = new Tree('qorvex.recorder', () => [], subscriptions);
  const history = new Tree('qorvex.history', () => on(async () => {
    if (!workspace.project) return [{ label: 'Select a project', icon: 'project', command: ['qorvex.selectProject'] }] as Node[];
    const items = (await Promise.all(['browser.run', 'java.run'].map((type) => jobs(`pageSize=30&type=${type}`)))).flatMap((p) => p.items).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30);
    return items.length ? items.map(jobNode) : [{ label: 'No automated runs yet', icon: 'info' }];
  }), subscriptions);
  new Tree('qorvex.reports', () => on((): Node[] => [
    { label: 'Generate test report', icon: 'output', command: ['qorvex.generateReport'] }, { label: 'Playwright HTML report', description: 'last run here', icon: 'preview', command: ['qorvex.showHtmlReport'] },
    { label: 'Allure report', description: 'runs here', icon: 'preview', command: ['qorvex.showAllureReport'] }, { label: 'Trace', description: 'last run here', icon: 'history', command: ['qorvex.showTrace'] },
  ]), subscriptions);
  for (const id of ['mobile', 'devices']) new Tree(`qorvex.${id}`, () => [], subscriptions);
  const ai = new Tree('qorvex.ai', () => on(async () => {
    if (!user()) return [];
    if (!user()!.permissions.includes('ai.use')) return [{ label: 'The AI assistant is for Senior and Admin Testers', icon: 'info' }] as Node[];
    const { available, reason, model } = await api.get<{ available: boolean; reason: string; model: string | null }>('ai/status');
    const actions = available ? ([
      ['Generate a test', 'sparkle', 'generateAiTest'], ['Ask about the open file', 'comment-discussion', 'askAi'], ['Analyze the last failure', 'search', 'analyzeFailure'], ['Generate API scenarios', 'symbol-interface', 'generateApiScenarios'], ['Run tests in plain words', 'terminal', 'runInWords'],
    ] as const).map(([label, icon, command]): Node => ({ label, icon, command: [`qorvex.${command}`] })) : [];
    const earlier = workspace.project ? await requests() : [];
    return [
      { label: available ? 'Local model' : 'The AI is not available', description: available ? model! : reason, icon: available ? 'chip' : 'warning' }, ...actions,
      ...(earlier.length ? [{ label: 'Earlier requests', icon: 'history', open: true, children: () => earlier.map((a): Node => ({
        label: a.title, description: a.open ? 'waiting for your review' : words(a.status).toLowerCase(), tooltip: `${a.title}\n${new Date(a.createdAt).toLocaleString()}${a.error ? `\n${a.error}` : ''}`,
        icon: a.status === 'failed' ? 'error' : a.open ? 'eye' : a.finishedAt ? 'check' : 'loading~spin', command: ['qorvex.openAiRequest', a],
      })) }] : []),
    ] as Node[];
  }), subscriptions);
  new Tree('qorvex.settings', (): Node[] => [
    { label: 'Extension settings', icon: 'settings-gear', command: ['workbench.action.openSettings', '@ext:qorvex-ai.qa-assistant'] },
    { label: 'Test account for this computer', icon: 'key', command: ['qorvex.changeCredentials'] }, { label: 'Check this computer', icon: 'tools', command: ['qorvex.checkEnvironment'] },
    { label: session.connected ? 'Disconnect' : 'Connect to server', icon: session.connected ? 'debug-disconnect' : 'plug', command: [session.connected ? 'qorvex.disconnect' : 'qorvex.connect'] },
  ], subscriptions);

  const refresh = () => [dashboard, newsTree, projects, tests, apiTests, web, recorder, history, ai].forEach((t) => t.refresh());
  subscriptions.push(session.onChange(refresh), workspace.onChange(refresh), workspace.onFiles(() => { tests.refresh(); apiTests.refresh(); }), runs.onChange(() => { dashboard.refresh(); history.refresh(); apiTests.refresh(); }));
  subscriptions.push(sync.onChange((c) => {
    if (c.news) newsTree.refresh();
    if (c.runs) { dashboard.refresh(); history.refresh(); apiTests.refresh(); }
    if (c.scripts) { tests.refresh(); apiTests.refresh(); }
  }));
  return { refresh };
}
