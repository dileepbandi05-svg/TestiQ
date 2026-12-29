import { hostname } from 'node:os';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Reporter, Server, type Job } from './api.js';

export const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
};

export interface Service {
  kind: string; version: string;
  /** What this worker can do, or how to find out at each sign of life. */
  capabilities: object | (() => Promise<object>);
  /** What to do for each type of job. The part before the dot names the queue, except for page tests, see queueOf in the backend. */
  handlers: Partial<Record<Job['type'], (job: Job, reporter: Reporter) => Promise<void>>>;
  /** Values that must not appear in anything the worker sends. */
  secrets?: (job: Job) => (string | null)[];
  /** Runs after every job. */
  cleanUp?: () => Promise<void>;
}

/** Takes jobs from the queues until the container stops. Each queue has one job at a time: start more containers to run more in parallel. */
export async function serve(service: Service): Promise<string> {
  const id = `${service.kind}-${hostname()}`.replace(/[^\w.-]/g, '-').slice(0, 100);
  const server = new Server(env('QORVEX_SERVER_URL'), env('QORVEX_WORKER_TOKEN'));
  const limitMinutes = Number(process.env['QORVEX_JOB_MINUTES'] ?? 60);
  const current = new Set<Reporter>();

  async function handle(jobId: string): Promise<void> {
    const job = await server.claim(jobId, id);
    if (!job) return; // cancelled, or taken by another worker
    const reporter = new Reporter(server.url, job, [job.environment.password, ...(service.secrets?.(job) ?? [])]);
    const limit = setTimeout(() => reporter.stop.abort('limit'), limitMinutes * 60_000);
    current.add(reporter);
    try {
      reporter.log('system', `Worker ${id} took this job`);
      const handler = service.handlers[job.type];
      if (!handler) throw new Error(`This worker cannot run ${job.type}.`);
      await handler(job, reporter);
      if (reporter.stop.signal.aborted) throw new Error('stopped');
    } catch (e) {
      const reason = reporter.stop.signal.aborted ? String(reporter.stop.signal.reason) : '';
      const error = { cancelled: '', lost: '', limit: `The job was stopped after ${limitMinutes} minutes.`, shutdown: 'The worker was shut down during this job.' }[reason]
        ?? (e instanceof Error ? e.message : String(e));
      console.error(`Job ${jobId}: ${reporter.redact(reason || error)}`);
      if (reason !== 'lost') await reporter.finish({ outcome: reason === 'cancelled' ? 'cancelled' : 'error', error }).catch((f: Error) => console.error(`Job ${jobId}: ${f.message}`));
    } finally {
      clearTimeout(limit);
      reporter.close();
      current.delete(reporter);
      await service.cleanUp?.();
    }
  }

  const hello = async () => server.hello({ id, kind: service.kind, version: service.version, capabilities: typeof service.capabilities === 'function' ? await service.capabilities() : service.capabilities })
    .catch((e: Error) => console.error(`Cannot reach the server: ${e.message}`));
  await hello();
  const heartbeat = setInterval(hello, 20_000);

  // A job is never retried by the queue, because the database decides who runs it.
  const queues = [...new Set(Object.keys(service.handlers).map((type) => type === 'visual.run' ? 'browser' : type.split('.')[0]!))];
  const workers = queues.map((queue) => new Worker(queue, async (message) => { if (message.id) await handle(message.id); }, {
    connection: new Redis(env('QUEUE_URL'), { maxRetriesPerRequest: null }), concurrency: 1, maxStalledCount: 0,
  }).on('error', (e) => console.error(`Queue: ${e.message}`)).on('failed', (message, e) => console.error(`Job ${message?.id}: ${e.message}`)));

  const shutDown = async () => {
    clearInterval(heartbeat);
    for (const reporter of current) reporter.stop.abort('shutdown');
    await Promise.all(workers.map((w) => w.close()));
    process.exit(0);
  };
  process.on('SIGTERM', shutDown);
  process.on('SIGINT', shutDown);
  return id;
}
