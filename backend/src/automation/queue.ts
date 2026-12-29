import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { CONFIG, type AppConfig } from '../config.js';
import { Db } from '../db/db.service.js';
import { Live } from './live.js';

/** Runners report at least every 5 seconds. */
const LOST_AFTER = '60 seconds';
const SWEEP_EVERY = 15_000;

/** Every queue has one job at a time. Page tests share the queue of the browser worker, which can isolate only one job. */
export const queueOf = (type: string): string => type === 'visual.run' ? 'browser' : type.split('.')[0]!;

/**
 * Hands jobs to workers through Valkey. The database stays the record: the queue carries only job ids, and the
 * sweep puts back any waiting job the queue does not know, for example after Valkey was unreachable.
 */
@Injectable()
export class JobQueue implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('JobQueue');
  private readonly queues = new Map<string, Queue>();
  private connection?: Redis;
  private timer?: NodeJS.Timeout;

  constructor(@Inject(CONFIG) private readonly config: AppConfig, private readonly db: Db, private readonly live: Live) {}

  onApplicationBootstrap(): void {
    this.connect();
    this.timer = setInterval(() => { void this.sweep(); }, SWEEP_EVERY);
  }

  /** Call after the job is committed. A failure is not an error for the user: the sweep retries. */
  async add(id: string, type: string): Promise<void> {
    await this.queue(type).add(type, {}, { jobId: id, removeOnComplete: true, removeOnFail: true })
      .catch((e: Error) => this.logger.warn(`Could not queue ${id}: ${e.message}`));
  }

  private queue(type: string): Queue {
    const name = queueOf(type);
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue(name, { connection: this.connect() });
      queue.on('error', (e) => this.logger.warn(`Queue: ${e.message}`));
      this.queues.set(name, queue);
    }
    return queue;
  }

  private connect(): Redis {
    // Without the offline queue, a call fails at once while Valkey is away instead of keeping the user waiting.
    this.connection ??= new Redis(this.config.queueUrl, { enableOfflineQueue: false, maxRetriesPerRequest: 1 }).on('error', () => { /* reported by the queue */ });
    return this.connection;
  }

  private async sweep(): Promise<void> {
    try {
      for (const job of await this.db.sweepJobs(LOST_AFTER)) {
        if (job.lost) this.live.job({ id: job.id, projectId: job.project_id, status: 'error' });
        else await this.add(job.id, job.type);
      }
    } catch (e) {
      this.logger.error('Sweep failed', e instanceof Error ? e.stack : String(e));
    }
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all([...this.queues.values()].map((q) => q.close().catch(() => {})));
    this.connection?.disconnect();
  }
}
