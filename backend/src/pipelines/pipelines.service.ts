import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { JobStarter, planBrowserRun, usableEnvironment, type NewJob } from '../automation/job-starter.js';
import type { AppRequest } from '../common/http.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Db } from '../db/db.service.js';
import { found, ProjectScope } from '../qa/project-scope.js';
import { planJavaRun } from '../api-framework/run.js';
import { planServiceRun } from '../services/run.js';
import { ScanStarter } from '../security/scan-starter.js';
import { actingAs, reasonOf } from './acting.js';

export type Step = { type: 'browser'; tag?: string } | { type: 'java'; suite?: string } | { type: 'collection'; collectionId: string } | { type: 'security'; scan: 'web' | 'repository' };
export interface Cause { trigger: 'person' | 'ci' | 'commit' | 'pull_request' | 'schedule'; commit?: string; branch?: string; pull?: number }
interface PipelineRow {
  name: string; environment_id: string | null; configuration_id: string | null; steps: Step[]; min_pass_rate: number; block_on_critical: boolean; repository_id: string | null; report_status: boolean; confirmed_production: boolean;
}

@Injectable()
export class PipelineService {
  private readonly logger = new Logger('Pipelines');

  constructor(private readonly scope: ProjectScope, private readonly db: Db, private readonly jobs: JobStarter, private readonly scans: ScanStarter, @Inject(CONFIG) private readonly config: AppConfig) {}

  /** Starts every step, or nothing at all when one of them cannot start. */
  async start(req: AppRequest, projectId: string, pipelineId: string, cause: Cause, confirmProduction?: boolean): Promise<{ id: string; number: number }> {
    const { run, jobs } = await this.scope.write(req, projectId, async (tx, log) => {
      const p = found((await tx.query<PipelineRow>(
        `SELECT name, environment_id, configuration_id, steps, min_pass_rate, block_on_critical, repository_id, report_status, confirmed_production
         FROM ci_cd_pipelines WHERE project_id = $1 AND id = $2 AND archived_at IS NULL`, [projectId, pipelineId])).rows[0], 'Pipeline');
      if (!p.environment_id) throw new ConflictException(`The environment of ${p.name} was deleted. Choose another one in the pipeline.`);
      const target = { environmentId: p.environment_id, confirmProduction: cause.trigger === 'person' ? confirmProduction : p.confirmed_production };
      await usableEnvironment(tx, req, projectId, target); // before anything else, for the clearest message
      const { rows: [run] } = await tx.query<{ id: string; number: number }>(
        `INSERT INTO ci_cd_pipeline_runs (project_id, pipeline_id, trigger, commit_sha, branch, pull_number, min_pass_rate, block_on_critical, report, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, number`,
        [projectId, pipelineId, cause.trigger, cause.commit ?? null, cause.branch ?? '', cause.pull ?? null, p.min_pass_rate, p.block_on_critical, p.report_status && p.repository_id && cause.commit ? 'due' : '', req.actor.id]);
      await log('pipeline.started', pipelineId, { name: p.name, run: run!.number, trigger: cause.trigger, ...(cause.commit && { commit: cause.commit }) });
      const jobs: NewJob[] = [];
      for (const step of p.steps) {
        const options = { kind: 'regression', origin: 'pipeline', pipelineRunId: run!.id };
        if (step.type === 'browser') {
          jobs.push(await this.jobs.insert(tx, log, req, projectId, 'browser.run', target, options, () => planBrowserRun(tx, projectId, { tag: step.tag, configurationId: p.configuration_id ?? undefined })));
        } else if (step.type === 'java') {
          // Nobody is there to allow changes, so in production these tests can only read.
          jobs.push(await this.jobs.insert(tx, log, req, projectId, 'java.run', target, { ...options, kind: step.suite ?? 'regression' }, (_, environment) => planJavaRun(tx, projectId, { suite: step.suite }, environment.kind === 'production')));
        } else if (step.type === 'security') {
          const { job } = await this.scans.start(tx, log, req, projectId, { kind: step.scan, ...(step.scan === 'web' ? target : { repositoryId: p.repository_id ?? undefined }) }, options);
          jobs.push(job!);
        } else {
          const { kind } = found((await tx.query<{ kind: string }>('SELECT kind FROM service_collections WHERE project_id = $1 AND id = $2', [projectId, step.collectionId])).rows[0], 'A collection of this pipeline was');
          jobs.push(await this.jobs.insert(tx, log, req, projectId, `${kind}.run`, target, options, () => planServiceRun(tx, projectId, target.environmentId, step.collectionId)));
        }
      }
      return { run: run!, jobs };
    });
    for (const job of jobs) await this.jobs.dispatch(job);
    return run;
  }

  /** For starts that nobody watches: a problem becomes a run with the status "error", so that it is seen. */
  async startUnattended(userId: string, projectId: string, pipelineId: string, cause: Cause): Promise<{ runId: string | null; problem: string }> {
    let problem: string;
    try {
      return { runId: (await this.start(await actingAs(this.db, userId), projectId, pipelineId, cause)).id, problem: '' };
    } catch (e) {
      const reason = reasonOf(e);
      if (!reason) this.logger.error(`Pipeline ${pipelineId}`, e instanceof Error ? e.stack : String(e));
      problem = reason ?? 'It could not be started because of a fault in TestiQ. The log of the server has the details.';
    }
    const runId = await this.db.as(userId, async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO ci_cd_pipeline_runs (project_id, pipeline_id, trigger, commit_sha, branch, pull_number, status, error, min_pass_rate, block_on_critical, report, created_by, finished_at)
       SELECT project_id, id, $2, $3, $4, $5, 'error', $6, min_pass_rate, block_on_critical, CASE WHEN report_status AND repository_id IS NOT NULL AND $3::text IS NOT NULL THEN 'due' ELSE '' END, $7, now()
       FROM ci_cd_pipelines WHERE id = $1 RETURNING id`, [pipelineId, cause.trigger, cause.commit ?? null, cause.branch ?? '', cause.pull ?? null, problem, userId])).rows[0]?.id ?? null)
      .catch(() => null);
    return { runId, problem };
  }

  linkTo(projectId: string, runId: string): string { return `${this.config.publicUrl}/p/${projectId}/pipelines/runs/${runId}`; }
}
