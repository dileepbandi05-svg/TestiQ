import * as vscode from 'vscode';
import type { Api } from './api';
import type { Runs } from './runs';
import type { Session } from './session';
import type { Workspace } from './workspace';

export interface News { id: number; kind: string; bad: boolean; title: string; body: string; link: string; projectId: string; projectName: string; createdAt: string; readAt: string | null }
interface Answer { unread: number; latest: number; news: News[]; runs: string; scripts: string; running: number }
const QUIET = 20_000, BUSY = 4_000, AWAY = 120_000;

/** Keeps the editor in step with the server: new notifications, and runs or scripts that changed in the dashboard. */
export class Sync implements vscode.Disposable {
  private readonly told = new vscode.EventEmitter<{ runs: boolean; scripts: boolean; news: boolean }>();
  readonly onChange = this.told.event;
  unread = 0;
  private timer?: NodeJS.Timeout;
  private last?: Answer & { project?: string };
  private round = 0;

  constructor(private readonly api: Api, private readonly session: Session, private readonly workspace: Workspace, private readonly runs: Runs, private readonly state: vscode.Memento, subscriptions: vscode.Disposable[]) {
    const restart = () => { this.last = undefined; this.soon(0); };
    subscriptions.push(this, session.onChange(restart), workspace.onChange(() => { if (this.last?.project !== this.workspace.project?.id) this.soon(0); }), vscode.window.onDidChangeWindowState((w) => { if (w.focused) this.soon(0); }));
  }
  dispose(): void { clearTimeout(this.timer); this.round++; }

  /** Asks again after this time. A later call replaces an earlier one. */
  soon(after: number): void {
    clearTimeout(this.timer);
    if (!this.session.connected) { this.unread = 0; this.last = undefined; return; }
    this.timer = setTimeout(() => void this.ask(), after);
  }

  private async ask(): Promise<void> {
    const round = ++this.round;
    let next = QUIET;
    try {
      const project = this.workspace.project?.id;
      const key = `qorvex.seen ${this.session.url}`;
      const seen = this.state.get<number>(key);
      const now = await this.api.get<Answer>(`sync?${new URLSearchParams({ ...(project && { projectId: project }), ...(seen !== undefined && { after: String(seen) }) })}`);
      if (round !== this.round) return; // something newer is on its way
      const before = this.last;
      const same = before?.project === project;
      this.last = { ...now, project };
      this.unread = now.unread;
      if (now.latest !== seen) await this.state.update(key, now.latest);
      const change = { runs: !!before && same && before.runs !== now.runs, scripts: !!before && same && before.scripts !== now.scripts, news: before?.unread !== now.unread || before?.latest !== now.latest };
      if (change.runs || change.scripts || change.news) this.told.fire(change);
      if (vscode.workspace.getConfiguration('qorvex').get('notifications', true)) this.show(now.news.filter((n) => !this.runs.followed.has(n.link.split('/').pop()!)));
      next = now.running ? BUSY : vscode.window.state.focused ? QUIET : AWAY / 2;
    } catch { next = AWAY; } // other commands say what is wrong when someone uses them
    if (round === this.round) this.soon(next);
  }

  private show(news: News[]): void {
    if (!news.length) return;
    const [first] = news as [News];
    const text = news.length === 1 ? `${first.title}${first.body ? `. ${first.body}` : ''} (${first.projectName})` : `${news.length}${news.length === 5 ? ' or more' : ''} new notifications. The latest: ${first.title}`;
    const open = news.length === 1 ? 'Open' : 'Show';
    const tell = news.some((n) => n.bad) ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    void tell(`TEST IQ: ${text}`, open).then((a) => { if (a) void (news.length === 1 ? vscode.commands.executeCommand('qorvex.openNotification', first) : vscode.commands.executeCommand('qorvex.notifications.focus')); });
  }
  async read(ids?: number[]): Promise<void> {
    this.unread = (await this.api.send<{ unread: number }>('POST', 'notifications/read', ids ? { ids } : {})).unread;
    this.told.fire({ runs: false, scripts: false, news: true });
  }
}
