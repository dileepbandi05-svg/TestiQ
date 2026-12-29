import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import type { Configuration, Environment, Project, ProjectExport, ServerFile } from './api';

export const CONFIG_FILE = 'playwright.config.ts';
export const API_POM = 'api/pom.xml';
/** API tests in Java live in their own Maven project below api/. */
export const isJava = (path: string): boolean => /^api\/(pom\.xml$|src\/test\/|suites\/)/.test(path);
export const isTest = (path: string): boolean => path.endsWith('.spec.ts') || /^api\/src\/test\/java\/tests\/(.+\/)?\w*Test\.java$/.test(path);
const SCRIPT = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.(ts|json|csv|feature)$|^api\/(pom\.xml|(src\/test|suites)(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(java|xml|properties|ITestNGListener))$/;
const NOT_SCRIPTS = /^(package|package-lock|tsconfig)\.json$|^api\/target\/|(^|\/)(node_modules|test-results|playwright-report|allure-results|allure-report|dist)\//;
const text = (data: Uint8Array) => new TextDecoder().decode(data);
export const hash = (content: string) => createHash('sha256').update(content.replaceAll('\r\n', '\n')).digest('hex');

export interface LocalFile { path: string; content: string; sha256: string }
/** What a file was when it last matched the server. */
interface Synced { id: string; version: number; sha256: string }
export interface Difference { path: string; kind: 'new' | 'changed' | 'conflict' }

/** The choices of this workspace and the files of its Playwright project. */
export class Workspace {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onChange = this.changed.event;
  private readonly files = new vscode.EventEmitter<void>();
  /** Scripts were added, changed or removed, by whatever program. Reported once things are quiet. */
  readonly onFiles = this.files.event;
  constructor(private readonly state: vscode.Memento, subscriptions: vscode.Disposable[]) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{ts,json,csv,feature,java,xml,properties}');
    let timer: NodeJS.Timeout | undefined;
    const seen = (uri: vscode.Uri) => {
      const path = this.relative(uri);
      if (!path || NOT_SCRIPTS.test(path) || !SCRIPT.test(path)) return;
      clearTimeout(timer);
      timer = setTimeout(() => this.files.fire(), 300);
    };
    subscriptions.push(watcher, watcher.onDidCreate(seen), watcher.onDidChange(seen), watcher.onDidDelete(seen), { dispose: () => clearTimeout(timer) });
  }

  get project(): Project | undefined { return this.state.get('qorvex.project'); }
  get environment(): Environment | undefined { return this.state.get('qorvex.environment'); }
  get configuration(): Configuration | undefined { return this.state.get('qorvex.configuration'); }
  async choose(what: { project?: Project; environment?: Environment; configuration?: Configuration | null }): Promise<void> {
    if (what.project && what.project.id !== this.project?.id) {
      for (const key of ['environment', 'configuration', 'synced', 'configHash']) await this.state.update(`qorvex.${key}`, undefined);
    }
    for (const [key, value] of Object.entries(what)) await this.state.update(`qorvex.${key}`, value ?? undefined);
    this.changed.fire();
  }

  get root(): vscode.WorkspaceFolder | undefined { return vscode.workspace.workspaceFolders?.[0]; }
  get folder(): vscode.Uri | undefined {
    const sub = vscode.workspace.getConfiguration('qorvex', this.root).get<string>('testFolder', '');
    return this.root && (sub ? vscode.Uri.joinPath(this.root.uri, sub) : this.root.uri);
  }
  uri(path: string): vscode.Uri { return vscode.Uri.joinPath(this.requireFolder(), path); }
  requireFolder(): vscode.Uri {
    if (!this.folder) throw new Error('Open a folder first.');
    return this.folder;
  }
  relative(uri: vscode.Uri): string | undefined {
    const base = `${this.folder?.path.replace(/\/$/, '')}/`;
    // On Windows the editor writes the same drive as C: in one place and as c: in another.
    const same = process.platform === 'win32' ? uri.path.toLowerCase().startsWith(base.toLowerCase()) : uri.path.startsWith(base);
    return same ? uri.path.slice(base.length) : undefined;
  }
  async exists(path: string): Promise<boolean> { try { await vscode.workspace.fs.stat(this.uri(path)); return true; } catch { return false; } }
  async read(path: string): Promise<string | undefined> { try { return text(await vscode.workspace.fs.readFile(this.uri(path))); } catch { return undefined; } }
  write(path: string, content: string): Thenable<void> { return vscode.workspace.fs.writeFile(this.uri(path), new TextEncoder().encode(content)); }

  /** Tests, helpers and data that belong to the project, without generated files. */
  async scripts(): Promise<LocalFile[]> {
    const generated = '**/{node_modules,test-results,playwright-report,allure-results,allure-report,target,.*}/**';
    const found = (await Promise.all(['**/*.{ts,json,csv,feature}', 'api/**/*.{java,xml,properties,ITestNGListener}'].map((what) => vscode.workspace.findFiles(new vscode.RelativePattern(this.requireFolder(), what), generated, 2000)))).flat();
    const paths = [...new Set(found.map((u) => this.relative(u)!))].filter((p) => p !== CONFIG_FILE && SCRIPT.test(p) && !NOT_SCRIPTS.test(p)).sort();
    return Promise.all(paths.map(async (path) => { const content = (await this.read(path)) ?? ''; return { path, content, sha256: hash(content) }; }));
  }
  /** Everything that decides what a run does, for the server's record. */
  async runFiles(run: Set<string>, java = false): Promise<{ path: string; sha256: string; run: boolean }[]> {
    const config = java ? undefined : await this.read(CONFIG_FILE);
    return [...(config === undefined ? [] : [{ path: CONFIG_FILE, sha256: hash(config), run: false }]), ...(await this.scripts()).filter((f) => isJava(f.path) === java).map((f) => ({ path: f.path, sha256: f.sha256, run: run.has(f.path) }))];
  }

  private get synced(): Record<string, Synced> { return this.state.get('qorvex.synced', {}); }
  async markSynced(path: string, file: Pick<ServerFile, 'id' | 'version'>, content: string): Promise<void> {
    await this.state.update('qorvex.synced', { ...this.synced, [path]: { id: file.id, version: file.version, sha256: hash(content) } });
  }

  compare(local: LocalFile[], server: ServerFile[]): Difference[] {
    const known = new Map(server.map((f) => [f.path, f]));
    return local.flatMap((f): Difference[] => {
      const s = known.get(f.path);
      if (!s) return [{ path: f.path, kind: 'new' }];
      if (hash(s.content) === f.sha256) return [];
      const base = this.synced[f.path];
      if (base?.sha256 === f.sha256) return []; // only the server changed
      return [{ path: f.path, kind: base?.version === s.version ? 'changed' : 'conflict' }];
    });
  }

  /**
   * Writes the server's files. Files changed on this computer are never overwritten without asking.
   * Returns how many files were written. Without a Playwright project only the API tests in Java are received.
   */
  async receive(project: ProjectExport, ask: (path: string, server: string) => Promise<'mine' | 'server'>, playwright: boolean): Promise<number> {
    let written = 0;
    const local = new Map((await this.scripts()).map((f) => [f.path, f]));
    for (const s of project.files.filter((f) => playwright || isJava(f.path))) {
      const mine = local.get(s.path);
      const same = mine?.sha256 === hash(s.content);
      if (mine && !same) {
        const base = this.synced[s.path];
        const untouched = base?.sha256 === mine.sha256;
        if (!untouched && base?.version === s.version) continue; // changed here only
        if (!untouched && await ask(s.path, s.content) === 'mine') {
          await this.markSynced(s.path, s, s.content); // from now on a change based on this version
          continue;
        }
      }
      if (!same) { await this.write(s.path, s.content); written++; }
      await this.markSynced(s.path, s, s.content);
    }
    if (!playwright) { this.changed.fire(); return written; }
    const config = await this.read(CONFIG_FILE);
    const next = project.configuration.content;
    if (config === undefined || (hash(config) !== hash(next)
      && (hash(config) === this.state.get('qorvex.configHash') || await ask(CONFIG_FILE, next) === 'server'))) { await this.write(CONFIG_FILE, next); written++; }
    await this.state.update('qorvex.configHash', hash(next));
    this.changed.fire();
    return written;
  }
}
