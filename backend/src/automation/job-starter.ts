import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type { AppRequest } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { found, ProjectScope } from '../qa/project-scope.js';
import { frameworkOf } from '../framework/framework.controller.js';
import type { RunSettings } from './jobs.controller.js';
import { Live } from './live.js';
import { JobQueue } from './queue.js';
import { configurationOf } from './scripts.controller.js';
import { hashToken, newToken } from './tokens.js';

export interface Target { environmentId: string; confirmProduction?: boolean }
export interface TargetEnvironment { name: string; kind: string; base_url: string; login_url: string | null; auth_username: string | null; has_password: boolean }
export interface JobOptions { kind?: string; runner?: 'worker' | 'local'; origin?: string; pipelineRunId?: string }
export interface JobPlan { title: string; settings: object; recordingUrl?: string }
export interface NewJob { id: string; projectId: string; type: string; token?: string }
type Log = (action: string, entityId: string | undefined, details?: Record<string, unknown>) => Promise<void>;

/** The one way to start a job, whoever or whatever asks for it and wherever it runs. */
@Injectable()
export class JobStarter {
  constructor(private readonly scope: ProjectScope, private readonly queue: JobQueue, private readonly live: Live) {}

  async start(req: AppRequest, projectId: string, type: string, target: Target, options: JobOptions, plan: (tx: Tx, environment: TargetEnvironment) => Promise<JobPlan>): Promise<{ id: string; token?: string }> {
    const job = await this.scope.write(req, projectId, (tx, log) => this.insert(tx, log, req, projectId, type, target, options, plan));
    await this.dispatch(job);
    return job.token ? { id: job.id, token: job.token } : { id: job.id };
  }

  /** Stores the job in the caller's transaction. Call dispatch once that is committed. */
  async insert(tx: Tx, log: Log, req: AppRequest, projectId: string, type: string, target: Target | null, options: JobOptions, plan: (tx: Tx, environment: TargetEnvironment) => Promise<JobPlan>): Promise<NewJob> {
    const token = options.runner === 'local' ? newToken() : undefined;
    // Only a scan of a repository or an image has no environment.
    const environment = target ? await usableEnvironment(tx, req, projectId, target) : { name: '', kind: '', base_url: '', login_url: null, auth_username: null, has_password: false };
    const { title, settings, recordingUrl } = await plan(tx, environment);
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO automation_jobs (project_id, type, title, kind, runner, origin, environment_id, settings, created_by, token_hash, status, started_at, heartbeat_at, worker_id, agent_id, pipeline_run_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::bytea, $11, CASE WHEN $10::bytea IS NOT NULL THEN now() END, CASE WHEN $10::bytea IS NOT NULL THEN now() END, $12,
         (SELECT a.id FROM local_agents a JOIN editor_integrations e ON e.id = a.editor_id WHERE $12 = 'local' AND e.session_id = $13), $14) RETURNING id`,
      [projectId, type, title, options.kind ?? 'functional', options.runner ?? 'worker', options.origin ?? 'dashboard', target?.environmentId ?? null, JSON.stringify(settings), req.actor.id,
        token ? hashToken(token) : null, token ? 'initializing' : 'queued', token ? 'local' : null, req.actor.editorSession ?? null, options.pipelineRunId ?? null]);
    const id = rows[0]!.id;
    if (recordingUrl) await tx.query('INSERT INTO browser_sessions (job_id, project_id, start_url) VALUES ($1, $2, $3)', [id, projectId, recordingUrl]);
    await log('job.requested', id, { type, title, environment: environment.name, production: environment.kind === 'production', runner: options.runner ?? 'worker' });
    return { id, projectId, type, ...(token && { token }) };
  }

  async dispatch(job: NewJob): Promise<void> {
    if (!job.token) await this.queue.add(job.id, job.type);
    this.live.job({ id: job.id, projectId: job.projectId, status: job.token ? 'initializing' : 'queued' });
  }
}

/** Production needs both the permission and an explicit confirmation. */
export async function usableEnvironment(tx: Tx, req: AppRequest, projectId: string, target: Target): Promise<TargetEnvironment> {
  const environment = found((await tx.query<TargetEnvironment>(
    'SELECT name, kind, base_url, login_url, auth_username, auth_password_enc IS NOT NULL AS has_password FROM environments WHERE project_id = $1 AND id = $2', [projectId, target.environmentId])).rows[0], 'Environment');
  if (environment.kind === 'production') {
    if (!req.actor.permissions.includes('automation.production')) throw new ForbiddenException('Only an Admin Tester can start automation against production.');
    if (!target.confirmProduction) throw new BadRequestException('This is a production environment. Confirm the run explicitly.');
  }
  return environment;
}

/** Stored browser tests: those given, those with a tag, or every approved one. */
export async function planBrowserRun(tx: Tx, projectId: string, wanted: { scriptIds?: string[]; tag?: string; configurationId?: string; titles?: string[] }): Promise<JobPlan> {
  const configuration = await configurationOf(tx, projectId, wanted.configurationId);
  const { rows: files } = await tx.query<{ id: string; path: string; version: number; run: boolean }>(
    `SELECT id, path, version, is_test AND CASE WHEN $2::uuid[] IS NOT NULL THEN id = ANY($2) ELSE status = 'approved' AND ($3::text IS NULL OR $3 = ANY(tags)) END AS run
     FROM automation_files WHERE project_id = $1 AND status <> 'archived' AND engine = 'playwright' ORDER BY path`, [projectId, wanted.scriptIds ?? null, wanted.tag ?? null]);
  const run = files.filter((f) => f.run);
  if (wanted.scriptIds && run.length !== wanted.scriptIds.length) throw new BadRequestException('Some of these scripts are not browser tests of this project, or are archived.');
  if (!run.length) throw new BadRequestException(wanted.tag ? `No approved test has the tag ${wanted.tag}.` : 'This project has no approved tests yet.');
  const title = run.length === 1 ? run[0]!.path : `${run.length} tests${wanted.tag ? ` tagged ${wanted.tag}` : ''}`;
  return { title, settings: { configuration, files, reports: (await frameworkOf(tx, projectId)).reports, ...(wanted.titles && { titles: wanted.titles }) } satisfies RunSettings };
}
