import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { Live } from '../automation/live.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Db } from '../db/db.service.js';

/** Passes the database's word that someone has a new notification to the pages that person has open. */
@Injectable()
export class News implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('News');
  private client?: pg.Client;
  private timers: NodeJS.Timeout[] = [];
  private stopped = false;

  constructor(@Inject(CONFIG) private readonly config: AppConfig, private readonly live: Live, private readonly db: Db) {}

  onApplicationBootstrap(): void {
    void this.listen();
    this.timers.push(setInterval(() => void this.db.forgetNotifications().catch((e: Error) => this.logger.warn(e.message)), 3600_000));
  }
  private async listen(): Promise<void> {
    if (this.stopped) return;
    const client = this.client = new pg.Client({ connectionString: this.config.databaseUrl, keepAlive: true });
    let again = false;
    // Pages also ask by themselves now and then, so nothing is lost while the connection is away.
    const retry = () => { if (again || this.stopped) return; again = true; client.end().catch(() => {}); this.timers.push(setTimeout(() => void this.listen(), 5000)); };
    client.on('error', retry);
    client.on('end', retry);
    client.on('notification', (n) => { if (n.payload) this.live.notification(n.payload); });
    try { await client.connect(); await client.query('LISTEN qorvex_notification'); } catch (e) { this.logger.warn(e instanceof Error ? e.message : String(e)); retry(); }
  }
  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    this.timers.forEach((t) => clearTimeout(t));
    await this.client?.end().catch(() => {});
  }
}
