import { Injectable, Logger } from '@nestjs/common';
import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { AuthGuard } from '../auth/auth.guard.js';
import { Db } from '../db/db.service.js';
import { hashToken } from './tokens.js';

type Ack = (reply: { ok: boolean }) => void;
interface Watch { projectId?: string; jobId?: string }

/**
 * Live updates. People connect with their bearer token and join only rooms the database lets them read.
 * A runner connects with its job token and may only feed the recording of that job.
 */
@Injectable()
export class Live {
  private readonly logger = new Logger('Live');
  private io?: Server;

  constructor(private readonly auth: AuthGuard, private readonly db: Db) {}

  attach(server: HttpServer): void {
    this.io = new Server(server, { path: '/api/live', serveClient: false, maxHttpBufferSize: 2_000_000 });
    this.io.use((socket, next) => {
      this.admit(socket).then(() => next(), () => next(new Error('Sign in to continue.')));
    });
    this.io.on('connection', (socket) => { if (socket.data.jobId) this.runner(socket); else this.person(socket); });
  }

  job(job: { id: string; projectId: string; status: string }): void {
    this.io?.to([`project:${job.projectId}`, `job:${job.id}`]).emit('job', job);
  }
  analysis(a: { id: string; projectId: string; status: string; progress: string }): void {
    this.io?.to(`project:${a.projectId}`).emit('analysis', a);
  }
  /** Says only that there is something new. The page then asks for it with its own rights. */
  notification(userId: string): void { this.io?.to(`user:${userId}`).emit('notification'); }
  toJob(jobId: string, event: 'logs' | 'results', data: unknown): void {
    this.io?.to(`job:${jobId}`).emit(event, data);
  }

  private async admit(socket: Socket): Promise<void> {
    const { token, jobId, jobToken } = socket.handshake.auth as Record<string, string | undefined>;
    if (jobId && jobToken) {
      if (!(await this.db.jobByToken(jobId, hashToken(jobToken)))) throw new Error();
      socket.data.jobId = jobId;
      return;
    }
    const { user, expiresAt } = await this.auth.authenticate(`Bearer ${token}`);
    socket.data.userId = user.id;
    // The client reconnects with a fresh token, so a session never outlives its sign-in.
    const timer = setTimeout(() => socket.disconnect(true), Math.max(0, expiresAt - Date.now()));
    socket.on('disconnect', () => clearTimeout(timer));
  }

  private person(socket: Socket): void {
    const userId = socket.data.userId as string;
    void socket.join(`user:${userId}`);
    const allowed = async (sql: string, id: unknown): Promise<boolean> =>
      typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) && !!(await this.db.as(userId, (tx) => tx.query(sql, [id]))).rowCount;
    const answer = (work: Promise<boolean>, ack: unknown) => {
      work.catch((e) => { this.logger.error(e); return false; }).then((ok) => { if (typeof ack === 'function') (ack as Ack)({ ok }); });
    };

    socket.on('watch', (w: Watch, ack: Ack) => answer((async () => {
      const ok = w?.jobId
        ? await allowed('SELECT 1 FROM automation_jobs WHERE id = $1', w.jobId)
        : await allowed(`SELECT 1 FROM projects WHERE id = $1 AND app.has_permission('automation.view')`, w?.projectId);
      if (ok) await socket.join(w.jobId ? `job:${w.jobId}` : `project:${w.projectId}`);
      return ok;
    })(), ack));
    socket.on('unwatch', (w: Watch) => { void socket.leave(w?.jobId ? `job:${w.jobId}` : `project:${w?.projectId}`); });

    // Only the person who started a recording sees and controls its browser.
    socket.on('record', (jobId: string, ack: Ack) => answer((async () => {
      const ok = await allowed(`SELECT 1 FROM automation_jobs WHERE id = $1 AND type = 'browser.record' AND finished_at IS NULL AND created_by = app.current_user_id()`, jobId);
      if (ok) {
        socket.data.recording = jobId;
        await socket.join(`record:${jobId}`);
        this.io!.to(`runner:${jobId}`).emit('input', { type: 'refresh' });
      }
      return ok;
    })(), ack));
    socket.on('input', (input: unknown) => {
      if (socket.data.recording) this.io!.to(`runner:${socket.data.recording}`).emit('input', input);
    });
  }

  private runner(socket: Socket): void {
    const { jobId } = socket.data as { jobId: string };
    void socket.join(`runner:${jobId}`);
    socket.on('frame', (frame: unknown) => this.io!.to(`record:${jobId}`).volatile.emit('frame', frame));
    socket.on('recording', (state: unknown) => this.io!.to(`record:${jobId}`).emit('recording', state));
  }
}
