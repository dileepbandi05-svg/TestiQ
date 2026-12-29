import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { CONFIG, type AppConfig } from '../config.js';

export type Tx = pg.PoolClient;
/** A job as its runner sees it. Its writes are made as `created_by`. */
export interface JobOwner { id: string; project_id: string; created_by: string }

@Injectable()
export class Db implements OnApplicationShutdown {
  private readonly pool: pg.Pool;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20, statement_timeout: 15_000 });
    this.pool.on('error', () => { /* idle client lost; the pool replaces it */ });
  }

  /** Runs `work` in a transaction whose row-level security identity is `userId`. */
  async as<T>(userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    const tx = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await tx.query('BEGIN');
      await tx.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
      const result = await work(tx);
      await tx.query('COMMIT');
      return result;
    } catch (error) {
      await tx.query('ROLLBACK').catch((e: Error) => { broken = e; });
      throw error;
    } finally {
      tx.release(broken);
    }
  }

  async resolveUser(subject: string) {
    const { rows } = await this.pool.query<{
      id: string; email: string; display_name: string; role_key: string; is_active: boolean; permissions: string[];
    }>('SELECT * FROM app.resolve_user($1)', [subject]);
    return rows[0];
  }

  /** Takes the oldest waiting request to the AI, whoever made it. */
  async nextAnalysis(lostAfter: string): Promise<JobOwner | undefined> {
    return (await this.pool.query<JobOwner>('SELECT * FROM app.next_analysis($1::interval)', [lostAfter])).rows[0];
  }

  // The four calls below serve runners, which have no user. See 0005_browser_automation.sql.
  async workerSeen(id: string, kind: string, version: string, capabilities: object): Promise<void> {
    await this.pool.query('SELECT app.worker_seen($1, $2, $3, $4)', [id, kind, version, JSON.stringify(capabilities)]);
  }
  async claimJob(job: string, worker: string, tokenHash: Buffer): Promise<JobOwner | undefined> {
    return (await this.pool.query<JobOwner>('SELECT * FROM app.claim_job($1, $2, $3)', [job, worker, tokenHash])).rows[0];
  }
  async jobByToken(job: string, tokenHash: Buffer): Promise<JobOwner | undefined> {
    return (await this.pool.query<JobOwner>('SELECT * FROM app.job_by_token($1, $2)', [job, tokenHash])).rows[0];
  }
  async sweepJobs(lostAfter: string) {
    return (await this.pool.query<{ id: string; project_id: string; type: string; lost: boolean }>('SELECT * FROM app.sweep_jobs($1::interval)', [lostAfter])).rows;
  }

  // What the server does by itself. See 0010_git_pipelines_schedules.sql.
  async dueSchedules() {
    return (await this.pool.query<{ id: string; project_id: string; pipeline_id: string; user_id: string; last_run_id: string | null; due: Date }>('SELECT * FROM app.due_schedules()')).rows;
  }
  async scheduleDone(id: string, runId: string | null, problem: string): Promise<void> {
    await this.pool.query('SELECT app.schedule_done($1, $2, $3)', [id, runId, problem]);
  }
  async pipelineByToken(tokenHash: Buffer) {
    return (await this.pool.query<{ id: string; project_id: string; user_id: string }>('SELECT * FROM app.pipeline_by_token($1)', [tokenHash])).rows[0];
  }
  async repositoriesToCheck(id?: string) {
    return (await this.pool.query<{ id: string; project_id: string; user_id: string | null }>('SELECT * FROM app.repositories_to_check($1)', [id ?? null])).rows;
  }
  async reportsDue() {
    return (await this.pool.query<{ id: string; project_id: string; repository_id: string; user_id: string | null }>('SELECT * FROM app.reports_due()')).rows;
  }

  async forgetNotifications(): Promise<void> { await this.pool.query('SELECT app.forget_notifications()'); }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
