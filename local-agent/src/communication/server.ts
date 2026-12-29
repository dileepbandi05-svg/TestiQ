import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AgentEvent, Answer, Request } from '../protocol.js';
import { fromEditor, newKey, sameKey } from '../security/pairing.js';

export type Handler = (params: any) => Promise<unknown>;

/** One paired editor at a time, on the loopback address only. */
export class AgentServer {
  readonly key = newKey();
  port = 0;
  private client?: WebSocket;
  get paired(): boolean { return !!this.client; }

  constructor(private readonly actions: Map<string, Handler>, private readonly onGone: () => void) {}

  async listen(): Promise<void> {
    const http = createServer((_, res) => { res.writeHead(404).end(); });
    const sockets = new WebSocketServer({ server: http, maxPayload: 10_000_000, verifyClient: ({ req }: { req: import('node:http').IncomingMessage }) => fromEditor(req, this.port) });
    sockets.on('connection', (socket) => this.greet(socket));
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    this.port = (http.address() as { port: number }).port;
  }

  send(event: AgentEvent): void { if (this.client?.readyState === 1) this.client.send(JSON.stringify(event)); }

  private greet(socket: WebSocket): void {
    const timeout = setTimeout(() => socket.close(4001, 'not paired'), 5_000);
    socket.on('error', () => socket.terminate());
    socket.once('message', (data) => {
      clearTimeout(timeout);
      let key: unknown;
      try { key = (JSON.parse(String(data)) as { key?: unknown }).key; } catch { /* refused below */ }
      if (this.client || !sameKey(key, this.key)) { socket.close(4003, 'refused'); return; }
      this.client = socket;
      socket.on('message', (d) => void this.answer(socket, String(d)));
      socket.on('close', () => { this.client = undefined; this.onGone(); });
      socket.send(JSON.stringify({ paired: true }));
    });
  }

  private async answer(socket: WebSocket, text: string): Promise<void> {
    let request: Request;
    try { request = JSON.parse(text) as Request; } catch { return; }
    let answer: Answer;
    try {
      const action = this.actions.get(request.action);
      if (!action) throw new Error(`The local agent has no action named ${String(request.action).slice(0, 60)}.`);
      answer = { id: request.id, result: await action(request.params) };
    } catch (e) {
      answer = { id: request.id, error: e instanceof Error ? e.message : String(e) };
    }
    if (socket.readyState === 1) socket.send(JSON.stringify(answer));
  }
}
