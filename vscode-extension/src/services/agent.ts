import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import * as vscode from 'vscode';
import WebSocket from 'ws';
import type { Action, Actions, AgentEvent, Answer, Greeting } from '../../../local-agent/src/protocol';

const PAIRED = 'qorvex.pairedFolder';

/** Starts the local agent for the test folder and pairs with it. Asks once per folder. */
export class Agent {
  private child?: ChildProcess;
  private socket?: WebSocket;
  private folder?: string;
  private starting?: Promise<void>;
  private next = 1;
  private readonly waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private readonly events = new vscode.EventEmitter<AgentEvent>();
  readonly onEvent = this.events.event;
  private readonly left = new vscode.EventEmitter<void>();
  readonly onLost = this.left.event;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /** The user agreed to run the agent for this folder earlier. */
  mayStart(folder: string): boolean { return this.context.workspaceState.get(PAIRED) === folder; }

  async call<A extends Action>(folder: string, action: A, params: Actions[A]['params']): Promise<Actions[A]['result']> {
    await this.ready(folder);
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve, reject });
      this.socket!.send(JSON.stringify({ id, action, params }));
    });
  }

  private async ready(folder: string): Promise<void> {
    if (this.folder !== folder) this.dispose();
    if (this.socket?.readyState === WebSocket.OPEN) return;
    this.starting ??= this.start(folder).finally(() => { this.starting = undefined; });
    await this.starting;
  }

  private async start(folder: string): Promise<void> {
    if (!this.mayStart(folder)) {
      const yes = 'Start and Pair';
      const answer = await vscode.window.showInformationMessage('Pair this editor with a local agent?', {
        modal: true, detail: `The agent runs Playwright on this computer, only for tests in\n${folder}\n\nIt accepts connections from this editor only and stops with it.`,
      }, yes);
      if (answer !== yes) throw new vscode.CancellationError();
      await this.context.workspaceState.update(PAIRED, folder);
    }
    this.folder = folder;
    // The editor's own Node.js runs the agent. The tests run with the Node.js installed on the computer.
    const child = this.child = spawn(process.execPath, [this.context.asAbsolutePath('dist/agent.cjs'), folder], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let problem = '';
    child.stderr!.on('data', (d: Buffer) => { problem += d; });
    const lines = createInterface({ input: child.stdout! });
    const greeting = await Promise.race([
      once(lines, 'line').then(([line]) => JSON.parse(line as string) as Greeting),
      once(child, 'exit').then(() => { throw new Error(`The local agent did not start. ${problem.slice(-500)}`); }),
    ]);
    const socket = this.socket = new WebSocket(`ws://127.0.0.1:${greeting.port}`);
    await once(socket, 'open');
    socket.send(JSON.stringify({ key: greeting.key }));
    const [first] = await Promise.race([once(socket, 'message'), once(socket, 'close').then(() => { throw new Error('The local agent refused this editor.'); })]);
    if (!(JSON.parse(String(first)) as { paired?: boolean }).paired) throw new Error('The local agent refused this editor.');
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as Answer | AgentEvent;
      if ('event' in message) { this.events.fire(message); return; }
      const call = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if ('error' in message) call?.reject(new Error(message.error)); else call?.resolve(message.result);
    });
    socket.on('close', () => {
      if (this.socket === socket) this.socket = undefined;
      for (const call of this.waiting.values()) call.reject(new Error('The local agent stopped.'));
      this.waiting.clear();
      this.left.fire();
    });
  }

  dispose(): void { this.socket?.close(); this.socket = undefined; this.child = undefined; }
}
