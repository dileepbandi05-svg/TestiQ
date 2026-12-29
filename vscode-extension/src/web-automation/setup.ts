import * as vscode from 'vscode';
import type { Browser, Tools } from '../../../local-agent/src/protocol';
import type { Agent } from '../services/agent';
import type { Api, ProjectExport, ServerFile } from '../services/api';
import { CONFIG_FILE, type Workspace } from '../services/workspace';

const PLAYWRIGHT = '1.66.1';
const IGNORED = ['node_modules/', 'test-results/', 'playwright-report/', 'allure-results/', 'allure-report/', 'api/target/', '.auth/', '.env'];
const SCHEME = 'qorvex-server';
const versions = new Map<string, string>();

export function registerServerDocuments(): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: (uri) => versions.get(uri.path) ?? '' });
}

export class ProjectSetup {
  constructor(private readonly api: Api, private readonly agent: Agent, private readonly workspace: Workspace, private readonly output: vscode.OutputChannel) {}

  /** Creates or completes the Playwright project. Installs only what the user agreed to. */
  async run(): Promise<boolean> {
    if (!this.workspace.root) throw new Error('Open a folder first. The Playwright project is created in it.');
    if (!this.workspace.project) throw new Error('Select a project first, with "TEST IQ: Select Project".');
    if (!await this.workspace.exists(CONFIG_FILE) && !await this.workspace.exists('api/pom.xml') && !await this.chooseFolder('Folder for the Playwright project', true)) return false;
    await this.manifest();
    await this.ignore();
    await this.download(true);
    await this.install();
    return true;
  }

  /** Asks where the tests of this workspace belong. */
  async chooseFolder(title: string, playwright: boolean): Promise<boolean> {
    const root = this.workspace.root;
    if (!root) throw new Error('Open a folder first. The tests are created in it.');
    if (!playwright && await this.workspace.exists(CONFIG_FILE)) return true; // next to the browser tests
    const own = await this.workspace.read('package.json') ?? await this.workspace.read('pom.xml');
    const folder = await vscode.window.showInputBox({
      title, prompt: `Inside ${root.name}. Leave it empty to use the workspace folder itself.`, ignoreFocusOut: true,
      value: vscode.workspace.getConfiguration('qorvex', root).get('testFolder') || (own && !own.includes('@playwright/test') ? 'qa-tests' : ''),
      validateInput: (v) => (v === '' || /^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/.test(v) ? undefined : 'Use a relative folder such as qa-tests.'),
    });
    if (folder === undefined) return false;
    if (folder !== vscode.workspace.getConfiguration('qorvex', root).get('testFolder')) await vscode.workspace.getConfiguration('qorvex', root).update('testFolder', folder || undefined, vscode.ConfigurationTarget.Workspace);
    await vscode.workspace.fs.createDirectory(this.workspace.requireFolder());
    return true;
  }
  async ignore(): Promise<void> {
    const ignore = await this.workspace.read('.gitignore') ?? '';
    const missing = IGNORED.filter((line) => !ignore.split(/\r?\n/).includes(line));
    if (missing.length) await this.workspace.write('.gitignore', `${ignore && !ignore.endsWith('\n') ? `${ignore}\n` : ignore}${missing.join('\n')}\n`);
  }

  private async manifest(): Promise<void> {
    const now = await this.workspace.read('package.json');
    const pkg = (now ? JSON.parse(now) : { name: 'qa-tests', private: true }) as { devDependencies?: Record<string, string>; dependencies?: Record<string, string> };
    const { dependencies = {} } = await this.export(); // what the framework of the project needs
    const missing = Object.entries({ '@playwright/test': PLAYWRIGHT, ...dependencies }).filter(([name]) => !pkg.devDependencies?.[name] && !pkg.dependencies?.[name]);
    if (!missing.length) return;
    pkg.devDependencies = { ...pkg.devDependencies, ...Object.fromEntries(missing) };
    await this.workspace.write('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
  }

  async check(): Promise<Tools> {
    const tools = await this.agent.call(this.workspace.requireFolder().fsPath, 'environment.check', {});
    await this.api.send('PUT', 'editors/agent', { version: tools.agent, capabilities: tools }).catch(() => {}); // only for the overview in the dashboard
    return tools;
  }

  /** Offers to install what is missing. */
  async install(): Promise<void> {
    const folder = this.workspace.requireFolder().fsPath;
    let tools = await this.check();
    if (!tools.node) throw new Error('Node.js was not found. Install Node.js 20 or newer from nodejs.org, then restart the editor.');
    if (!tools.playwright) {
      const yes = 'Install';
      if (await vscode.window.showInformationMessage('Install Playwright in this project?', { modal: true, detail: `Runs "npm install" in\n${folder}` }, yes) !== yes) return;
      await this.progress('Installing Playwright', () => this.agent.call(folder, 'project.install', {}));
      tools = await this.check();
    }
    const wanted = (this.workspace.configuration?.browsers ?? ['chromium']) as Browser[];
    const missing = wanted.filter((b) => !tools.browsers[b]);
    if (missing.length) await this.browsers(missing);
  }

  async browsers(browsers: Browser[]): Promise<void> {
    const yes = 'Download';
    if (await vscode.window.showInformationMessage(`Download ${browsers.join(', ')} for Playwright?`, { modal: true, detail: 'Playwright keeps its own browsers in your user folder. Your installed browsers are not changed.' }, yes) !== yes) return;
    await this.progress(`Downloading ${browsers.join(', ')}`, () => this.agent.call(this.workspace.requireFolder().fsPath, 'browsers.install', { browsers }));
    await this.check();
  }

  async progress<T>(title: string, work: () => Promise<T>): Promise<T> {
    const listen = this.agent.onEvent((e) => { if (e.event === 'output') this.output.append(e.message); });
    try { return await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, work); } finally { listen.dispose(); }
  }

  async download(playwright?: boolean): Promise<number> {
    const browser = playwright ?? await this.workspace.exists(CONFIG_FILE);
    return this.workspace.receive(await this.export(), async (path, server) => {
      versions.set(`/${path}`, server);
      const [mine, theirs, compare] = ['Keep Mine', 'Use Server Version', 'Compare'];
      for (;;) {
        const answer = await vscode.window.showWarningMessage(`${path} differs from the server.`, { modal: true, detail: 'It was changed here and is not the version on the server.' }, mine!, theirs!, compare!);
        if (answer === compare) {
          await vscode.commands.executeCommand('vscode.diff', vscode.Uri.from({ scheme: SCHEME, path: `/${path}` }), this.workspace.uri(path), `${path}: server and this computer`);
          const next = await vscode.window.showQuickPick([mine!, theirs!], { title: path, placeHolder: 'Left is the server, right is this computer', ignoreFocusOut: true });
          if (!next) throw new vscode.CancellationError();
          return next === mine ? 'mine' : 'server';
        }
        if (!answer) throw new vscode.CancellationError();
        return answer === mine ? 'mine' : 'server';
      }
    }, browser);
  }

  /** Sends chosen new and changed files. A changed approved script becomes a draft again on the server. */
  async upload(): Promise<number> {
    await vscode.workspace.saveAll(false);
    const { files } = await this.export();
    const local = await this.workspace.scripts();
    const different = this.workspace.compare(local, files);
    if (!different.length) { void vscode.window.showInformationMessage('The server already has these scripts.'); return 0; }
    const says = { new: 'new', changed: 'changed, becomes a draft on the server', conflict: 'also changed on the server, get the scripts first' };
    const chosen = await vscode.window.showQuickPick(different.map((d) => ({ label: d.path, description: says[d.kind], picked: d.kind !== 'conflict', d })), { canPickMany: true, title: 'Send scripts to the server', ignoreFocusOut: true });
    if (!chosen?.length) return 0;
    const conflict = chosen.find((c) => c.d.kind === 'conflict');
    if (conflict) throw new Error(`${conflict.label} was also changed on the server. Run "TEST IQ: Get Scripts from Server" first.`);
    const base = `projects/${this.workspace.project!.id}/automation/scripts`;
    for (const { label: path } of chosen) {
      const { content } = local.find((f) => f.path === path)!;
      const on: ServerFile | undefined = files.find((f) => f.path === path);
      const saved = on
        ? { id: on.id, ...await this.api.send<{ version: number }>('PATCH', `${base}/${on.id}`, { baseVersion: on.version, content }) }
        : { ...await this.api.send<{ id: string }>('POST', base, { path, content, source: 'editor' }), version: 1 };
      await this.workspace.markSynced(path, saved, content);
    }
    return chosen.length;
  }

  private export(): Promise<ProjectExport> {
    const { project, configuration } = this.workspace;
    if (!project) throw new Error('Select a project first, with "TEST IQ: Select Project".');
    return this.api.get(`projects/${project.id}/automation/project${configuration ? `?configurationId=${configuration.id}` : ''}`);
  }
}
